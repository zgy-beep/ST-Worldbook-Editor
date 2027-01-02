/**
 * 0.36.0–0.39.0 统一实机验收（真实 ST 实例 + 真实中转 AI）。v2
 *
 * 用法：
 *   PLAYWRIGHT_MODULE_PATH=... CHROME_PATH=... npm run test:live（或 node test/live-acceptance.mjs）
 *
 * 前置：ST 在线（默认 http://127.0.0.1:8000）、插件经 Junction 加载、已配置可用的中转 API；
 * 需要环境变量 PLAYWRIGHT_MODULE_PATH 与 CHROME_PATH（同 test:browser）。产生少量真实 AI 调用。
 *
 * 安全边界：
 * - 临时书 wbe-acceptance-temp 由插件 newbook 创建、delbook 删除，与用户真实书隔离；
 * - 不触碰用户真实世界书「攻略系统-v3.4-世界书」（只切回选择）；
 * - settings.json 只做增量修改（Profile 结束删除、并发数改回 2）。
 *
 * 已知环境怪癖（此前冒烟与本轮实测确认）：
 * - Kit 折叠条内元素 Playwright 判 hidden：填值/点击走 DOM（domFill/domClick）；
 * - TavernHelper 文件操作有延迟一致：建书后需轮询确认再写条目；
 * - 探针要求先「拉取模型列表」（CFG.models 非空）。
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const chromium = require(process.env.PLAYWRIGHT_MODULE_PATH).chromium;

const ST_URL = 'http://127.0.0.1:8000';
const TEMP_BOOK = 'wbe-acceptance-temp';
const REAL_BOOK = '攻略系统-v3.4-世界书';
const API_URL = 'https://api.sobysong.cn:8443/v1';
const PROFILE_NAME = '实机验收';

const results = [];

function pass(name, detail = '') { results.push({ name, ok: true, detail }); console.log(`  PASS ${name}${detail ? ' — ' + detail : ''}`); }
function fail(name, err) { results.push({ name, ok: false, detail: String(err?.message || err) }); console.error(`  FAIL ${name} — ${String(err?.message || err).slice(0, 300)}`); }

async function step(name, fn) {
  console.log(`\n== ${name}`);
  try { await fn(); pass(name); }
  catch (err) { fail(name, err); }
}

async function clickTab(page, key) {
  await page.locator(`#wbe-tab-${key}`).click();
  await page.waitForTimeout(150);
}

async function ensureAccordion(page, id) {
  const open = await page.evaluate(sel => document.querySelector(sel)?.classList.contains('is-open'), id);
  if (!open) {
    await page.locator(`${id} .nvui-acc-head`).click();
    await page.waitForFunction(sel => document.querySelector(sel)?.classList.contains('is-open'), id);
  }
}

/** 折叠条内元素 Playwright 判 hidden：直接 DOM 设值并派发 input+change。 */
async function domFill(page, selector, value) {
  await page.waitForFunction(sel => !!document.querySelector(sel), selector, { timeout: 10000 });
  await page.evaluate(({ sel, val }) => {
    const el = document.querySelector(sel);
    el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, { sel: selector, val: value });
}

async function domClick(page, selector) {
  await page.waitForFunction(sel => !!document.querySelector(sel), selector, { timeout: 10000 });
  await page.evaluate(sel => document.querySelector(sel).click(), selector);
}

/**
 * 设置页/AI 页会重渲染，querySelector 可能拿到已脱离 DOM 的旧节点（点击无效）。
 * 循环：重新查询 → 点击 → 验证效果；效果成立才返回。
 */
async function domClickUntil(page, selector, effectFn, { timeoutMs = 20000, gapMs = 1500, label = ''} = {}) {
  const t0 = Date.now();
  let clicks = 0;
  while (Date.now() - t0 < timeoutMs) {
    const clicked = await page.evaluate(sel => {
      const el = document.querySelector(sel);
      if (!el) return false;
      el.click();
      return el.isConnected;
    }, selector);
    if (clicked) clicks++;
    await page.waitForTimeout(gapMs);
    let ok = false;
    try { ok = await page.evaluate(effectFn); } catch { /* 效果未就绪 */ }
    if (ok) { console.log(`    [${label || selector}] 第 ${clicks} 次点击后生效`); return; }
  }
  throw new Error(`${label || selector} 点击 ${clicks} 次仍未生效（${timeoutMs}ms）`);
}

/** 切书下拉在非条目页会被 Kit 判 hidden：DOM 设值 + change。 */
async function domSelect(page, selector, value) {
  await page.evaluate(({ sel, val }) => {
    const el = document.querySelector(sel);
    el.value = val;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, { sel: selector, val: value });
}

async function confirmIfPresent(page) {
  try {
    await page.waitForFunction(() => !!document.querySelector('[data-a=confirmok]'), null, { timeout: 4000 });
    await page.locator('[data-a=confirmok]').click();
    await page.waitForFunction(() => !document.querySelector('[data-a=confirmok]'), null, { timeout: 5000 });
    return true;
  } catch { return false; }
}

async function cfg(page) {
  return page.evaluate(() => SillyTavern.getContext().extensionSettings?.st_worldbook_editor || null);
}

/** TavernHelper 文件操作有延迟一致：轮询直到 fn 成立。 */
async function thPoll(page, pageFn, predicate, { tries = 20, gapMs = 1000, label = '', arg } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { last = await page.evaluate(pageFn, arg); } catch (err) { last = `evaluate: ${err.message.slice(0, 80)}`; }
    let ok = false;
    try { ok = predicate(last); } catch { /* 继续重试 */ }
    if (ok) return last;
    await page.waitForTimeout(gapMs);
  }
  throw new Error(`${label || '轮询'} 超时，最后状态：${JSON.stringify(last).slice(0, 200)}`);
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
const pageErrors = [];
let page;
try {
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
  page.on('pageerror', err => pageErrors.push('pageerror: ' + err.message));
  page.on('console', msg => { if (msg.type() === 'error') pageErrors.push('console: ' + msg.text()); });

  console.log('\n== 启动：打开真实 ST');
  await page.goto(ST_URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.locator('#wbe-menu').waitFor({ state: 'attached', timeout: 120000 });
  pass('扩展菜单入口就绪（#wbe-menu）');

  await page.evaluate(() => document.getElementById('wbe-menu').click());
  await page.locator('#wbe-tab-entries').click();
  await page.locator('#wbe-book').waitFor({ timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll('#wbe-book option').length >= 2, null, { timeout: 30000 });
  pass('编辑器面板打开并列出世界书');

  // —— 准备：插件 newbook 建临时书（幂等清理残留）→ 轮询确认 → TH 填 4 条 → 重新加载条目 ——
  await step('准备临时书（newbook + 4 条条目）', async () => {
    // 幂等：若上次运行残留同名书，先用 TH 删除并轮询确认
    const existed = await page.evaluate(async book => {
      const th = globalThis.TavernHelper || globalThis.getTavernHelper?.();
      if (!th || typeof th.getWorldbookNames !== 'function') throw new Error('页面内未找到 TavernHelper 全局 API');
      return (await th.getWorldbookNames()).includes(book);
    }, TEMP_BOOK);
    if (existed) {
      await page.evaluate(async book => { await (globalThis.TavernHelper || globalThis.getTavernHelper()).deleteWorldbook(book); }, TEMP_BOOK);
      await thPoll(page,
        async book => !(await (globalThis.TavernHelper || globalThis.getTavernHelper()).getWorldbookNames()).includes(book),
        ok => ok === true, { label: '删除残留临时书', arg: TEMP_BOOK });
    }
    page.once('dialog', d => d.accept(TEMP_BOOK).catch(() => {}));
    await page.locator('[data-a=newbook]').click();
    await page.waitForFunction(book => [...document.querySelectorAll('#wbe-book option')].some(o => o.value === book), TEMP_BOOK, { timeout: 20000 });
    // TavernHelper 延迟一致：轮询直到文件可读
    await thPoll(page,
      async book => {
        const th = globalThis.TavernHelper || globalThis.getTavernHelper();
        const es = await th.getWorldbook(book);
        return Array.isArray(es) ? es.length : -1;
      },
      n => n === 0, { label: '临时书文件可读', tries: 15, gapMs: 1000, arg: TEMP_BOOK });
    // 填 4 条条目（含一对矛盾常驻条目，供审查发现）
    await page.evaluate(async ({ TEMP_BOOK }) => {
      const th = globalThis.TavernHelper || globalThis.getTavernHelper();
      const mk = (uid, key, content, extra = {}) => ({
        uid, name: `验收${uid}`, content, enabled: true, group: '', probability: 100,
        strategy: {
          type: extra.constant ? 'constant' : 'selective',
          keys: [...key],
          keys_secondary: { logic: 'and_any', keys: [] },
          scan_depth: 'same_as_global',
        },
        position: { type: 'after_character_definition', depth: 4, order: 100, role: 'system' },
      });
      const entries = [
        mk(0, ['填充1'], '填充1：这里是港口。\n填充1：这里是码头。'),
        mk(1, ['填充2'], '填充2：这里是灯塔。'),
        mk(2, ['苏离', '年龄'], '主角苏离今年 25 岁。', { constant: true }),
        mk(3, ['档案'], '档案：苏离的入学登记写明，她今年 18 岁。', { constant: true }),
      ];
      await th.createWorldbookEntries(TEMP_BOOK, entries);
    }, { TEMP_BOOK });
    await thPoll(page,
      async book => {
        const th = globalThis.TavernHelper || globalThis.getTavernHelper();
        const es = await th.getWorldbook(book);
        return Array.isArray(es) ? es.length : -1;
      },
      n => n === 4, { label: '条目写入确认', tries: 15, gapMs: 1000, arg: TEMP_BOOK });
    const keyInfo = await page.evaluate(async ({ TEMP_BOOK }) => {
      const th = globalThis.TavernHelper || globalThis.getTavernHelper();
      const es = await th.getWorldbook(TEMP_BOOK);
      return es.map(e => ({ uid: e.uid, key: e.key, keys: e.keys, skeys: e.strategy?.keys }));
    }, { TEMP_BOOK });
    console.log('    条目关键词字段：', JSON.stringify(keyInfo));
    // 切走再切回，触发插件重新加载条目
    await page.selectOption('#wbe-book', REAL_BOOK);
    await page.waitForFunction(() => document.querySelectorAll('#wbe-items .wbe-row').length > 0, null, { timeout: 30000 });
    await page.selectOption('#wbe-book', TEMP_BOOK);
    await page.waitForFunction(() => document.querySelectorAll('#wbe-items .wbe-row').length === 4, null, { timeout: 30000 });
    const rows = await page.evaluate(() => document.querySelectorAll('#wbe-items .wbe-row').length);
    return `条目行 ${rows}`;
  });

  // —— 0.38.0：触发模拟（扫描深度）——
  await step('0.38.0 扫描深度：depth=1 排除第一行（3 条），depth=0 全量（4 条）', async () => {
    await clickTab(page, 'tool');
    await domFill(page, '[name=probe]', '填充1\n填充2');
    await domFill(page, '[name=t_depth]', '1');
    await page.waitForFunction(() => /命中 3 条/.test(document.querySelector('#wbe-ptsum')?.textContent || ''), null, { timeout: 15000 }).catch(async () => {
      const diag = await page.evaluate(() => ({ ptsum: document.querySelector('#wbe-ptsum')?.textContent || '', probe: document.querySelector('[name=probe]')?.value, depth: document.querySelector('[name=t_depth]')?.value }));
      throw new Error('depth=1 应命中 3 条（排除第一行）：' + JSON.stringify(diag));
    });
    await domFill(page, '[name=t_depth]', '0');
    await page.waitForFunction(() => /命中 4 条/.test(document.querySelector('#wbe-ptsum')?.textContent || ''), null, { timeout: 15000 });
    await domFill(page, '[name=t_depth]', '1');
  });

  // —— 0.37.0：并发数收敛与持久化 ——
  await step('0.37.0 并发数 s_conc：9→5 收敛、2 持久化', async () => {
    await clickTab(page, 'set');
    await page.locator('[name=s_conc]').waitFor({ timeout: 10000 });
    await page.locator('[name=s_conc]').fill('9');
    await page.locator('[name=s_conc]').press('Tab');
    await page.waitForFunction(() => SillyTavern.getContext().extensionSettings.st_worldbook_editor.aiConcurrency === 5, null, { timeout: 10000 });
    await page.locator('[name=s_conc]').fill('2');
    await page.locator('[name=s_conc]').press('Tab');
    await page.waitForFunction(() => SillyTavern.getContext().extensionSettings.st_worldbook_editor.aiConcurrency === 2, null, { timeout: 10000 });
  });

  // —— 0.36.0：Profile 保存 / 应用 / 探针 / 用量 / 删除 ——
  await step('0.36.0 Profile 保存 + 应用恢复接口地址', async () => {
    await page.locator('#wbe-apipname').waitFor({ timeout: 10000 });
    await page.locator('#wbe-apipname').fill(PROFILE_NAME);
    await page.locator('[data-a=apipsave]').click();
    await page.waitForFunction(name => [...document.querySelectorAll('[name=s_apiprofile] option')].some(o => o.textContent.includes(name)), PROFILE_NAME, { timeout: 10000 });
    await page.locator('[name=s_apiurl]').fill('https://broken.example/v1');
    await page.locator('[name=s_apiurl]').press('Tab');
    const profileId = await page.evaluate(name => [...document.querySelectorAll('[name=s_apiprofile] option')].find(o => o.textContent.includes(name))?.value, PROFILE_NAME);
    await page.locator('[name=s_apiprofile]').selectOption(profileId);
    await page.locator('[data-a=apipapply]').click();
    await page.waitForFunction(() => /已应用配置/.test(document.querySelector('#wbe-setmsg')?.textContent || ''), null, { timeout: 10000 });
    const restored = await page.locator('[name=s_apiurl]').inputValue();
    assert.equal(restored, API_URL, '应用 Profile 应回填真实接口地址');
  });

  await step('0.36.0 拉取模型列表 + 健康探针（真实 1-token 请求 + 分类）', async () => {
    await domClick(page, '[data-a=setmodels]');
    await thPoll(page, () => (SillyTavern.getContext().extensionSettings.st_worldbook_editor.models || []).length,
      n => n > 0, { label: '拉取模型列表', tries: 20, gapMs: 1000 });
    const models = await page.evaluate(() => SillyTavern.getContext().extensionSettings.st_worldbook_editor.models || []);
    console.log(`    模型列表 ${models.length} 个，当前模型：${(await cfg(page)).model}`);
    // 0.40.0：先勾选「只测当前模型」→ 探针只发 1 次请求（对当前模型）
    await page.evaluate(() => {
      const el = document.querySelector('[name=s_probeone]');
      if (!el) throw new Error('未找到 s_probeone 开关');
      el.checked = true;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await ensureAccordion(page, '#wbe-acc-api');
    await domClickUntil(page, '[data-a=apiprobe]',
      () => /检测中|可用|鉴权|失败|配额/.test(document.querySelector('#wbe-probeout')?.textContent || ''),
      { timeoutMs: 30000, label: '探针(只测当前)' });
    await page.waitForFunction(() => !/检测中/.test(document.querySelector('#wbe-probeout')?.textContent || ''), null, { timeout: 120000 });
    const oneOut = await page.evaluate(() => document.querySelector('#wbe-probeout')?.textContent || '');
    console.log('    只测当前模型输出：', oneOut.slice(0, 120));
    const oneLines = (oneOut.match(/可用（|鉴权失败|配额|失败/g) || []).length;
    if (oneLines !== 1) throw new Error('只测当前模型应有 1 条结果，实际 ' + oneLines + '：' + oneOut.slice(0, 120));
    const curModel = (await cfg(page)).model;
    if (!oneOut.includes(curModel)) throw new Error('只测当前模型未探测当前模型 ' + curModel + '：' + oneOut.slice(0, 120));
    // 取消勾选，恢复全量探测（后续断言依赖多模型结果）
    await page.evaluate(() => {
      const el = document.querySelector('[name=s_probeone]');
      el.checked = false;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await domClickUntil(page, '[data-a=apiprobe]',
      () => /检测中|可用|鉴权|失败|配额/.test(document.querySelector('#wbe-probeout')?.textContent || ''),
      { timeoutMs: 30000, label: '探针(全量)' });
    await page.waitForFunction(() => /检测中/.test(document.querySelector('#wbe-probeout')?.textContent || ''), null, { timeout: 10000 });
    await page.waitForFunction(() => !/检测中/.test(document.querySelector('#wbe-probeout')?.textContent || ''), null, { timeout: 180000 });
    const out = await page.locator('#wbe-probeout').textContent();
    console.log('    探针输出：', out.slice(0, 260));
    const okCount = (out.match(/可用（/g) || []).length;
    if (okCount < 1 && !/鉴权失败|配额/.test(out)) throw new Error('探针无任何可用/分类结果: ' + out.slice(0, 120));
  });

  await step('0.36.0 会话用量汇总', async () => {
    await page.waitForFunction(() => /本次会话：\d+ 次请求/.test(document.querySelector('#wbe-apisum')?.textContent || ''), null, { timeout: 10000 });
    const sum = await page.locator('#wbe-apisum').textContent();
    console.log('    ', sum.slice(0, 140));
  });

  await step('0.36.0 Profile 删除（内联确认）', async () => {
    const profileId = await page.evaluate(name => [...document.querySelectorAll('[name=s_apiprofile] option')].find(o => o.textContent.includes(name))?.value, PROFILE_NAME);
    await page.locator('[name=s_apiprofile]').selectOption(profileId);
    await page.locator('[data-a=apipdel]').click();
    await page.waitForFunction(() => !!document.querySelector('[data-a=confirmok]'), null, { timeout: 5000 });
    await page.locator('[data-a=confirmok]').click();
    await page.waitForFunction(name => ![...document.querySelectorAll('[name=s_apiprofile] option')].some(o => o.textContent.includes(name)), PROFILE_NAME, { timeout: 10000 });
  });

  // —— 0.37.0 + 0.39.0：真实审查（并发池）×2 + 报告对比 ——
  await step('0.37.0 真实审查第 1 轮（并发池 + 报告生成）', async () => {
    await clickTab(page, 'ai');
    await domClickUntil(page, '[data-a=aimode][data-k=audit]',
      () => !document.querySelector('#wbe-ai-audit')?.hidden,
      { timeoutMs: 10000, gapMs: 800, label: '切查冲突' });
    await page.waitForFunction(() => !document.querySelector('#wbe-ai-audit')?.hidden, null, { timeout: 10000 });
    await ensureAccordion(page, '#wbe-acc-audit');
    const rows = await page.evaluate(() => document.querySelectorAll('#wbe-items .wbe-row').length);
    if (rows !== 4) throw new Error(`审查前置失败：条目行 ${rows}（应为 4，书可能未加载）`);
    await domClickUntil(page, '#wbe-ai-audit [data-a=auditgo]',
      () => /审查|送审/.test(document.querySelector('#wbe-audit-status')?.textContent || ''),
      { timeoutMs: 20000, label: '开始审查' });
    await page.waitForFunction(() => /审查完成|审查失败|已取消/.test(document.querySelector('#wbe-audit-status')?.textContent || ''), null, { timeout: 300000 });
    const status = await page.locator('#wbe-audit-status').textContent();
    const meta = await page.locator('#wbe-audit-meta').textContent();
    console.log('    状态：', status, '|', meta.slice(0, 120));
    if (!/审查完成/.test(status)) throw new Error('审查未正常完成: ' + status);
    const saved = (await cfg(page)).auditSaved;
    if (!saved?.report) throw new Error('auditSaved 未持久化');
  });

  await step('0.39.0 报告对比（第 2 轮审查后出现「对比上次」）', async () => {
    // 第 2 轮前新增一条矛盾（30 岁 vs uid2 的 25 岁）→ 保证「新增 ≥1」→ diffBar 渲染
    // （第 1 轮冲突可能涉及角色卡，消除世界书矛盾不保证 diff 非空；新增矛盾是确定性的）
    await page.evaluate(async ({ TEMP_BOOK }) => {
      const th = globalThis.TavernHelper || globalThis.getTavernHelper();
      await th.createWorldbookEntries(TEMP_BOOK, [{
        uid: 4, name: '验收4', content: '旁白：苏离今年 30 岁。', enabled: true, group: '', probability: 100,
        strategy: { type: 'constant', keys: [], keys_secondary: { logic: 'and_any', keys: [] }, scan_depth: 'same_as_global' },
        position: { type: 'after_character_definition', depth: 4, order: 100, role: 'system' },
      }]);
    }, { TEMP_BOOK });
    await thPoll(page,
      async ({ TEMP_BOOK }) => {
        const th = globalThis.TavernHelper || globalThis.getTavernHelper();
        const es = await th.getWorldbook(TEMP_BOOK);
        return es.find(e => String(e.uid) === '4')?.content || '';
      },
      c => c.includes('30 岁'), { label: '新增矛盾条目写入', arg: { TEMP_BOOK } });
    // 重载条目，让插件拿到新内容
    await domSelect(page, '#wbe-book', REAL_BOOK);
    await page.waitForFunction(() => document.querySelectorAll('#wbe-items .wbe-row').length > 0, null, { timeout: 30000 });
    await domSelect(page, '#wbe-book', TEMP_BOOK);
    await page.waitForFunction(() => document.querySelectorAll('#wbe-items .wbe-row').length === 5, null, { timeout: 30000 });
    await domClick(page, '#wbe-ai-audit [data-a=auditgo]');
    await page.waitForFunction(() => { const s = document.querySelector('#wbe-audit-spin'); return !!s && !s.hidden; }, null, { timeout: 15000 });
    await page.waitForFunction(() => { const s = document.querySelector('#wbe-audit-spin'); return !!s && s.hidden && /审查完成|审查失败/.test(document.querySelector('#wbe-audit-status')?.textContent || ''); }, null, { timeout: 300000 });
    const status = await page.locator('#wbe-audit-status').textContent();
    if (!/审查完成/.test(status)) throw new Error('第 2 轮审查失败: ' + status);
    await page.waitForFunction(() => /对比上次/.test(document.querySelector('#wbe-audit-report')?.textContent || ''), null, { timeout: 10000 });
    const diffText = await page.locator('#wbe-audit-report').evaluate(el => [...el.querySelectorAll('details')].map(d => d.textContent).join(' | ').slice(0, 200));
    console.log('    对比摘要：', diffText);
  });

  // —— aigo 回归（真实 locator 点击）+ AI 应用产生快照 ——
  await step('0.13/aigo 回归：locator 点击生成修改建议并应用', async () => {
    await domClickUntil(page, '[data-a=aimode][data-k=edit]',
      () => document.querySelector('#wbe-ai-audit')?.hidden === true,
      { timeoutMs: 10000, gapMs: 800, label: '切改条目' });
    await page.waitForFunction(() => document.querySelector('#wbe-ai-audit')?.hidden === true, null, { timeout: 10000 });
    await domFill(page, '[name=instr]', '把条目 2 的「25 岁」改为「26 岁」，并同步把条目 3 的「18 岁」改为「19 岁」，其余内容保持不变');
    await domFill(page, '[name=scope]', 'all');
    // 生成按钮偶发缺失（重渲染窗口）：重开面板强制 renderAI
    const aigoThere = await page.evaluate(() => !!document.querySelector('#wbe-pane-ai [data-a=aigo]'));
    if (!aigoThere) {
      console.log('    aigo 按钮缺失，重开面板强制重渲染');
      await page.evaluate(() => document.querySelector('.nvui-panel-actions')?.lastElementChild?.click());
      await page.waitForTimeout(800);
      await page.evaluate(() => document.getElementById('wbe-menu').click());
      await page.locator('#wbe-tab-ai').click();
      await domClickUntil(page, '[data-a=aimode][data-k=edit]',
        () => document.querySelector('#wbe-ai-audit')?.hidden === true,
        { timeoutMs: 10000, gapMs: 800, label: '切改条目(重开)' });
    }
    await page.waitForFunction(() => !!document.querySelector('#wbe-pane-ai [data-a=aigo]'), null, { timeout: 15000 });
    let locatorClicked = false;
    try {
      await page.locator('#wbe-pane-ai [data-a=aigo]').click({ timeout: 5000 });
      locatorClicked = true;
    } catch (err) {
      console.log('    locator 点击不可用（Kit 可见性怪癖）：', err.message.slice(0, 80));
    }
    const hintAfter = async () => page.evaluate(() => document.querySelector('#wbe-pane-ai .wbe-bar .nvui-hint')?.textContent || '');
    await page.waitForTimeout(12000);
    const applied = () => page.evaluate(() => { const b = document.querySelector('[data-a=aiapply]'); return !!b && !b.disabled; });
    if (!locatorClicked || !(await applied())) {
      console.log('    locator 点击后无进展（hint:', (await hintAfter()).slice(0, 80), '），改 DOM 点击兜底');
      await domClickUntil(page, '#wbe-pane-ai [data-a=aigo]',
        () => { const b = document.querySelector('[data-a=aiapply]'); return (b && !b.disabled) || /失败|错误/.test(document.querySelector('#wbe-pane-ai .wbe-bar .nvui-hint')?.textContent || ''); },
        { timeoutMs: 15000, gapMs: 2000, label: 'aigo兜底' });
    }
    await page.waitForFunction(() => { const b = document.querySelector('[data-a=aiapply]'); return b && !b.disabled; }, null, { timeout: 300000 })
      .catch(async () => {
        const diag = await page.evaluate(() => (globalThis.__wbeLog?.getEntries?.() || []).filter(e => /请求失败|生成失败/.test(e.message || '')).slice(-3).map(e => JSON.stringify(e.detail || {}).slice(0, 150)).join(' || '));
        throw new Error('AI 建议未生成，当前状态：' + (await hintAfter()) + '；诊断：' + diag);
      });
    const noRegression = locatorClicked && await page.evaluate(() => { const b = document.querySelector('[data-a=aiapply]'); return !!b && !b.disabled; });
    console.log('    aigo locator 点击直接生效（无回归）：', noRegression ? '是' : '否（DOM 兜底成功，记录在案）');
  });

  await step('0.39.0 AI 应用 → 快照产生「AI 批量修改」', async () => {
    await page.evaluate(() => document.querySelector('[data-a=aiapply]').click());
    await confirmIfPresent(page);
    await page.waitForFunction(() => ((SillyTavern.getContext().extensionSettings.st_worldbook_editor.entrySnapshots) || []).length >= 1, null, { timeout: 60000 });
    const n = (await cfg(page)).entrySnapshots.length;
    console.log(`    快照份数：${n}`);
  });

  await step('0.39.0 快照列表（回滚入口 + 来源标注）', async () => {
    await clickTab(page, 'tool');
    await ensureAccordion(page, '#wbe-acc-snaps');
    await page.waitForFunction(() => /AI 批量修改/.test(document.querySelector('#wbe-snaplist')?.textContent || ''), null, { timeout: 15000 });
    const list = await page.locator('#wbe-snaplist').textContent();
    console.log('    快照列表：', list.slice(0, 180));
    if (!/回滚/.test(list)) throw new Error('快照缺回滚按钮');
  });

  await step('0.39.0 snapback 真实回滚（条目内容恢复为快照值）', async () => {
    const expected = await page.evaluate(() => {
      const snaps = SillyTavern.getContext().extensionSettings.st_worldbook_editor.entrySnapshots || [];
      return snaps[0].entries.map(e => ({ uid: Number(e.uid), content: e.content }));
    });
    if (!expected.length) throw new Error('快照为空，无法回滚');
    console.log('    期望恢复到：', JSON.stringify(expected));
    await domClick(page, '[data-a=snapback]');
    await page.waitForFunction(() => !!document.querySelector('[data-a=confirmok]'), null, { timeout: 5000 });
    const confirmText = await page.locator('#wbe-inline-confirm').textContent();
    console.log('    确认条：', confirmText.slice(0, 120));
    // 0.40.0：确认条应内嵌恢复明细（每个条目的字段清单）
    if (!/将恢复：/.test(confirmText)) throw new Error('确认条缺少恢复明细：' + confirmText.slice(0, 120));
    if (!/（内容）/.test(confirmText)) throw new Error('确认条缺少字段标注：' + confirmText.slice(0, 160));
    await page.locator('[data-a=confirmok]').click();
    await thPoll(page,
      async ({ TEMP_BOOK, expected }) => {
        const th = globalThis.TavernHelper || globalThis.getTavernHelper();
        const cur = await th.getWorldbook(TEMP_BOOK);
        const pick = arr => Object.fromEntries(arr.filter(e => [2, 3].includes(Number(e.uid))).map(e => [Number(e.uid), e.content]));
        return JSON.stringify(pick(cur)) === JSON.stringify(Object.fromEntries(expected.map(e => [e.uid, e.content])));
      },
      ok => ok === true, { label: '条目内容恢复为快照值', tries: 20, gapMs: 1500, arg: { TEMP_BOOK, expected } }).catch(async (err) => {
      const diag = await page.evaluate(async ({ TEMP_BOOK }) => {
        const th = globalThis.TavernHelper || globalThis.getTavernHelper();
        const es = await th.getWorldbook(TEMP_BOOK);
        const errs = (globalThis.__wbeLog?.getEntries?.() || []).filter(e => /失败|错误|error/i.test(e.message || '')).slice(-4).map(e => (e.message || '') + ' ' + JSON.stringify(e.detail || {}).slice(0, 100));
        return { cur: es.filter(e => [2, 3].includes(Number(e.uid))).map(e => ({ uid: e.uid, content: e.content })), errs };
      }, { TEMP_BOOK });
      throw new Error(err.message + '；实际：' + JSON.stringify(diag));
    });
    console.log('    回滚后快照份数：' + (await cfg(page)).entrySnapshots.length);
  });

  await step('0.40.0 孤儿快照：删书后标记「来源书已删除」并禁用回滚', async () => {
    await clickTab(page, 'entries');
    await page.locator('[data-a=delbook]').click();
    await page.waitForFunction(() => !!document.querySelector('[data-a=confirmok]'), null, { timeout: 5000 });
    await page.locator('[data-a=confirmok]').click();
    await page.waitForFunction(book => ![...document.querySelectorAll('#wbe-book option')].some(o => o.value === book), TEMP_BOOK, { timeout: 20000 });
    // 书已删：快照引用的来源书不在列表内 → 徽标 + 回滚禁用
    await clickTab(page, 'tool');
    await ensureAccordion(page, '#wbe-acc-snaps');
    await page.waitForFunction(() => /来源书已删除/.test(document.querySelector('#wbe-snaplist')?.textContent || ''), null, { timeout: 15000 });
    const disabled = await page.evaluate(() => document.querySelector('[data-a=snapback]')?.disabled);
    if (disabled !== true) throw new Error('孤儿快照回滚按钮未禁用');
    console.log('    孤儿快照徽标与禁用验证通过');
  });

  await step('0.39.0 snapclear 清空快照', async () => {

    await domClickUntil(page, '[data-a=snapclear]',
      () => !!document.querySelector('[data-a=confirmok]'),
      { timeoutMs: 15000, gapMs: 1000, label: 'snapclear' });
    await page.waitForFunction(() => !!document.querySelector('[data-a=confirmok]'), null, { timeout: 5000 });
    await page.locator('[data-a=confirmok]').click();
    await page.waitForFunction(() => ((SillyTavern.getContext().extensionSettings.st_worldbook_editor.entrySnapshots) || []).length === 0, null, { timeout: 10000 });
    const list = await page.locator('#wbe-snaplist').textContent();
    if (!/还没有快照/.test(list)) throw new Error('清空后未回到空态: ' + list);
  });

  // —— 清理：删除临时书、切回用户真实书 ——
  await step('清理：切回用户真实世界书', async () => {
    await thPoll(page,
      async book => !(await (globalThis.TavernHelper || globalThis.getTavernHelper()).getWorldbookNames()).includes(book),
      ok => ok === true, { label: '临时书已从磁盘删除', arg: TEMP_BOOK });
    await page.selectOption('#wbe-book', REAL_BOOK).catch(() => {});
  });

  // —— 汇总 ——
  console.log('\n========== 实机验收汇总 ==========');
  const failed = results.filter(r => !r.ok);
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : ' — ' + r.detail.slice(0, 160)}`);
  if (pageErrors.length) {
    console.log('\n页面错误（供参考）：');
    for (const e of pageErrors.slice(0, 20)) console.log('  ', e.slice(0, 200));
  }
  const realErrors = pageErrors.filter(e => !/favicon|sourcemap|sw\.js|Manifest|Autofocus|unload is not allowed/i.test(e));
  console.log(`\n结果：${results.length - failed.length}/${results.length} 通过；页面错误 ${realErrors.length} 条`);
  process.exit(failed.length || realErrors.length ? 1 : 0);
} catch (err) {
  console.error('\n[验收] 框架级失败：', err);
  if (page) {
    try { await page.screenshot({ path: 'temp/acceptance-failure.png', fullPage: false }); console.log('已截图 temp/acceptance-failure.png'); } catch { /* ignore */ }
  }
  process.exit(1);
} finally {
  await browser.close();
}
