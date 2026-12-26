import test from 'node:test';
import assert from 'node:assert/strict';
import * as scores from '../evaluate-realtime-reply.mjs';

const cases = ['fact','unknown','commitment','concern'].flatMap(category =>
  Array.from({length:5},(_,i)=>({family:category+i,category,valid:true,complete:true,
    sentMs:350,returnedMs:970,ackMs:1000,calls:1})));
test('screen counts all 20 independent families, including rejected or partially visible responses',()=>{
  assert.equal(scores.screen(cases).pass,true);
  const rows=structuredClone(cases);
  rows[0].complete=false;
  assert.equal(scores.screen(rows).pass,true);
  rows[1].ackMs=null;
  assert.deepEqual(scores.screen(rows).misses,['fact0','fact1']);
  assert.equal(scores.screen(rows.slice(0,2)).stop,true);
  assert.equal(scores.screen([...cases.slice(1),cases[1]]).pass,false);
  for (const bad of [{sentMs:349},{calls:2},{ackMs:1001},{returnedMs:1001},{valid:false}]) {
    assert.equal(scores.screen([{...cases[0],...bad},...rows.slice(1)]).pass,false);
  }
});
test('baseline replay requires an identical ordered model input and actual route',()=>{
  const base={family:'a',sent:true,path:'bm25',digest:'a'.repeat(64),model:'m',parameters:'p',
    sources:[{id:'1',kind:'transcript',revision:1},{id:'2',kind:'transcript',revision:1}]};
  assert.equal(scores.baselineAction(base,structuredClone(base)),'reuse');
  assert.equal(scores.baselineAction(undefined,base),'unverified');
  assert.equal(scores.baselineAction({...base,sent:false},base),'skip');
  for(const patch of [{sources:[...base.sources].reverse()},{path:'hybrid'},{digest:'b'.repeat(64)},
    {sent:false},{sources:[{...base.sources[0],revision:2},base.sources[1]]},{parameters:'changed'}]){
    assert.equal(scores.baselineAction(base,{...base,...patch}),'replay');
  }
});
