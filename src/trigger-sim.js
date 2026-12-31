/**
 * 世界书触发仿真 · 零依赖纯函数（可被 Node 单测）
 * ==================================================================
 * 给「工具 → 触发测试」提供与 SillyTavern / 酒馆助手语义对齐的只读模拟：
 *   - 常驻条目始终命中；
 *   - 选择性 / 向量化条目命中的前提是**主关键词**至少一个命中；
 *   - 配置了次要关键词时，再按次要逻辑（and_any / and_all / not_any / not_all）判定；
 *   - 概率为 0 的条目永远不会触发（单独列为 skipped，方便用户排错）；
 *   - 0.38.0：概率掷骰（roll，可注入 rng 保证可复现）、扫描深度（只看最后 N 行消息）、
 *     递归触发（命中条目内容并入扫描文本，最多 N 轮）。
 *
 * 仍不模拟：向量相似度（需要嵌入模型，本模块零依赖）。此边界由 UI 明确说明。
 *
 * 本模块只 import 另一个零依赖叶子模块，可被 Node 直接测试。
 */

import { classifyKeyword, REGEX_KEYWORD } from './health-rules.js';

const SEC_LABEL = Object.freeze({
  and_any: '次要词任意命中',
  and_all: '次要词全部命中',
  not_any: '次要词都不命中',
  not_all: '次要词不全命中',
});

/** 单个关键词是否在文本中命中（支持 `/pattern/flags`；高危回溯正则直接判否）。 */
export function matchKeyword(keyword, text) {
  const k = String(keyword ?? '');
  if (!k) return false;
  const t = String(text ?? '');
  const regex = k.match(REGEX_KEYWORD);
  if (!regex) return t.toLowerCase().includes(k.toLowerCase());
  if (classifyKeyword(k) !== 'regex') return false;
  try {
    return new RegExp(regex[1], regex[2]).test(t);
  } catch {
    return false;
  }
}

/** 次要逻辑判定：返回 { ok, reason }。次要词为空时视为通过。 */
export function evaluateSecondary(logic, secondaryKeys, text) {
  const keys = Array.isArray(secondaryKeys) ? secondaryKeys : [];
  if (!keys.length) return { ok: true, matched: [], reason: '' };
  const matched = keys.filter(key => matchKeyword(key, text));
  const mode = SEC_LABEL[logic] ? logic : 'and_any';
  const label = SEC_LABEL[mode];
  switch (mode) {
    case 'and_all': {
      const ok = matched.length === keys.length;
      return { ok, matched, reason: ok ? `${label}（${matched.length}/${keys.length}）` : `需全部 ${keys.length} 个次要词，只命中 ${matched.length} 个` };
    }
    case 'not_any': {
      const ok = matched.length === 0;
      return { ok, matched, reason: ok ? `${label}（0/${keys.length}）` : `不应出现次要词，但命中 ${matched.length} 个` };
    }
    case 'not_all': {
      const ok = matched.length < keys.length;
      return { ok, matched, reason: ok ? `${label}（${matched.length}/${keys.length}）` : `不应全部命中次要词，实际全部命中` };
    }
    default: {
      const ok = matched.length > 0;
      return { ok, matched, reason: ok ? `${label}（${matched.length}/${keys.length}）` : `需至少 1 个次要词，实际 0 个` };
    }
  }
}

/**
 * 条目有效扫描深度：条目级数字覆盖全局；'same_as_global' / 非法值用全局；0 表示不限制。
 * @param {{scanDepth?: number|string}} item
 * @param {number} globalDepth
 * @returns {number}
 */
export function effectiveScanDepth(item, globalDepth) {
  const per = Number(item?.scanDepth);
  if (Number.isFinite(per) && per > 0) return Math.floor(per);
  const g = Number(globalDepth);
  return Number.isFinite(g) && g > 0 ? Math.floor(g) : 0;
}

/** 扫描深度裁剪：只保留最后 N 行（模拟「最近 N 条消息」）；N<=0 返回原文。 */
function sliceDepth(text, depth) {
  const t = String(text ?? '');
  const d = Number(depth);
  if (!Number.isFinite(d) || d <= 0) return t;
  const lines = t.split('\n').filter(line => line.trim().length);
  if (!lines.length) return t;
  return lines.slice(-Math.floor(d)).join('\n');
}

/** 概率判定：prob>=100 恒通过；roll 关闭时只按「概率为 0」硬规则。返回 { ok, reason }。 */
function evaluateProb(prob, roll, rng) {
  const p = Number(prob);
  const pct = Number.isFinite(p) ? p : 100;
  if (pct >= 100) return { ok: true, reason: '' };
  if (pct <= 0) return { ok: false, reason: '触发概率为 0，永远不会触发' };
  if (!roll) return { ok: true, reason: '' };
  const r = Number(rng);
  const value = typeof rng === 'function' ? Number(rng()) : Number.NaN;
  const ok = Number.isFinite(value) ? value * 100 < pct : false;
  return ok ? { ok: true, reason: `概率掷骰通过（${pct}%）` } : { ok: false, reason: `触发概率 ${pct}%，本次掷骰未通过` };
}

/**
 * 仿真一次触发测试（0.38.0：支持概率掷骰 / 扫描深度 / 递归触发）。
 *
 * @param {{uid:number|string,name:string,type:string,enabled:boolean,keys:string[],keysSec:string[],secLogic:string,prob:number,order:number,scanDepth?:number|string,content?:string}[]} items
 * @param {string} text 粘贴的聊天文本（多行视为多条消息）
 * @param {{scanDepth?: number, recursion?: number, roll?: boolean, rng?: () => number}} [options]
 *   - scanDepth：全局扫描深度（0 = 扫描整段文本；>0 = 只看最后 N 行）
 *   - recursion：递归轮数（0 = 不递归；每轮把新命中条目的 content 并入扫描文本）
 *   - roll：是否模拟概率掷骰（默认 false，保持旧行为；rng 可注入保证可复现）
 * @returns {{hits: object[], skipped: {uid:any,name:string,reason:string}[]}}
 */
export function simulateTrigger(items, text, options = {}) {
  const hits = [];
  const skipped = [];
  const list = Array.isArray(items) ? items : [];
  const opt = options && typeof options === 'object' ? options : {};
  const globalDepth = Number(opt.scanDepth) || 0;
  const maxRounds = Math.max(0, Math.min(10, Math.floor(Number(opt.recursion) || 0)));
  const roll = opt.roll === true;
  const rng = typeof opt.rng === 'function' ? opt.rng : Math.random;
  const hitUid = new Set();

  const evaluateOne = (item, scanText, round) => {
    const name = String(item.name || '（无标题）');
    if (item.type === 'constant') {
      hits.push({ uid: item.uid, name, type: 'constant', order: Number(item.order) || 0, matchedKeys: [], matchedSec: [], reason: round ? `常驻条目，始终参与注入（第 ${round} 轮扫描）` : '常驻条目，始终参与注入', round });
      hitUid.add(String(item.uid));
      return true;
    }
    const keys = Array.isArray(item.keys) ? item.keys : [];
    const matchedKeys = keys.filter(key => matchKeyword(key, scanText));
    if (!matchedKeys.length) return false;
    const secondary = evaluateSecondary(item.secLogic, item.keysSec, scanText);
    if (!secondary.ok) {
      if (round === 0) skipped.push({ uid: item.uid, name, reason: `主词命中，但${secondary.reason}` });
      return false;
    }
    const prob = evaluateProb(item.prob, roll, rng);
    if (!prob.ok) {
      if (round === 0) skipped.push({ uid: item.uid, name, reason: prob.reason });
      return false;
    }
    const base = secondary.matched.length
      ? `主词命中 + ${secondary.reason}`
      : '主词命中（未配置次要逻辑）';
    const dice = prob.reason ? `，${prob.reason}` : '';
    const reason = round ? `${base}${dice}（第 ${round} 轮递归命中）` : `${base}${dice}`;
    hits.push({
      uid: item.uid, name, type: item.type || 'selective', order: Number(item.order) || 0,
      matchedKeys, matchedSec: secondary.matched, reason, round,
    });
    hitUid.add(String(item.uid));
    return true;
  };

  // 第一轮：按条目有效扫描深度裁剪后扫描原文
  for (const item of list) {
    if (!item || item.enabled === false) continue;
    if (Number(item.prob) === 0 && item.type !== 'constant') {
      skipped.push({ uid: item.uid, name: String(item.name || '（无标题）'), reason: '触发概率为 0，永远不会触发' });
      hitUid.add(String(item.uid));
      continue;
    }
    const scanText = sliceDepth(text, effectiveScanDepth(item, globalDepth));
    evaluateOne(item, scanText, 0);
  }
  // 递归轮：把已命中条目的 content 并入扫描文本，重新扫描未命中条目
  const contents = list.filter(item => item && item.enabled !== false && hitUid.has(String(item.uid)) && typeof item.content === 'string' && item.content.trim())
    .map(item => item.content);
  for (let round = 1; round <= maxRounds; round++) {
    if (!contents.length) break;
    const pool = `${String(text ?? '')}\n${contents.join('\n')}`;
    let added = false;
    for (const item of list) {
      if (!item || item.enabled === false) continue;
      if (hitUid.has(String(item.uid))) continue;
      const scanText = sliceDepth(pool, effectiveScanDepth(item, globalDepth));
      if (evaluateOne(item, scanText, round)) {
        added = true;
        if (typeof item.content === 'string' && item.content.trim()) contents.push(item.content);
      }
    }
    if (!added) break;
  }
  hits.sort((a, b) => (b.order - a.order) || (a.round - b.round));
  return { hits, skipped };
}
