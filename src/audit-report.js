/**
 * `worldbook-audit/v1` 审查报告的归一化、校验与失效判定。
 *
 * 纯函数、零运行时依赖（只 import 同层的契约常量），供 Node 单测直接覆盖。
 * 这一层不做任何 DOM / 请求 / 存储动作，UI 只消费它返回的普通对象。
 *
 * 设计要点：
 *   - 模型输出**不可信**：uid 必须属于当前世界书，quote 必须能在原文里找到；
 *   - 校验失败不丢整份报告：逐项降级并记 warnings，让用户仍能看到内容；
 *   - 报告与来源世界书 + 涉及条目指纹绑定，切书或条目变更后判定为失效。
 */

import {
  AUDIT_NATURES,
  AUDIT_SCHEMA,
  AUDIT_SEVERITIES,
  AUDIT_TYPE_FALLBACK,
  AUDIT_TYPES,
  FIX_MODES,
} from './audit-prompts.js';

const SEVERITY_ALIASES = new Map([
  ['致命', '致命'], ['严重', '致命'], ['高', '致命'], ['danger', '致命'], ['high', '致命'], ['fatal', '致命'],
  ['中等', '中等'], ['中', '中等'], ['moderate', '中等'], ['medium', '中等'], ['warn', '中等'], ['warning', '中等'],
  ['轻微', '轻微'], ['低', '轻微'], ['info', '轻微'], ['low', '轻微'], ['minor', '轻微'],
]);

const NATURE_ALIASES = new Map([
  ['显性', '显性'], ['明显', '显性'], ['explicit', '显性'],
  ['潜在', '潜在'], ['隐性', '潜在'], ['潜在冲突', '潜在'], ['potential', '潜在'], ['implicit', '潜在'],
]);

const TYPE_ALIASES = new Map(AUDIT_TYPES.map(type => [type.toLowerCase(), type]));

const QUOTE_WRAPPERS = [
  ['“', '”'], ['"', '"'], ['「', '」'], ['『', '』'], ["'", "'"], ['`', '`'],
];

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function asList(value) {
  return Array.isArray(value) ? value : [];
}

/** 白名单别名匹配：先精确，再包含（容忍「致命（硬冲突）」这类模型加注）。 */
function aliasOf(map, raw) {
  const key = text(raw).toLowerCase();
  if (!key) return '';
  if (map.has(key)) return map.get(key);
  // 单字别名（高/中/低）只做精确匹配，避免「极高」被包含命中成「致命」
  for (const [alias, canonical] of map) {
    if (alias.length >= 2 && key.includes(alias)) return canonical;
  }
  return '';
}

function entryName(entry) {
  return String(entry?.name ?? entry?.comment ?? '').trim();
}

function entryContent(entry) {
  return typeof entry?.content === 'string' ? entry.content : '';
}

function entryKeys(entry) {
  const raw = entry?.keys ?? entry?.key ?? entry?.strategy?.keys;
  return Array.isArray(raw) ? raw.map(String).filter(Boolean) : [];
}

/** 逐字引用比对时容忍空白差异与外层引号，但不容忍改写。 */
function normalizeQuote(value) {
  let body = String(value ?? '').replace(/\s+/g, ' ').trim();
  for (const [open, close] of QUOTE_WRAPPERS) {
    if (body.length > 1 && body.startsWith(open) && body.endsWith(close)) {
      body = body.slice(open.length, body.length - close.length).trim();
      break;
    }
  }
  return body;
}

/** FNV-1a 32 位：只用于「条目有没有变」的本地指纹，不做安全用途。 */
export function hashText(value) {
  const source = String(value ?? '');
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** 记录条目指纹：标题 + 关键词 + 启停 + 正文，覆盖送审时的全部条目视图字段。 */
export function fingerprintEntries(entries) {
  const out = {};
  for (const entry of asList(entries)) {
    if (!entry || entry.uid === undefined || entry.uid === null) continue;
    const enabled = typeof entry.enabled === 'boolean' ? entry.enabled : !entry.disable;
    out[String(entry.uid)] = hashText(`${entryName(entry)}\n${entryKeys(entry).join(',')}\n${enabled ? 'on' : 'off'}\n${entryContent(entry)}`);
  }
  return out;
}

/** 只接受数字或纯数字字符串；false / [] / true 等宽松转换不得伪造合法 uid。 */
function strictUid(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) return Number(raw.trim());
  return null;
}

function normalizeSource(source, { uidSet, byUid, warnings }) {
  if (!source || typeof source !== 'object') return null;
  const quote = text(source.quote);
  const uid = strictUid(source.uid);
  const uidValid = uid !== null && uidSet.has(String(uid));
  const entry = uidValid ? byUid.get(String(uid)) : null;
  const name = text(source.name) || (entry ? entryName(entry) : '');
  if (!uidValid) warnings.unlocated += 1;
  let quoteVerified = false;
  if (quote && entry) {
    quoteVerified = normalizeQuote(entryContent(entry)).includes(normalizeQuote(quote));
    if (!quoteVerified) warnings.unverified += 1;
  }
  return {
    uid: uidValid ? uid : (uid === null ? null : uid),
    name: name || '（未命名条目）',
    quote,
    uidValid,
    quoteVerified,
  };
}

function normalizeConflict(item, index, { uidSet, byUid, warnings }) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    warnings.malformed += 1;
    return null;
  }
  // 模型常在「能力 / 规则冲突」里加空格；归一化空白后再匹配白名单
  const rawType = text(item.type).replace(/\s+/g, '');
  let type = TYPE_ALIASES.get(rawType.toLowerCase()) || AUDIT_TYPES.find(candidate => rawType.includes(candidate));
  if (!type) {
    type = AUDIT_TYPE_FALLBACK;
    if (rawType && rawType !== AUDIT_TYPE_FALLBACK) warnings.typeFallback += 1;
  }
  const rawSeverity = text(item.severity);
  const severity = aliasOf(SEVERITY_ALIASES, rawSeverity) || '轻微';
  if (rawSeverity && !aliasOf(SEVERITY_ALIASES, rawSeverity)) warnings.severityFallback += 1;

  const rawNature = text(item.nature);
  const nature = aliasOf(NATURE_ALIASES, rawNature) || '潜在';
  if (rawNature && !aliasOf(NATURE_ALIASES, rawNature)) warnings.natureFallback += 1;

  const rawMode = text(item.fix_mode ?? item.fixMode).toLowerCase();
  const fixMode = FIX_MODES.includes(rawMode) ? rawMode : 'manual';
  if (rawMode && !FIX_MODES.includes(rawMode)) warnings.modeFallback += 1;

  const sources = asList(item.sources)
    .map(source => normalizeSource(source, { uidSet, byUid, warnings }))
    .filter(Boolean);

  const summary = text(item.summary) || text(item.conflict).slice(0, 60) || '未命名冲突';
  const conflictText = text(item.conflict ?? item.details);
  return {
    id: text(item.id) || String(index + 1),
    sourceId: text(item.sourceId) || text(item.id) || String(index + 1),
    type,
    severity,
    nature,
    summary,
    sources,
    conflict: conflictText,
    resolution: text(item.resolution ?? item.fix_suggestion),
    fix_mode: fixMode,
    custom_fix_instruction: text(item.custom_fix_instruction ?? item.customFixInstruction),
    locatable: sources.some(source => source.uidValid),
    quoteOk: sources.every(source => !source.quote || source.quoteVerified),
  };
}

function normalizeWording(item, index) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const summary = text(item.summary) || text(item.detail) || `措辞差异 ${index + 1}`;
  const sources = asList(item.sources).map(source => ({
    uid: strictUid(source?.uid),
    name: text(source?.name) || '（未命名条目）',
    quote: text(source?.quote),
  }));
  return { summary, sources };
}

function normalizePending(item, index) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  return {
    summary: text(item.summary) || text(item.issue) || `待确认 ${index + 1}`,
    reason: text(item.reason) || text(item.details) || '',
  };
}

/**
 * 把模型输出归一成可渲染的审查报告。
 *
 * 接受两种输入：完整报告对象（含 conflicts / wording / pending），
 * 或直接是冲突数组（旧式输出，按降级处理并记 warning）。
 *
 * @param {unknown} raw
 * @param {{ book?: string, entries?: Array<object>, scope?: string, batches?: number,
 *           degraded?: boolean, charIncluded?: boolean, at?: number }} [options]
 * @returns {object} 报告对象；结构完全不可用时抛错
 */
export function normalizeAuditReport(raw, {
  book = '',
  entries = [],
  scope = 'all',
  batches = 1,
  degraded = false,
  charIncluded = false,
  at = 0,
} = {}) {
  let source = raw;
  let arrayOnly = false;
  if (Array.isArray(raw)) {
    // parseAIJSON 的契约是「对象或对象数组」，单对象会被包成 [report]。
    // 只有一项且看起来是报告外壳（带 schema / conflicts）时展开；真正的冲突数组仍按降级处理。
    const single = raw.length === 1 && raw[0] && typeof raw[0] === 'object' && !Array.isArray(raw[0])
      && (Array.isArray(raw[0].conflicts) || typeof raw[0].schema === 'string');
    if (single) {
      source = raw[0];
    } else {
      source = { conflicts: raw };
      arrayOnly = true;
    }
  }
  if (!source || typeof source !== 'object') throw new Error('审查报告不是 JSON 对象或数组');

  const schema = text(source.schema);
  if (schema && schema !== AUDIT_SCHEMA) {
    throw new Error(`审查报告版本不受支持：${schema}（期望 ${AUDIT_SCHEMA}）`);
  }

  const warnings = {
    unlocated: 0,
    unverified: 0,
    typeFallback: 0,
    severityFallback: 0,
    natureFallback: 0,
    modeFallback: 0,
    malformed: 0,
  };

  const list = asList(entries).map(entry => ({ ...entry, name: entryName(entry), keys: entryKeys(entry) }));
  const uidSet = new Set(list.map(entry => String(entry.uid)));
  const byUid = new Map(list.map(entry => [String(entry.uid), entry]));
  const conflicts = asList(source.conflicts)
    .map((item, index) => normalizeConflict(item, index, { uidSet, byUid, warnings }))
    .filter(Boolean);

  // 分批合并后 id 可能重复，统一重编号；原 id / 批次来源 id 保留在 sourceId 便于追溯
  conflicts.forEach((conflict, index) => {
    conflict.sourceId = conflict.sourceId || conflict.id;
    conflict.id = String(index + 1);
  });

  const report = {
    schema: AUDIT_SCHEMA,
    conflicts,
    wording: asList(source.wording).map(normalizeWording).filter(Boolean),
    pending: asList(source.pending).map(normalizePending).filter(Boolean),
    warnings,
    meta: {
      book: String(book || ''),
      scope: String(scope || 'all'),
      batches: Math.max(1, Number(batches) || 1),
      degraded: !!degraded || arrayOnly,
      charIncluded: !!charIncluded,
      at: Number(at) || 0,
      entries: list.length,
      fingerprint: fingerprintEntries(
        conflicts.flatMap(conflict => conflict.sources.filter(source => source.uidValid).map(source => String(source.uid)))
          .filter((uid, index, all) => all.indexOf(uid) === index)
          .map(uid => byUid.get(uid))
          .filter(Boolean),
      ),
    },
  };
  return report;
}

/**
 * 合并多批审查结果。
 *
 * 分批是为了不静默丢弃超长世界书的条目；合并时保留各批的 conflicts / wording / pending，
 * 由 normalizeAuditReport 统一重编号与校验，避免两批各自编号造成 id 冲突。
 *
 * @param {Array<object>} parts 各批 normalizeAuditReport 的结果
 * @param {{ book?: string, entries?: Array<object>, scope?: string, batches?: number,
 *           degraded?: boolean, charIncluded?: boolean, at?: number }} [options]
 * @returns {object}
 */
export function mergeAuditReports(parts, options = {}) {
  const list = asList(parts);
  const conflicts = [];
  const wording = [];
  const pending = [];
  let degraded = !!options.degraded;
  for (const part of list) {
    conflicts.push(...asList(part?.conflicts));
    wording.push(...asList(part?.wording));
    pending.push(...asList(part?.pending));
    if (part?.meta?.degraded) degraded = true;
  }
  const merged = normalizeAuditReport({ schema: AUDIT_SCHEMA, conflicts, wording, pending }, {
    ...options,
    degraded,
    batches: options.batches ?? Math.max(1, list.length),
  });
  // 已归一化的批次不能再按原始输出重算告警，需累加各批自己的诊断计数
  for (const key of Object.keys(merged.warnings)) {
    for (const part of list) {
      merged.warnings[key] = (merged.warnings[key] || 0) + (Number(part?.warnings?.[key]) || 0);
    }
  }
  return merged;
}

/**
 * Markdown 表格降级解析（模型无视 JSON 契约时）。
 * 降级项不提供 uid 跳转与快速修复：无法确认条目身份，不伪造。
 * @param {unknown} raw
 * @returns {Array<object>|null}
 */
export function parseAuditMarkdown(raw) {
  const source = String(raw ?? '');
  if (!source.trim()) return null;
  const splitCells = line => line.replace(/\\\|/g, '\u0000')
    .replace(/^\|/, '').replace(/\|$/, '').split('|')
    .map(cell => cell.trim().replace(/\u0000/g, '|'));

  const rows = [];
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.includes('|')) continue;
    if (/^\|?\s*:?-{2,}:?(\s*\|\s*:?-{2,}:?)+\|?$/.test(trimmed)) continue;
    const cells = splitCells(trimmed);
    if (cells.length >= 3) rows.push(cells);
  }
  if (rows.length < 2) return null;

  const header = rows[0];
  const indexOf = patterns => header.findIndex(cell => patterns.some(pattern => pattern.test(cell)));
  const idIdx = indexOf([/^#?$/, /编号/, /序号/]);
  const typeIdx = indexOf([/类型/, /问题/, /冲突/]);
  const severityIdx = indexOf([/严重/, /级别/, /等级/]);
  const summaryIdx = indexOf([/摘要/, /说明/, /详情/, /描述/]);
  const sourceIdx = indexOf([/条目/, /来源/, /涉及/]);
  const natureIdx = indexOf([/性质/]);
  const fixIdx = indexOf([/建议/, /处理/, /修复/]);
  if (typeIdx === -1 && severityIdx === -1 && summaryIdx === -1) return null;

  const out = [];
  rows.slice(1).forEach((cells, index) => {
    const summary = summaryIdx >= 0 ? cells[summaryIdx] : '';
    const type = typeIdx >= 0 ? cells[typeIdx] : '';
    if (!summary && !type) return;
    const severityRaw = severityIdx >= 0 ? cells[severityIdx] : '';
    const severity = aliasOf(SEVERITY_ALIASES, severityRaw) || '轻微';
    const natureRaw = natureIdx >= 0 ? cells[natureIdx] : '';
    const nature = aliasOf(NATURE_ALIASES, natureRaw) || '潜在';
    const sourceText = sourceIdx >= 0 ? cells[sourceIdx] : '';
    out.push({
      id: String((idIdx >= 0 ? cells[idIdx] : '') || index + 1),
      type: AUDIT_TYPES.find(candidate => type.includes(candidate)) || AUDIT_TYPE_FALLBACK,
      severity,
      nature,
      summary: summary || type || '潜在冲突',
      sources: [],
      conflict: [summary, sourceText ? `涉及：${sourceText}` : ''].filter(Boolean).join('\n'),
      resolution: fixIdx >= 0 ? cells[fixIdx] : '',
      fix_mode: 'manual',
      custom_fix_instruction: '',
      locatable: false,
      quoteOk: false,
      degraded: true,
    });
  });
  return out.length ? out : null;
}

/**
 * 判定报告是否已失效（切书 / 涉及条目被删或改过）。
 * @param {object|null} report
 * @param {{ book?: string, entries?: Array<object> }} context
 * @returns {{ stale: boolean, reason: string }}
 */
export function auditStaleness(report, { book = '', entries = [] } = {}) {
  if (!report || !report.meta) return { stale: true, reason: '还没有审查报告' };
  if (String(report.meta.book) !== String(book)) {
    return {
      stale: true,
      reason: `报告来自《${report.meta.book || '未知世界书'}》，当前是《${book || '未选择'}》`,
    };
  }
  const now = fingerprintEntries(entries);
  const changed = [];
  const missing = [];
  for (const [uid, hash] of Object.entries(report.meta.fingerprint || {})) {
    if (!(uid in now)) missing.push(uid);
    else if (now[uid] !== hash) changed.push(uid);
  }
  if (missing.length || changed.length) {
    const parts = [];
    if (missing.length) parts.push(`涉及条目已删除 ${missing.length} 条`);
    if (changed.length) parts.push(`涉及条目内容已变更 ${changed.length} 条`);
    return { stale: true, reason: parts.join('，') };
  }
  return { stale: false, reason: '' };
}

/** 严重程度计数，供状态栏与汇总表使用。 */
export function countSeverities(report) {
  const out = { 致命: 0, 中等: 0, 轻微: 0 };
  for (const conflict of asList(report?.conflicts)) {
    if (conflict.severity in out) out[conflict.severity] += 1;
    else out.轻微 += 1;
  }
  return out;
}

/** 「《A》/《B》」形式的涉及条目描述。 */
export function describeSources(conflict) {
  const names = asList(conflict?.sources)
    .map(source => source?.name)
    .filter(Boolean)
    .map(name => `《${name}》`);
  return names.length ? names.join(' / ') : '（无可定位来源）';
}

/** 是否需要显式提示「引用未在原文找到」。 */
export function hasUnverifiedQuotes(report) {
  return asList(report?.conflicts).some(conflict => !conflict.quoteOk);
}

/* ---------------------- 审查报告本地留存（worldbook-audit/v1） ---------------------- */

export const AUDIT_SAVED_VERSION = 1;
export const AUDIT_SAVED_MAX_BYTES = 512 * 1024;
const AUDIT_SAVED_MAX_SKIPPED = 500;

function sanitizeSavedMeta(raw) {
  const meta = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    chars: Math.max(0, Math.floor(Number(meta.chars) || 0)),
    truncated: Math.max(0, Math.floor(Number(meta.truncated) || 0)),
    failed: Math.max(0, Math.floor(Number(meta.failed) || 0)),
    skipped: asList(meta.skipped).slice(0, AUDIT_SAVED_MAX_SKIPPED)
      .filter(item => item && typeof item === 'object' && !Array.isArray(item))
      .map(item => ({ uid: strictUid(item.uid), name: text(item.name).slice(0, 200) })),
  };
}

/**
 * 生成可写入扩展设置的审查报告快照（只含报告与展示元信息，不含提示词 / 密钥）。
 * 结构异常或序列化超过上限时返回 null，由调用方提示并清空旧留存。
 */
/**
 * 0.39.0：对比上一份与本次审查报告，产出「新增 / 已解决」清单。
 * 冲突没有稳定 id（每次审查重新编号），用「摘要 + 来源 uid 集合」做匹配键；
 * 摘要相同的宽松匹配宁可少报也不误报（匹配不上就归入两侧清单，用户自行判断）。
 * @param {object|null} prev 上一份报告（normalize 后）
 * @param {object} cur 本次报告
 * @returns {{added: object[], resolved: object[], keptCount: number}|null}
 */
export function compareAuditReports(prev, cur) {
  const conflictsOf = r => (r && typeof r === 'object' && Array.isArray(r.conflicts)) ? r.conflicts.filter(c => c && typeof c === 'object') : [];
  const keyOf = c => {
    const uids = (Array.isArray(c.sources) ? c.sources : [])
      .map(source => source && source.uidValid ? String(source.uid) : '')
      .filter(Boolean).sort().join(',');
    return `${String(c.summary || '').trim()}::${uids}`;
  };
  const light = c => ({ id: c.id, summary: String(c.summary || ''), severity: c.severity, type: c.type, uids: (Array.isArray(c.sources) ? c.sources : []).map(source => source && source.uidValid ? source.uid : null).filter(v => v != null) });
  const prevMap = new Map(conflictsOf(prev).map(c => [keyOf(c), light(c)]));
  const curKeys = new Set(conflictsOf(cur).map(keyOf));
  const added = conflictsOf(cur).filter(c => !prevMap.has(keyOf(c))).map(light);
  const resolved = conflictsOf(prev).filter(c => !curKeys.has(keyOf(c)));
  const keptCount = conflictsOf(cur).length - added.length;
  // 没有上一份可对比（首次审查 / 上一份为空报告）：不产出对比，UI 侧也不显示摘要条
  if (!conflictsOf(prev).length) return null;
  if (!conflictsOf(prev).length && !conflictsOf(cur).length) return null;
  return { added, resolved, keptCount };
}

export function buildSavedAudit(report, meta = {}, now = Date.now()) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) return null;
  if (report.schema !== AUDIT_SCHEMA || !Array.isArray(report.conflicts)) return null;
  if (!report.meta || typeof report.meta !== 'object' || Array.isArray(report.meta)) return null;
  const fingerprint = report.meta.fingerprint;
  if (!fingerprint || typeof fingerprint !== 'object' || Array.isArray(fingerprint)) return null;
  const saved = {
    schemaVersion: AUDIT_SAVED_VERSION,
    savedAt: Math.max(0, Math.floor(Number(now) || 0)),
    report,
    meta: sanitizeSavedMeta(meta),
  };
  let json;
  try { json = JSON.stringify(saved); } catch { return null; }
  if (!json || json.length > AUDIT_SAVED_MAX_BYTES) return null;
  return JSON.parse(json);
}

/**
 * 恢复本地留存的审查报告。
 * 报告内容按当前条目重新校验 uid / 引用，但保留保存时的条目指纹，
 * 这样刷新后如果涉及条目被改过，auditStaleness 仍能判定失效。
 */
export function restoreSavedAudit(raw, { book = '', entries = [] } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: '没有可恢复的审查报告' };
  }
  if (raw.schemaVersion !== AUDIT_SAVED_VERSION) {
    return { ok: false, error: `保存的审查报告版本不受支持：${raw.schemaVersion}` };
  }
  const saved = raw.report;
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    return { ok: false, error: '保存的审查报告结构异常' };
  }
  if (saved.schema !== AUDIT_SCHEMA) {
    return { ok: false, error: `保存的审查报告契约不匹配：${saved.schema || '未知'}` };
  }
  if (!Array.isArray(saved.conflicts)) return { ok: false, error: '保存的审查报告缺少冲突列表' };
  const savedMeta = saved.meta && typeof saved.meta === 'object' && !Array.isArray(saved.meta) ? saved.meta : null;
  if (!savedMeta || typeof savedMeta.book !== 'string') {
    return { ok: false, error: '保存的审查报告缺少来源世界书' };
  }
  const fingerprint = savedMeta.fingerprint;
  if (!fingerprint || typeof fingerprint !== 'object' || Array.isArray(fingerprint)) {
    return { ok: false, error: '保存的审查报告缺少条目指纹' };
  }
  const safeFingerprint = {};
  for (const [uid, hash] of Object.entries(fingerprint)) {
    if (/^\d+$/.test(uid) && typeof hash === 'string' && /^[0-9a-f]{8}$/.test(hash)) safeFingerprint[uid] = hash;
  }
  const sameBook = savedMeta.book === String(book);
  let report;
  try {
    report = normalizeAuditReport(saved, {
      book: savedMeta.book,
      entries: sameBook ? entries : [],
      scope: ['all', 'sel', 'cur'].includes(savedMeta.scope) ? savedMeta.scope : 'all',
      batches: savedMeta.batches,
      degraded: !!savedMeta.degraded,
      charIncluded: !!savedMeta.charIncluded,
      at: savedMeta.at,
    });
  } catch (err) {
    return { ok: false, error: `保存的审查报告无法解析：${err.message || err}` };
  }
  report.meta.fingerprint = safeFingerprint;
  report.meta.entries = Math.max(0, Math.floor(Number(savedMeta.entries) || 0));
  report.meta.batches = Math.max(1, Math.floor(Number(savedMeta.batches) || 1));
  return { ok: true, report, meta: sanitizeSavedMeta(raw.meta), savedAt: Math.max(0, Math.floor(Number(raw.savedAt) || 0)) };
}
