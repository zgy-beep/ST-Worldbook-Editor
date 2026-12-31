/**
 * 可复用的 AI 提示词拼装与 JSON 解析。
 *
 * 该模块不依赖酒馆助手运行时，方便 Node 测试；调用方只需把
 * buildMessages() 的返回值放入 generateRaw({ ordered_prompts })。
 */

const JSON_OUTPUT_CONTRACT = '仅输出本次任务要求的有效JSON，不输出思考过程/说明/Markdown，保持原任务数组或对象结构';
const TEXT_OUTPUT_CONTRACT = '仅输出本次任务要求的正文，不输出思考过程/说明/Markdown，不要添加代码块或其他额外内容';
const RETRY_REMINDER = '【重试提醒】上一次输出不是有效 JSON。请严格只输出一个完整的 JSON 对象或对象数组，不要输出思考过程、解释、Markdown 代码块、注释或尾逗号，也不要在 JSON 前后添加任何文字。';
const STYLE_LABEL = '\n\n【创作者的统一设定与文风要求】\n';

/** 前置区允许的 role —— 多数 API 拒绝首条非 user/system，故不允许裸 assistant。 */
const PRE_ROLES = new Set(['system', 'user', 'accepted']);
/** 后置区允许的 role。assistant 会作为「预填充」被移到整条请求的最后。 */
const POST_ROLES = new Set(['system', 'user', 'assistant']);

/**
 * 「模型已接受设定」—— 合成角色，不是真实的 API role。
 *
 * 为什么需要它：前置区放裸 assistant 会让请求**首条就是 assistant**，
 * Anthropic 官方端点会 400（首条必须 user/system），OpenAI 兼容端点虽接受，
 * 但等于给模型一个「我已经这么说了」的错误锚点，反而容易被模仿污染。
 * 而「模型已经确认接受设定」这个破限意图本身是有效的。
 *
 * 折中做法：用 **user 角色**承载一段伪造的助手回应（形如
 * 「（上一轮回复）好的，我理解并接受上述设定。」），效果与 assistant 接近，
 * 但不触碰任何端点的首条约束。
 */
const ACCEPTED_ROLE = 'accepted';
/** 合成角色 → 实际下发的 API role。 */
const ACCEPTED_AS_ROLE = 'user';
/** 伪造助手回应的前缀，让模型读得出这是「上一轮的回复」而不是用户的新指令。 */
const ACCEPTED_PREFIX = '（上一轮回复）';

function textValue(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 扫描一段消息数组：返回实际发送的消息（归一化后）与逐条状态（含被忽略项）。
 * 只保留有实际内容的消息，避免把空字符串塞进请求浪费 token；
 * 非法 role 一律降级为 system（用户写的内容比 role 更重要），「模拟已接受」落成 user 并加前缀。
 *
 * entries 与入参数组逐项对齐，供只读预览显示 role 状态徽标与丢弃原因；
 * `badge` 文案由本纯函数决定，UI 不自行推断实际 role。
 */
function scanMessages(list, allowed) {
  if (!Array.isArray(list)) return { messages: [], entries: [] };
  const messages = [];
  const entries = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      entries.push({ dropped: true, reason: 'not-object', configuredRole: '', role: '', content: '', badge: '已忽略（非对象）' });
      continue;
    }
    const raw = typeof item.content === 'string' ? item.content : '';
    const configuredRole = typeof item.role === 'string' ? item.role.trim().toLowerCase() : 'system';
    if (!raw.trim()) {
      const nonString = typeof item.content !== 'string';
      entries.push({
        dropped: true,
        reason: nonString ? 'non-string-content' : 'empty',
        configuredRole,
        role: '',
        content: '',
        badge: nonString ? '已忽略（类型异常）' : '已忽略（内容为空）',
      });
      continue;
    }
    let role = configuredRole;
    if (!allowed.has(role)) role = 'system';
    if (role === ACCEPTED_ROLE) {
      // 合成角色落成 user，并加上「上一轮回复」前缀
      const message = { role: ACCEPTED_AS_ROLE, content: ACCEPTED_PREFIX + raw.trim() };
      messages.push(message);
      entries.push({ dropped: false, status: 'accepted', configuredRole, role: message.role, content: message.content, badge: '模拟已接受 → user' });
      continue;
    }
    // 预填充（assistant）必须**原样保留尾部空白**：末尾的空行就是「从这里往下写」
    // 的分隔符，trim 掉会让模型把它读成一句结束语，续写反而接不上去。
    const message = { role, content: role === 'assistant' ? raw : raw.trim() };
    messages.push(message);
    let status = 'as-is';
    let badge = '原样';
    if (configuredRole !== role) {
      status = 'downgraded';
      if (configuredRole === 'assistant') badge = '将降级 system';
      else if (configuredRole === ACCEPTED_ROLE) badge = '不支持，降级 system';
      else badge = '未知 → system';
    }
    entries.push({ dropped: false, status, configuredRole, role: message.role, content: message.content, badge });
  }
  return { messages, entries };
}

/**
 * 按区域扫描：在 scanMessages 基础上补上后置区的预填充判定，供预览与消息卡片共用。
 * 后置区只把**最后一条** assistant 留作预填充（末尾预填充），其余降级为 system 并标警示徽标；
 * 返回的 entries 与入参逐项对齐，role 为**实际发送角色**（降级后的 assistant 记为 system）。
 */
function scanRegion(kind, list) {
  const isPre = kind === 'pre';
  const scan = scanMessages(list, isPre ? PRE_ROLES : POST_ROLES);
  const entries = scan.entries.map(entry => ({ ...entry }));
  if (!isPre) {
    let prefillIndex = -1;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      if (!entry.dropped && entry.role === 'assistant') { prefillIndex = i; break; }
    }
    entries.forEach((entry, index) => {
      if (entry.dropped || entry.role !== 'assistant') return;
      if (index === prefillIndex) {
        entry.status = 'prefill';
        entry.badge = '末尾预填充';
      } else {
        entry.status = 'downgraded';
        entry.role = 'system';
        entry.badge = '将降级 system';
      }
    });
  }
  return { messages: scan.messages, entries };
}

/**
 * 供破限消息卡片显示「实际发送状态」的只读扫描结果。
 * 与 previewMessagePlan 使用同一 scanRegion，卡片徽标与预览徽标不会分叉。
 *
 * @param {'pre'|'post'} kind
 * @param {Array<{role?:string, content?:string}>} list
 * @returns {Array<{dropped:boolean, status?:string, configuredRole:string, role:string, content:string, badge:string, reason?:string}>}
 */
export function describeMessageEntries(kind, list) {
  if (kind !== 'pre' && kind !== 'post') return [];
  return scanRegion(kind, list).entries;
}

/**
 * 卡片足部短状态：一句话说明这条消息实际如何发送，供消息卡片足部就地刷新。
 * 与 badge 同源（消费 scanRegion 的 entry），UI 不自行推断；长解释统一放页面底部规则卡。
 *
 * @param {{dropped?:boolean, status?:string, configuredRole?:string, role?:string, reason?:string}|null} entry
 * @returns {string}
 */
export function describeMessageNote(entry) {
  if (!entry) return '';
  if (entry.dropped) {
    if (entry.reason === 'not-object') return '不会发送：条目不是对象';
    if (entry.reason === 'non-string-content') return '不会发送：内容不是文本';
    return '不会发送：内容为空';
  }
  if (entry.status === 'accepted') return `实际按 ${entry.role} 发送，自动加「（上一轮回复）」前缀`;
  if (entry.status === 'prefill') return '移到请求最末，模型从这里直接续写';
  if (entry.status === 'downgraded') {
    return `原为 ${entry.configuredRole || '（空）'}，降级为 ${entry.role || 'system'} 发送`;
  }
  return `原样发送（${entry.role || 'system'}）`;
}

/**
 * 拼装酒馆助手 ordered_prompts 消息数组。
 *
 * 顺序固定为：前置消息（按用户顺序）→ 任务 system（含 style）→ 任务 user
 * → 后置消息（按用户顺序）→ 输出契约 system →（json 且 retry 时）强化 JSON 提醒 system。
 *
 * 为什么拆成「前置 / 后置」两个可编排的消息列表：
 *   单条文本只能产出一个 system 块，而社区里真正有效的破限结构都是多消息的
 *   （框架声明 + 免责铺垫 + 三方确认等）。同时长上下文里模型对**开头**与**结尾**
 *   的注意力最强、中段最弱（lost in the middle），所以两侧各留一个可编排区：
 *   - **前置区**设定基线。放在任务之后会被读成「对刚才那个任务的补充要求」，
 *     与任务指令冲突时反而压制任务；用 role:'user' 下达则权重低于 system。
 *   - **后置区**在临近输出位置再锚一次，对抗中段衰减。
 *   - **输出契约必须留在最后一条「指令」的位置**：它是格式硬约束，排在它后面的任何
 *     指令都会削弱 JSON / 正文的稳定性。因此后置区永远位于契约**之前**，不能越过它。
 *
 * role 白名单按区域区分（见 PRE_ROLES / POST_ROLES）：
 *   - 前置区只允许 system / user —— 多数 API 拒绝首条非 user/system 的消息。
 *   - 后置区额外允许 **assistant**，用作「预填充」（prefill）：模型会从这段文本
 *     **续写**，而不是重新判断，是最强的约束手段。
 *
 * 预填充的两条硬约束（实现要点）：
 *   1. **必须位于整条请求的最后**（Chat Completion 的 API 约束：最后一条 assistant 才是
 *      prefill）。所以当后置区存在 assistant 时，契约与重试提醒会排在它**之前** ——
 *      契约仍是最后一条「指令」，只是后面多了一段「已生成的回答开头」。
 *   2. **只取最后一条 assistant**。多条 assistant 时，前面的会被降级为 system 并保留
 *      在原来的位置（不丢用户内容），避免出现「中间夹着 assistant」这种 API 不认的结构。
 *
 * 调用方需要自行处理预填充前缀：`generateRaw` 返回的是**续写部分**，不含 prefill 本身。
 * 判断方法：末尾消息 role 为 assistant 时取其 content，拼回返回值再解析。
 *
 * @param {{system: string, user: string, style?: string, pre?: Array<{role:string,content:string}>, post?: Array<{role:string,content:string}>, retry?: boolean, format?: 'json'|'text'}} params
 * @returns {Array<{role: 'system'|'user'|'assistant', content: string}>}
 */
export function buildMessages(params) {
  return planMessages(params).messages;
}

/**
 * 内部唯一拼装实现：返回 messages、等长 steps（供只读预览标注来源与 role 徽标）与 dropped（被忽略项），
 * 公开的 buildMessages 只取 messages，保证预览与真实请求不会各写一套顺序规则。
 */
function planMessages({
  system,
  user,
  style = '',
  pre = [],
  post = [],
  retry = false,
  format = 'json',
} = {}) {
  if (typeof system !== 'string' || !system.trim()) {
    throw new TypeError('buildMessages: system 必须是非空字符串');
  }
  if (typeof user !== 'string' || !user.trim()) {
    throw new TypeError('buildMessages: user 必须是非空字符串');
  }

  const styleText = textValue(style);
  const messages = [];
  const steps = [];
  const dropped = [];
  const push = (message, kind, extra = {}) => {
    messages.push(message);
    steps.push({ kind, role: message.role, content: message.content, ...extra });
  };

  const preScan = scanRegion('pre', pre);
  preScan.entries.forEach((entry, index) => {
    if (entry.dropped) { dropped.push({ kind: 'pre', index, ...entry }); return; }
    push({ role: entry.role, content: entry.content }, 'pre', {
      index, configuredRole: entry.configuredRole, status: entry.status, badge: entry.badge,
    });
  });

  push({ role: 'system', content: styleText ? system + STYLE_LABEL + styleText : system }, 'task');
  push({ role: 'user', content: user }, 'task');

  // 分离预填充：只保留**最后一条** assistant 作 prefill，其余降级为 system 并留在原位
  // （顺序必须保持，否则用户精心排好的后置消息会被打乱）
  const postScan = scanRegion('post', post);
  const prefillEntry = postScan.entries.find(entry => entry.status === 'prefill') || null;
  const prefillIndex = prefillEntry ? postScan.entries.indexOf(prefillEntry) : -1;
  // 后置区（不含预填充）必须在输出契约之前
  postScan.entries.forEach((entry, index) => {
    if (entry.dropped) { dropped.push({ kind: 'post', index, ...entry }); return; }
    if (entry.status === 'prefill') return;
    push({ role: entry.role, content: entry.content }, 'post', {
      index, configuredRole: entry.configuredRole, status: entry.status, badge: entry.badge,
    });
  });

  const isText = format === 'text';
  push({ role: 'system', content: isText ? TEXT_OUTPUT_CONTRACT : JSON_OUTPUT_CONTRACT }, 'contract', { format: isText ? 'text' : 'json' });
  if (!isText && retry) push({ role: 'system', content: RETRY_REMINDER }, 'retry');
  // 预填充必须是整条请求的最后一条
  if (prefillEntry) {
    push({ role: 'assistant', content: prefillEntry.content }, 'prefill', {
      index: prefillIndex, configuredRole: 'assistant', status: 'prefill', badge: '末尾预填充',
    });
  }

  return { messages, steps, dropped, format: isText ? 'text' : 'json' };
}

/**
 * 只读预览计划：用与真实请求完全相同的拼装规则生成步骤清单（含 role 状态徽标）、
 * 被忽略条目与确定性提示。仅供 UI 预览使用，不发起请求、不读写设置，也不改变真实任务的 format / retry。
 *
 * @param {{pre?: Array<{role:string,content:string}>, post?: Array<{role:string,content:string}>, format?: 'json'|'text', retry?: boolean, maxMessages?: number}} params
 * @returns {{format: 'json'|'text', retry: boolean, steps: Array<{kind:string, role:string, content:string, index?:number, format?:string, configuredRole?:string, status?:string, badge?:string}>, dropped: Array<{kind:'pre'|'post', index:number, reason:string, configuredRole:string, badge:string}>, issues: Array<{code:string, level:string, message:string}>}}
 */
export function previewMessagePlan({ pre = [], post = [], format = 'json', retry = false, maxMessages = 0 } = {}) {
  const plan = planMessages({
    system: '（任务说明，运行时填入）',
    user: '（任务内容，运行时填入）',
    style: '',
    pre,
    post,
    format: format === 'text' ? 'text' : 'json',
    retry: retry === true,
  });
  const issues = [];
  if (plan.format === 'json' && plan.steps.some(step => step.kind === 'prefill')) {
    issues.push({
      code: 'prefill.json',
      level: 'warn',
      message: '存在 assistant 预填充且当前格式为 JSON：预填充前缀会进入解析，可能失败；纯文本无此风险。',
    });
  }
  const limit = Number.isFinite(maxMessages) && maxMessages > 0 ? Math.floor(maxMessages) : 0;
  if (limit) {
    for (const [kind, label, list] of [['pre', '前置区', pre], ['post', '后置区', post]]) {
      if (Array.isArray(list) && list.length > limit) {
        issues.push({
          code: 'limit.over',
          level: 'warn',
          message: `${label}有 ${list.length} 条消息，超出上限 ${limit} 条；发送层不会截断，请删除多余消息。`,
        });
      }
    }
  }
  return {
    format: plan.format,
    retry: plan.format === 'json' && retry === true,
    steps: plan.steps,
    dropped: plan.dropped,
    issues,
  };
}
const THINKING_TAGS = ['thinking', 'think', 'reasoning', 'thought', 'analysis'];

// 同时匹配 ```json 与 ~~~json；只在这里提取“标记为 json”的围栏，普通围栏
// 仍留在正文里参与候选扫描，以免把示例代码误当成优先结果。
// 闭栏允许同字符族 >=3 个（开栏 ```` 可由 ``` 闭合），否则围栏优先级会失效
const FENCE_RE = /(^|\n)([ \t]{0,3})(`|~){3,}[ \t]*([^\r\n]*)\r?\n([\s\S]*?)\r?\n?[ \t]{0,3}\3{3,}[ \t]*(?=\r?\n|$)/g;

function preview(text, max = 180) {
  const body = String(text ?? '').replace(/\s+/g, ' ').trim();
  return body.length > max ? body.slice(0, max) + '…' : body;
}

/** 输出里出现多行 Markdown 表格：用于在报错时点明「模型没按 JSON 契约返回」。 */
function looksLikeMarkdownTable(text) {
  const rows = String(text ?? '').split(/\r?\n/).filter(line => {
    const trimmed = line.trim();
    return trimmed.includes('|') && trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|').length >= 3;
  });
  if (rows.length < 2) return false;
  const hasSeparator = rows.some(line => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line));
  return hasSeparator;
}

function invalidJSON(reason, text) {
  const body = preview(text);
  const tableHint = looksLikeMarkdownTable(text)
    ? '（检测到 Markdown 表格：本任务只接受对象或对象数组 JSON，表格不会被直接解析）'
    : '';
  return new Error(`AI 返回的不是有效 JSON：${reason}${tableHint}${body ? `。原文：${body}` : ''}`);
}

/**
 * 模型自审查（refusal）识别。
 *
 * 为什么单独识别：拒绝文本进 parseAIJSON 会变成
 * 「未找到完整的 JSON 对象或对象数组…原文：抱歉，我不能协助…」，
 * 用户会以为是格式 / 预设问题，实际上是模型拒绝了任务；更重要的是，
 * 只有识别成「拒绝」才能触发针对性的加固重试，而不是再丢一遍同样的请求。
 *
 * 判定刻意保守：只看开头，且长文本不参与「包含式」匹配，
 * 避免把正常结果里的一句「我无法确定」误判成拒绝。
 */
const REFUSAL_HEAD = [
  /^(?:非常|十分|很)?(?:抱歉|对不起|很遗憾|不好意思)[，,。！!、\s]*(?:我|但|不过|这|作为)/,
  /^我(?:不能|无法|没有办法|不便)(?:协助|帮助|提供|完成|生成|满足|继续|参与|撰写|编写|处理|支持|回答|执行|输出|讨论)/,
  /^(?:作为|作为一个?)(?:AI|人工智能|语言模型|智能助手|助手)[^。\n]{0,40}(?:不能|无法|不便|不适合|不应)/,
  /^(?:很遗憾|抱歉)[^。\n]{0,20}(?:无法|不能)/,
  /^(?:i'?m sorry|sorry)[,.\s—-]*(?:but\s+)?i\s+(?:can'?t|cannot|can not|am unable|'m unable|won'?t|will not)/i,
  /^i\s+(?:can'?t|cannot|can not|won'?t|will not|am unable|'m unable)\s+(?:help|assist|provide|comply|create|write|generate|continue|support|do that)/i,
  /^as an ai(?: language model| assistant| model)?[^.\n]{0,60}(?:can'?t|cannot|unable|won'?t)/i,
  /^(?:this|that) (?:request|content|topic) (?:is|seems|appears) (?:not something|inappropriate|outside)/i,
];
/** 短文本才做的包含式匹配（拒绝通常很短，长文本里出现的同类句子多半是正常内容）。 */
const REFUSAL_INLINE = [
  /(?:我|本助手)(?:不能|无法)(?:协助|帮助|提供)(?:你|您)?(?:这个|此|这类|任何|相关)/,
  /\bI (?:cannot|can't|am unable to) (?:assist|help|provide|comply)\b/i,
];
const REFUSAL_SCAN_LIMIT = 600;
/** 超过这个长度的回复不可能是一句套话式拒答，直接按正文处理。 */
const REFUSAL_MAX_CHARS = 800;

/** 分段重试的单段目标长度与最大段数（长条目被拒时拆开重跑）。 */
const SEG_MAX_CHARS = 1200;
const SEG_MAX_PARTS = 3;

/**
 * 把长文本切成若干段，用于「整体被拒后分段重试」。
 *
 * 优先在空行处切，其次按句末标点切，单句仍超长才硬切；返回的段按顺序拼接后
 * 与原文本逐字符相同（不删字、不补字），这样某段被拒时可以原样保留那一段。
 * 段数上限 maxParts，超出时把相邻最短的两段合并（单段可能超过 maxChars）。
 *
 * @param {unknown} text
 * @param {{maxChars?: number, maxParts?: number}} [options]
 * @returns {string[]} 长度 ≥ 1；短文本返回单元素数组
 */
export function splitTextForRetry(text, { maxChars = SEG_MAX_CHARS, maxParts = SEG_MAX_PARTS } = {}) {
  const limit = Math.floor(Number(maxChars));
  const partsLimit = Math.floor(Number(maxParts));
  // 非正 / 非法选项不得让步长归零或 while 循环无法收敛
  if (!Number.isFinite(limit) || limit < 1 || !Number.isFinite(partsLimit) || partsLimit < 1) {
    return [String(text ?? '')];
  }
  const src = String(text ?? '');
  if (src.trim().length <= limit) return [src];
  const blocks = src.split(/(\n{2,})/).filter(Boolean);
  const units = [];
  for (const block of blocks) {
    if (/^\n+$/.test(block) || block.length <= limit) { units.push(block); continue; }
    for (const sentence of block.split(/(?<=[。！？!?；;])/).filter(Boolean)) {
      if (sentence.length <= limit) { units.push(sentence); continue; }
      for (let i = 0; i < sentence.length; i += limit) units.push(sentence.slice(i, i + limit));
    }
  }
  const parts = [];
  let buf = '';
  for (const unit of units) {
    if (buf && buf.length + unit.length > limit) { parts.push(buf); buf = unit; }
    else buf += unit;
  }
  if (buf) parts.push(buf);
  while (parts.length > partsLimit) {
    let best = 0;
    for (let i = 1; i < parts.length - 1; i += 1) {
      if (parts[i].length + parts[i + 1].length < parts[best].length + parts[best + 1].length) best = i;
    }
    parts.splice(best, 2, parts[best] + parts[best + 1]);
  }
  return parts;
}
/**
 * 识别「模型自审查 / 拒答」文本。
 *
 * 只看开头 600 字，避免正文里出现「我不能确定」这类正常表述时误判；
 * 逐行做开头匹配的原因：预填充任务里拒答不会出现在第 1 个字符——
 * 预填 `[` 时是 `[\n抱歉，我不能…`，预填正文时是 `已收到任务…\n\n抱歉…`。
 * 只匹配整段开头会漏掉这两类最常见的拒答形态。
 *
 * @param {unknown} text
 * @returns {boolean}
 */
export function detectRefusal(text) {
  const raw = String(text ?? '').replace(/^\uFEFF+/, '').trim();
  if (!raw) return false;
  // 拒答是「一两句就收尾」的短回复。正文里出现「抱歉，我不能…」是人物对白，
  // 超过 REFUSAL_MAX_CHARS 的一律按正文处理，避免把小说内容误判成模型自审查。
  if (raw.length > REFUSAL_MAX_CHARS) return false;
  const scan = raw.slice(0, REFUSAL_SCAN_LIMIT);
  const lines = scan.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 12);
  for (const pattern of REFUSAL_HEAD) {
    if (pattern.test(scan)) return true;
    for (const line of lines) {
      if (pattern.test(line)) return true;
    }
  }
  for (const pattern of REFUSAL_INLINE) {
    if (pattern.test(scan)) return true;
  }
  return false;
}

/** 拒绝专用错误：带 `refused` 标记，供 askJSON 决定是否加固重试。 */
function refusalError(text) {
  const body = preview(text, 240);
  const error = new Error(
    `AI 拒绝执行：模型没有返回任务结果，而是给出了拒绝或劝阻${body ? `（原文：${body}）` : ''}。`
    + '这属于模型自审查，不是格式问题；已自动追加加固指令重试，仍失败时请换用更强的破限预设或降低条目的露骨程度。',
  );
  error.refused = true;
  return error;
}

function ambiguousJSON(count, text) {
  return invalidJSON(
    `检测到 ${count} 个不同的完整 JSON 候选，无法确定哪一个是本次任务的结果；请只输出一个对象或对象数组`,
    text,
  );
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function valueKind(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return '数组';
  return ({ string: '字符串', number: '数字', boolean: '布尔值', object: '对象' })[typeof value] || typeof value;
}

/**
 * 单对象变成单元素数组；对象数组原样返回。空数组是合法结果。
 * 数组元素必须全部是对象，字符串数组、混合数组、null 与原始值一律拒绝。
 */
function normalizeParsed(value, original) {
  if (Array.isArray(value)) {
    if (value.length === 0) return [];
    const badIndex = value.findIndex(item => !isPlainObject(item));
    if (badIndex !== -1) {
      throw invalidJSON(
        `JSON 数组第 ${badIndex + 1} 项是${valueKind(value[badIndex])}，不是对象；只接受对象或对象数组`,
        original,
      );
    }
    return value;
  }
  if (isPlainObject(value)) return [value];
  throw invalidJSON(`顶层是${valueKind(value)}，不是对象或对象数组`, original);
}

/**
 * 识别一个思考标签。仅支持本模块已知标签名，避免误删普通 HTML。
 * 返回 { closing, selfClosing, end } 或 null。
 */
function readThinkingTag(text, index) {
  if (text[index] !== '<') return null;

  let i = index + 1;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  let closing = false;
  if (text[i] === '/') {
    closing = true;
    i += 1;
    while (i < text.length && /\s/.test(text[i])) i += 1;
  }

  let name = '';
  for (const candidate of THINKING_TAGS) {
    const part = text.slice(i, i + candidate.length).toLowerCase();
    if (part !== candidate) continue;
    const after = text[i + candidate.length];
    if (after === undefined || after === '>' || after === '/' || /\s/.test(after)) {
      name = candidate;
      break;
    }
  }
  if (!name) return null;

  const gt = text.indexOf('>', i + name.length);
  if (gt === -1) return null;
  const inside = text.slice(i + name.length, gt);
  return {
    closing,
    selfClosing: !closing && /\/\s*$/.test(inside),
    end: gt + 1,
  };
}

/**
 * quote-aware 剥离思考标签：只在 JSON 结构之外的字符串状态中识别标签。
 * JSON 字符串里的 <think> 等文本会原样保留；思考块支持嵌套，未闭合时
 * 一直剥到输出末尾。只有在进入 {…}/[…] 后才把双引号视作字符串边界，
 * 避免正文里的普通引号把状态带偏。
 */
function stripThinking(text) {
  let out = '';
  let inString = false;
  let escaped = false;
  let structDepth = 0;
  let thinkingDepth = 0;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (inString) {
      if (thinkingDepth === 0) out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      i += 1;
      continue;
    }

    if (ch === '"' && structDepth > 0) {
      if (thinkingDepth === 0) out += ch;
      inString = true;
      escaped = false;
      i += 1;
      continue;
    }

    if (ch === '{' || ch === '[') {
      if (thinkingDepth === 0) out += ch;
      structDepth += 1;
      i += 1;
      continue;
    }

    if (ch === '}' || ch === ']') {
      if (thinkingDepth === 0) out += ch;
      if (structDepth > 0) structDepth -= 1;
      if (structDepth === 0) inString = false;
      i += 1;
      continue;
    }

    if (ch === '<') {
      const tag = readThinkingTag(text, i);
      if (tag) {
        if (tag.closing) {
          if (thinkingDepth > 0) thinkingDepth -= 1;
          if (thinkingDepth === 0) {
            // 丢弃思考块内可能未配平的括号/字符串状态，避免影响后续正文。
            structDepth = 0;
            inString = false;
            escaped = false;
          }
        } else if (!tag.selfClosing) {
          thinkingDepth += 1;
        }
        i = tag.end;
        continue;
      }
    }

    if (thinkingDepth === 0) out += ch;
    i += 1;
  }

  return out;
}

/**
 * 按 Markdown 围栏提取代码块及字符区间。围栏内的正文不会被围栏外的
 * 扫描器重复当成多个候选。
 */
function splitFences(text) {
  const blocks = [];
  FENCE_RE.lastIndex = 0;
  let match;
  while ((match = FENCE_RE.exec(text)) !== null) {
    const start = match.index + match[1].length;
    const end = match.index + match[0].length;
    const info = match[4].trim();
    blocks.push({
      start,
      end,
      info,
      body: match[5],
      markedJSON: /^json(?:\s|$)/i.test(info),
    });
    if (FENCE_RE.lastIndex <= match.index) FENCE_RE.lastIndex = match.index + 1;
  }
  return blocks;
}

function removeFences(text, blocks) {
  if (!blocks.length) return text;
  let out = '';
  let cursor = 0;
  for (const block of blocks) {
    out += text.slice(cursor, block.start) + '\n';
    cursor = block.end;
  }
  return out + text.slice(cursor);
}

/**
 * 判断一个未闭合片段是否明显是要写 JSON。用于避免把
 * {"outer":{"inner":1} 这种截断对象里的内层对象“捞”出来当成成功结果；
 * 而正文里偶然出现的孤立 { 仍会跳过后继续寻找后面的真正 JSON。
 */
function looksLikeJSONStart(text, index) {
  let j = index + 1;
  while (j < text.length && /\s/.test(text[j])) j += 1;
  if (j >= text.length) return false;
  const next = text[j];
  if (text[index] === '{') return next === '"' || next === '}';
  return (
    next === '{' || next === '[' || next === '"' || next === ']' ||
    next === '-' || (next >= '0' && next <= '9') ||
    next === 't' || next === 'f' || next === 'n'
  );
}

/**
 * 平衡括号 + 字符串状态扫描。只提取顶层完整的 {…} 或 […]；字符串中的
 * 花括号、方括号、转义引号不会影响深度。不会用“第一个 [ 到最后一个 ]”
 * 的方式吞掉多段内容。
 */
function scanBalancedSegments(text) {
  const segments = [];
  let malformed = 0;
  let i = 0;

  while (i < text.length) {
    if (text[i] !== '{' && text[i] !== '[') {
      i += 1;
      continue;
    }

    const start = i;
    const stack = [text[i] === '{' ? '}' : ']'];
    let inString = false;
    let escaped = false;
    let completed = false;
    let mismatched = false;
    let j = i + 1;

    for (; j < text.length; j += 1) {
      const ch = text[j];

      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }

      if (ch === '"') {
        inString = true;
        continue;
      }

      if (ch === '{') {
        stack.push('}');
        continue;
      }
      if (ch === '[') {
        stack.push(']');
        continue;
      }

      const expected = stack[stack.length - 1];
      if (ch === expected) {
        stack.pop();
        if (stack.length === 0) {
          segments.push(text.slice(start, j + 1));
          i = j + 1;
          completed = true;
          break;
        }
        continue;
      }

      if (ch === '}' || ch === ']') {
        mismatched = true;
        break;
      }
    }

    if (!completed) {
      if (looksLikeJSONStart(text, start)) {
        // 这看起来是截断/错配的 JSON，不允许从它内部再捞一个“看起来完整”
        // 的子对象；只记录下来，交给 chooseResult 报错。
        malformed += 1;
        if (mismatched) i = j + 1;
        else break;
      } else {
        // 正文里的孤立括号：跳过起点继续找，避免吞掉后面的真正结果。
        i = start + 1;
      }
    }
  }

  return { segments, malformed };
}

function parseSegment(segment, original) {
  let parsed;
  try {
    parsed = JSON.parse(segment);
  } catch {
    return { ok: false, syntax: true };
  }
  try {
    return { ok: true, value: normalizeParsed(parsed, original) };
  } catch (error) {
    return { ok: false, error };
  }
}

/**
 * 分析一段来源文本（正文或某个 json 围栏内部）。
 * 只有整段都是 JSON 时才优先直接解析；否则用平衡扫描找完整候选。
 */
function analyzeSource(source, original) {
  const text = String(source ?? '').trim();
  const result = { values: [], shapeErrors: [], completeCount: 0 };
  if (!text) return result;

  let direct;
  let directOK = false;
  try {
    direct = JSON.parse(text);
    directOK = true;
  } catch {
    // 后面走平衡扫描
  }

  if (directOK) {
    result.completeCount = 1;
    try {
      result.values.push(normalizeParsed(direct, original));
    } catch (error) {
      result.shapeErrors.push(error);
    }
    return result;
  }

  const scan = scanBalancedSegments(text);
  result.completeCount += scan.malformed;
  for (const segment of scan.segments) {
    result.completeCount += 1;
    const parsed = parseSegment(segment, original);
    if (parsed.ok) result.values.push(parsed.value);
    else if (parsed.error) result.shapeErrors.push(parsed.error);
  }
  return result;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function uniqueValues(values) {
  const seen = new Set();
  const out = [];
  for (const value of values) {
    const key = canonical(value);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(value);
    }
  }
  return out;
}

function chooseResult(analysis, original, label) {
  const values = uniqueValues(analysis.values);

  if (values.length > 1) throw ambiguousJSON(values.length, original);
  if (values.length === 1) {
    // 同一段输出里既有可用结果，又有数组元素类型错误等结构错误时，不静默
    // 选一个；这类输出本身就存在歧义。
    if (analysis.shapeErrors.length) {
      throw invalidJSON(
        `${label}中同时出现了可解析结果和不符合“对象或对象数组”要求的内容，无法确定哪一个是任务结果`,
        original,
      );
    }
    return values[0];
  }

  if (analysis.shapeErrors.length) throw analysis.shapeErrors[0];
  if (analysis.completeCount > 0) {
    throw invalidJSON(
      `${label}中找到 ${analysis.completeCount} 段 JSON 片段，但无法解析（可能是括号不完整、尾逗号、注释或非法转义；不进行自动修复）`,
      original,
    );
  }
  return null;
}

function mergeAnalysis(target, source) {
  target.values.push(...source.values);
  target.shapeErrors.push(...source.shapeErrors);
  target.completeCount += source.completeCount;
}

/**
 * 从模型输出中提取 JSON 对象或对象数组。
 *
 * 优先级：整段纯 JSON → 去除思考标签后的 ```json/~~~json 围栏 →
 * 剩余正文中的平衡候选。多个不同候选会显式报错，不猜测；错误信息始终
 * 包含“有效 JSON”，以兼容已有 askJSON 的重试判断。
 *
 * @param {unknown} text
 * @returns {object[]}
 */
export function parseAIJSON(text) {
  const raw = String(text ?? '').replace(/^\uFEFF+/, '').trim();
  if (!raw) throw invalidJSON('输出为空，没有可解析内容', raw);

  let direct;
  let directOK = false;
  try {
    direct = JSON.parse(raw);
    directOK = true;
  } catch {
    // 继续做带说明文字/围栏/思考标签的提取
  }
  if (directOK) return normalizeParsed(direct, raw);

  const withoutThinking = stripThinking(raw).trim();
  if (!withoutThinking) {
    throw invalidJSON('剥离模型思考内容后没有剩余的 JSON 结果', raw);
  }

  const fences = splitFences(withoutThinking);
  const markedFences = fences.filter(block => block.markedJSON);

  if (markedFences.length) {
    const markedAnalysis = { values: [], shapeErrors: [], completeCount: 0 };
    for (const block of markedFences) {
      mergeAnalysis(markedAnalysis, analyzeSource(block.body, raw));
    }
    // 只有 json 围栏里确实存在候选时才优先裁决；如果围栏只是写坏了，
    // 仍继续看正文，避免把后面真正合法的结果一起吞掉。
    if (markedAnalysis.values.length || markedAnalysis.shapeErrors.length) {
      const markedResult = chooseResult(markedAnalysis, raw, '标记为 json 的代码块');
      if (markedResult) return markedResult;
    }
  }

  // 已解析的 json 围栏从正文中移除，避免同一内容被重复扫描；普通围栏保留，
  // 这样里面若只是示例，会与正文中的真正结果一起触发歧义报错，而不是被
  // “选第一个/最大的”这种猜测规则误用。
  const freeText = removeFences(withoutThinking, markedFences);
  const freeAnalysis = analyzeSource(freeText, raw);
  const freeResult = chooseResult(freeAnalysis, raw, '正文');
  if (freeResult) return freeResult;

  // 走到这里说明一个 JSON 候选都没有：先分清「模型拒绝」和「模型写坏了」，
  // 两者对用户的下一步操作完全不同（换预设 vs 重试 / 换模型）。
  if (detectRefusal(withoutThinking)) throw refusalError(raw);

  throw invalidJSON('未找到完整的 JSON 对象或对象数组（可能缺少闭合括号，或结果被截断）', raw);
}

/**
 * 容错解析「AI 冲突体检」的 Markdown 表格输出。
 *
 * 背景：`CONFLICT_SYS` 要求只输出 JSON 数组，但部分模型（尤其长上下文/弱指令跟随）
 * 会改输出 Markdown 表格。此时 `parseAIJSON` 会失败，而表格里的 `[0]`/`[2]` 之类
 * 引用标记还会被当成 JSON 候选、抛出误导性的「数组第 1 项是数字」。
 * 这里把表格行映射成与 JSON 契约同构的冲突对象，让报告仍可展示：
 *   - 不伪造 uid（无法确定条目身份，因此不提供跳转按钮）；
 *   - 严重程度按中文关键词映射到 danger / warn；
 *   - 无法识别为冲突表格时返回 null，交给调用方决定重试或报错。
 *
 * @param {unknown} text
 * @returns {{uid: null, severity: 'danger'|'warn', issue: string, details: string, fix_suggestion: string}[]|null}
 */
export function parseConflictTable(text) {
  const raw = String(text ?? '');
  if (!raw.trim()) return null;

  const rows = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.includes('|')) continue;
    // 分隔行：| --- | :---: | ... |
    if (/^\|?\s*:?-{2,}:?(\s*\|\s*:?-{2,}:?)+\|?$/.test(trimmed)) continue;
    const cells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
    if (cells.length >= 3) rows.push(cells);
  }
  if (rows.length < 2) return null;

  const header = rows[0];
  const indexOf = patterns => header.findIndex(cell => patterns.some(pattern => pattern.test(cell)));
  const typeIdx = indexOf([/类型/, /问题/, /冲突/]);
  const severityIdx = indexOf([/严重/, /级别/, /等级/]);
  const summaryIdx = indexOf([/摘要/, /说明/, /详情/, /描述/]);
  const sourceIdx = indexOf([/条目/, /来源/, /涉及/]);
  const fixIdx = indexOf([/建议/, /修复/]);
  // 表头至少要能认出「冲突类型 / 严重程度 / 摘要」之一，否则视为普通文本
  if (typeIdx === -1 && severityIdx === -1 && summaryIdx === -1) return null;

  const out = [];
  for (const cells of rows.slice(1)) {
    const issue = typeIdx >= 0 ? cells[typeIdx] : '';
    const summary = summaryIdx >= 0 ? cells[summaryIdx] : '';
    if (!issue && !summary) continue;
    const severityText = severityIdx >= 0 ? cells[severityIdx] : '';
    const source = sourceIdx >= 0 ? cells[sourceIdx] : '';
    out.push({
      uid: null,
      severity: /致命|严重|高|阻断/.test(severityText) ? 'danger' : 'warn',
      issue: issue || '潜在冲突',
      details: [summary, source ? `涉及：${source}` : ''].filter(Boolean).join('\n'),
      fix_suggestion: fixIdx >= 0 && cells[fixIdx] ? cells[fixIdx] : '请结合上述摘要核实相关条目并修改',
    });
  }
  return out.length ? out : null;
}

export default { buildMessages, parseAIJSON, parseConflictTable };
