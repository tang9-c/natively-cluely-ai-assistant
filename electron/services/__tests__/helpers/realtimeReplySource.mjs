import {registerHooks} from 'node:module';
import {readFileSync,existsSync} from 'node:fs';
import ts from 'typescript';
registerHooks({
 resolve(spec,ctx,next){
  if (spec.includes('dist-electron/') || (ctx.parentURL?.endsWith('.ts') && spec.startsWith('.'))) {
   const file=new URL(spec.split('?')[0].replace('dist-electron/','').replace(/\.js$/,''),ctx.parentURL);
   for(const suffix of ['.ts','/index.ts']) if(existsSync(new URL(file.href+suffix)))return {url:file.href+suffix,format:'commonjs',shortCircuit:true};
  }
  return next(spec,ctx);
 },
 load(url,ctx,next){
  if(url.endsWith('.ts'))return {shortCircuit:true,format:'commonjs',source:ts.transpileModule(readFileSync(new URL(url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText};
  return next(url,ctx);
 }
});
