import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const require = createRequire(import.meta.url);

function read(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
}

function loadSanitizerWithMockDomPurify() {
  const source = read('src/lib/streamingMarkdownSanitizer.ts');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
    fileName: 'streamingMarkdownSanitizer.ts',
  }).outputText;

  const sanitizeCalls = [];
  const domPurifyMock = {
    sanitize(html, config) {
      sanitizeCalls.push({ html, config });
      return html;
    },
  };
  const module = { exports: {} };

  vm.runInNewContext(compiled, {
    exports: module.exports,
    module,
    require(specifier) {
      if (specifier === 'dompurify') {
        return { __esModule: true, default: domPurifyMock };
      }
      return require(specifier);
    },
  });

  return { exports: module.exports, sanitizeCalls };
}

test('streaming markdown sanitizer strips raw HTML before DOMPurify', () => {
  const { exports, sanitizeCalls } = loadSanitizerWithMockDomPurify();

  const html = exports.renderSafeStreamingMarkdown(`
# Safe title

**safe bold** and \`safe code\`

<img src=x onerror="alert(1)">

<svg><script>alert(1)</script></svg>

<template><selectedcontent></selectedcontent></template>

[bad](javascript:alert(1))
`);

  assert.equal(sanitizeCalls.length, 1);
  assert.equal(html, sanitizeCalls[0].html);
  assert.match(html, /<h1>Safe title<\/h1>/);
  assert.match(html, /<strong>safe bold<\/strong>/);
  assert.match(html, /<code>safe code<\/code>/);
  assert.doesNotMatch(html, /<img|onerror|<svg|<script|<template|selectedcontent|javascript:/i);
});

test('streaming markdown sanitizer uses a narrow DOMPurify allowlist', () => {
  const { exports, sanitizeCalls } = loadSanitizerWithMockDomPurify();

  exports.renderSafeStreamingMarkdown('[ok](https://example.com)');

  const config = sanitizeCalls[0].config;
  assert.deepEqual(config.ALLOW_DATA_ATTR, false);
  assert.ok(config.ALLOWED_TAGS.includes('a'));
  assert.ok(config.ALLOWED_TAGS.includes('code'));
  assert.ok(config.ALLOWED_ATTR.includes('href'));
  assert.ok(config.FORBID_TAGS.includes('img'));
  assert.ok(config.FORBID_TAGS.includes('svg'));
  assert.ok(config.FORBID_TAGS.includes('template'));
  assert.ok(config.FORBID_ATTR.includes('style'));
  assert.match('https://example.com', config.ALLOWED_URI_REGEXP);
  assert.doesNotMatch('javascript:alert(1)', config.ALLOWED_URI_REGEXP);
});

test('NativelyInterface streams through the shared markdown sanitizer', () => {
  const source = read('src/components/NativelyInterface.tsx');

  assert.match(source, /renderSafeStreamingMarkdown/);
  assert.match(source, /node\.innerHTML = renderSafeStreamingMarkdown\(streamingTextRef\.current\)/);
  assert.doesNotMatch(source, /import DOMPurify from 'dompurify'/);
  assert.doesNotMatch(source, /import \{ marked \} from 'marked'/);
});

test('DOMPurify override enforces the minimum supported version throughout the lockfile', () => {
  const semver = require('semver');
  const pkg = JSON.parse(read('package.json'));
  const lock = JSON.parse(read('package-lock.json'));
  const direct = pkg.dependencies.dompurify;
  const override = pkg.overrides.dompurify === '$dompurify' ? direct : pkg.overrides.dompurify;
  assert.ok(semver.subset(override, '>=3.4.11'));
  assert.ok(semver.satisfies(lock.packages['node_modules/dompurify'].version, direct));
  for (const [name, entry] of Object.entries(lock.packages)) {
    if (name.endsWith('node_modules/dompurify')) assert.ok(semver.satisfies(entry.version, override), name);
  }
});
