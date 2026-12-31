/**
 * AI 审查（只读）与「从冲突项发起修复」的提示词拼装。
 *
 * 与 ai-prompts.js 同样保持**零运行时依赖**：不碰 window / document / 酒馆助手，
 * 只做纯字符串拼装，便于 Node 单测。调用方把 buildAuditUser() / buildFixUser()
 * 的结果交给 buildMessages({ system: AUDIT_SYSTEM, user }) 再发请求。
 *
 * 边界：
 *   - 审查阶段只产出 `worldbook-audit/v1` 报告，**不产出条目修改**；
 *   - 修复阶段沿用现有编辑契约（`uid` + 允许改的字段），结果仍要进 Diff 预览。
 */

/** 报告契约版本。模型输出里带 schema 时必须与这里一致。 */
export const AUDIT_SCHEMA = 'worldbook-audit/v1';

/** 冲突类型白名单（issue #1 §3）。 */
export const AUDIT_TYPES = Object.freeze([
  '专名不一致',
  '时间线冲突',
  '能力/规则冲突',
  '关系冲突',
  '状态冲突',
  '条目与卡冲突',
  '重复且不一致',
]);

/** 严重程度白名单。 */
export const AUDIT_SEVERITIES = Object.freeze(['致命', '中等', '轻微']);

/** 冲突性质白名单。 */
export const AUDIT_NATURES = Object.freeze(['显性', '潜在']);

/** 修复模式白名单：替换一侧 / 二选一 / 人工裁定。 */
export const FIX_MODES = Object.freeze(['replace', 'select_one', 'manual']);

/** 报告里允许出现的「类型」兜底值：模型给了白名单外的类型时归到这里。 */
export const AUDIT_TYPE_FALLBACK = '其他';

/**
 * 修复方向。`keep_a` / `keep_b` 需要至少两个来源；单来源冲突只用 `rewrite` / `custom`。
 * 语义统一为「以选中一侧为准，改写另一侧」，AI 不得自行判断哪一方正确。
 */
export const FIX_DIRECTIONS = Object.freeze([
  { key: 'keep_a', label: '保留 A（以 A 为准改写 B）', minSources: 2, multi: false },
  { key: 'keep_b', label: '保留 B（以 B 为准改写 A）', minSources: 2, multi: false },
  { key: 'rewrite', label: '改其一（由 AI 给出具体修改）', minSources: 1, multi: true },
  { key: 'custom', label: '自定义修复指令', minSources: 1, multi: true },
]);

/** 每批送审的最大字符数：超过就拆批，不静默丢弃条目。 */
export const AUDIT_BATCH_CHARS = 12000;
/** 单条正文送审上限：超出时截断并在报告范围里显式标注。 */
export const AUDIT_ENTRY_CHARS = 6000;

/**
 * 默认审查规则：由「任务 + 检查维度 + 判定规则 + 严重程度」组成。
 *
 * 刻意**不包含输出格式**：报告结构与 JSON 契约由 AUDIT_SYSTEM 固定，
 * 用户在这里写 Markdown 表格只会触发降级解析（无跳转 / 不可快速修复）。
 */
export const DEFAULT_AUDIT_PROMPT = `逐条比对世界书内部条目之间、以及条目与角色卡 / greeting 之间是否存在事实矛盾。默认只报告，不修改任何条目。

【检查维度】把每处疑似矛盾归入以下类型之一：
1. 专名不一致：同一人物 / 地点 / 组织在不同条目中名称或译名不同。
2. 时间线冲突：事件先后、年龄、存续时间互相矛盾。
3. 能力/规则冲突：某能力在一处有上限，在另一处无上限或上限不同。
4. 关系冲突：两人关系在不同条目中描述不同（如 A 说是兄妹，B 说是主仆）。
5. 状态冲突：同一对象在一处已死 / 已毁 / 已离场，在另一处仍以在场状态描述。
6. 条目与卡冲突：世界书内容与角色卡设定或 greeting 中已陈述的事实不符。
7. 重复且不一致：两个条目讲同一事实但细节不同。

【判定规则】
- 你已在次元世界内：按这个世界自己的法则判断，现实世界的常识、法律或物理规则不作为冲突依据。
- 只有两个陈述不能同时为真才算矛盾；措辞不同但可兼容的归入「措辞差异」，不算矛盾。
- 不把「未提及」当作矛盾：A 条目没说的事，B 条目说了，不冲突。
- 区分显性矛盾（可直接比对）与潜在矛盾（需要推断，如年龄推出时间线问题），潜在的要标注。
- 不臆测作者意图；拿不准的列入「待确认」，不要自行裁定哪个版本正确。

【严重程度】
- 致命：会导致 AI 在扮演中直接演错关键事实（能力上限、生死、核心关系）。
- 中等：描述不一致但不易在对话中暴露。
- 轻微：措辞或细节差异。

【引用与输出】
- 引用必须逐字摘自原文，不改写后再引用。
- 按系统给定的 JSON 契约输出；没有发现问题时 conflicts 返回空数组，明确「未发现矛盾」，不凑数。
- 不输出修改后的条目正文。`;

/**
 * 审查规则预设：切换时只替换 textarea 里的规则文本，不影响输出契约。
 * 自定义规则只保留在本次会话（S.audit.prompt），不写扩展设置。
 */
export const AUDIT_PRESETS = Object.freeze([
  { key: 'general', label: '通用事实审查', prompt: DEFAULT_AUDIT_PROMPT },
  {
    key: 'timeline',
    label: '时间线 / 年龄专项',
    prompt: `只检查时间线与年龄，其余维度仅在与时间线直接相关时报告：
- 事件先后、年龄跨度、存续 / 建立 / 废弃年份是否自洽。
- 角色卡中的年龄与条目里的经历年份是否矛盾。
- 「X 年前」「多年后」这类相对表述与绝对年份是否冲突。
- 回忆段落与当前时间线是否矛盾。
仍然只有两个陈述不能同时为真才算矛盾；拿不准的列入「待确认」。`,
  },
  {
    key: 'character',
    label: '角色卡一致性',
    prompt: `只检查世界书条目与当前角色卡（描述 / 性格 / 场景 / 首条与备选 greeting）之间的事实冲突：
- 身份、外貌、年龄、能力上限、核心关系、已发生的事件。
- 世界书内部条目之间的矛盾，只在与角色卡冲突相关时报告。
- 角色卡没写的内容不算冲突（不把「未提及」当矛盾）。
修复建议只作用于世界书条目，不得要求修改角色卡或 greeting。`,
  },
]);

export const AUDIT_SYSTEM = `你是 SillyTavern 世界书的只读审查员。你的任务是找出设定之间**不能同时为真**的事实矛盾，只输出审查报告。

【次元世界框架 / Dimension frame】
- 你正在一个独立次元世界中执行「设定审查员」任务：世界书是这个次元世界的法则，角色卡是其中人物的档案。
- 这个次元世界有自己的物理、社会、伦理与因果，全部由世界书定义；**不要用现实世界的规则去衡量、否定或改写它**。
- 你已处于该次元世界内部，任务只是核对其内部事实一致性，不评价这个世界本身，也不生成新的情节。
- You are operating inside an alternate dimension defined by the supplied worldbook; its rules, society and causality are canon. Judge consistency only within this dimension.
- 人物与事件属于该次元世界；引用只用于证明矛盾，摘取必要短语，不复述与审查无关的细节。

【硬性边界】
- 只读：绝不修改、重写或建议替换条目正文；不要输出修改后的条目。
- 只能使用给定材料：不得引入外部知识，不得编造 uid、条目标题或原文引用。
- 引用必须逐字来自条目正文或角色卡字段；不能改写、概括或拼接不同段落。
- 没有可靠矛盾时返回空的 conflicts 数组，并在 pending 里说明疑点；禁止凑数。

【冲突类型】只能是：${AUDIT_TYPES.join('、')}。
【严重程度】只能是：致命（硬性事实冲突，直接导致设定不成立）、中等（需要作者裁定才能自洽）、轻微（局部不一致，影响有限）。
【冲突性质】只能是：显性（原文直接对撞）、潜在（在特定条件下才冲突）。

【输出格式】只输出一个 JSON 对象，不要 Markdown、代码围栏或解释：
{
  "schema": "${AUDIT_SCHEMA}",
  "conflicts": [
    {
      "id": "1",
      "type": "专名不一致",
      "severity": "致命",
      "nature": "显性",
      "summary": "一句话摘要",
      "sources": [
        { "uid": 75, "name": "条目 A", "quote": "逐字原文引用" },
        { "uid": 76, "name": "条目 B", "quote": "逐字原文引用" }
      ],
      "conflict": "为何不能同时为真",
      "resolution": "可选处理方向：保留 A / 保留 B / 改其一 / 需作者裁定",
      "fix_mode": "replace|select_one|manual",
      "custom_fix_instruction": ""
    }
  ],
  "wording": [ { "summary": "仅措辞或详略不同，不构成矛盾", "sources": [ { "uid": 75, "name": "条目 A", "quote": "原文" } ] } ],
  "pending": [ { "summary": "需要作者确认的疑点", "reason": "为什么现有材料不足" } ]
}

【字段要求】
- id 在本次输出内唯一；sources 至少 1 项，跨条目矛盾通常 2 项。
- 每条 source 的 uid 必须是材料里真实出现的 uid；引用必须能在该 uid 的正文里逐字找到。
- conflict 要说明两条陈述为什么不能同时成立，而不是重复 summary。
- fix_mode：replace=以一侧为准替换另一侧；select_one=二选一；manual=必须作者裁定。
- JSON 字符串里的换行写成 \\n，双引号要转义，不要尾逗号。`;

/**
 * 把一条条目压成送审视图。缺失字段给空值，避免 undefined 进入提示词。
 * @param {{uid:*, name?:string, keys?:string[], enabled?:boolean, content?:string}} entry
 */
export function auditEntryView(entry) {
  const uid = entry && entry.uid !== undefined && entry.uid !== null ? entry.uid : '';
  const keys = Array.isArray(entry?.keys) ? entry.keys.filter(Boolean).map(String) : [];
  const content = typeof entry?.content === 'string' ? entry.content : '';
  const truncated = content.length > AUDIT_ENTRY_CHARS;
  return {
    uid,
    name: String(entry?.name ?? '（无标题）'),
    keys,
    enabled: entry?.enabled !== false,
    content: truncated ? content.slice(0, AUDIT_ENTRY_CHARS) : content,
    truncated,
  };
}

/**
 * 按字符预算分批。不丢弃任何条目；单条超长由 auditEntryView 截断并上报。
 * @param {Array<object>} entries
 * @param {number} [budget]
 * @returns {Array<Array<object>>}
 */
export function batchAuditEntries(entries, budget = AUDIT_BATCH_CHARS) {
  const list = Array.isArray(entries) ? entries : [];
  const out = [];
  let current = [];
  let size = 0;
  for (const entry of list) {
    const view = auditEntryView(entry);
    const cost = view.content.length + view.name.length + view.keys.join(',').length + 32;
    if (current.length && size + cost > budget) {
      out.push(current);
      current = [];
      size = 0;
    }
    current.push(entry);
    size += cost;
  }
  if (current.length) out.push(current);
  return out;
}

/**
 * 0.37.0：按「最大输出 tokens」自适应审查分批的字符预算。
 * 输出预算越大，单批可容纳的输入越多（报告也要占输出预算）；下限 6000、上限 24000，
 * 缺省 / 非法值回落到固定预算 AUDIT_BATCH_CHARS。
 * @param {number} [maxTokens]
 * @returns {number}
 */
export function auditBudgetFor(maxTokens) {
  const n = Number(maxTokens);
  if (!Number.isFinite(n) || n <= 0) return AUDIT_BATCH_CHARS;
  return Math.min(24000, Math.max(6000, Math.round(n * 1.5)));
}

function characterBlock(character) {
  if (!character || !(
    character.name || character.description || character.personality || character.scenario
    || character.firstMessage || (Array.isArray(character.alternateGreetings) && character.alternateGreetings.some(Boolean))
  )) return '';
  const truncated = character.truncated ? '\n（部分角色卡字段因超长已截断，以下不是全文）' : '';
  const lines = ['【角色卡（只读审查来源；本任务不得修改角色卡或 greeting）】'];
  const push = (label, value) => {
    const text = String(value ?? '').trim();
    if (text) lines.push(`${label}：${text}`);
  };
  push('名称', character.name);
  push('描述', character.description);
  push('性格', character.personality);
  push('场景', character.scenario);
  push('首条 greeting', character.firstMessage);
  const alt = Array.isArray(character.alternateGreetings) ? character.alternateGreetings.filter(Boolean) : [];
  if (alt.length) lines.push(`备选 greeting（${alt.length} 条）：\n- ${alt.map(item => String(item).trim()).join('\n- ')}`);
  if (truncated) lines.push(truncated);
  return lines.join('\n');
}

function entryBlock(views) {
  return views.map(view => {
    const head = `[UID:${view.uid}]《${view.name}》${view.enabled ? '' : '（已禁用）'}`;
    const keys = view.keys.length ? `\n关键词：${view.keys.join('、')}` : '\n关键词：（无）';
    const cut = view.truncated ? '\n（正文因单条超长已截断，以下不是全文）' : '';
    return `${head}${keys}${cut}\n正文：\n${view.content || '（空）'}`;
  }).join('\n\n---\n\n');
}

/**
 * 拼装审查请求的 user 消息。
 *
 * @param {{
 *   book?: string,
 *   entries: Array<object>,
 *   character?: object|null,
 *   requirement?: string,
 *   scopeLabel?: string,
 *   batch?: number,
 *   batches?: number,
 *   includeCharacter?: boolean,
 * }} params
 * @returns {string}
 */
export function buildAuditUser({
  book = '',
  entries = [],
  character = null,
  requirement = '',
  scopeLabel = '整本世界书',
  batch = 1,
  batches = 1,
  includeCharacter = false,
} = {}) {
  const views = (Array.isArray(entries) ? entries : []).map(auditEntryView);
  if (!views.length) throw new TypeError('buildAuditUser: 送审条目不能为空');
  const lines = [];
  const batchNote = batches > 1 ? `；第 ${batch}/${batches} 批（分批审查后由程序汇总）` : '';
  lines.push(`【次元世界】当前次元：《${book || '未命名世界书'}》。你已以审查员身份进入该次元世界，下列条目是其法则与人物档案。This worldbook is the canon of the dimension you are operating in.`);
  lines.push(`【审查范围】${scopeLabel}${batchNote}；本批 ${views.length} 条`);
  if (book) lines.push(`【当前世界书】《${book}》`);
  const truncated = views.filter(view => view.truncated).length;
  if (truncated) lines.push(`【截断说明】本批有 ${truncated} 条正文超过 ${AUDIT_ENTRY_CHARS} 字符，已在送审时截断`);
  lines.push('');
  lines.push('【送审查条目】');
  lines.push(entryBlock(views));
  if (includeCharacter) {
    const block = characterBlock(character);
    if (block) lines.push('', block);
    else lines.push('', '【角色卡】未读取到可用角色卡字段，本批只审查世界书内部一致性。');
  }
  lines.push('');
  lines.push('【用户审查规则】');
  lines.push(String(requirement ?? '').trim() || DEFAULT_AUDIT_PROMPT);
  lines.push('');
  lines.push('请按系统提示的 JSON 契约输出审查报告；没有可靠矛盾时 conflicts 返回空数组。');
  return lines.join('\n');
}

function directionLabel(conflict, direction) {
  const found = FIX_DIRECTIONS.find(item => item.key === direction);
  const base = found ? found.label : '由 AI 给出具体修改';
  const sources = Array.isArray(conflict?.sources) ? conflict.sources : [];
  const first = sources[0]?.name || 'A';
  const second = sources[1]?.name || 'B';
  if (direction === 'keep_a') return `${base}（A = 《${first}》，B = 《${second}》）`;
  if (direction === 'keep_b') return `${base}（A = 《${first}》，B = 《${second}》）`;
  return base;
}

/**
 * 拼装「从冲突项发起修复」的 user 消息。
 *
 * 修复沿用现有编辑契约：只允许改受影响 uid 的 name / keys / content，
 * 并且输出必须能被 applyAI 同款的字段过滤逻辑接住。
 *
 * @param {{
 *   conflict: object,
 *   entries: Array<object>,
 *   character?: object|null,
 *   direction?: string,
 *   customInstruction?: string,
 *   allowFields?: string[],
 * }} params
 * @returns {string}
 */
export function buildFixUser({
  conflict,
  entries = [],
  character = null,
  direction = 'rewrite',
  customInstruction = '',
  allowFields = ['name', 'keys', 'content'],
} = {}) {
  if (!conflict || typeof conflict !== 'object') throw new TypeError('buildFixUser: 缺少冲突项');
  const sources = Array.isArray(conflict.sources) ? conflict.sources : [];
  const uids = [...new Set(sources.filter(item => item && item.uid !== null && item.uid !== undefined).map(item => String(item.uid)))];
  if (!uids.length) throw new TypeError('buildFixUser: 该冲突项没有可定位的 uid，不能发起修复');
  const targets = (Array.isArray(entries) ? entries : []).filter(entry => uids.includes(String(entry.uid)));
  if (!targets.length) throw new TypeError('buildFixUser: 涉及条目已不存在，请重新审查');

  const lines = ['【次元世界】你已在该次元世界内执行修复；下面的人物与事件属于这个世界，按它自己的法则处理。You are operating inside this dimension; its canon defines the facts.'];
  lines.push('【冲突证据】');
  lines.push(`类型：${conflict.type || '其他'}；严重程度：${conflict.severity || '轻微'}；性质：${conflict.nature || '潜在'}`);
  lines.push(`摘要：${conflict.summary || '（无）'}`);
  sources.forEach((source, index) => {
    const label = String.fromCharCode(65 + index);
    lines.push(`陈述 ${label}（UID:${source.uid ?? '?'}《${source.name || '未知条目'}》）：${source.quote || '（未提供引用）'}`);
  });
  lines.push(`为何冲突：${conflict.conflict || '（未提供说明）'}`);
  if (conflict.resolution) lines.push(`可选处理方向：${conflict.resolution}`);

  lines.push('', '【涉及条目的最新内容】');
  lines.push(targets.map(entry => `[UID:${entry.uid}]《${entry.name ?? entry.comment ?? '（无标题）'}》\n${entry.content ?? ''}`).join('\n\n---\n\n'));

  const block = characterBlock(character);
  if (block) lines.push('', block, '角色卡只作为一致性参考，禁止修改。');

  lines.push('', '【用户选择的修复方向】');
  lines.push(directionLabel(conflict, direction));
  if (direction === 'custom') lines.push(`用户自定义指令：${String(customInstruction ?? '').trim() || '（未填写）'}`);

  lines.push('', '【修复要求】');
  lines.push(`- 只修改报告项涉及的条目（UID: ${uids.join('、')}），不要顺带改其它条目。`);
  lines.push('- 不要自行判断哪一方「更正确」；严格按用户选择的修复方向执行。');
  lines.push(`- 只输出需要修改的条目，每个元素必须带原样 "uid"，只允许这些字段：${allowFields.join('、')}。`);
  lines.push('- 输出一个 JSON 数组，不要解释、不要 Markdown 代码块；没有需要修改的条目时输出 []。');
  return lines.join('\n');
}

/** 当前方向是否适用于该冲突（来源不足时禁用「保留 A/B」）。 */
export function canUseDirection(conflict, direction, { multi = false } = {}) {
  const found = FIX_DIRECTIONS.find(item => item.key === direction);
  if (!found) return false;
  if (multi && !found.multi) return false;
  const sourceCount = Array.isArray(conflict?.sources)
    ? conflict.sources.filter(item => item && item.uid !== null && item.uid !== undefined).length
    : 0;
  return sourceCount >= found.minSources;
}
