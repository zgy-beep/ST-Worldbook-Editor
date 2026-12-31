// 发布校验公共逻辑：版本文件清单、release 白名单、文件树与依赖边校验
// 被 scripts/release.mjs 与 scripts/check-release.mjs 共用，避免两处规则漂移。
import { existsSync, readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';

export const VERSION_FILES = ['manifest.json', 'package.json', 'README.md', 'AGENTS.md', 'src/styles/style.css'];

export const RELEASE_ALLOWLIST = [
  'manifest.json', 'LICENSE', 'README.md',
  'src/index.js', 'src/runtime.js', 'src/Worldbook-Editor.js',
  'src/worldbook-api.js', 'src/ai-prompts.js', 'src/jb-presets.js',
  'src/audit-prompts.js', 'src/audit-report.js', 'src/trigger-sim.js',
  'src/concurrency.js', 'src/snapshots.js', 'src/logger.js', 'src/health-rules.js',
  'src/styles/style.css', 'src/styles/host-isolation.css',
  'ui-kit/nvui-api.js', 'ui-kit/tokens.css', 'ui-kit/components.css', 'ui-kit/LICENSE',
];

export function parseSemver(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(value || '').trim());
  if (!match) throw new Error(`无法解析版本号：${value}`);
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

export const formatSemver = version => `${version.major}.${version.minor}.${version.patch}`;

export function compareSemver(a, b) {
  for (const key of ['major', 'minor', 'patch']) {
    if (a[key] !== b[key]) return a[key] - b[key];
  }
  return 0;
}

/** 校验一组文件内容里的版本号一致性（manifest / package / README / AGENTS / style.css）。 */
export function verifyVersionConsistency({ label = '当前分支', files, readSource }) {
  const errors = [];
  const parseJson = file => {
    try {
      return JSON.parse(readSource(file));
    } catch (err) {
      errors.push(`${label} ${file} 不是合法 JSON：${err.message}`);
      return null;
    }
  };
  const manifest = parseJson('manifest.json');
  if (!manifest) return { errors, version: null };
  // release 分支只分发运行时，不含 package.json；存在时才校验两者一致
  if (files.includes('package.json')) {
    const pkg = parseJson('package.json');
    if (!pkg) return { errors, version: null };
    if (manifest.version !== pkg.version) {
      errors.push(`${label} manifest.json (${manifest.version}) 与 package.json (${pkg.version}) 版本不一致`);
    }
  }
  let version = null;
  try {
    parseSemver(manifest.version);
    version = manifest.version;
  } catch (err) {
    errors.push(`${label} ${err.message}`);
  }
  const checks = [
    ['README.md', `当前版本：\`${manifest.version}\``, 'README 当前版本未同步'],
    ['AGENTS.md', `当前版本 \`${manifest.version}\``, 'AGENTS 当前版本未同步'],
    ['src/styles/style.css', `v${manifest.version}`, 'style.css 头注释版本未同步'],
  ];
  for (const [file, needle, message] of checks) {
    if (!files.includes(file)) continue;
    if (!readSource(file).includes(needle)) errors.push(`${label} ${file} ${message}`);
  }
  for (const key of ['js', 'css']) {
    if (!files.includes(manifest[key])) errors.push(`${label} manifest.${key} 指向不存在的文件：${manifest[key]}`);
  }
  return { errors, version };
}

/** 校验 src/ 下相对 import 与 CSS @import 全部指向集合内真实存在的文件。 */
export function verifyRelativeEdges({ label = '当前分支', files, readSource }) {
  const errors = [];
  const fileSet = new Set(files);
  for (const file of files) {
    if (!file.startsWith('src/') || !/\.(js|css)$/.test(file)) continue;
    const source = readSource(file);
    const pattern = file.endsWith('.js')
      ? /(?:from\s+|import\s*\(\s*|import\s+)['"](\.[^'"]+)['"]/g
      : /@import\s+url\(['"]?([^'")]+)['"]?\)/g;
    for (const match of source.matchAll(pattern)) {
      const target = posix.normalize(posix.join(posix.dirname(file), match[1]));
      if (target.startsWith('..') || !fileSet.has(target)) errors.push(`${label} 依赖断链：${file} -> ${match[1]}`);
    }
  }
  return errors;
}

/** 校验 release 分支文件树与 allowlist 完全一致，且版本、依赖边自洽。 */
export function verifyReleaseBranch({ files, readSource }) {
  const errors = [];
  const expected = [...RELEASE_ALLOWLIST].sort();
  const actual = [...files].sort();
  const extra = actual.filter(file => !expected.includes(file));
  const missing = expected.filter(file => !actual.includes(file));
  if (extra.length || missing.length) {
    errors.push(`release 文件树与 allowlist 不一致${extra.length ? `；多出：${extra.join(', ')}` : ''}${missing.length ? `；缺少：${missing.join(', ')}` : ''}`);
  }
  const versionCheck = verifyVersionConsistency({ label: 'release 分支', files: actual, readSource });
  errors.push(...versionCheck.errors);
  errors.push(...verifyRelativeEdges({ label: 'release 分支', files: actual, readSource }));
  return { errors, version: versionCheck.version };
}

export function makeFsReader(root) {
  return file => readFileSync(resolve(root, file), 'utf8');
}

export function assertExists(root, file) {
  if (!existsSync(resolve(root, file))) throw new Error(`缺少文件：${file}`);
}
