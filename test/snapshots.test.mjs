import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { buildEntrySnapshot, buildRollbackPatches, pushEntrySnapshot, sanitizeEntrySnapshots, ENTRY_SNAPSHOTS_MAX } from '../src/snapshots.js';

test('0.39.0 快照构造：只取可回滚字段，空列表返回 null', () => {
  const snap = buildEntrySnapshot('书A', [{ uid: 1, name: '港口', content: '正文', keys: [] , extra: 'x', strategy: { keys: ['潮汐港'] } }, { uid: 2, key: ['a', 'b'], content: 'c' }], '审查修复', 'snap:x', 1700000000000);
  assert.equal(snap.id, 'snap:x');
  assert.equal(snap.book, '书A');
  assert.equal(snap.source, '审查修复');
  assert.equal(snap.entries[0].uid, 1);
  assert.equal(snap.entries[0].content, '正文');
  assert.deepEqual(snap.entries[0].keys, []);
  assert.deepEqual(snap.entries[1].keys, ['a', 'b']);
  assert.equal(buildEntrySnapshot('书A', [], '审查修复'), null);
  assert.equal(buildEntrySnapshot('书A', null, '审查修复'), null);
});

test('0.39.0 清洗：形状过滤 + 上限 + 字段截断', () => {
  const dirty = [
    null, 'x', { id: '', book: 'b', entries: [{ uid: 1 }] },
    { id: 'ok1', book: 'b', at: -5, source: 123, entries: [{ uid: 1, name: 1, content: 2 }] },
    { id: 'ok2'.repeat(40), book: 'b', entries: [{ uid: 2 }, null, 'x'] },
    { id: 'bad', book: 'b', entries: [] },
    { id: 'bad2', book: 'b', entries: [null, 'x'] },
  ];
  const clean = sanitizeEntrySnapshots(dirty);
  assert.equal(clean.length, 2);
  assert.equal(clean[0].id, 'ok1');
  assert.equal(clean[1].id.length, 64, '超长 id 应截断');
  assert.equal(clean[0].at, 0);
  assert.equal(clean[0].source, '');
  assert.equal(clean[0].entries[0].name, '');
  assert.equal(clean[1].entries.length, 1, '非对象条目应被剔除');
  assert.deepEqual(sanitizeEntrySnapshots(undefined), []);
});

test('0.39.0 历史上限：新在前、最旧丢弃', () => {
  const one = buildEntrySnapshot('b', [{ uid: 1, name: 'n', content: 'c', keys: [] }], '审查修复', 's1', 1);
  const two = buildEntrySnapshot('b', [{ uid: 2, name: 'n', content: 'c', keys: [] }], '审查修复', 's2', 2);
  let history = pushEntrySnapshot([], one);
  history = pushEntrySnapshot(history, two);
  assert.equal(history.length, 2);
  assert.equal(history[0].id, 's2');
  let full = [];
  for (let i = 0; i < ENTRY_SNAPSHOTS_MAX + 3; i++) full = pushEntrySnapshot(full, buildEntrySnapshot('b', [{ uid: i, name: '', content: '', keys: [] }], 'x', 's' + i, i));
  assert.equal(full.length, ENTRY_SNAPSHOTS_MAX);
  assert.equal(full[0].id, 's' + (ENTRY_SNAPSHOTS_MAX + 2));
});

test('0.39.0 回滚补丁：空字段不写入', () => {
  const snap = buildEntrySnapshot('b', [{ uid: 1, name: '', content: '', keys: [] }, { uid: 2, name: '港口', content: '正文', keys: ['潮汐港'] }], '审查修复', 's1', 1);
  const patches = buildRollbackPatches(snap);
  assert.equal(patches.length, 2);
  assert.deepEqual(patches[0], { uid: 1 });
  assert.deepEqual(patches[1], { uid: 2, name: '港口', content: '正文', key: ['潮汐港'] });
  assert.deepEqual(buildRollbackPatches(null), []);
  assert.deepEqual(buildRollbackPatches({ id: 'x', book: 'b', entries: 'bad' }), []);
});
