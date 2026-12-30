#!/usr/bin/env node
// 发布守护校验（只读，不改任何文件）：
//   1. 当前工作区版本号一致性（manifest / package / README / AGENTS / style.css）
//   2. 当前工作区 src/ 相对依赖零断链
//   3. release 分支文件树与 allowlist 一致、版本自洽、依赖零断链、版本不高于 main
// 用法：npm run test:release [-- --require-release]
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RELEASE_ALLOWLIST,
  compareSemver,
  makeFsReader,
  parseSemver,
  verifyRelativeEdges,
  verifyReleaseBranch,
  verifyVersionConsistency,
} from './release-lib.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const requireRelease = process.argv.includes('--require-release');

function git(args) {
  const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
  if (result.error) throw new Error(`git 启动失败：${result.error.message}`);
  if (result.status !== 0) return null;
  return result.stdout || '';
}

function walk(dir, out = []) {
  for (const entry of readdirSync(resolve(repoRoot, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) walk(rel, out);
    else out.push(rel.split(sep).join('/'));
  }
  return out;
}

function verifyWorkingTree() {
  const files = walk('src');
  const rootFiles = ['manifest.json', 'package.json', 'README.md', 'AGENTS.md', 'src/styles/style.css', ...RELEASE_ALLOWLIST];
  const allFiles = [...new Set([...files, ...rootFiles])];
  const readSource = makeFsReader(repoRoot);
  const errors = [];
  const versionCheck = verifyVersionConsistency({ label: '工作区', files: allFiles, readSource });
  errors.push(...versionCheck.errors);
  errors.push(...verifyRelativeEdges({ label: '工作区', files: allFiles, readSource }));
  return { errors, version: versionCheck.version };
}

function resolveReleaseRef() {
  const hasBranch = ref => {
    const out = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    return out !== null && out.trim().length > 0;
  };
  if (hasBranch('release')) return 'release';
  if (hasBranch('origin/release')) return 'origin/release';
  return null;
}

function verifyReleaseRef(ref) {
  const tree = git(['ls-tree', '-r', '--name-only', ref]);
  if (tree === null) return { errors: [`无法读取 ${ref} 文件树`], version: null };
  const files = tree.split(/\r?\n/).filter(Boolean);
  const readSource = file => git(['show', `${ref}:${file}`]) ?? '';
  return verifyReleaseBranch({ files, readSource });
}

const errors = [];
const work = verifyWorkingTree();
errors.push(...work.errors);

const releaseRef = resolveReleaseRef();
if (!releaseRef) {
  if (requireRelease) errors.push('未找到 release 分支（本地或 origin/release），--require-release 要求必须存在');
  else console.log('[check-release] 未找到 release 分支，跳过 release 分支校验');
} else {
  const rel = verifyReleaseRef(releaseRef);
  errors.push(...rel.errors);
  if (rel.version && work.version) {
    try {
      if (compareSemver(parseSemver(rel.version), parseSemver(work.version)) > 0) {
        errors.push(`release 分支版本 ${rel.version} 高于 main 当前版本 ${work.version}`);
      }
    } catch (err) {
      errors.push(err.message);
    }
  }
  console.log(`[check-release] 已校验 ${releaseRef} 分支（版本 ${rel.version ?? '未知'}）`);
}

if (errors.length) {
  for (const message of errors) console.error(`[check-release] ${message}`);
  process.exit(1);
}
console.log(`[check-release] 通过：工作区版本 ${work.version}，依赖边零断链${releaseRef ? `，${releaseRef} 分支与 allowlist 一致` : ''}`);
