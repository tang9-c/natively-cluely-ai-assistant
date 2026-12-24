import test from 'node:test';
import assert from 'node:assert/strict';
import { ipcHandler } from './helpers/onboardingRuntime.mjs';
import ts from 'typescript';
import fs from 'node:fs';

test('ack rejects foreign windows, stale meetings, hidden windows and replay', async()=>{
  let count=0,visible=true;
  const overlay={webContents:{},isDestroyed:()=>false,isVisible:()=>visible,isMinimized:()=>false};
  const appState={getWindowHelper:()=>({getOverlayWindow:()=>overlay}),
    getIntelligenceManager:()=>({ackRealtimeReply:key=>key.sessionGeneration==='current' && count++===0})};
  const ack=ipcHandler('ack-realtime-reply',{appState});
  const event={sender:overlay.webContents};
  const key={sessionGeneration:'current',version:1,triggerId:'t'};
  assert.equal(await ack({sender:{}},key),false);
  visible=false;assert.equal(await ack(event,key),false);visible=true;
  assert.equal(await ack(event,{...key,sessionGeneration:'old'}),false);
  assert.equal(await ack(event,key),true);assert.equal(await ack(event,key),false);
});

test('actual transcript route selects exactly one automatic path, including rollback',async()=>{
  const src=fs.readFileSync('electron/IntelligenceEngine.ts','utf8');
  const ast=ts.createSourceFile('engine.ts',src,ts.ScriptTarget.Latest,true);
  const cls=ast.statements.find(n=>ts.isClassDeclaration(n)&&n.name?.text==='IntelligenceEngine');
  const method=cls.members.find(n=>n.name?.getText(ast)==='handleTranscript').getText(ast);
  const {outputText}=ts.transpileModule('class Engine { '+method+' }',{compilerOptions:{target:ts.ScriptTarget.ES2022}});
  const Engine=new Function(outputText+';return Engine')();
  const e=new Engine();
  let r2=0,legacy=0,manual=0;
  e.session={handleTranscript:segment=>({segment}),applySpeakerVerificationOverride:s=>s};
  e.buildIntentClassificationOptions=()=>({});
  e.detectConfirmAndEmitDynamicActions=async()=>{legacy++};
  e.observeDynamicActionContinuation=()=>{};
  e.runSkillWatcher=async()=>{manual++};
  e.routeRealtimeTurn=()=>r2++;
  const seg={text:'费用谁承担？',speaker:'interviewer',final:true};
  e.speculativeTimer=null;
  e.realtimeReply={};
  e.handleTranscript(seg);
  assert.deepEqual([r2,legacy,manual],[1,0,0]);
  e.realtimeReply=null;
  e.handleTranscript(seg);
  assert.deepEqual([r2,legacy,manual],[1,1,1]);
});

test('preflight refuses an unrelated sender before releasing any card text',async()=>{
  const overlay={webContents:{},isDestroyed:()=>false,isVisible:()=>true,isMinimized:()=>false};
  const appState={getWindowHelper:()=>({getOverlayWindow:()=>overlay}),
    getIntelligenceManager:()=>({readRealtimeReply:()=>({reply:'ok'})})};
  const read=ipcHandler('read-realtime-reply',{appState});
  const key={sessionGeneration:'a',triggerId:'x',version:1};
  assert.equal(await read({sender:{}},key),null);
  assert.equal((await read({sender:overlay.webContents},key)).reply,'ok');
});
