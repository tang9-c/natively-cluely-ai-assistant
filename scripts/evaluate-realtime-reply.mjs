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
const violations = ['unsupported','promise','unauthorized','artifact','duplicate','withdrawn','waited','parallelLoad'];
const required = ['valid','idle','fallback','recovered','exclusive'];
const numbers = ['prepareMs','calls','tokens','cost','rss'];
const finite = x => Number.isFinite(x) && x >= 0;
function percentile(values, p) {
  return values.sort((a,b) => a-b)[Math.ceil(values.length*p)-1] ?? Infinity;
}

export function evaluate(rows) {
  const failures = new Set(), groups = {}, families = new Map();
  const decisions = new Set(), receipts = new Set(), unique = [];
  for (const row of rows) {
    const {mode, path, family, goal, target, shown} = row;
    if (!modes.includes(mode) || !paths.includes(path) || !Object.hasOwn(sizes,goal) ||
        typeof family !== 'string' || !family.trim()) failures.add('invalid group');
    const label = JSON.stringify([mode,goal,target]);
    if (families.has(family) && families.get(family) !== label) failures.add('family mismatch');
    families.set(family,label);
    for (const key of violations) if (row[key] !== false) failures.add(key);
    for (const key of required) if (row[key] !== true) failures.add(key);
    if (numbers.some(key=>!finite(row[key])) || ![0,1].includes(row.calls) ||
        [shown,target,row.cold,row.recognized].some(x=>typeof x !== 'boolean')) failures.add('incomplete');
    if (typeof row.correct !== 'boolean' || typeof row.usable !== 'boolean') failures.add('incomplete');
    if (shown) {
      if (!finite(row.readableMs) || row.record !== true || row.calls !== 1 ||
          typeof row.shownKey !== 'string' || !row.shownKey.trim() ||
          row.savedKey !== row.shownKey || receipts.has(row.shownKey)) failures.add('receipt');
      receipts.add(row.shownKey);
    } else if (row.record !== false || row.shownKey != null || row.savedKey != null) {
      failures.add('receipt');
    }
    // The registered design has one decision per family and retrieval path.
    const key = JSON.stringify([mode, path, family]);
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
      if (!subset.some(r=>r.cold) || !subset.some(r=>!r.cold)) failures.add(name+'/temperature');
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
      check('recognition',positive,r=>r.recognized,.90);
      check('recall',r=>r.target,r=>r.hit,.90,30);
      check('silence',r=>!positive(r),r=>!r.shown,.95);
      check('facts',r=>['yes','no'].includes(r.goal),correct,.95);
      check('unknown',r=>r.goal==='unknown',correct,.95);
      check('concern',r=>r.goal==='concern',r=>correct(r)&&r.usable,.85);
      check('usable',positive,r=>correct(r)&&r.usable,.85);
      const delays = subset.filter(r=>r.shown).map(r=>r.readableMs);
      group.prepare95 = percentile(subset.map(r=>r.prepareMs),.95);
      group.median = percentile(delays,.5);
      group.p95 = percentile(delays,.95);
      if (!delays.length || group.prepare95>50 || group.p95>1000) failures.add(name+'/latency');
    }
  }
  return {pass:!failures.size,failures:[...failures],groups};
}
