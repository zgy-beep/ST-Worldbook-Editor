/**
 * 世界书编辑器 · 并发限流池（零运行时依赖）。
 *
 * 责任边界：
 * - 只负责任务的并发上限与结果按序收集，不感知 AI / 世界书业务；
 * - 每个任务的失败都被捕获为 `{ ok: false, error }`，不让单批失败炸掉整轮；
 * - `shouldStop` 在每次取任务前检查，取消 / 切书后未开始的任务不再执行。
 */

/** 并发数白名单化：非有限数 / 越界一律收敛到 1–5。 */
export function clampConcurrency(value, { min = 1, max = 5 } = {}) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

/**
 * 并发执行异步任务池，结果按任务顺序返回。
 * @param {Array<() => Promise<any>>} factories 每项是一个任务工厂（调用才执行）
 * @param {number} limit 同时进行的任务数上限
 * @param {{ shouldStop?: () => boolean }} [options] 每次取任务前检查；返回 true 时剩余任务不再开始
 * @returns {Promise<{ results: Array<{ ok: true, value: any } | { ok: false, error: any } | null>, stopped: boolean }>}
 *   results 与输入等长：执行成功 `{ ok: true, value }`，失败 `{ ok: false, error }`，未执行（已停止）为 null。
 */
export async function runPool(factories, limit, { shouldStop = null } = {}) {
  const list = Array.isArray(factories) ? factories : [];
  const cap = clampConcurrency(limit);
  const results = new Array(list.length).fill(null);
  let next = 0;
  let stopped = false;
  async function worker() {
    for (;;) {
      if (shouldStop && shouldStop()) { stopped = true; return; }
      const i = next;
      if (i >= list.length) return;
      next += 1;
      try {
        results[i] = { ok: true, value: await list[i](i) };
      } catch (error) {
        results[i] = { ok: false, error };
      }
    }
  }
  const workers = [];
  for (let i = 0; i < Math.min(cap, list.length); i++) workers.push(worker());
  await Promise.all(workers);
  return { results, stopped };
}
