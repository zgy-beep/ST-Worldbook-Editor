#!/usr/bin/env node
// 自动化发布：版本修订号递增 → 三套测试 → 提交 main → 同步 release → 打 tag → 推送
// 用法：npm run release [-- --version 0.13.0 | --bump minor] [--skip-browser] [--no-push] [--dry-run]
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RELEASE_ALLOWLIST,
  VERSION_FILES,
  compareSemver,
  formatSemver,
  makeFsReader,
  parseSemver,
  verifyReleaseBranch,
} from './release-lib.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const argv = process.argv.slice(2);
const flag = name => argv.includes(name);
const option = name => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : null;
};
const explicitVersion = option('--version');
const bump = option('--bump') || 'patch';
const skipBrowser = flag('--skip-browser');
const noPush = flag('--no-push');
const dryRun = flag('--dry-run');

function fail(message) {
  console.error(`[release] ${message}`);
  process.exit(1);
}
function run(cmd, cmdArgs = [], options = {}) {
  const result = spawnSync(cmd, cmdArgs, {
    cwd: repoRoot,
    stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    encoding: 'utf8',
    env: { ...process.env, ...(options.env || {}) },
    shell: options.shell === true,
  });
  if (result.error) throw new Error(`${cmd} 启动失败：${result.error.message}`);
  if (result.status !== 0) {
    const detail = options.capture ? `\n${result.stderr || result.stdout || ''}`.trimEnd() : '';
    throw new Error(`${cmd} ${cmdArgs.join(' ')} 失败（exit ${result.status}）${detail}`);
  }
  return (result.stdout || '').trim();
}
const git = (cmdArgs, options = {}) => run('git', cmdArgs, options);
const npm = (cmdArgs, options = {}) => {
  const cli = process.env.npm_execpath;
  if (cli && existsSync(cli)) return run(process.execPath, [cli, ...cmdArgs], options);
  return run(process.platform === 'win32' ? 'npm.cmd' : 'npm', cmdArgs, { ...options, shell: process.platform === 'win32' });
};
const gitOut = cmdArgs => git(cmdArgs, { capture: true });
const gitEnv = { WBE_RELEASE: '1', WBE_AUTO_PUSH: '0' };

function bumpSemver(version, kind) {
  if (kind === 'major') return { major: version.major + 1, minor: 0, patch: 0 };
  if (kind === 'minor') return { major: version.major, minor: version.minor + 1, patch: 0 };
  if (kind === 'patch') return { major: version.major, minor: version.minor, patch: version.patch + 1 };
  throw new Error(`不支持的 --bump：${kind}（可选 patch / minor / major）`);
}
function readCurrentVersion() {
  const manifest = JSON.parse(readFileSync(resolve(repoRoot, 'manifest.json'), 'utf8'));
  const pkg = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8'));
  if (manifest.version !== pkg.version) throw new Error(`manifest.json (${manifest.version}) 与 package.json (${pkg.version}) 版本不一致`);
  return manifest.version;
}
function latestTagVersion() {
  const tags = gitOut(['tag', '-l', 'v*']).split(/\r?\n/).filter(Boolean);
  let best = null;
  for (const tag of tags) {
    try {
      const parsed = parseSemver(tag);
      if (!best || compareSemver(parsed, best) > 0) best = parsed;
    } catch { /* 忽略非 semver 标签 */ }
  }
  return best;
}
function nextVersion(current) {
  const currentParsed = parseSemver(current);
  const latest = latestTagVersion();
  if (explicitVersion) {
    const parsed = parseSemver(explicitVersion);
    if (compareSemver(parsed, currentParsed) <= 0) throw new Error(`--version ${explicitVersion} 必须高于当前版本 ${current}`);
    return formatSemver(parsed);
  }
  const base = latest && compareSemver(latest, currentParsed) > 0 ? latest : currentParsed;
  return formatSemver(bumpSemver(base, bump));
}
function ensureTagFree(version) {
  if (gitOut(['tag', '-l', `v${version}`])) throw new Error(`标签 v${version} 已存在`);
}

function replaceOnce(content, pattern, replacement, file) {
  if (!pattern.test(content)) throw new Error(`${file} 未找到版本号位置，无法自动更新`);
  return content.replace(pattern, replacement);
}
function updateVersionFiles(current, next) {
  const originals = new Map();
  const edits = new Map();
  const read = file => {
    if (!originals.has(file)) originals.set(file, readFileSync(resolve(repoRoot, file), 'utf8'));
    return originals.get(file);
  };
  for (const file of ['manifest.json', 'package.json']) {
    const raw = read(file);
    edits.set(file, replaceOnce(raw, /("version"\s*:\s*")[^"]+(")/, `$1${next}$2`, file));
  }
  const readme = read('README.md');
  edits.set('README.md', replaceOnce(readme, /当前版本：`[^`]+`/, `当前版本：\`${next}\``, 'README.md'));
  const agents = read('AGENTS.md');
  edits.set('AGENTS.md', replaceOnce(agents, /当前版本 `[^`]+`/, `当前版本 \`${next}\``, 'AGENTS.md'));
  const css = read('src/styles/style.css');
  edits.set('src/styles/style.css', replaceOnce(css, /世界书编辑器 v\d+\.\d+\.\d+/, `世界书编辑器 v${next}`, 'src/styles/style.css'));
  for (const [file, content] of edits) {
    if (content === originals.get(file)) throw new Error(`${file} 版本号未发生变化`);
    writeFileSync(resolve(repoRoot, file), content, 'utf8');
  }
  return originals;
}
function restoreFiles(originals) {
  for (const [file, content] of originals) writeFileSync(resolve(repoRoot, file), content, 'utf8');
}
function verifyReleaseTree() {
  const tracked = gitOut(['ls-files']).split(/\r?\n/).filter(Boolean);
  const result = verifyReleaseBranch({ files: tracked, readSource: makeFsReader(repoRoot) });
  if (result.errors.length) throw new Error(result.errors.join('；'));
}
function assertCleanMain() {
  const branch = gitOut(['branch', '--show-current']);
  if (branch !== 'main') throw new Error(`发布必须在 main 分支执行，当前是 ${branch || 'detached HEAD'}`);
  if (!dryRun && gitOut(['status', '--porcelain'])) throw new Error('工作区不干净，请先提交或暂存改动再发布');
}
function runTests() {
  console.log('[release] 运行 npm test …');
  npm(['test']);
  console.log('[release] 运行 npm run test:kit …');
  npm(['run', 'test:kit']);
  console.log('[release] 运行 npm run test:release …');
  npm(['run', 'test:release']);
  if (skipBrowser) {
    console.log('[release] 已按 --skip-browser 跳过浏览器冒烟');
    return;
  }
  if (!process.env.PLAYWRIGHT_MODULE_PATH || !process.env.CHROME_PATH) {
    throw new Error('浏览器冒烟需要环境变量 PLAYWRIGHT_MODULE_PATH 与 CHROME_PATH；请按 AGENTS.md 设置后重试，或显式传 --skip-browser');
  }
  console.log('[release] 运行 npm run test:browser …');
  npm(['run', 'test:browser']);
}

let originals = null;
let committed = false;
try {
  assertCleanMain();
  const current = readCurrentVersion();
  const next = nextVersion(current);
  ensureTagFree(next);
  console.log(`[release] 版本：${current} -> ${next}（bump=${bump}）`);
  if (dryRun) {
    console.log('[release] --dry-run：仅预演，不修改文件、不提交、不推送');
    process.exit(0);
  }

  originals = updateVersionFiles(current, next);
  runTests();
  git(['add', '--', ...VERSION_FILES]);
  git(['commit', '-m', `chore: 发布 v${next}`], { env: gitEnv });
  committed = true;

  console.log('[release] 同步 release 分支 …');
  git(['checkout', 'release']);
  try {
    git(['restore', '--source', 'main', '--staged', '--worktree', '--', ...RELEASE_ALLOWLIST]);
    verifyReleaseTree();
    const releaseDirty = gitOut(['status', '--porcelain', '--', ...RELEASE_ALLOWLIST]);
    if (releaseDirty) git(['commit', '-m', 'chore: 同步运行时代码到 release 分支'], { env: gitEnv });
    else console.log('[release] release 无文件变化，跳过提交');
  } finally {
    git(['checkout', 'main']);
  }

  git(['tag', '-a', `v${next}`, '-m', `v${next}: 自动发布`]);
  if (noPush) {
    console.log(`[release] --no-push：已本地提交并打标签 v${next}，未推送`);
  } else {
    console.log('[release] 推送 main / release / tag …');
    git(['push', 'origin', 'main']);
    git(['push', 'origin', 'release']);
    git(['push', 'origin', `v${next}`]);
  }
  console.log(`[release] 发布完成：v${next}${noPush ? '（未推送）' : ''}`);
} catch (err) {
  if (!committed && originals) {
    try {
      restoreFiles(originals);
      console.error('[release] 已回滚本次版本文件改动');
    } catch (rollbackErr) {
      console.error(`[release] 回滚版本文件失败：${rollbackErr.message}`);
    }
  }
  fail(err.message || String(err));
}
