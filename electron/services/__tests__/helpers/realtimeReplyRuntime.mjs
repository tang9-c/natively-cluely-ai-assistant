import ts from 'typescript';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

// Execute the current source, never a stale dist-electron snapshot.
export function loadReplyModule(relativeToRepo, mocks = {}) {
  const modules = new Map();
  function load(file) {
    if (modules.has(file)) return modules.get(file).exports;
    const mod = { exports: {} };
    modules.set(file, mod);
    const require = createRequire(file);
    const local = name => {
      if (Object.hasOwn(mocks, name)) return mocks[name];
      const source = resolve(dirname(file), name + '.ts');
      return name.startsWith('.') && existsSync(source) ? load(source) : require(name);
    };
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
      fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    });
    new Function('module','exports','require','__dirname','__filename',outputText)(mod,mod.exports,local,dirname(file),file);
    return mod.exports;
  }
  return load(resolve(relativeToRepo));
}
