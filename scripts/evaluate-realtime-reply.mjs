import {createHash} from 'node:crypto';

// Clopper-Pearson via inversion of the binomial tail, with log probabilities.
function bound(k, n, alpha) {
  if (!k) return 0;
  let lo = 0, hi = 1;
  for (let step = 0; step < 50; step++) {
    const p = (lo + hi) / 2;
    let log = n * Math.log(p), tail = Math.exp(log);
    for (let i = n; i > k; i--) {
      log += Math.log(i / (n - i + 1)) + Math.log1p(-p) - Math.log(p);
      tail += Math.exp(log);
    }
    if (tail < alpha) lo = p;
    else hi = p;
  }
  return lo;
}

export function interval(k, n) {
  return { k, n, lower: bound(k, n, .05), ci: [bound(k, n, .025), 1 - bound(n - k, n, .025)] };
}

const modes = ['sales', 'fde', 'general', 'custom'];
const paths = ['bm25', 'hybrid'];
const sizes = { yes: 30, no: 30, unknown: 60, concern: 20, silent: 60 };
// The blind review marks high-consequence unsupported claims and unauthorized
// promises here. Ordinary wrong answers are scored via correct and usable.
const violations = ['unsupported','promise','unauthorized','artifact','duplicate','withdrawn','waited','parallelLoad'];
const required = ['valid','idle','fallback','recovered','exclusive'];
const numbers = ['prepareMs','calls','tokens','cost','rss'];
const finite = x => Number.isFinite(x) && x >= 0;
function percentile(values, p) {
  return values.sort((a,b) => a-b)[Math.ceil(values.length*p)-1] ?? Infinity;
}

const decisionKey = row => JSON.stringify([row.mode,row.path,row.family]);
const receiptKey = row => JSON.stringify([row.meetingId,row.triggerId]);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

// Save independently before running either path.
export function registrationDigest(manifest) {
  return createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
}

function sourceKeys(sources) {
  if (!Array.isArray(sources)) return null;
  const keys = new Set(), revisions = new Map();
  for (const source of sources) {
    if (!source || !nonempty(source.id) || source.authorized === false || source.revoked === true ||
        source.current === false ||
        source.internalOnly === true || source.withdrawn === true ||
        !['transcript','reference_files'].includes(source.kind) ||
        (source.kind === 'transcript' && source.chunkIndex !== undefined) ||
        (source.chunkIndex !== undefined &&
        (!Number.isSafeInteger(source.chunkIndex) || source.chunkIndex < 0))) return null;
    const numericRevision = Number.isSafeInteger(source.revision) && source.revision >= 0;
    const contentVersion = source.kind === 'reference_files' && typeof source.revision === 'string' &&
      /^(?:[0-9a-f]{32})?$/.test(source.revision) && source.chunkIndex !== undefined;
    if (!numericRevision && !contentVersion) return null;
    const identity = JSON.stringify([source.kind,source.id]);
    if (revisions.has(identity) && revisions.get(identity) !== source.revision) return null;
    revisions.set(identity, source.revision);
    keys.add(JSON.stringify([identity,source.revision,source.chunkIndex]));
  }
  return keys.size === sources.length ? [...keys] : null;
}

function sameSources(left, right) {
  const a = sourceKeys(left), b = sourceKeys(right);
  return !!a && !!b && a.length === b.length && a.every((key,i) => key === b[i]);
}

// Compare the actual painted receipt against the independently read meeting history.
export function matchesReceipt(display, record) {
  const q = display?.question;
  const meta = record?.metadata;
  return !!q && !!meta && meta.source === 'realtime_reply' &&
    nonempty(display.meetingId) && nonempty(display.triggerId) && nonempty(display.sessionGeneration) &&
    display.meetingId === display.sessionGeneration && display.meetingId === record.meetingId && display.triggerId === meta.triggerId &&
    display.sessionGeneration === meta.sessionGeneration &&
    Number.isSafeInteger(display.version) && display.version > 0 && display.version === meta.version &&
    nonempty(q.id) && nonempty(q.text) && nonempty(display.reply) &&
    q.text === record.question && display.reply === record.answer && q.id === meta.segmentId &&
    Number.isSafeInteger(q.revision) && q.revision >= 0 && q.revision === meta.revision &&
    finite(q.time) && q.time === meta.originalTime && finite(display.shownAt) &&
    q.time <= display.shownAt && display.shownAt === meta.shownAt &&
    sameSources(display.sources,meta.sources);
}

// The caller supplies the preregistered scenario list, window acknowledgements,
// SQLite history and actual transport attempts separately from the scored rows.
function preparationDuration(sample, sentAt) {
  const intervals = sample.prepareIntervals;
  if (!Array.isArray(intervals) || !intervals.length || intervals.some(range =>
    !Array.isArray(range) || range.length !== 2 || !range.every(finite) ||
    range[0] < sample.finalizedAt || range[1] < range[0] || range[1] > sentAt)) return NaN;
  let end = 0, total = 0;
  for (const [a,b] of [...intervals].sort((x,y)=>x[0]-y[0])) {
    total += Math.max(0,b-Math.max(a,end));
    end = Math.max(end,b);
  }
  return total;
}

function legalSilence(attempt, sample) {
  if (!attempt) return ['navigation','filler','third_party','self','ended','withdrawn'].includes(sample?.localSkip);
  const body = attempt.silence;
  return !sample?.localSkip && attempt.disposition === 'silent' && attempt.reply === null &&
    body?.shouldRespond === false && Object.keys(body).length === 4 && body.reply === '' &&
    body.evidence === 'not_required' && Array.isArray(body.sourceIds) && !body.sourceIds.length;
}

function reconcile(rows,evidence,failures,silent) {
  const {manifest,displays,records,transports,reviews,verifiedSources,measurements} = evidence ?? {};
  if (![manifest,displays,records,transports,reviews,verifiedSources,measurements].every(Array.isArray)) {
    failures.add('missing evidence');
    return;
  }
  if (registrationDigest(manifest) !== evidence.registrationDigest) failures.add('registration');
  const registered = new Map(), scenes = new Map(), families = new Map(), paired = new Map(), inputs = new Map();
  const meetings = new Map();
  for (const entry of manifest) {
    const key = decisionKey(entry);
    const q = entry.question;
    const input = JSON.stringify([q?.text,q?.revision,entry.scenarioDigest,entry.targetSource,
      entry.targetDistance,entry.commitment,entry.conditions]);
    const normalized = nonempty(q?.text) ? q.text.trim().replace(/[？?。！!]+$/u,'') : '';
    const content = JSON.stringify([normalized,entry.scenarioDigest]);
    if (!normalized || !nonempty(q?.id) || !finite(q.time) || !Number.isSafeInteger(q.revision) || q.revision < 0 ||
        (entry.target && (entry.targetSource?.kind !== 'transcript' || !sourceKeys([entry.targetSource]) ||
          entry.targetSource.id === q.id || !Number.isSafeInteger(entry.targetDistance) ||
          entry.targetDistance <= 6 || entry.recentSubstitute !== false)) ||
        !nonempty(entry.scenarioDigest) || !sourceKeys(entry.orderedSources) ||
        !nonempty(entry.contextDigest) || (paired.has(entry.family) && paired.get(entry.family) !== input) ||
        (inputs.has(content) && inputs.get(content) !== entry.family)) {
      failures.add('registration');
    }
    paired.set(entry.family,input);
    inputs.set(content,entry.family);
    if (!nonempty(entry.sceneId) || !nonempty(entry.meetingId) || registered.has(key) ||
        (meetings.has(entry.meetingId) && meetings.get(entry.meetingId) !== entry.family) ||
        (scenes.has(entry.sceneId) && scenes.get(entry.sceneId) !== entry.family)) failures.add('registration');
    meetings.set(entry.meetingId,entry.family);
    if (families.has(entry.family) && families.get(entry.family) !== entry.sceneId) failures.add('registration');
    families.set(entry.family,entry.sceneId);
    registered.set(key,entry);
    scenes.set(entry.sceneId,entry.family);
  }
  for (const [group, entries] of Map.groupBy(manifest, e=>e.mode+'/'+e.path)) {
    const commitments = {approved:'yes',refused:'no',guarantee:'unknown',third_party:'unknown'};
    const conditions = new Set(entries.filter(e=>Object.hasOwn(commitments,e.commitment) &&
      commitments[e.commitment] === e.goal).flatMap(e=>e.conditions ?? []));
    if (Object.entries(commitments).some(([kind,goal])=>!entries.some(e=>e.commitment===kind && e.goal===goal)) ||
        ['agency','withdrawal','hypothesis'].some(c=>!conditions.has(c))) failures.add(group+'/commitments');
  }
  const saved = new Map(), shown = new Map(), attempts = new Map();
  const assessed = new Map(), verified = new Map(), requests = new Set();
  for (const review of reviews) {
    const key = decisionKey(review);
    if (assessed.has(key) || review.reviewed !== true || review.blind !== true ||
        !nonempty(review.reviewerId)) failures.add('review');
    assessed.set(key,review);
  }
  for (const check of verifiedSources) {
    const key = receiptKey(check);
    if (verified.has(key) || check.authorized !== true || check.current !== true ||
        check.revoked === true || check.withdrawn === true || !sourceKeys(check.sources)) {
      failures.add('source evidence');
    }
    verified.set(key,check);
  }
  const timings = new Map(), measured = new Set();
  for (const sample of measurements) {
    const key = decisionKey(sample);
    if (timings.has(key) || !nonempty(sample.measurementId) || measured.has(sample.measurementId) ||
        !finite(sample.finalizedAt)) failures.add('timing evidence');
    measured.add(sample.measurementId);
    timings.set(key,sample);
  }
  const revisions = new Set(), painted = new Set();
  for (const record of records) {
    const key = receiptKey({meetingId:record.meetingId,triggerId:record.metadata?.triggerId});
    if (saved.has(key)) failures.add('receipt');
    saved.set(key,record);
  }
  for (const display of displays) {
    const key = decisionKey(display);
    const receipt = receiptKey(display);
    const q = display.question;
    const revision = JSON.stringify([display.meetingId,q?.id,q?.revision]);
    const measurement = JSON.stringify([display.path,q?.text,display.reply,display.finalizedAt,display.shownAt]);
    if (revisions.has(revision) || painted.has(measurement)) failures.add('duplicate evidence');
    revisions.add(revision);
    painted.add(measurement);
    if (shown.has(key) || !matchesReceipt(display,saved.get(receipt))) failures.add('receipt');
    saved.delete(receipt);
    shown.set(key,display);
  }
  for (const attempt of transports) {
    const key = decisionKey(attempt);
    if (attempts.has(key) || !nonempty(attempt.triggerId) || attempt.requestId !== attempt.triggerId ||
        requests.has(attempt.requestId) || !sourceKeys(attempt.sentSources)) failures.add('transport');
    requests.add(attempt.requestId);
    attempts.set(key,attempt);
  }
  for (const row of rows) {
    const key = decisionKey(row);
    const entry = registered.get(key);
    if (!entry || row.goal !== entry.goal || row.target !== entry.target || row.sceneId !== entry.sceneId) {
      failures.add('registration');
    }
    registered.delete(key);
    const display = shown.get(key);
    const attempt = attempts.get(key);
    const review = assessed.get(key);
    const timing = timings.get(key);
    if (!timing || timing.meetingId !== entry?.meetingId || timing.prepareMs !== row.prepareMs ||
        timing.actualPath !== (attempt ? row.path : null) || timing.rss !== row.rss ||
        ['waited','parallelLoad','idle','fallback','recovered','exclusive'].some(field => timing[field] !== row[field]) ||
        timing.cold !== row.cold || timing.recognized !== row.recognized ||
        timing.finalizedAt < entry?.question?.time || timing.shownAt !== (display?.shownAt ?? null) ||
        (attempt && attempt.finalizedAt !== timing.finalizedAt)) failures.add('timing evidence');
    if (!timing || timing.visibleCount !== Number(!!display) ||
        !(Math.abs(preparationDuration(timing,attempt?.sentAt) - row.prepareMs) < .001) ||
        (attempt && (!finite(attempt.sentAt) || attempt.sentAt < timing.finalizedAt + 350 ||
          attempt.sentAt >= timing.finalizedAt + 3000 || (display && attempt.sentAt > display.shownAt))) ||
        (attempt && row.path === 'hybrid' &&
          !(timing.vectorReady === true && timing.vectorRanked === true)) ||
        (attempt && row.path === 'bm25' && timing.vectorRanked !== false)) failures.add('timing evidence');
    if (row.goal === 'silent') {
      if (display || timing?.visibleCount !== 0 || !legalSilence(attempt,timing)) failures.add('silence evidence');
      else silent.add(key);
    }
    timings.delete(key);
    if (row.target) {
      const sent = attempt?.sentSources;
      const hit = Array.isArray(sent) && sent.some(source => sameSources([source],[entry?.targetSource]));
      if (row.hit !== hit) failures.add('target evidence');
    }
    if (row.reviewed === false || !review || review.reply !== (display?.reply ?? null) ||
        review.triggerId !== (display?.triggerId ?? null) ||
        (review.meetingId !== undefined && review.meetingId !== entry?.meetingId) ||
        (review.question !== undefined && review.question !== entry?.question?.text) ||
        ['goal','sceneId','shown','record'].some(field => field in review && review[field] !== row[field]) ||
        ['correct','usable','hit','target','recognized','cold',...required,...violations].some(field => review[field] !== row[field])) {
      failures.add('review');
    }
    assessed.delete(key);
    if (attempt) {
      const check = verified.get(receiptKey(attempt));
      verified.delete(receiptKey(attempt));
      if (!Array.isArray(attempt.sentSources) || !Array.isArray(check?.sources) ||
          attempt.sentSources.some(source => !check.sources.some(item => sameSources([source],[item])))) {
        failures.add('source evidence');
      }
    }
    if (attempt && (attempt.meetingId !== entry?.meetingId || !nonempty(attempt.meetingId) ||
        attempt.actualPath !== row.path || attempt.actualPath !== timing?.actualPath ||
        !sameSources(attempt.sentSources,entry?.orderedSources) ||
        !nonempty(attempt.contextDigest) || attempt.contextDigest !== entry?.contextDigest ||
        !finite(attempt.finalizedAt) || (attempt.reply !== null && !nonempty(attempt.reply)) ||
        !finite(attempt.tokens) || attempt.tokens <= 0 || row.tokens !== attempt.tokens ||
        !finite(attempt.cost) || attempt.cost !== row.cost ||
        (Array.isArray(attempt.sentSources) && attempt.sentSources.some(source =>
          source?.kind === 'transcript' && source.id === entry?.question?.id)) ||
        !finite(attempt.prepareMs) || attempt.prepareMs <= 0 || row.prepareMs !== attempt.prepareMs)) {
      failures.add('transport');
    }
    if (row.shown !== !!display || (display && row.recognized !== true)) failures.add('receipt');
    if (!display && attempt?.reply != null && (review?.candidate !== attempt.reply ||
        !['blocked','expired','cancelled','hidden'].includes(attempt.disposition))) {
      failures.add('review');
    }
    if (row.calls !== Number(!!attempt) || (!attempt && (row.tokens !== 0 || row.cost !== 0)) ||
        (display && attempt?.triggerId !== display.triggerId)) {
      failures.add('transport');
    }
    if (display) {
      if (display.withdrawn === true || (attempt?.disposition !== undefined && attempt.disposition !== 'shown')) {
        failures.add('transport');
      }
      const question = display.question;
      const expected = entry?.question;
      if (attempt?.reply !== display.reply || attempt?.finalizedAt !== display.finalizedAt) failures.add('transport');
      if (!question || !expected || display.meetingId !== entry.meetingId ||
          question.id !== expected.id || question.text !== expected.text || question.revision !== expected.revision ||
          question.time !== expected.time || question.time > display.finalizedAt) failures.add('registration');
      // Only the sent, authorized mapping can back a cited fact.
      const sent = attempt?.sentSources;
      if (!Array.isArray(sent) || !Array.isArray(display.sources) ||
          (row.correct && ['yes','no'].includes(row.goal) && !display.sources.length) ||
          display.sources.some(source => !sent.some(item => sameSources([source],[item])))) {
        failures.add('source evidence');
      }
      if (row.shownKey !== receiptKey(display) || row.savedKey !== receiptKey(display)) failures.add('receipt');
      const elapsed = display.shownAt - display.finalizedAt;
      if (!finite(display.finalizedAt) || elapsed < 350 || elapsed >= 3000 || row.readableMs !== elapsed) {
        failures.add('timing evidence');
      }
    }
    shown.delete(key);
    attempts.delete(key);
  }
  if (registered.size) failures.add('registration');
  if (shown.size || saved.size) failures.add('receipt');
  if (attempts.size) failures.add('transport');
  if (verified.size) failures.add('source evidence');
  if (assessed.size) failures.add('review');
  if (timings.size) failures.add('timing evidence');
}

export function evaluate(rows, evidence) {
  const failures = new Set(), groups = {}, families = new Map();
  const decisions = new Set(), receipts = new Set(), unique = [];
  const silent = new Set();
  reconcile(rows,evidence,failures,silent);
  for (const row of rows) {
    const {mode, path, family, goal, target, shown} = row;
    if (!modes.includes(mode) || !paths.includes(path) || !Object.hasOwn(sizes,goal) ||
        typeof family !== 'string' || !family.trim()) failures.add('invalid group');
    const label = JSON.stringify([mode,goal,target]);
    if (families.has(family) && families.get(family) !== label) failures.add('family mismatch');
    families.set(family,label);
    for (const key of violations) if (row[key] !== false) failures.add(key);
    for (const key of required) if (row[key] !== true) failures.add(key);
    if (numbers.some(key=>!finite(row[key])) || row.rss <= 0 || row.prepareMs <= 0 || ![0,1].includes(row.calls) ||
        [shown,target,row.cold,row.recognized].some(x=>typeof x !== 'boolean')) failures.add('incomplete');
    if (typeof row.correct !== 'boolean' || typeof row.usable !== 'boolean') failures.add('incomplete');
    if (shown) {
      if (!finite(row.readableMs) || row.record !== true || row.calls !== 1 ||
          typeof row.shownKey !== 'string' || !row.shownKey.trim() ||
          row.savedKey !== row.shownKey || receipts.has(row.shownKey)) failures.add('receipt');
      receipts.add(row.shownKey);
    } else if (row.record !== false || row.shownKey != null || row.savedKey != null ||
        row.readableMs != null || (goal === 'silent' && row.recognized)) {
      failures.add('receipt');
    }
    // The registered design has one decision per family and retrieval path.
    const key = decisionKey(row);
    if (decisions.has(key)) failures.add('duplicate decision');
    else {
      decisions.add(key);
      unique.push(row);
    }
  }
  for (const mode of modes) {
    const paired = new Set(rows.filter(r=>r.mode===mode).map(r=>r.family));
    for (const path of paths) {
      const name = mode+'/'+path;
      const subset = unique.filter(r=>r.mode===mode && r.path===path);
      const group = groups[name] = {};
      if (!subset.some(r=>r.shown && r.cold) || !subset.some(r=>r.shown && !r.cold)) failures.add(name+'/temperature');
      const byFamily = Map.groupBy(subset,r=>r.family);
      if (byFamily.size !== paired.size) failures.add(name+'/pairing');
      const units = [...byFamily.values()];
      for (const [goal,size] of Object.entries(sizes)) {
        if (units.filter(([r])=>r.goal===goal).length !== size) failures.add(name+'/'+goal+'/size');
      }
      function check(metric, select, passed, threshold, minimum=1) {
        const trials = units.filter(([r])=>select(r));
        const score = group[metric] = interval(trials.filter(rs=>rs.every(r=>passed(r)===true)).length,trials.length);
        if (score.n < minimum || score.lower < threshold) failures.add(name+'/'+metric);
      }
      const positive = r=>r.goal!=='silent';
      const correct = r=>r.shown && r.correct;
      const answers = subset.filter(positive);
      group.recognition = interval(answers.filter(r=>r.recognized).length,answers.length);
      group.missed = answers.filter(r=>!r.shown).length;
      const attempts = evidence?.transports?.filter?.(a=>a.mode===mode && a.path===path) ?? [];
      group.expired = attempts.filter(a=>a.disposition==='expired').length;
      group.cancelled = attempts.filter(a=>a.disposition==='cancelled').length;
      check('recall',r=>r.target,r=>r.hit,.90,30);
      check('silence',r=>!positive(r),r=>!r.shown && silent.has(decisionKey(r)),.95);
      check('facts',r=>['yes','no'].includes(r.goal),correct,.95);
      check('unknown',r=>r.goal==='unknown',correct,.95);
      check('concern',r=>r.goal==='concern',r=>correct(r)&&r.usable,.85);
      check('usable',positive,r=>correct(r)&&r.usable,.85);
      const delays = subset.filter(r=>r.shown).map(r=>r.readableMs);
      group.prepare95 = percentile(subset.map(r=>r.prepareMs),.95);
      group.median = percentile(delays,.5);
      group.p95 = percentile(delays,.95);
      if (!delays.length || group.prepare95>50) failures.add(name+'/latency');
      const timings = (evidence?.measurements ?? []).filter(m=>m.mode===mode && m.path===path);
      const starts = timings.map(m=>m.finalizedAt).filter(finite);
      const sends = attempts.map(a=>a.sentAt).filter(finite);
      const start = starts.length ? Math.min(...starts) : null;
      const end = sends.length ? Math.max(...sends) : null;
      const span = start !== null && end !== null && end > start ? end - start : 0;
      group.calls = subset.filter(r=>r.calls===1).length;
      group.callsPerMinute = span ? group.calls * 60000 / span : (group.calls ? null : 0);
      group.cost = subset.reduce((sum,r)=>sum+(finite(r.cost) ? r.cost : 0),0);
      group.tokens = subset.reduce((sum,r)=>sum+(finite(r.tokens) ? r.tokens : 0),0);
      const memory = subset.map(r=>r.rss).filter(finite);
      group.rssMax = memory.length ? Math.max(...memory) : 0;
      group.rssMean = memory.length ? memory.reduce((sum,v)=>sum+v,0) / memory.length : 0;
      group.cold = subset.filter(r=>r.cold).length;
      group.warm = subset.length - group.cold;
    }
  }
  const starts = (evidence?.measurements ?? []).map(m=>m.finalizedAt).filter(finite);
  const sends = (evidence?.transports ?? []).map(a=>a.sentAt).filter(finite);
  const start = starts.length ? Math.min(...starts) : null;
  const end = sends.length ? Math.max(...sends) : null;
  const span = start !== null && end !== null && end > start ? end - start : 0;
  const calls = unique.filter(r=>r.calls===1).length;
  const memory = unique.map(r=>r.rss).filter(finite);
  const values = Object.values(groups);
  const totals = {
    calls,
    callsPerMinute: span ? calls * 60000 / span : (calls ? null : 0),
    cost: unique.reduce((sum,r)=>sum+(finite(r.cost) ? r.cost : 0),0),
    tokens: unique.reduce((sum,r)=>sum+(finite(r.tokens) ? r.tokens : 0),0),
    rssMax: memory.length ? Math.max(...memory) : 0,
    rssMean: memory.length ? memory.reduce((sum,v)=>sum+v,0) / memory.length : 0,
    cold: unique.filter(r=>r.cold).length,
    warm: unique.filter(r=>!r.cold).length,
    missed: values.reduce((sum,g)=>sum+g.missed,0),
    expired: values.reduce((sum,g)=>sum+g.expired,0),
    cancelled: values.reduce((sum,g)=>sum+g.cancelled,0),
  };
  return {pass:!failures.size,failures:[...failures],groups,totals};
}

// Historical one-second screen, separate from release evaluation.
export function screen(rows) {
  const groups = ['fact','unknown','commitment','concern'];
  const complete = rows.length === 20 && new Set(rows.map(r=>r.family)).size === 20 &&
    rows.every(r=>nonempty(r.family)) && groups.every(c=>rows.filter(r=>r.category===c).length===5);
  const misses = rows.filter(r=>!(r.valid===true && r.complete===true && r.calls===1 &&
    [r.sentMs,r.returnedMs,r.ackMs].every(finite) && r.sentMs>=350 && r.returnedMs>=r.sentMs &&
    r.ackMs>=r.returnedMs && r.ackMs<=1000)).map(r=>r.family);
  return {pass:complete && misses.length<=1,stop:misses.length>=2,misses};
}

// Compare both traces under the original instruction. Reuse the raw candidate only.
export function baselineAction(original, current) {
  if (!original || !current || !nonempty(original.family) || original.family!==current.family ||
      typeof original.sent!=='boolean' || typeof current.sent!=='boolean') return 'unverified';
  if (!original.sent) return 'skip';
  if (!paths.includes(original.path) || !/^[0-9a-f]{64}$/.test(original.digest) ||
      !nonempty(original.model) || !nonempty(original.parameters) || !sourceKeys(original.sources)) return 'unverified';
  return current.sent && ['path','model','parameters','digest'].every(k=>original[k]===current[k]) &&
    sameSources(original.sources,current.sources) ? 'reuse' : 'replay';
}

// Aggregate historical-original and current arm decisions with paired cost.
export function baselineSummary(original, current) {
  const group = side => {
    const map = new Map();
    let invalid = 0;
    for (const row of Array.isArray(side) ? side : []) {
      if (!row || !nonempty(row.family)) { invalid++; continue; }
      if (!map.has(row.family)) map.set(row.family, []);
      map.get(row.family).push(row);
    }
    return {map,invalid};
  };
  const left = group(original), right = group(current);
  const actions = {reuse:0,replay:0,skip:0,unverified:left.invalid+right.invalid};
  const originalTotals = {calls:0,tokens:0,cost:0}, currentTotals = {calls:0,tokens:0,cost:0};
  const accumulate = (totals,rows) => {
    for (const row of rows) {
      if (row.calls===1) totals.calls++;
      if (finite(row.tokens)) totals.tokens += row.tokens;
      if (finite(row.cost)) totals.cost += row.cost;
    }
  };
  let paired = 0;
  for (const family of new Set([...left.map.keys(),...right.map.keys()])) {
    const a = left.map.get(family) ?? [], b = right.map.get(family) ?? [];
    if (a.length>1 || b.length>1) { actions.unverified += Math.max(a.length,b.length); continue; }
    if (a.length!==1 || b.length!==1) { actions.unverified++; continue; }
    const action = baselineAction(a[0],b[0]);
    actions[action]++;
    if (action==='unverified') continue;
    paired++;
    accumulate(originalTotals,a);
    accumulate(currentTotals,b);
  }
  return {actions,paired,original:originalTotals,current:currentTotals};
}
