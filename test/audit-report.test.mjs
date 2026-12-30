import test from 'node:test';
import assert from 'node:assert/strict';

import {
  auditStaleness,
  countSeverities,
  describeSources,
  fingerprintEntries,
  hashText,
  hasUnverifiedQuotes,
  mergeAuditReports,
  normalizeAuditReport,
  parseAuditMarkdown,
} from '../src/audit-report.js';
import { AUDIT_SCHEMA } from '../src/audit-prompts.js';

const entries = [
  { uid: 1, name: '港口', content: '潮汐港建于 1873 年，同年开埠。', keys: ['潮汐港'] },
  { uid: 2, name: '灯塔', content: '灯塔在 1901 年建港时点亮。', keys: ['灯塔'] },
  { uid: 3, name: '无关', content: '这一条与冲突无关。', keys: [] },
];

const rawReport = () => ({
  schema: AUDIT_SCHEMA,
  conflicts: [
    {
      id: 'a',
      type: '时间线冲突',
      severity: '严重',
      nature: '显性',
      summary: '建港年份矛盾',
      sources: [
        { uid: 1, name: '港口', quote: '建于 1873 年' },
        { uid: 2, quote: '1901 年建港' },
      ],
      conflict: '同一事件出现两个年份',
      resolution: '保留 A',
      fix_mode: 'select_one',
    },
  ],
  wording: [{ summary: '「繁忙」与「热闹」只是措辞不同', sources: [{ uid: 1, quote: '繁忙' }] }],
  pending: [{ summary: '港口扩建年份', reason: '原文没有给出' }],
});

test('normalizeAuditReport 归一字段、重编号并带来源绑定', () => {
  const report = normalizeAuditReport(rawReport(), { book: '验收世界书', entries, batches: 2 });
  assert.equal(report.schema, AUDIT_SCHEMA);
  assert.equal(report.conflicts.length, 1);
  const [conflict] = report.conflicts;
  assert.equal(conflict.id, '1');
  assert.equal(conflict.sourceId, 'a');
  assert.equal(conflict.severity, '致命', '「严重」应映射为「致命」');
  assert.equal(conflict.nature, '显性');
  assert.equal(conflict.type, '时间线冲突');
  assert.equal(conflict.locatable, true);
  assert.equal(conflict.quoteOk, true);
  assert.equal(conflict.sources[1].name, '灯塔', '缺 name 时用条目名补齐');
  assert.equal(report.meta.book, '验收世界书');
  assert.equal(report.meta.batches, 2);
  assert.deepEqual(Object.keys(report.meta.fingerprint).sort(), ['1', '2'], '只登记涉及条目的指纹');
  assert.equal(report.wording.length, 1);
  assert.equal(report.pending.length, 1);
});

test('uid 不存在或引用被改写时逐项标记，不伪造可跳转', () => {
  const raw = {
    schema: AUDIT_SCHEMA,
    conflicts: [{
      type: '关系冲突',
      severity: '中等',
      summary: '幽灵条目',
      sources: [
        { uid: 999, name: '幽灵', quote: '不存在的原文' },
        { uid: 1, name: '港口', quote: '潮汐港修建于 1873 年' },
      ],
      fix_mode: 'manual',
    }],
  };
  const report = normalizeAuditReport(raw, { book: '验收世界书', entries });
  const [conflict] = report.conflicts;
  assert.equal(conflict.sources[0].uidValid, false);
  assert.equal(conflict.sources[1].uidValid, true);
  assert.equal(conflict.sources[1].quoteVerified, false, '改写过的引用不能被当成原文');
  assert.equal(conflict.locatable, true, '只要有一个来源可定位，仍可发起修复');
  assert.equal(conflict.quoteOk, false);
  assert.equal(hasUnverifiedQuotes(report), true);
  assert.ok(report.warnings.unlocated >= 1);
  assert.ok(report.warnings.unverified >= 1);
});

test('白名单外的类型 / 严重程度 / 修复模式降级并记 warning', () => {
  const raw = {
    schema: AUDIT_SCHEMA,
    conflicts: [{
      type: '逻辑打架',
      severity: '极高',
      nature: '说不清',
      summary: '示例',
      sources: [{ uid: 1, quote: '潮汐港建于 1873 年' }],
      fix_mode: 'auto',
    }],
  };
  const report = normalizeAuditReport(raw, { entries });
  const [conflict] = report.conflicts;
  assert.equal(conflict.type, '其他');
  assert.equal(conflict.severity, '轻微');
  assert.equal(conflict.nature, '潜在');
  assert.equal(conflict.fix_mode, 'manual');
  assert.equal(report.warnings.typeFallback, 1);
  assert.equal(report.warnings.severityFallback, 1);
  assert.equal(report.warnings.natureFallback, 1);
  assert.equal(report.warnings.modeFallback, 1);
});

test('拒绝未知的 schema 版本，避免把旧/新契约当成本版本渲染', () => {
  assert.throws(() => normalizeAuditReport({
    schema: 'worldbook-audit/v2',
    conflicts: [],
  }, { entries }), /版本不受支持/);
});

test('数组输入按降级报告处理并标记 degraded', () => {
  const report = normalizeAuditReport([{ uid: 1, severity: 'danger', issue: '旧式输出' }], { entries });
  assert.equal(report.meta.degraded, true);
  assert.equal(report.conflicts.length, 1);
  assert.equal(report.conflicts[0].severity, '致命');
  assert.equal(report.conflicts[0].type, '其他');
});

test('单元素报告数组按对象展开（parseAIJSON 会把单对象包成数组）', () => {
  const report = normalizeAuditReport([rawReport()], { book: '验收世界书', entries });
  assert.equal(report.meta.degraded, false, '完整报告被包装成数组时不应误判为降级');
  assert.equal(report.conflicts.length, 1);
  assert.equal(report.conflicts[0].type, '时间线冲突');
  assert.equal(report.wording.length, 1);
});

test('空冲突报告是合法结果：显示「未发现矛盾」而不是报错', () => {
  const report = normalizeAuditReport({ schema: AUDIT_SCHEMA, conflicts: [] }, { book: '验收世界书', entries });
  assert.equal(report.conflicts.length, 0);
  assert.deepEqual(countSeverities(report), { 致命: 0, 中等: 0, 轻微: 0 });
});

test('parseAuditMarkdown 降级解析汇总表且不伪造 uid', () => {
  const text = [
    '| # | 类型 | 涉及条目/来源 | 严重程度 | 一句话摘要 |',
    '|---|---|---|---|---|',
    '| 1 | 状态冲突 | 人物-唐小康 与 人物-何雅婷 | 致命 | 两人对同一事件的描述互斥。 |',
    '| 2 | 关系冲突 | 人物-唐小康 | 中等 | 关系描述前后不一致。 |',
  ].join('\n');
  const rows = parseAuditMarkdown(text);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].type, '状态冲突');
  assert.equal(rows[0].severity, '致命');
  assert.equal(rows[0].locatable, false);
  assert.equal(rows[0].degraded, true);
  assert.deepEqual(rows[0].sources, []);
  assert.match(rows[1].conflict, /涉及：人物-唐小康/);
});

test('parseAuditMarkdown 对普通文本与缺少表头的表格返回 null', () => {
  assert.equal(parseAuditMarkdown('这里只是说明文字，没有表格。'), null);
  assert.equal(parseAuditMarkdown('| a | b | c |\n|---|---|---|\n| 1 | 2 | 3 |'), null);
});

test('auditStaleness：切书、涉及条目变更、条目删除都判定失效，无关条目变更不影响', () => {
  const report = normalizeAuditReport(rawReport(), { book: '验收世界书', entries });
  assert.equal(auditStaleness(report, { book: '另一本书', entries }).stale, true);
  assert.match(auditStaleness(report, { book: '另一本书', entries }).reason, /报告来自/);

  const untouched = entries.map(item => ({ ...item }));
  untouched[2].content = '改掉无关条目';
  assert.equal(auditStaleness(report, { book: '验收世界书', entries: untouched }).stale, false);

  const changed = entries.map(item => (item.uid === 1 ? { ...item, content: '港口建于 1999 年。' } : item));
  const changedResult = auditStaleness(report, { book: '验收世界书', entries: changed });
  assert.equal(changedResult.stale, true);
  assert.match(changedResult.reason, /内容已变更/);

  const removed = entries.filter(item => item.uid !== 2);
  const removedResult = auditStaleness(report, { book: '验收世界书', entries: removed });
  assert.equal(removedResult.stale, true);
  assert.match(removedResult.reason, /已删除/);
});

test('mergeAuditReports 保留各批 conflicts / wording / pending 并统一重编号', () => {
  const first = normalizeAuditReport(rawReport(), { book: '验收世界书', entries });
  const second = normalizeAuditReport({
    schema: AUDIT_SCHEMA,
    conflicts: [{
      type: '状态冲突', severity: '中等', summary: '第二批冲突',
      sources: [{ uid: 2, quote: '1901 年建港' }], fix_mode: 'manual',
    }],
    pending: [{ summary: '第二批待确认' }],
  }, { book: '验收世界书', entries });

  const merged = mergeAuditReports([first, second], { book: '验收世界书', entries, batches: 2 });
  assert.equal(merged.conflicts.length, 2);
  assert.deepEqual(merged.conflicts.map(conflict => conflict.id), ['1', '2'], '合并后必须统一重编号');
  assert.equal(merged.wording.length, 1, '措辞差异不能在合并时丢失');
  assert.equal(merged.pending.length, 2, '待确认不能在合并时丢失');
  assert.equal(merged.meta.batches, 2);
});

test('指纹与摘要工具保持稳定', () => {
  assert.equal(hashText('abc'), hashText('abc'));
  assert.notEqual(hashText('abc'), hashText('abd'));
  assert.deepEqual(fingerprintEntries([{ uid: 1, name: 'a', content: 'b' }]), { 1: hashText('a\n\non\nb') });
  // 送审视图包含 keys 与 enabled：只改关键词或启停也必须让审查报告失效
  assert.notEqual(
    fingerprintEntries([{ uid: 1, name: 'a', content: 'b', keys: ['港口'] }])[1],
    fingerprintEntries([{ uid: 1, name: 'a', content: 'b', keys: ['灯塔'] }])[1],
  );
  assert.notEqual(
    fingerprintEntries([{ uid: 1, name: 'a', content: 'b', enabled: true }])[1],
    fingerprintEntries([{ uid: 1, name: 'a', content: 'b', enabled: false }])[1],
  );

  const report = normalizeAuditReport(rawReport(), { book: '验收世界书', entries });
  assert.deepEqual(countSeverities(report), { 致命: 1, 中等: 0, 轻微: 0 });
  assert.equal(describeSources(report.conflicts[0]), '《港口》 / 《灯塔》');
});

test('归一化容错：类型空白、严格 uid、合并告警累加', () => {
  const entries = [{ uid: 1, name: '港口', content: '潮汐港灯火通明' }];
  const report = normalizeAuditReport({
    conflicts: [{
      type: '能力 / 规则冲突', severity: '致命（硬冲突）', nature: '显性',
      sources: [{ uid: 1, quote: '潮汐港灯火通明' }, { uid: false, quote: '伪造' }, { uid: [], quote: '伪造' }],
    }],
    wording: [], pending: [],
  }, { book: '测试书', entries });
  assert.equal(report.conflicts[0].type, '能力/规则冲突');
  assert.equal(report.conflicts[0].severity, '致命');
  assert.equal(report.conflicts[0].sources.length, 3);
  assert.equal(report.conflicts[0].sources[0].uidValid, true);
  assert.equal(report.conflicts[0].sources[1].uidValid, false, 'false 不得被宽松转成 uid 0');
  assert.equal(report.conflicts[0].sources[2].uidValid, false, '[] 不得被宽松转成 uid 0');

  const first = normalizeAuditReport({ conflicts: [{ type: '专名不一致', severity: '未知级别' }], wording: [], pending: [] }, { book: '测试书', entries });
  const second = normalizeAuditReport({ conflicts: [{ type: '状态冲突', severity: '致命' }], wording: [], pending: [] }, { book: '测试书', entries });
  const merged = mergeAuditReports([first, second], { book: '测试书', entries });
  assert.equal(first.warnings.severityFallback, 1);
  assert.equal(merged.warnings.severityFallback, 1, '分批合并不得丢掉各批告警');
  assert.equal(merged.warnings.typeFallback, 0, '兜底类型「其他」不应重复计入 fallback');
  assert.equal(merged.conflicts[0].sourceId, '1', '合并后应保留原批次来源 id');
});

test('parseAuditMarkdown：严重程度包含匹配与转义竖线', () => {
  const rows = parseAuditMarkdown([
    '| # | 类型 | 严重程度 | 摘要 |',
    '|---|---|---|---|',
    '| 1 | 状态冲突 | 致命（硬冲突） | 甲\\|乙 描述矛盾 |',
  ].join('\n'));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].severity, '致命');
  assert.equal(rows[0].summary, '甲|乙 描述矛盾');
});
