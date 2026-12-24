import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
const {SessionTracker} = loadReplyModule('electron/SessionTracker.ts',{'./llm':{}});
test('501 visible short replies survive history only; reset rejects delayed ack',()=>{
  const tracker = new SessionTracker();
  const item={sessionGeneration:tracker.getSessionGeneration(),reply:'可以。',version:1,shownAt:123,
    question:{time:1,id:'a',revision:1,text:'可以吗？'},sources:[]};
  for (let i=0;i<501;i++) assert.ok(tracker.recordShownReply({...item,triggerId:String(i)}));
  assert.equal(tracker.recordShownReply({...item,triggerId:'500'}),false);
  assert.equal(tracker.getFullUsage('history').length,501);
  assert.equal(tracker.getFullUsage().length,0);
  assert.equal(tracker.getFullTranscript().length,0);
  tracker.reset();
  assert.equal(tracker.recordShownReply({...item,triggerId:'1'}),false);
  assert.equal(tracker.getFullUsage('history').length,0);
});
