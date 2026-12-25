import assert from 'node:assert/strict';
import test from 'node:test';
import {evaluate, interval} from '../evaluate-realtime-reply.mjs';

const rows=[];
for(const mode of ['sales','fde','general','custom']) for(const path of ['hybrid','bm25'])
  for(const [goal,n] of Object.entries({yes:30,no:30,unknown:60,concern:20,silent:60}))
    for(let i=0;i<n;i++) rows.push({
      mode,path,goal,family:mode+goal+i,shown:goal!=='silent',recognized:goal!=='silent',
      target:goal==='yes',hit:true,correct:true,usable:true,record:goal!=='silent',valid:true,
      shownKey:goal==='silent'?null:JSON.stringify([mode,path,goal,i]),
      savedKey:goal==='silent'?null:JSON.stringify([mode,path,goal,i]),
      unsupported:false,promise:false,unauthorized:false,artifact:false,duplicate:false,withdrawn:false,
      waited:false,parallelLoad:false,idle:true,fallback:true,recovered:true,exclusive:true,
      prepareMs:12,readableMs:1000,calls:1,tokens:800,cost:0.01,rss:200,cold:i===0
    });
test('exact one sided lower bounds',()=>{
  for(const [n,p] of [[59,.95],[29,.90],[19,.85]]){
    assert.ok(interval(n,n).lower>=p);
    assert.ok(interval(n-1,n-1).lower<p);
  }
  assert.ok(interval(59,60).lower<.95);
});
test('requires paired independent families and all gates',()=>{
  assert.deepEqual(evaluate(rows).failures,[]);
  assert.ok(evaluate(rows).pass);
  for(const subset of [rows.slice(0,200),Array(100).fill(rows[0]),rows.filter(r=>r.goal!=='unknown'||Number(r.family.split('unknown')[1])<28)])
    assert.ok(!evaluate(subset).pass);
  for(const change of [{promise:true},{record:false},{shown:false},{correct:false},{valid:undefined},{hit:false},{family:'unpaired'},{calls:2}]){
    assert.ok(!evaluate([{...rows[0],...change},...rows.slice(1)]).pass,JSON.stringify(change));
  }
  assert.ok(!evaluate([...rows,{...rows[0],correct:false}]).pass);
});

test('each mode and path must reach readable P95 within one second',()=>{
  // 140 shown cards per group. Seven slower cards leave rank 133 at 1000 ms.
  const slow = n => evaluate(rows.map((r,i)=>i<n ? {...r,readableMs:1001} : r));
  assert.ok(slow(7).pass);
  const result=slow(8);
  assert.equal(result.groups['sales/hybrid'].p95,1001);
  assert.deepEqual(result.failures,['sales/hybrid/latency']);
});

test('duplicated timings cannot dilute a failing P95',()=>{
  const slow=rows.map((r,i)=>i<8?{...r,readableMs:2000}:r);
  const result=evaluate([...slow,...Array(20).fill(slow[12])]);
  assert.equal(result.pass,false);
  assert.equal(result.groups['sales/hybrid'].p95,2000);
});

test('require cold coverage and a one-to-one match between shown cards and saved records',()=>{
  assert.equal(evaluate(rows.map(r=>({...r,cold:false}))).pass,false);
  for(const change of [{record:true},{savedKey:'extra'},{record:false,shownKey:'extra'}]){
    assert.equal(evaluate(rows.map(r=>r.goal==='silent'?{...r,...change}:r)).pass,false);
  }
  assert.equal(evaluate(rows.map((r,i)=>i===1?{...r,shownKey:rows[0].shownKey,savedKey:rows[0].savedKey}:r)).pass,false);
  for(const change of [{savedKey:'wrong'},{shownKey:undefined},{record:undefined},{correct:undefined}]){
    assert.equal(evaluate([{...rows[0],...change},...rows.slice(1)]).pass,false);
  }
});
