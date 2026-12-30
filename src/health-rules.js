/**
 * 世界书体检 / 触发关键词规则 · 零依赖纯函数（可被 Node 单测）
 * ==================================================================
 * 从 `Worldbook-Editor.js` 里抽出可测的判定逻辑，供两处复用：
 *   1. 触发仿真 `hit()`：命中前拦截高危回溯正则（ReDoS）；
 *   2. 世界书体检 `health()`：只读地提示「正则无效 / 概率为 0」这类永不触发的配置。
 *
 * 红线：本模块不 import 任何东西、不访问 DOM / 宿主，只做字符串与正则判定。
 */

/** 嵌套量词启发式：`(a+)+`、`(a*)*`、`a{1,}b{2,}` 这类写法可能灾难性回溯。 */
const NESTED_QUANTIFIER = /(\+|\*|\{[0-9, ]+\})\s*\)?\s*(\+|\*|\{[0-9, ]+\})/;
/** 被外层量词包裹的分组（含非捕获组），用于进一步检查组内是否存在回溯诱因。 */
const QUANTIFIED_GROUP = /\((?:\?:)?([^()]*)\)(\+|\*|\{[0-9, ]*\})/g;

/** 词条关键词里用 `/pattern/flags` 写的正则，命中前需要先过 ReDoS 启发式与语法校验。 */
export const REGEX_KEYWORD = /^\/(.+)\/([gimsuy]*)$/;

function riskyGroupInner(inner) {
  // 组内自带量词或可选项（如 \w+\s?、a?），外层再加量词即可能指数回溯
  if (/[+*?]|\{[0-9, ]*\}/.test(inner)) return true;
  // 交替分支存在公共前缀（如 a|aa、ab|abc），与外层量词叠加同样会灾难性回溯
  const alts = inner.split('|');
  for (let i = 0; i < alts.length; i += 1) {
    for (let j = i + 1; j < alts.length; j += 1) {
      const a = alts[i], b = alts[j];
      if (a && b && (a.startsWith(b) || b.startsWith(a))) return true;
    }
  }
  return false;
}

export function isRedosPattern(pattern) {
  const source = String(pattern ?? '');
  if (NESTED_QUANTIFIER.test(source)) return true;
  for (const match of source.matchAll(QUANTIFIED_GROUP)) {
    // 外层 {0,1} / ? 不会指数放大；其余量词配合组内不确定性需拦截
    if (match[2] === '?') continue;
    if (riskyGroupInner(match[1])) return true;
  }
  return false;
}

/**
 * 分类一个关键词：
 * - `plain`         普通文本关键词（运行时按大小写不敏感包含匹配）；
 * - `regex`         合法正则关键词；
 * - `redos`         正则形态但含高危回溯结构（运行时会被拦截）；
 * - `invalid-regex` 正则形态但语法非法（运行时永远不命中）。
 */
export function classifyKeyword(keyword) {
  const raw = String(keyword ?? '');
  const match = raw.match(REGEX_KEYWORD);
  if (!match) return 'plain';
  if (isRedosPattern(match[1])) return 'redos';
  try {
    // eslint 风格守则：这里只做语法校验，不执行匹配
    // eslint-disable-next-line no-new
    new RegExp(match[1], match[2]);
    return 'regex';
  } catch {
    return 'invalid-regex';
  }
}
