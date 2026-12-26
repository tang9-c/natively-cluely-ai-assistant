// Source-only microbenchmark. Synthetic vectors isolate ranking from model load and networking.
import { loadReplyModule } from '../electron/services/__tests__/helpers/realtimeReplyRuntime.mjs';
const { RealtimeReplyRetriever } = loadReplyModule('electron/services/realtime-reply/RealtimeReplyRetriever.ts');
const { SessionTracker } = loadReplyModule('electron/SessionTracker.ts', {'./llm':{}});
const p95 = a => +a.sort((a,b)=>a-b)[Math.ceil(a.length*.95)-1].toFixed(3);

for (const n of [900,1800,1800,900]) {
  const session = new SessionTracker();
  session.retainOriginals();
  const index = new RealtimeReplyRetriever('test');
  const vector = Array(384).fill(.2), times = [], bm = [], hybrid = [];
  const start = process.cpuUsage();
  for (let i=0; i<n; i++) {
    const event = {speaker:'interviewer',timestamp:i*2000+1000,segmentId:'e'+i,final:true,
      text:'关于仓储系统区域'+i+'，需要确认到货时间和箱数。'};
    const t = performance.now();
    session.handleTranscript(event);
    index.upsert({text:event.text,id:event.segmentId,revision:1,time:event.timestamp,speaker:'other'});
    times.push(performance.now()-t);
    index.acceptVector(event.segmentId,1,'test',vector);
  }
  for (let i=0; i<40; i++) {
    const query = '仓储系统区域'+i+'到货时间和箱数可以确认吗？', exclude = new Set();
    const t = performance.now();
    index.search(query,exclude);
    bm.push(performance.now()-t);
    const k = performance.now();
    index.search(query,exclude,vector);
    hybrid.push(performance.now()-k);
  }
  const cpu = process.cpuUsage(start);
  console.info(JSON.stringify({n,start95:p95(times.slice(0,100)),end95:p95(times.slice(-100)),
    bm95:p95(bm),hy95:p95(hybrid),peakProcessMiB:Math.round(process.resourceUsage().maxRSS/1024),
    cpuMs:Math.round((cpu.user+cpu.system)/1000)}));
}
