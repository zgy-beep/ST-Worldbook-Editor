/**
 * 条目快照历史 · 零依赖纯函数（可被 Node 单测）
 * ==================================================================
 * 0.39.0：AI 批量修改 / 审查修复**应用前**，把将被改写的条目拍成命名快照
 * （持久化到设置里，上限 10 份，含条目正文，不进「配置备份」）。
 * 提供回滚补丁的构造与形状校验；不感知 AI / 世界书业务。
 */

export const ENTRY_SNAPSHOTS_MAX = 10;

/** 从条目对象提取可回滚的最小字段（只含 AI 会改写的字段）。 */
const pickEntry = entry => ({
  uid: entry.uid,
  name: typeof entry.name === 'string' ? entry.name : '',
  content: typeof entry.content === 'string' ? entry.content : '',
  keys: Array.isArray(entry.key) ? entry.key.map(String) : Array.isArray(entry.keys) ? entry.keys.map(String) : [],
});

/** 快照形状校验 + 清洗（防旧存档 / 手改配置带入脏值）。 */
export function sanitizeEntrySnapshots(value, { max = ENTRY_SNAPSHOTS_MAX } = {}) {
  const list = Array.isArray(value) ? value : [];
  return list
    .filter(s => s && typeof s === 'object' && !Array.isArray(s) && typeof s.id === 'string' && s.id
      && typeof s.book === 'string' && Array.isArray(s.entries))
    .map(s => ({
      id: s.id.slice(0, 64),
      book: s.book,
      at: Math.max(0, Math.floor(Number(s.at) || 0)),
      source: typeof s.source === 'string' ? s.source.slice(0, 40) : '',
      // 坏条目剔除而非整份丢弃；清空后没有条目的快照不再保留
      entries: s.entries.filter(e => e && typeof e === 'object' && !Array.isArray(e) && e.uid != null).slice(0, 100).map(pickEntry),
    }))
    .filter(s => s.entries.length)
    .slice(0, max);
}

/**
 * 构造一份快照。
 * @param {string} book 当前世界书名
 * @param {Array<object>} entries 将被改写的条目（应用前的原值）
 * @param {string} source 快照来源（'审查修复' / 'AI 批量修改'）
 * @param {string} [id] 预生成的快照 id（缺省按时间 + 随机生成）
 * @param {number} [now] 时间戳（缺省 Date.now()，单测可注入）
 */
export function buildEntrySnapshot(book, entries, source, id, now) {
  const list = (Array.isArray(entries) ? entries : []).filter(e => e && e.uid != null);
  if (!list.length) return null;
  return {
    id: String(id || `snap:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`).slice(0, 64),
    book: String(book || ''),
    at: Math.max(0, Math.floor(Number(now) || Date.now())),
    source: String(source || '').slice(0, 40),
    entries: list.map(pickEntry),
  };
}

/** 把新快照压入历史（新在前，超上限丢弃最旧）。返回新数组；快照为 null 时原样返回清洗结果。 */
export function pushEntrySnapshot(history, snapshot, { max = ENTRY_SNAPSHOTS_MAX } = {}) {
  const clean = sanitizeEntrySnapshots(history, { max });
  if (!snapshot) return clean;
  return [snapshot, ...clean].slice(0, max);
}

/**
 * 由快照构造回滚补丁：把涉及条目改回快照时的字段。
 * @returns {Array<{uid:number|string,name?:string,content?:string,key?:string[]}>}
 */
export function buildRollbackPatches(snapshot) {
  const snap = sanitizeEntrySnapshots([snapshot])[0];
  if (!snap) return [];
  return snap.entries.map(entry => {
    const patch = { uid: entry.uid };
    if (entry.name) patch.name = entry.name;
    if (entry.content) patch.content = entry.content;
    if (entry.keys.length) patch.key = entry.keys;
    return patch;
  });
}
