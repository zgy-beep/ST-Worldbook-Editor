import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RELEASE_ALLOWLIST,
  compareSemver,
  formatSemver,
  parseSemver,
  verifyRelativeEdges,
  verifyReleaseBranch,
  verifyVersionConsistency,
} from '../scripts/release-lib.mjs';

const version = '1.2.3';
const baseFiles = {
  'manifest.json': JSON.stringify({ version, js: 'src/index.js', css: 'src/styles/style.css' }),
  'package.json': JSON.stringify({ version }),
  'README.md': `当前版本：\`${version}\``,
  'AGENTS.md': `当前版本 \`${version}\``,
  'src/styles/style.css': `/* 世界书编辑器 v${version} */\n@import url('../../ui-kit/tokens.css');`,
  'src/index.js': "import { init } from './runtime.js';\nimport { NVUI } from '../ui-kit/nvui-api.js';",
  'src/runtime.js': 'export function init() {}',
  'ui-kit/nvui-api.js': 'export const NVUI = {};',
  'ui-kit/tokens.css': ':root {}',
};
const readerFor = map => file => map[file] ?? '';

test('parseSemver / compareSemver / formatSemver 基础行为', () => {
  assert.deepEqual(parseSemver('v0.13.1'), { major: 0, minor: 13, patch: 1 });
  assert.equal(formatSemver(parseSemver('1.2.3')), '1.2.3');
  assert.equal(compareSemver(parseSemver('0.13.1'), parseSemver('0.13.0')), 1);
  assert.equal(compareSemver(parseSemver('0.13.0'), parseSemver('0.13.0')), 0);
  assert.throws(() => parseSemver('abc'), /无法解析版本号/);
});

test('verifyVersionConsistency：版本一致时通过，README/AGENTS/style 不同步时报错', () => {
  const ok = verifyVersionConsistency({ files: Object.keys(baseFiles), readSource: readerFor(baseFiles) });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.version, version);

  const stale = {
    ...baseFiles,
    'README.md': '当前版本：`0.0.1`',
    'AGENTS.md': '当前版本 `0.0.1`',
    'src/styles/style.css': '/* 世界书编辑器 v0.0.1 */',
  };
  const bad = verifyVersionConsistency({ files: Object.keys(stale), readSource: readerFor(stale) });
  assert.equal(bad.errors.length, 3);
  assert.ok(bad.errors.some(message => message.includes('README')));
  assert.ok(bad.errors.some(message => message.includes('AGENTS')));
  assert.ok(bad.errors.some(message => message.includes('style.css')));

  const mismatch = { ...baseFiles, 'package.json': JSON.stringify({ version: '9.9.9' }) };
  const bad2 = verifyVersionConsistency({ files: Object.keys(mismatch), readSource: readerFor(mismatch) });
  assert.ok(bad2.errors.some(message => message.includes('版本不一致')));
});

test('verifyVersionConsistency：release 分支没有 package.json 时不误报', () => {
  const files = Object.keys(baseFiles).filter(file => file !== 'package.json' && file !== 'AGENTS.md');
  const result = verifyVersionConsistency({ label: 'release 分支', files, readSource: readerFor(baseFiles) });
  assert.deepEqual(result.errors, []);
  assert.equal(result.version, version);
});

test('verifyRelativeEdges：相对 import 与 CSS @import 零断链，缺失立即报错', () => {
  const ok = verifyRelativeEdges({ files: Object.keys(baseFiles), readSource: readerFor(baseFiles) });
  assert.deepEqual(ok, []);

  const broken = {
    ...baseFiles,
    'src/index.js': "import './missing.js';\nimport '../ui-kit/missing.js';",
    'src/styles/style.css': "@import url('../../ui-kit/missing.css');",
  };
  const errors = verifyRelativeEdges({ files: Object.keys(broken), readSource: readerFor(broken) });
  assert.equal(errors.length, 3);
  assert.ok(errors.some(message => message.includes('./missing.js')));
  assert.ok(errors.some(message => message.includes('../ui-kit/missing.js')));
  assert.ok(errors.some(message => message.includes('missing.css')));
});

test('verifyReleaseBranch：allowlist 之外多文件 / 缺文件都会报错', () => {
  const allowed = {};
  for (const file of RELEASE_ALLOWLIST) allowed[file] = `/* fixture: ${file} */`;
  allowed['manifest.json'] = baseFiles['manifest.json'];
  allowed['README.md'] = baseFiles['README.md'];
  allowed['LICENSE'] = 'MIT';
  allowed['src/index.js'] = "import './runtime.js';\nimport '../ui-kit/nvui-api.js';";
  allowed['src/runtime.js'] = 'export function init() {}';
  allowed['src/styles/style.css'] = baseFiles['src/styles/style.css'];
  allowed['ui-kit/nvui-api.js'] = 'export const NVUI = {};';
  allowed['ui-kit/tokens.css'] = ':root {}';
  const files = Object.keys(allowed);
  const withLicense = allowed;
  const ok = verifyReleaseBranch({ files, readSource: readerFor(withLicense) });
  assert.deepEqual(ok.errors, []);

  const extra = verifyReleaseBranch({ files: [...files, 'test/foo.test.mjs'], readSource: readerFor(withLicense) });
  assert.ok(extra.errors.some(message => message.includes('多出：test/foo.test.mjs')));

  const missing = verifyReleaseBranch({ files: files.filter(file => file !== 'src/logger.js'), readSource: readerFor(withLicense) });
  assert.ok(missing.errors.some(message => message.includes('缺少：src/logger.js')));
});
