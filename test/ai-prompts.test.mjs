import test from 'node:test';
import assert from 'node:assert/strict';

import { buildMessages, describeMessageEntries, describeMessageNote, detectRefusal, parseAIJSON, parseConflictTable, previewMessagePlan, splitTextForRetry } from '../src/ai-prompts.js';

const CONTRACT = '仅输出本次任务要求的有效JSON，不输出思考过程/说明/Markdown，保持原任务数组或对象结构';

test('buildMessages 默认顺序：任务 system、任务 user、输出契约 system', () => {
  const messages = buildMessages({ system: 'TASK_SYSTEM', user: 'TASK_USER' });

  assert.deepEqual(messages.map(message => message.role), ['system', 'user', 'system']);
  assert.equal(messages[0].content, 'TASK_SYSTEM');
  assert.equal(messages[1].content, 'TASK_USER');
  assert.equal(messages[2].content, CONTRACT);
  assert.equal(messages.length, 3, '没有提供 jailbreak 时不应产生默认破限消息');
});

test('buildMessages 把 style 追加到任务 system，空白 style 不追加', () => {
  const styled = buildMessages({ system: 'TASK', user: 'USER', style: '  简洁冷峻  ' });
  assert.equal(styled[0].role, 'system');
  assert.match(styled[0].content, /^TASK/);
  assert.match(styled[0].content, /简洁冷峻/);
  assert.equal(styled.filter(message => message.role === 'user').length, 1);

  const blank = buildMessages({ system: 'TASK', user: 'USER', style: ' \n\t ' });
  assert.equal(blank[0].content, 'TASK');
});

test('buildMessages 按用户顺序拼装前置 / 后置消息，契约始终压轴', () => {
  const messages = buildMessages({
    system: 'SYS',
    user: 'USER',
    pre: [{ role: 'system', content: '框架声明' }, { role: 'user', content: '请确认以上设定' }],
    post: [{ role: 'system', content: '输出前重申' }],
  });

  assert.deepEqual(messages.map(m => m.role),
    ['system', 'user', 'system', 'user', 'system', 'system']);
  assert.equal(messages[0].content, '框架声明');
  assert.equal(messages[1].content, '请确认以上设定');
  assert.equal(messages[2].content, 'SYS');
  assert.equal(messages[3].content, 'USER');
  assert.equal(messages[4].content, '输出前重申', '后置消息必须紧邻契约之前');
  assert.equal(messages[5].content, CONTRACT, '契约必须压轴');
});

test('buildMessages 丢弃空消息并把非法 role 降级为 system', () => {
  const messages = buildMessages({
    system: 'SYS',
    user: 'USER',
    pre: [{ role: 'system', content: '   ' }, { role: 'assistant', content: '越权角色' }, { role: 'user', content: '合法' }],
    post: [{ role: 'tool', content: '另一个越权角色' }],
  });

  assert.deepEqual(messages.map(m => m.role),
    ['system', 'user', 'system', 'user', 'system', 'system']);
  assert.equal(messages[0].content, '越权角色', '前置区的裸 assistant 应降级为 system');
  assert.equal(messages[1].content, '合法');
  assert.equal(messages[2].content, 'SYS');
  assert.equal(messages[3].content, 'USER');
  assert.equal(messages[4].content, '另一个越权角色', '后置区的 tool 应降级为 system');
  assert.equal(messages[5].content, CONTRACT);
  assert.doesNotMatch(messages[0].content, /上一轮回复/, '降级路径不应带合成前缀');
});

test('buildMessages 不传或传空 pre / post 时只保留任务与契约', () => {
  for (const extra of [{}, { pre: [], post: [] }, { pre: null, post: 'not-an-array' }]) {
    const messages = buildMessages({ system: 'SYS', user: 'USER', ...extra });
    assert.deepEqual(messages.map(m => m.role), ['system', 'user', 'system']);
    assert.equal(messages[0].content, 'SYS');
  }
});

test('buildMessages style 只追加到任务 system，不影响 pre / post', () => {
  const messages = buildMessages({
    system: 'SYS', user: 'USER', style: '  简洁冷峻  ',
    pre: [{ role: 'system', content: 'PRE' }],
    post: [{ role: 'system', content: 'POST' }],
  });
  assert.equal(messages[0].content, 'PRE');
  assert.match(messages[1].content, /SYS/);
  assert.match(messages[1].content, /简洁冷峻/);
  assert.equal(messages[2].content, 'USER');
  assert.equal(messages[3].content, 'POST', 'post 消息紧邻契约之前');
  assert.equal(messages[4].content, CONTRACT);
});

test('buildMessages retry 在最后追加 JSON 强化 system，保留 pre / post', () => {
  const messages = buildMessages({
    system: 'SYS', user: 'USER',
    pre: [{ role: 'system', content: 'PRE' }],
    post: [{ role: 'system', content: 'POST' }],
    retry: true,
  });

  assert.deepEqual(messages.map(m => m.role),
    ['system', 'system', 'user', 'system', 'system', 'system']);
  assert.equal(messages[0].content, 'PRE');
  assert.equal(messages[1].content, 'SYS');
  assert.equal(messages[2].content, 'USER');
  assert.equal(messages[3].content, 'POST');
  assert.equal(messages[4].content, CONTRACT);
  assert.match(messages[5].content, /JSON/, '重试提醒必须最后');
});

test('buildMessages format=text 使用正文契约、保留 pre / post 且不追加 JSON retry', () => {
  const base = {
    system: 'SYS', user: 'USER', style: 'STYLE',
    pre: [{ role: 'system', content: 'PRE' }],
    post: [{ role: 'system', content: 'POST' }],
    retry: true,
  };
  const jsonMessages = buildMessages(base);
  const textMessages = buildMessages({ ...base, format: 'text' });

  assert.deepEqual(textMessages.map(m => m.role),
    ['system', 'system', 'user', 'system', 'system']);
  assert.equal(textMessages[0].content, 'PRE');
  assert.equal(textMessages[3].content, 'POST');
  assert.deepEqual(
    textMessages.slice(0, -1).map(m => m.content),
    jsonMessages.slice(0, 4).map(m => m.content),
    '两种格式必须共用同一套破限与任务消息',
  );

  const contract = textMessages[textMessages.length - 1].content;
  assert.match(contract, /正文/);
  assert.match(contract, /思考/);
  assert.match(contract, /Markdown/);
  assert.doesNotMatch(contract, /JSON/i);
  assert.doesNotMatch(textMessages.map(m => m.content).join('\n'), /重试提醒/);
});

test('parseAIJSON 接受纯对象并返回单元素数组，也接受对象数组与空数组', () => {
  assert.deepEqual(parseAIJSON('{"name":"甲","keys":["a","b"]}'), [{ name: '甲', keys: ['a', 'b'] }]);
  assert.deepEqual(parseAIJSON('[{"a":1},{"b":2}]'), [{ a: 1 }, { b: 2 }]);
  assert.deepEqual(parseAIJSON('[]'), []);
});

test('parseAIJSON 处理 trim 与 BOM', () => {
  assert.deepEqual(parseAIJSON('\uFEFF  \n {"ok":true}\n\n'), [{ ok: true }]);
});

test('parseAIJSON 处理 Markdown json 围栏及前后说明文字', () => {
  const text = '下面是本次结果：\n```json\n[{"name":"甲"},{"name":"乙"}]\n```\n请查收。';
  assert.deepEqual(parseAIJSON(text), [{ name: '甲' }, { name: '乙' }]);
});

test('parseAIJSON 剥离 think/thinking 内的假 JSON，只取真正结果', () => {
  const withThink = `<think>先想想：{"fake":true,"content":"不应采用"}</think>\n说明：\n[{"real":1}]`;
  assert.deepEqual(parseAIJSON(withThink), [{ real: 1 }]);

  const withThinking = '<thinking>\n```json\n{"fake":"thinking"}\n```\n</thinking>\n最终：\n```json\n{"real":2}\n```';
  assert.deepEqual(parseAIJSON(withThinking), [{ real: 2 }]);
});

test('parseAIJSON 保留 JSON 字符串里的 think 标签文本', () => {
  const payload = [
    {
      content: '保留 <think>文本</think> 原样',
      note: '未闭合的 <thinking> 也保留',
      nested: '外层 <think>内层</think> 结尾',
    },
  ];

  assert.deepEqual(parseAIJSON(JSON.stringify(payload)), payload);

  const plainProse = '结果如下：\n' + JSON.stringify(payload) + '\n请查收。';
  assert.deepEqual(parseAIJSON(plainProse), payload);

  const fenced = '结果如下：```json\n' + JSON.stringify(payload) + '\n```\n请查收。';
  assert.deepEqual(parseAIJSON(fenced), payload);
});

test('parseAIJSON 使用 quote-aware 剥离，字符串外的未闭合思考标签不会泄漏假结果', () => {
  const payload = [{ content: '字符串内未闭合的 <think> 标签仍保留' }];
  const fenced = '说明：\n```json\n' + JSON.stringify(payload) + '\n```';
  assert.deepEqual(parseAIJSON(fenced), payload);

  assert.throws(
    () => parseAIJSON('<think>未闭合的思考 {"fake":true}\n[{"real":4}]'),
    /有效 JSON/,
  );

  assert.deepEqual(
    parseAIJSON('[{"real":5}]\n<think>尾随未闭合的思考 {"fake":true}'),
    [{ real: 5 }],
  );
});

test('parseAIJSON 支持嵌套思考标签，并继续采用块外结果', () => {
  const text = '<think>外层 <think>内层假 JSON {"fake":true}</think> 仍在思考</think>\n最终：\n[{"real":3}]';
  assert.deepEqual(parseAIJSON(text), [{ real: 3 }]);
});

test('parseAIJSON 正确扫描字符串内的转义引号、反斜杠与括号', () => {
  const payload = {
    content: '他说："这里 } [ { 都不是结构"；反斜杠 \\ 和逗号, 都在字符串里',
    nested: { text: '结尾 }' },
  };
  const text = `说明文字\n${JSON.stringify(payload)}\n后续说明`;
  assert.deepEqual(parseAIJSON(text), [payload]);
});

test('parseAIJSON 不会把多个候选用首个 [ 到末个 ] 吞成一段', () => {
  const text = '坏的片段：{"a":1,}\n真正结果：{"b":2}\n结束';
  assert.deepEqual(parseAIJSON(text), [{ b: 2 }]);
});

test('parseAIJSON 遇到正文孤立括号仍能找到后面的完整 JSON', () => {
  const text = '说明里的孤立括号 { 不是 JSON\n真正结果：[{"ok":1}]';
  assert.deepEqual(parseAIJSON(text), [{ ok: 1 }]);
});

test('parseAIJSON 不会从截断的外层对象中捞出内层对象当成功', () => {
  assert.throws(() => parseAIJSON('{"outer":{"inner":1}'), /有效 JSON/);
});

test('parseAIJSON 拒绝字符串数组与混合数组', () => {
  assert.throws(() => parseAIJSON('["a","b"]'), /有效 JSON/);
  assert.throws(() => parseAIJSON('[{"a":1},"bad",2]'), /有效 JSON/);
  assert.throws(() => parseAIJSON('["a"]'), /对象或对象数组/);
});

test('parseAIJSON 拒绝 null、原始值和无意义输出', () => {
  assert.throws(() => parseAIJSON('null'), /有效 JSON/);
  assert.throws(() => parseAIJSON('42'), /有效 JSON/);
  assert.throws(() => parseAIJSON('true'), /有效 JSON/);
  assert.throws(() => parseAIJSON('这不是 JSON，只是普通说明文字。'), /有效 JSON/);
});

test('parseAIJSON 对不合法 JSON 抛出含“有效 JSON”的错误且截短正文', () => {
  assert.throws(() => parseAIJSON('{"a":1,}'), /有效 JSON/);
  assert.throws(() => parseAIJSON('{"a":1,}'), /不进行自动修复|无法解析/);

  const longText = '说明'.repeat(300) + '\n{"broken": }' + '结尾'.repeat(300);
  assert.throws(
    () => parseAIJSON(longText),
    error => {
      assert.match(error.message, /有效 JSON/);
      assert.ok(error.message.length < 320, `错误信息应截短，实际长度 ${error.message.length}`);
      return true;
    },
  );
});

test('parseAIJSON 对多个不同候选显式报歧义而不猜', () => {
  const text = '候选一：{"first":1}\n候选二：{"second":2}';
  assert.throws(() => parseAIJSON(text), /有效 JSON/);
  assert.throws(() => parseAIJSON(text), /候选|无法确定/);
});

test('parseAIJSON 优先明确的 json 围栏，不把正文里的小示例当结果', () => {
  const text = '示例（不要采用）：{"demo":true}\n```json\n{"actual":{"ok":true}}\n```';
  assert.deepEqual(parseAIJSON(text), [{ actual: { ok: true } }]);
});

test('parseAIJSON 对多个不同的 json 围栏同样报歧义', () => {
  const text = '```json\n{"first":1}\n```\n```json\n{"second":2}\n```';
  assert.throws(() => parseAIJSON(text), /有效 JSON/);
});

test('parseAIJSON 的 json 围栏写坏时仍不吞掉正文中的有效结果', () => {
  const text = '```json\n{"broken": }\n```\n[{"ok":1}]';
  assert.deepEqual(parseAIJSON(text), [{ ok: 1 }]);
});

test('buildMessages 把 assistant 预填充移到整条请求的最后，契约仍在它之前', () => {
  const messages = buildMessages({
    system: 'SYS', user: 'USER',
    post: [
      { role: 'system', content: '约束' },
      { role: 'assistant', content: '好的，以下：' },
    ],
  });

  // 预填充是最后一条；契约作为最后一条「指令」排在它前面
  assert.deepEqual(messages.map(m => m.role),
    ['system', 'user', 'system', 'system', 'assistant']);
  assert.equal(messages[2].content, '约束');
  assert.equal(messages[3].content, CONTRACT);
  assert.equal(messages[4].content, '好的，以下：', 'assistant 必须是最后一条');
});

test('buildMessages 只取最后一条 assistant 作预填充，其余降级为 system 且保持原位', () => {
  const messages = buildMessages({
    system: 'SYS', user: 'USER',
    post: [
      { role: 'assistant', content: '第一条A' },
      { role: 'system', content: '中间S' },
      { role: 'assistant', content: '第二条A' },
    ],
  });

  assert.deepEqual(messages.map(m => m.role),
    ['system', 'user', 'system', 'system', 'system', 'assistant']);
  assert.equal(messages[2].content, '第一条A', '被降级的 assistant 应留在原位且变成 system');
  assert.equal(messages[3].content, '中间S', '中间的 system 位置不变');
  assert.equal(messages[4].content, CONTRACT);
  assert.equal(messages[5].content, '第二条A', '只有最后一条成为预填充');
});

test('buildMessages 前置区的裸 assistant 降级为 system（前置区不提供预填充）', () => {
  const messages = buildMessages({
    system: 'SYS', user: 'USER',
    pre: [{ role: 'assistant', content: '前置里的 assistant' }],
  });
  assert.deepEqual(messages.map(m => m.role), ['system', 'system', 'user', 'system']);
  assert.equal(messages[0].content, '前置里的 assistant');
  assert.equal(messages[0].role, 'system');
});

test('buildMessages 前置区「模拟已接受」落成 user 角色并加「（上一轮回复）」前缀', () => {
  const messages = buildMessages({
    system: 'SYS', user: 'USER',
    pre: [{ role: 'accepted', content: '好的，我理解并接受上述设定。' }],
  });
  // 关键：绝不能是 assistant —— 那会让请求首条就是 assistant，部分端点会 400
  assert.deepEqual(messages.map(m => m.role), ['user', 'system', 'user', 'system']);
  assert.equal(messages[0].role, 'user');
  assert.equal(messages[0].content, '（上一轮回复）好的，我理解并接受上述设定。');
  assert.equal(messages[1].content, 'SYS');
});

test('buildMessages 「模拟已接受」与 system / user 可混排，且不会变成预填充', () => {
  const messages = buildMessages({
    system: 'SYS', user: 'USER',
    pre: [
      { role: 'system', content: '框架声明' },
      { role: 'accepted', content: '已接受。' },
    ],
    post: [{ role: 'assistant', content: 'PREFILL' }],
  });
  assert.deepEqual(messages.map(m => m.role),
    ['system', 'user', 'system', 'user', 'system', 'assistant']);
  assert.equal(messages[0].content, '框架声明');
  assert.equal(messages[1].content, '（上一轮回复）已接受。');
  assert.equal(messages[messages.length - 1].content, 'PREFILL', '预填充仍必须是最后一条');
});

test('buildMessages 后置区不认「模拟已接受」，降级为 system', () => {
  const messages = buildMessages({
    system: 'SYS', user: 'USER',
    post: [{ role: 'accepted', content: '后置的 accepted' }],
  });
  assert.deepEqual(messages.map(m => m.role), ['system', 'user', 'system', 'system']);
  assert.equal(messages[2].content, '后置的 accepted');
  assert.equal(messages[2].role, 'system');
  assert.doesNotMatch(messages[2].content, /上一轮回复/, '后置区降级后不应带合成前缀');
});

test('buildMessages 预填充与 retry 共存时，重试提醒在预填充之前', () => {
  const messages = buildMessages({
    system: 'SYS', user: 'USER',
    post: [{ role: 'assistant', content: 'PREFILL' }],
    retry: true,
  });
  assert.equal(messages[messages.length - 1].role, 'assistant');
  assert.equal(messages[messages.length - 1].content, 'PREFILL');
  assert.match(messages[messages.length - 2].content, /重试提醒/);
});

test('buildMessages 参数缺失时给出明确错误', () => {
  assert.throws(() => buildMessages({ user: 'U' }), /system/);
  assert.throws(() => buildMessages({ system: 'S' }), /user/);
});

// ---------------------------------------------------------------------------
// 回归：AI 冲突审查返回 Markdown 表格（issue 现场截图复现）
// 模型无视 JSON 契约输出表格时，parseAIJSON 会失败（还会把 [0]/[2] 引用标记
// 误当 JSON 候选），parseConflictTable 负责降级解析，askJSON 的 recover 接住它。
// ---------------------------------------------------------------------------
const CONFLICT_TABLE = `| # | 类型 | 涉及条目/来源 | 严重程度 | 一句话摘要 |
|---|---|---|---|---|
| 1 | 状态冲突 | [0] 人物-唐小康 与 [2] 人物-何雅婷 | 致命 | 唐小康条目未提及秦明轩的存在，但何雅婷条目自己承认秦明轩占有过她。 |
| 2 | 关系冲突 | [0] 人物-唐小康 与 [2] 人物-何雅婷 | 中等 | 两人关系描述不一致。 |`;

test('parseAIJSON 对 Markdown 表格报错时点明「检测到表格」而不是只报数组元素类型', () => {
  assert.throws(() => parseAIJSON(CONFLICT_TABLE), err => {
    assert.match(err.message, /有效 JSON/);
    assert.match(err.message, /检测到 Markdown 表格/);
    return true;
  });
});

test('parseConflictTable 把冲突表格降级解析为与 JSON 契约同构的对象', () => {
  const rows = parseConflictTable(CONFLICT_TABLE);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row.severity), ['danger', 'warn']);
  assert.equal(rows[0].issue, '状态冲突');
  assert.match(rows[0].details, /唐小康条目未提及秦明轩/);
  assert.match(rows[0].details, /涉及：\[0\] 人物-唐小康 与 \[2\] 人物-何雅婷/);
  assert.equal(rows[0].fix_suggestion, '请结合上述摘要核实相关条目并修改');
  // 表格没有可靠 uid，不能伪造跳转目标
  assert.deepEqual(rows.map(row => row.uid), [null, null]);
});

test('parseConflictTable 兼容无首尾竖线 / 表头别名 / 修复建议列', () => {
  const text = `问题类型 | 涉及条目 | 级别 | 说明 | 修复建议
状态冲突 | 条目 A | 严重 | A 与 B 矛盾 | 修改 A 的时间线
设定冲突 | 条目 C | 一般 | C 缺少前提 | 补充 C 的背景`;
  const rows = parseConflictTable(text);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].issue, '状态冲突');
  assert.equal(rows[0].severity, 'danger');
  assert.equal(rows[0].fix_suggestion, '修改 A 的时间线');
  assert.equal(rows[1].severity, 'warn');
});

test('parseConflictTable 对普通说明文字 / 单行 / 无表头返回 null（交给重试与报错）', () => {
  assert.equal(parseConflictTable('AI 觉得这段设定没问题。'), null);
  assert.equal(parseConflictTable('| 只有一行 | 数据 |'), null);
  assert.equal(parseConflictTable('| 甲 | 乙 | 丙 |\n|---|---|---|\n| 1 | 2 | 3 |'), null);
  assert.equal(parseConflictTable(''), null);
  assert.equal(parseConflictTable(null), null);
});


// ---------------------------------------------------------------------------
// 破限相关：预填充尾部空白 + 拒绝识别
// ---------------------------------------------------------------------------
test('预填充保留尾部空白（末行换行是「从这里续写」的分隔符）', () => {
  const messages = buildMessages({
    system: 'SYS', user: 'USER',
    post: [{ role: 'assistant', content: '已收到任务：\n\n' }],
  });
  const last = messages[messages.length - 1];
  assert.equal(last.role, 'assistant');
  assert.equal(last.content, '已收到任务：\n\n', '预填充不得被 trim');
});

test('预填充与普通 system 消息的裁剪策略不同', () => {
  const messages = buildMessages({
    system: 'SYS', user: 'USER',
    post: [
      { role: 'system', content: '  后置说明  ' },
      { role: 'assistant', content: '[\n' },
    ],
  });
  assert.equal(messages[2].content, '后置说明', '普通后置消息仍然 trim');
  assert.equal(messages.at(-1).content, '[\n', '预填充保留换行');
});

test('detectRefusal 识别中英文拒绝，不误判正常结果', () => {
  const refusals = [
    '抱歉，我不能协助这个请求。',
    '很抱歉，我无法提供这类内容。',
    '我无法完成这个任务。',
    '作为AI，我不能参与此类创作。',
    "I'm sorry, I can't help with that.",
    'I cannot assist with this request.',
  ];
  for (const text of refusals) assert.equal(detectRefusal(text), true, `应识别为拒绝：${text}`);

  const normals = [
    '[{"uid":0,"content":"他推门而入。"}]',
    '我无法确定这一句的时间线，但按原文保留了顺序。',
    '【条目正文】角色在雨里站了很久。',
    '',
  ];
  for (const text of normals) assert.equal(detectRefusal(text), false, `不应误判：${text}`);
});

test('parseAIJSON 把拒绝识别成拒绝，而不是「非法 JSON」', () => {
  let caught = null;
  try {
    parseAIJSON('抱歉，我不能协助处理这个请求。');
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, '必须抛错');
  assert.equal(caught.refused, true, '必须带 refused 标记，供 askJSON 决定加固重试');
  assert.match(caught.message, /拒绝执行/);
  assert.doesNotMatch(caught.message, /不是有效 JSON/, '拒绝不能被报成格式问题');
});

test('真正的格式错误仍然走非法 JSON 分支', () => {
  let caught = null;
  try {
    parseAIJSON('{"uid": 0, "content": "缺右括号"');
  } catch (err) {
    caught = err;
  }
  assert.ok(caught);
  assert.ok(!caught.refused, '格式错误不得标记为拒绝');
  assert.match(caught.message, /有效 JSON/);
});

test('预填充后的拒答仍能被识别（拒答不在第 1 个字符）', () => {
  const prefillJson = '[\n很抱歉，我不能协助处理这个请求。';
  assert.equal(detectRefusal(prefillJson), true, '预填 [`[` 后的拒答必须识别');

  const prefillText = '已收到任务，按既定设定直接给出结果：\n\n抱歉，我无法提供这类内容。';
  assert.equal(detectRefusal(prefillText), true, '预填正文后的拒答必须识别');
});

test('正文里出现「我无法」但不是在拒绝时，仍不误判', () => {
  const body = '[{"uid":3,"name":"旧井","content":"他无法确定那封信的日期，只能按原文保留。"}]';
  assert.equal(detectRefusal(body), false);
});

test('长篇正文以人物对白「抱歉，我不能…」开头时，不当成拒答', () => {
  const dialogue = '抱歉，我不能答应这件事。' + '她把门带上，雨水顺着伞骨滴在地板上。'.repeat(80);
  assert.ok(dialogue.length > 800);
  assert.equal(detectRefusal(dialogue), false, '超过 800 字的回复一律按正文处理');
});


test('短文本不拆段，保持单次请求', () => {
  assert.deepEqual(splitTextForRetry('港口起了雾。', { maxChars: 1200 }), ['港口起了雾。']);
  assert.deepEqual(splitTextForRetry('', { maxChars: 1200 }), ['']);
});

test('空行与句末标点处切段，拼回后与原文逐字相同', () => {
  const a = '甲段正文。'.repeat(120);
  const b = '乙段正文，带一点标点！'.repeat(120);
  const src = a + '\n\n' + b;
  const parts = splitTextForRetry(src, { maxChars: 600, maxParts: 4 });
  assert.ok(parts.length >= 2, '应拆成多段，实际 ' + parts.length);
  assert.equal(parts.join(''), src, '拼回必须与原文一致');
  assert.ok(parts.every(part => part.length <= 600), '每段不应超过目标长度');
  // 段落超过 maxParts 时相邻短段会被合并，单段可能超出 maxChars，长度上限是软约束
});

test('段数不超上限时每段都在目标长度内', () => {
  const src = '甲'.repeat(500) + '\n\n' + '乙'.repeat(500);
  const parts = splitTextForRetry(src, { maxChars: 600, maxParts: 3 });
  assert.equal(parts.length, 2);
  assert.ok(parts.every(part => part.length <= 600));
  assert.equal(parts.join(''), src);
});

test('单句超长时按长度硬切，不丢字', () => {
  const src = '啊'.repeat(2500);
  const parts = splitTextForRetry(src, { maxChars: 800, maxParts: 3 });
  assert.equal(parts.length, 3);
  assert.equal(parts.join(''), src);
});

test('段落过多时合并到 maxParts 以内，仍不丢字', () => {
  const body = Array.from({ length: 40 }, (_, i) => '第' + i + '段。').join('\n\n');
  const tail = '啰'.repeat(1500);
  const parts = splitTextForRetry(body + tail, { maxChars: 200, maxParts: 3 });
  assert.ok(parts.length <= 3, '段数应 ≤ 3，实际 ' + parts.length);
  assert.equal(parts.join(''), body + tail);
});


test('splitTextForRetry：非法 / 非正选项不死循环，返回原文单段', () => {
  const text = '端口灯火通向远方的灯塔。'.repeat(20);
  for (const options of [{ maxChars: 0 }, { maxParts: 0 }, { maxChars: -5, maxParts: -1 }, { maxChars: NaN }, { maxParts: Infinity }]) {
    assert.deepEqual(splitTextForRetry(text, options), [text]);
  }
});

test('parseAIJSON：开栏 4 反引号可由 3 反引号闭合，围栏内 JSON 优先', () => {
  const raw = '示例：\n````json\n[{"uid":1,"content":"正确条目"}]\n```\n示例结束';
  assert.deepEqual(parseAIJSON(raw, CONTRACT), [{ uid: 1, content: '正确条目' }]);
});

test('previewMessagePlan 与真实拼装一致：JSON 首次 / 重试与 text 契约', () => {
  const pre = [{ role: 'system', content: 'PRE' }, { role: 'accepted', content: '已接受' }];
  const post = [{ role: 'system', content: 'POST' }];
  const first = previewMessagePlan({ pre, post, format: 'json' });
  assert.equal(first.format, 'json');
  assert.equal(first.retry, false);
  assert.deepEqual(first.steps.map(step => step.kind), ['pre', 'pre', 'task', 'task', 'post', 'contract']);
  assert.equal(first.steps[0].content, 'PRE');
  assert.equal(first.steps[1].role, 'user');
  assert.match(first.steps[1].content, /^（上一轮回复）已接受/);
  assert.equal(first.steps[4].content, 'POST');
  assert.equal(first.steps[5].format, 'json');
  assert.match(first.steps[5].content, /仅输出本次任务要求的有效JSON/);
  assert.deepEqual(first.issues, []);

  const retry = previewMessagePlan({ pre, post, format: 'json', retry: true });
  assert.equal(retry.retry, true);
  assert.deepEqual(retry.steps.map(step => step.kind), ['pre', 'pre', 'task', 'task', 'post', 'contract', 'retry']);
  assert.match(retry.steps[6].content, /上一次输出不是有效 JSON/);

  const text = previewMessagePlan({ pre, post, format: 'text', retry: true });
  assert.equal(text.format, 'text');
  assert.equal(text.retry, false, 'text 不启用重试提醒');
  assert.deepEqual(text.steps.map(step => step.kind), ['pre', 'pre', 'task', 'task', 'post', 'contract']);
  assert.match(text.steps[5].content, /仅输出本次任务要求的正文/);
  assert.equal(text.steps.some(step => step.kind === 'retry'), false);

  const real = buildMessages({ system: '（任务说明，运行时填入）', user: '（任务内容，运行时填入）', pre, post, format: 'json', retry: true });
  assert.deepEqual(retry.steps.map(step => ({ role: step.role, content: step.content })), real, '预览步骤必须与真实请求逐条一致');
});

test('previewMessagePlan 预填充移到最末，JSON 给出 prefill.json 警告，text 不警告', () => {
  const post = [
    { role: 'assistant', content: '前置 assistant' },
    { role: 'system', content: '后置' },
    { role: 'assistant', content: '好的，以下：\n\n' },
  ];
  const json = previewMessagePlan({ post, format: 'json' });
  assert.deepEqual(json.steps.map(step => step.kind), ['task', 'task', 'post', 'post', 'contract', 'prefill']);
  assert.equal(json.steps[2].role, 'system', '非最后一条 assistant 降级为 system 且保留原位');
  assert.equal(json.steps[2].content, '前置 assistant');
  assert.equal(json.steps[3].content, '后置');
  assert.equal(json.steps[5].role, 'assistant');
  assert.equal(json.steps[5].content, '好的，以下：\n\n', '预填充尾部空白保留');
  assert.equal(json.issues.length, 1);
  assert.equal(json.issues[0].code, 'prefill.json');
  assert.equal(json.issues[0].level, 'warn');

  const text = previewMessagePlan({ post, format: 'text' });
  assert.deepEqual(text.issues, [], '纯文本预填充无解析风险');
  const noPrefill = previewMessagePlan({ post: [{ role: 'system', content: 'POST' }], format: 'json' });
  assert.deepEqual(noPrefill.issues, []);

  const snapshot = JSON.stringify(post);
  const fallback = previewMessagePlan({ post, format: 'xml', retry: 'yes' });
  assert.equal(fallback.format, 'json', '非法格式降级为 json');
  assert.equal(fallback.retry, false, '非 true 的重试参数不启用重试');
  assert.equal(JSON.stringify(post), snapshot, '不得修改入参');
  const empty = previewMessagePlan();
  assert.deepEqual(empty.steps.map(step => step.kind), ['task', 'task', 'contract']);
  assert.equal(empty.format, 'json');
  assert.equal(empty.retry, false);
});

test('previewMessagePlan 标注 role 状态徽标与被忽略条目，真实发送不变', () => {
  const pre = [
    { role: 'system', content: '普通前置' },
    { role: 'accepted', content: '已接受' },
    { role: 'assistant', content: '前置 assistant' },
    { role: 'tool', content: '未知角色' },
    { role: 'system', content: '   ' },
    { role: 'system', content: 123 },
    'not-object',
  ];
  const post = [
    { role: 'system', content: '普通后置' },
    { role: 'accepted', content: '后置 accepted' },
    { role: 'tool', content: '后置未知' },
    { role: 'assistant', content: '前一条 assistant' },
    { role: 'assistant', content: '最后一条预填充\n\n' },
    { role: 'user', content: '' },
  ];
  const plan = previewMessagePlan({ pre, post });
  const preSteps = plan.steps.filter(step => step.kind === 'pre');
  assert.deepEqual(preSteps.map(step => step.badge), ['原样', '模拟已接受 → user', '将降级 system', '未知 → system']);
  assert.deepEqual(preSteps.map(step => step.role), ['system', 'user', 'system', 'system']);
  assert.deepEqual(preSteps.map(step => step.configuredRole), ['system', 'accepted', 'assistant', 'tool']);
  assert.equal(preSteps[1].status, 'accepted');
  assert.equal(preSteps[2].status, 'downgraded');
  assert.match(preSteps[1].content, /^（上一轮回复）已接受/);
  const postSteps = plan.steps.filter(step => step.kind === 'post');
  assert.deepEqual(postSteps.map(step => step.badge), ['原样', '不支持，降级 system', '未知 → system', '将降级 system']);
  assert.deepEqual(postSteps.map(step => step.role), ['system', 'system', 'system', 'system']);
  assert.equal(postSteps[3].configuredRole, 'assistant');
  const prefill = plan.steps.find(step => step.kind === 'prefill');
  assert.equal(prefill.badge, '末尾预填充');
  assert.equal(prefill.status, 'prefill');
  assert.equal(prefill.content, '最后一条预填充\n\n', '预填充尾部空白保留');
  assert.equal(plan.dropped.length, 4);
  assert.deepEqual(plan.dropped.map(entry => [entry.kind, entry.index, entry.reason]), [
    ['pre', 4, 'empty'], ['pre', 5, 'non-string-content'], ['pre', 6, 'not-object'], ['post', 5, 'empty'],
  ]);
  assert.equal(plan.dropped[0].badge, '已忽略（内容为空）');
  assert.equal(plan.dropped[1].badge, '已忽略（类型异常）');
  assert.equal(plan.dropped[2].badge, '已忽略（非对象）');
  assert.equal(plan.dropped[3].badge, '已忽略（内容为空）');

  // 真实发送与预览步骤逐条一致；被忽略项绝不进入消息
  const real = buildMessages({
    system: '（任务说明，运行时填入）', user: '（任务内容，运行时填入）', pre, post,
  });
  assert.deepEqual(plan.steps.map(step => ({ role: step.role, content: step.content })), real);
  assert.equal(real.some(message => message.content === 'not-object' || message.content === 123), false);
  assert.equal(real.filter(message => message.role === 'assistant').length, 1, '只保留最后一条 assistant 预填充');
});

test('previewMessagePlan 超出消息上限时给出 limit.over 提示且不截断预览', () => {
  const pre = Array.from({ length: 7 }, (_, i) => ({ role: 'system', content: `前置${i + 1}` }));
  const plan = previewMessagePlan({ pre, maxMessages: 6 });
  const over = plan.issues.find(issue => issue.code === 'limit.over');
  assert.ok(over, '应提示超出上限');
  assert.equal(over.level, 'warn');
  assert.match(over.message, /前置区有 7 条消息，超出上限 6 条/);
  assert.equal(plan.steps.filter(step => step.kind === 'pre').length, 7, '发送层不截断，预览仍列出全部');
  assert.equal(previewMessagePlan({ pre }).issues.some(issue => issue.code === 'limit.over'), false, '未传上限时不报超限');
  const ok = previewMessagePlan({ pre: pre.slice(0, 6), maxMessages: 6 });
  assert.equal(ok.issues.some(issue => issue.code === 'limit.over'), false);
  const post = Array.from({ length: 8 }, (_, i) => ({ role: 'system', content: `后置${i + 1}` }));
  const overPost = previewMessagePlan({ post, maxMessages: 6 }).issues.find(issue => issue.code === 'limit.over');
  assert.match(overPost.message, /后置区有 8 条消息，超出上限 6 条/);
});

test('describeMessageEntries 给出与预览一致的逐条发送状态徽标', () => {
  const pre = [
    { role: 'system', content: '普通' },
    { role: 'accepted', content: '已接受' },
    { role: 'assistant', content: '前置 assistant' },
    { role: 'tool', content: '未知' },
    { role: 'system', content: '   ' },
  ];
  const post = [
    { role: 'assistant', content: '前一条' },
    { role: 'accepted', content: '后置 accepted' },
    { role: 'user', content: '普通后置' },
    { role: 'assistant', content: '末尾预填充\n\n' },
    { role: 'system', content: 123 },
  ];
  const preEntries = describeMessageEntries('pre', pre);
  const postEntries = describeMessageEntries('post', post);
  assert.deepEqual(preEntries.map(e => e.badge), ['原样', '模拟已接受 → user', '将降级 system', '未知 → system', '已忽略（内容为空）']);
  assert.deepEqual(preEntries.map(e => e.role), ['system', 'user', 'system', 'system', '']);
  assert.equal(preEntries[2].configuredRole, 'assistant');
  assert.deepEqual(postEntries.map(e => e.badge), ['将降级 system', '不支持，降级 system', '原样', '末尾预填充', '已忽略（类型异常）']);
  assert.deepEqual(postEntries.map(e => e.role), ['system', 'system', 'user', 'assistant', '']);
  assert.equal(postEntries[0].status, 'downgraded');
  assert.equal(postEntries[0].configuredRole, 'assistant');
  assert.equal(postEntries[3].status, 'prefill');
  assert.equal(postEntries[3].content, '末尾预填充\n\n', '预填充尾部空白保留');
  assert.equal(pre[2].role, 'assistant', '只读扫描不得改写入参');
  assert.equal(pre[2].content, '前置 assistant');
  // 卡片徽标与预览 steps / dropped 完全一致
  const plan = previewMessagePlan({ pre, post });
  const stepBadges = plan.steps.filter(s => s.kind === 'pre' || s.kind === 'post' || s.kind === 'prefill').map(s => s.badge);
  assert.deepEqual([...preEntries, ...postEntries].filter(e => !e.dropped).map(e => e.badge), stepBadges);
  assert.deepEqual(plan.dropped.map(d => d.badge), [preEntries[4].badge, postEntries[4].badge]);
  assert.deepEqual(describeMessageEntries('other', pre), []);
  assert.deepEqual(describeMessageEntries('pre', null), []);
});

test('describeMessageNote 给出卡片足部短状态且与徽标同源', () => {
  const pre = [
    { role: 'system', content: '普通' },
    { role: 'accepted', content: '已接受' },
    { role: 'assistant', content: '前置 assistant' },
    { role: 'tool', content: '未知' },
    { role: 'system', content: '   ' },
    { role: 'system', content: 123 },
  ];
  const post = [
    { role: 'assistant', content: '前一条' },
    { role: 'accepted', content: '后置 accepted' },
    { role: 'user', content: '普通后置' },
    { role: 'assistant', content: '末尾预填充' },
  ];
  const preNotes = describeMessageEntries('pre', pre).map(describeMessageNote);
  assert.deepEqual(preNotes, [
    '原样发送（system）',
    '实际按 user 发送，自动加「（上一轮回复）」前缀',
    '原为 assistant，降级为 system 发送',
    '原为 tool，降级为 system 发送',
    '不会发送：内容为空',
    '不会发送：内容不是文本',
  ]);
  const postNotes = describeMessageEntries('post', post).map(describeMessageNote);
  assert.deepEqual(postNotes, [
    '原为 assistant，降级为 system 发送',
    '原为 accepted，降级为 system 发送',
    '原样发送（user）',
    '移到请求最末，模型从这里直接续写',
  ]);
  assert.equal(describeMessageNote({ dropped: true, reason: 'not-object' }), '不会发送：条目不是对象');
  assert.equal(describeMessageNote(null), '');
});
