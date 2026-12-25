import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadReplyModule } from './helpers/realtimeReplyRuntime.mjs';
const {replyMode}=loadReplyModule('electron/services/realtime-reply/RealtimeReplyMode.ts');

test('only explicitly publishable files in this mode and revision can reach local retrieval',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'reply-grants-'));
  const file=join(dir,'grants.json');
  const env={CUEUP_R2_GRANTS_FILE:file,CUEUP_R2_ISOLATED:'1',ELECTRON_E2E:'1',ELECTRON_E2E_SKIP_AUDIO_START:'1'};
  for(const [k,v] of Object.entries(env)){
    const old=process.env[k];process.env[k]=v;
    t.after(()=>{if(old===undefined)delete process.env[k];else process.env[k]=old;});
  }
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const approved={modeId:'a',id:'f',fileName:'产品',content:'产品报价三万元。'};
  const grant={modeId:'a',revision:2,role:'展销顾问',terms:['样品'],thirdParties:['小周'],
    publish:[{id:'f',sha256:createHash('sha256').update(approved.content).digest('hex')}]};
  let allowed=true,active='a',reads=0;
  const modes={getActiveMode:()=>({id:active,templateType:'custom'}),getContextReferenceFiles:()=>{
    reads++;return [approved,{...approved,id:'secret',content:'内部报价底线两万。'}];
  }};
  const mode=()=>replyMode('a','custom',modes,()=>allowed);
  const query=m=>m.materials('产品报价',new AbortController().signal);
  assert.deepEqual(await query(mode()),[]);
  writeFileSync(file,JSON.stringify([grant]));
  const bound=mode();
  assert.match(bound.modeId,/展销顾问.*样品/);
  assert.deepEqual(bound.thirdParties(),['小周']);
  allowed=false;assert.deepEqual(await query(bound),[]);assert.equal(reads,0);
  allowed=true;
  const results=await query(bound);
  assert.deepEqual(results.map(s=>s.id),['f']);
  assert.equal(results[0].revision,2);
  assert.ok(bound.permitted(results[0]));
  active='b';assert.equal(bound.permitted(results[0]),false);
  active='a';approved.content+='新版本。';assert.equal(bound.permitted(results[0]),false);
  approved.content='产品报价三万元。';
  writeFileSync(file,JSON.stringify([{...grant,revision:3}]));
  assert.equal(bound.valid(),false);
  assert.equal(bound.permitted(results[0]),false);
  assert.equal(mode().permitted(results[0]),false);
  writeFileSync(file,'{');
  assert.deepEqual(await query(mode()),[]);
});
