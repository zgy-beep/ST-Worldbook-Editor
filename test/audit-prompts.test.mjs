import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditBudgetFor,
  AUDIT_BATCH_CHARS,
  AUDIT_ENTRY_CHARS,
  AUDIT_PRESETS,
  AUDIT_SCHEMA,
  AUDIT_TYPES,
  AUDIT_SYSTEM,
  DEFAULT_AUDIT_PROMPT,
  auditEntryView,
  batchAuditEntries,
  buildAuditUser,
  buildFixUser,
  canUseDirection,
} from '../src/audit-prompts.js';

const entry = (uid, name, content, extra = {}) => ({
  uid, name, content, keys: [`关键词${uid}`], enabled: true, ...extra,
});

test('buildAuditUser 带上范围、uid、关键词、正文与用户审查规则', () => {
  const user = buildAuditUser({
    book: '验收世界书',
    entries: [entry(1, '港口', '潮汐港是一座繁忙的港口。'), entry(2, '灯塔', '灯塔建于 1873 年。')],
    requirement: '只找时间线矛盾',
    scopeLabel: '整本世界书',
  });
  assert.match(user, /【审查范围】整本世界书；本批 2 条/);
  assert.match(user, /【当前世界书】《验收世界书》/);
  assert.match(user, /\[UID:1\]《港口》/);
  assert.match(user, /关键词：关键词1/);
  assert.match(user, /灯塔建于 1873 年。/);
  assert.match(user, /【用户审查规则】\n只找时间线矛盾/);
});

test('buildAuditUser 在分批与截断时给出可见说明，不静默省略', () => {
  const long = '甲'.repeat(AUDIT_ENTRY_CHARS + 50);
  const user = buildAuditUser({
    entries: [entry(1, '超长条目', long)],
    batch: 2,
    batches: 3,
  });
  assert.match(user, /第 2\/3 批（分批审查后由程序汇总）/);
  assert.match(user, /【截断说明】本批有 1 条正文超过/);
  assert.match(user, /以下不是全文/);
  assert.match(user, new RegExp(DEFAULT_AUDIT_PROMPT.split('\n')[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  // 截断只影响送审副本，原条目不能被改动
  assert.equal(long.length, AUDIT_ENTRY_CHARS + 50);
});

test('buildAuditUser 只有声明包含角色卡时才注入卡面字段', () => {
  const character = {
    name: '唐小康',
    description: '港务局职员',
    personality: '谨慎',
    scenario: '雨季',
    firstMessage: '你终于来了。',
    alternateGreetings: ['备选开场'],
  };
  const without = buildAuditUser({ entries: [entry(1, '港口', '正文')], character });
  assert.doesNotMatch(without, /角色卡（只读审查来源/);

  const withCard = buildAuditUser({ entries: [entry(1, '港口', '正文')], character, includeCharacter: true });
  assert.match(withCard, /【角色卡（只读审查来源；本任务不得修改角色卡或 greeting）】/);
  assert.match(withCard, /名称：唐小康/);
  assert.match(withCard, /首条 greeting：你终于来了。/);
  assert.match(withCard, /备选 greeting（1 条）/);
});

test('batchAuditEntries 按预算拆批且一条不丢', () => {
  const entries = Array.from({ length: 7 }, (_, i) => entry(i + 1, `条目${i + 1}`, '正'.repeat(300)));
  const batches = batchAuditEntries(entries, 700);
  assert.ok(batches.length > 1, '预算不足时应拆成多批');
  assert.equal(batches.flat().length, entries.length, '拆分不得丢条目');
  assert.deepEqual([...new Set(batches.flat().map(item => item.uid))].sort(), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(batchAuditEntries([], AUDIT_BATCH_CHARS).length, 0);
});

test('auditEntryView 保留 uid 原始类型并把超长正文截断', () => {
  const view = auditEntryView(entry('7', '标题', 'x'.repeat(AUDIT_ENTRY_CHARS + 1)));
  assert.equal(view.uid, '7');
  assert.equal(view.truncated, true);
  assert.equal(view.content.length, AUDIT_ENTRY_CHARS);
  assert.equal(auditEntryView({ uid: 1 }).name, '（无标题）');
});

test('buildFixUser 拒绝无 uid 与条目已消失的冲突', () => {
  assert.throws(() => buildFixUser({ conflict: { sources: [] }, entries: [entry(1, '港口', '正文')] }), /没有可定位的 uid/);
  assert.throws(() => buildFixUser({
    conflict: { sources: [{ uid: 9, name: '幽灵' }] },
    entries: [entry(1, '港口', '正文')],
  }), /涉及条目已不存在/);
});

test('buildFixUser 带证据、方向、涉及条目与输出字段约束', () => {
  const conflict = {
    type: '时间线冲突',
    severity: '致命',
    nature: '显性',
    summary: '建港年份矛盾',
    conflict: '一条说 1873，一条说 1901',
    resolution: '保留 A / 保留 B',
    sources: [
      { uid: 1, name: '港口', quote: '建于 1873 年' },
      { uid: 2, name: '灯塔', quote: '1901 年建港' },
    ],
  };
  const user = buildFixUser({
    conflict,
    entries: [entry(1, '港口', '港口建于 1873 年。'), entry(2, '灯塔', '1901 年建港。'), entry(3, '无关', '别动我')],
    direction: 'keep_a',
    allowFields: ['content', 'keys'],
  });
  assert.match(user, /陈述 A（UID:1《港口》）：建于 1873 年/);
  assert.match(user, /陈述 B（UID:2《灯塔》）：1901 年建港/);
  assert.match(user, /为何冲突：一条说 1873，一条说 1901/);
  assert.match(user, /保留 A（以 A 为准改写 B）/);
  assert.match(user, /只修改报告项涉及的条目（UID: 1、2）/);
  assert.match(user, /只允许这些字段：content、keys/);
  assert.doesNotMatch(user, /别动我/, '未涉及的条目不应进入修复请求');
});

test('buildFixUser 自定义方向要带用户指令原文', () => {
  const user = buildFixUser({
    conflict: { sources: [{ uid: 1, name: '港口' }] },
    entries: [entry(1, '港口', '正文')],
    direction: 'custom',
    customInstruction: '统一改成「潮汐港」这一称呼',
  });
  assert.match(user, /用户自定义指令：统一改成「潮汐港」这一称呼/);
});

test('canUseDirection：保留 A/B 需要两个来源，多选修复只允许改写与自定义', () => {
  const one = { sources: [{ uid: 1 }, { uid: null }] };
  const two = { sources: [{ uid: 1 }, { uid: 2 }] };
  assert.equal(canUseDirection(one, 'keep_a'), false);
  assert.equal(canUseDirection(two, 'keep_a'), true);
  assert.equal(canUseDirection(two, 'rewrite'), true);
  assert.equal(canUseDirection(two, 'keep_a', { multi: true }), false);
  assert.equal(canUseDirection(two, 'rewrite', { multi: true }), true);
  assert.equal(canUseDirection(two, 'unknown'), false);
});

test('默认审查规则覆盖 7 个检查维度与判定规则，且不写输出格式', () => {
  for (const word of AUDIT_TYPES) {
    assert.ok(DEFAULT_AUDIT_PROMPT.includes(word), `默认规则缺少维度：${word}`);
  }
  for (const word of ['不能同时为真', '未提及', '显性', '潜在', '待确认']) {
    assert.ok(DEFAULT_AUDIT_PROMPT.includes(word), `默认规则缺少判定规则：${word}`);
  }
  // 输出格式由 AUDIT_SYSTEM 固定；默认规则里出现 Markdown 表格会让模型跑偏
  assert.doesNotMatch(DEFAULT_AUDIT_PROMPT, /^\|.*\|$/m);
  assert.doesNotMatch(DEFAULT_AUDIT_PROMPT, /"conflicts"\s*:/);
});

test('AUDIT_PRESETS 提供通用 / 时间线 / 角色卡三套规则，且都强调只读', () => {
  assert.deepEqual(AUDIT_PRESETS.map(preset => preset.key), ['general', 'timeline', 'character']);
  assert.equal(AUDIT_PRESETS[0].prompt, DEFAULT_AUDIT_PROMPT);
  assert.match(AUDIT_PRESETS[1].prompt, /时间线与年龄/);
  assert.match(AUDIT_PRESETS[2].prompt, /角色卡/);
  assert.match(AUDIT_PRESETS[2].prompt, /不得要求修改角色卡/);
  for (const preset of AUDIT_PRESETS) {
    assert.ok(preset.label && preset.prompt.length > 20, `预设不完整：${preset.key}`);
  }
});

test('审查系统提示固定契约版本与白名单，避免与前端校验漂移', () => {
  assert.match(AUDIT_SYSTEM, new RegExp(AUDIT_SCHEMA));
  for (const word of ['致命', '中等', '轻微', '显性', '潜在', 'replace', 'select_one', 'manual']) {
    assert.ok(AUDIT_SYSTEM.includes(word), `契约缺少 ${word}`);
  }
  assert.match(AUDIT_SYSTEM, /只读/);
  assert.match(AUDIT_SYSTEM, /引用必须逐字/);
});

test('审查与修复都以次元世界审查员身份进入，避免被上游按现实内容审核', () => {
  for (const keyword of ['次元世界框架', '设定审查员', '不要用现实世界的规则', 'alternate dimension', 'Judge consistency only within this dimension']) {
    assert.ok(AUDIT_SYSTEM.includes(keyword), `system 缺少次元世界框架：${keyword}`);
  }
  const auditUser = buildAuditUser({ entries: [entry(1, '港口', '正文')] });
  assert.match(auditUser, /^【次元世界】当前次元：/);
  assert.match(auditUser, /你已以审查员身份进入该次元世界/);
  const fixUser = buildFixUser({
    conflict: { sources: [{ uid: 1, name: '港口' }] },
    entries: [entry(1, '港口', '正文')],
  });
  assert.match(fixUser, /^【次元世界】你已在该次元世界内执行修复/);
  // 默认规则也强调次元世界内部逻辑
  assert.match(DEFAULT_AUDIT_PROMPT, /你已在次元世界内/);
});

test('0.37.0 审查分批预算按最大输出 tokens 自适应', () => {
  assert.equal(auditBudgetFor(16384), 24000);
  assert.equal(auditBudgetFor(4096), 6144);
  assert.equal(auditBudgetFor(8000), 12000);
  assert.equal(auditBudgetFor(undefined), AUDIT_BATCH_CHARS);
  assert.equal(auditBudgetFor(0), AUDIT_BATCH_CHARS);
  assert.equal(auditBudgetFor(-100), AUDIT_BATCH_CHARS);
  assert.equal(auditBudgetFor(Number.NaN), AUDIT_BATCH_CHARS);
});
