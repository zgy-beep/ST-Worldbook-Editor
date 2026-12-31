import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { clampConcurrency, runPool } from '../src/concurrency.js';

const delay = ms => new Promise(r => setTimeout(r, ms));

test('0.37.0 并发池：结果按任务顺序收集', async () => {
  const order = [];
  const { results, stopped } = await runPool([
    async () => { await delay(30); order.push('a'); return 'A'; },
    async () => { await delay(10); order.push('b'); return 'B'; },
    async () => { order.push('c'); return 'C'; },
  ], 3);
  assert.equal(stopped, false);
  assert.deepEqual(order, ['c', 'b', 'a']);
  assert.deepEqual(results.map(r => r.value), ['A', 'B', 'C']);
  assert.ok(results.every(r => r.ok));
});

test('0.37.0 并发池：同时运行数不超过上限', async () => {
  let running = 0, peak = 0;
  const factories = Array.from({ length: 10 }, () => async () => {
    running += 1; peak = Math.max(peak, running);
    await delay(15);
    running -= 1;
    return 1;
  });
  const { results } = await runPool(factories, 2);
  assert.equal(peak, 2, '峰值并发应为 2');
  assert.equal(results.length, 10);
  assert.ok(results.every(r => r.ok));
});

test('0.37.0 并发池：单任务失败不炸整轮，错误按位收集', async () => {
  const boom = new Error('boom');
  const { results } = await runPool([
    async () => 1,
    async () => { throw boom; },
    async () => 3,
  ], 2);
  assert.equal(results[0].ok, true);
  assert.equal(results[1].ok, false);
  assert.equal(results[1].error, boom);
  assert.equal(results[2].ok, true);
});

test('0.37.0 并发池：shouldStop 后剩余任务不再执行且标记 stopped', async () => {
  let started = 0;
  const { results, stopped } = await runPool(
    Array.from({ length: 5 }, () => async () => { started += 1; await delay(10); return started; }),
    1,
    { shouldStop: () => started >= 2 },
  );
  assert.equal(stopped, true);
  assert.ok(started <= 3, `实际启动 ${started} 个`);
  const executed = results.filter(r => r && r.ok).length;
  assert.equal(executed, started);
  assert.ok(results.some(r => r === null), '未执行的任务应为 null');
});

test('0.37.0 并发池：空任务与非法并发数', async () => {
  const empty = await runPool([], 3);
  assert.deepEqual(empty.results, []);
  assert.equal(empty.stopped, false);
  const { results } = await runPool([async () => 'x'], 99);
  assert.equal(results[0].value, 'x');
  const { results: r2 } = await runPool([async () => 'y'], Number.NaN);
  assert.equal(r2[0].value, 'y');
});

test('0.37.0 clampConcurrency：越界 / 非法收敛到 1–5', () => {
  assert.equal(clampConcurrency(3), 3);
  assert.equal(clampConcurrency(1), 1);
  assert.equal(clampConcurrency(5), 5);
  assert.equal(clampConcurrency(0), 1);
  assert.equal(clampConcurrency(-2), 1);
  assert.equal(clampConcurrency(99), 5);
  assert.equal(clampConcurrency(Number.NaN), 1);
  assert.equal(clampConcurrency(undefined), 1);
  assert.equal(clampConcurrency(2.7), 3);
});
