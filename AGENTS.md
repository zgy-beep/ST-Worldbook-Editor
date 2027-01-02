# ST-Worldbook-Editor · AI 开发指引

> 本文件由 AI 助手在每次会话启动时自动读取。改代码前先读完，再动手。
> 细则拆分在 `.codebuddy/rules/`，按文件类型条件触发。

## 项目是什么

SillyTavern 世界书编辑器（Worldbook Editor），以**标准前端扩展**形式运行在世界书（Lorebook）管理上。
当前版本 `0.39.1`，宿主最低版本 `1.17.0`。

不是脚本库插件，不要求把代码粘进酒馆助手脚本库。通过 `manifest.json` 声明入口与生命周期钩子，
由 SillyTavern 扩展管理器加载。

## 架构与模块边界

模块**单向依赖**，不得反向引用：

```
src/index.js          生命周期：APP_READY 启动、菜单挂载、清理
  └─ src/runtime.js   宿主适配：extensionSettings / 布局存储 / TavernHelper 访问
       └─ src/Worldbook-Editor.js   业务与界面，导出 initializeEditor(runtime)
            ├─ src/worldbook-api.js  酒馆助手新旧接口兼容层
            ├─ src/ai-prompts.js     AI 消息拼装与 JSON 解析（不依赖运行时，可被 Node 单测）
            ├─ src/audit-prompts.js  AI 审查 / 修复提示词拼装（零运行时依赖，可被 Node 单测）
            ├─ src/audit-report.js   worldbook-audit/v1 报告校验与失效判定（纯函数，只依赖同层契约常量）
            ├─ src/jb-presets.js     破限预设/保存校验纯函数（零运行时，可被 Node 单测）
            ├─ src/health-rules.js   体检/关键词触发规则纯函数（零依赖，可被 Node 单测）
            ├─ src/trigger-sim.js    触发仿真纯函数（主词 + 次要逻辑，依赖 health-rules）
            └─ src/logger.js         诊断日志（零 import 叶子模块，可被 Node 单测；index/runtime/editor 共用）
```

- `src/index.js` 只管生命周期与菜单，**不写业务 UI**。
- `src/runtime.js` 是**唯一**允许接触 `SillyTavern.getContext()` 的地方；其他模块通过 runtime 拿能力。
  `index.js` 的事件源用 `runtime.getHostEventApi()`、NVUI 全局窥视用 `runtime.peekGlobalNVUI()`；
  `test/ui-contract.test.mjs` 有静态守卫，其它 `src/` 文件出现 `globalThis.SillyTavern` / `SillyTavern.getContext` 会红。
- `src/ai-prompts.js` 必须保持零运行时依赖，否则 Node 单测跑不起来。
- `src/audit-prompts.js` 同样必须零 import；`src/audit-report.js` 只允许 import `./audit-prompts.js`
  （契约常量集中在那里）。审查/修复逻辑**不要**写进 `ai-prompts.js`——两套数据契约不能混。
- 角色卡 / greeting 只读快照统一走 `runtime.getCharacterContext()`，业务层不得直接读
  `context.characters`；该接口不返回聊天记录，超长字段按上限裁剪并返回 `truncated`。
- `src/logger.js` 必须保持零 import；日志只存内存、不写宿主存储，敏感字段由 logger 统一脱敏。
- `ui-kit/` 是 **NVUI Kit v2.8.0 的自包含独立项目**，由上游维护，本仓库只做本地内置分发。
  不要把扩展业务逻辑写进 `ui-kit/`，也不要改它的 `nvui-api.js`。

## 常用命令

```bash
npm test              # 项目测试（扩展自身行为）
npm run test:kit      # Kit 规范守护（规范 + API 表面 + v2.8.0 功能 + downstream 自检）
npm run test:release  # 发布守护：版本一致性 + src 依赖零断链 + release 分支 allowlist/版本/依赖
npm run test:browser  # 浏览器端到端冒烟，需额外环境变量（见下）
npm run release       # 自动发布：递增修订号 → 三套测试 → 提交 → 同步 release → 打 tag → 推送
npm run release:dry   # 预演发布版本号，不改文件/不提交/不推送
npm run hooks:install # 安装自动 push 钩子（git config core.hooksPath .githooks）
```

`npm run test:kit:glass` 是 Kit 上游的玻璃透明感探针（真实 Chrome，可选，不属必跑门禁）。

浏览器冒烟测试**零依赖设计**，本机必须显式指定：

```bash
PLAYWRIGHT_MODULE_PATH="C:/Users/Administrator/.workbuddy/binaries/node/workspace/node_modules/playwright-core" \
CHROME_PATH="C:/Program Files/Google/Chrome/Application/chrome.exe" \
npm run test:browser
```

可选 `ST_PUBLIC_DIR` 指向 SillyTavern 的 `public` 目录（默认按 `../../APP/SillyTavern/public` 推断；
换机器 / 换克隆位置时必须显式设置，否则脚本会打印可操作的排障指引后退出）。

本机 SillyTavern 在 `T:/Github/SillyTavern/APP/SillyTavern`（1.19.0），
扩展通过 **Junction** 软链到 `public/scripts/extensions/third-party/ST-Worldbook-Editor` 才能实跑。

### 实机验收（npm run test:live，可选，不在门禁内）

`test/live-acceptance.mjs` 驱动**真实 ST + 真实中转 AI** 跑 17 个场景（0.36–0.39 的 P0/P1 功能 +
`aigo` locator 点击回归）。与 `test:browser`（本地 fixture，无真实请求）互补，专捕「单元/冒烟全绿但实机静默失效」的缺陷
（0.39.1 的两个缺陷即由此发现）。前置与代价：

- ST 实例在线（默认 `http://127.0.0.1:8000`，经 Junction 加载插件）、扩展设置里已配置可用的中转 API；
- 同样需要 `PLAYWRIGHT_MODULE_PATH` / `CHROME_PATH` 环境变量；
- 会创建并删除临时世界书 `wbe-acceptance-temp`，产生少量真实 AI 调用（两轮审查 + 一次 AI 生成 + 探针若干）；
  **不要在用户正在使用 ST 时运行**（会写共享的 `settings.json`）。
- 已知环境怪癖记录在脚本头注释：Kit 折叠条内元素 Playwright 判 hidden（DOM 点击 + 效果验证）、
  TavernHelper 文件操作延迟一致（轮询确认）、设置页重渲染使旧节点脱离 DOM、TH 新接口条目为 `strategy`/`position` 嵌套格式。

## 改代码前必须知道的硬约束

这些不是风格偏好，是**测试会直接断言**的，违反了 CI/本地测试立刻红：

### 1. 宿主访问

- 只用 `globalThis.SillyTavern.getContext()`，**绝不静态 import ST 内部模块**。
- **不缓存** context 和 TavernHelper 对象，每次调用重新读。ST 重载设置会替换 `extensionSettings` 引用。
- 酒馆助手通过 `window.TavernHelper` **运行时探测**，不硬编码安装目录名。

### 2. 设置存储

- 只写 `extensionSettings.st_worldbook_editor` 这一个命名空间。
- **绝不**调用 `localStorage.clear()`，**绝不**遍历清理任意 `wbe_*` 键，**绝不**碰其它扩展的设置。
- 面板布局单独放 `settings.layout`，不与业务字段混在一起。
- 旧键 `wbe_settings_v1` 迁移遵循「已有 ST 设置优先」，迁移成功后清理旧键。

### 3. 业务 CSS（`src/styles/style.css`）

- 颜色**只能**用 `var(--nvui-*)` 令牌，禁止 `#hex` / `rgb()` / `hsl()` 字面量。
- 禁止 `!important`、`z-index: <数字>`、`position: fixed`、`--SmartTheme`。
- **所有普通选择器必须以 `#wbe-overlay` 开头**，不得污染酒馆宿主。
- `!important` 只允许出现在 `src/styles/host-isolation.css`（专门对抗宿主主题的全局 `!important`），
  且该文件必须被 `style.css` 通过 `@import` 引入。

### 4. 资源与依赖

- **零 CDN**。所有运行时资源随扩展本地提供，禁止 `cdn.jsdelivr` 之类的外链。
- `src/` 下的相对 `import` 与 CSS `@import` 必须全部指向仓库内真实存在的文件，**零断链**。
- CSS `@import` 必须位于所有业务规则之前。
- `src/Worldbook-Editor.js` 中禁止出现 `showModal(`、`2147483647` 这类绕过 Kit 弹层的写法。

### 5. AI 输出安全

- AI 生成结果**绝不直接写入世界书**，必须先进 Diff 预览，由用户确认后才应用。
- AI 审查是**只读**流程：只产出 `worldbook-audit/v1` 报告，不产出条目修改，审查区**不得**出现「应用修改」按钮。
  审查与编辑必须使用不同的状态与文案（`S.audit` vs `S.ai`），不能再用「修改结果为空」表达审查结果。
- 从冲突项发起修复时：方向由用户选择（AI 不得自行裁定哪一方正确），仍然只能进 Diff；只允许修改报告项涉及的 uid，
  跨条目连锁修改必须单独列出并二次确认；切书或涉及条目变更后报告失效、禁止修复。
- 动态内容需转义；高危正则（ReDoS）需拦截；路径需过滤穿越。
- AI 结果必须与来源世界书绑定，防止串写。
- 上游返回 `finish_reason: tool_calls` 且文本为空时，必须明确报错；**不得**把工具参数当正文/报告解析，
  也不得把空文本解释成「没有给出任何修改」。

### 6. 日志与隐私

- 运行时日志一律走 `getLogger().child(scope)`，**不要**在 `src/` 里直接 `console.*`（logger 内部的控制台镜像除外）。
- 日志只存**内存环形缓冲**（默认 300 条），**不写** `localStorage` / `extensionSettings` / 文件，不上传。
- **绝不**把 API Key、`Authorization`、token、世界书正文、聊天文本、提示词原文传给 logger；字段名匹配与 `sk-…` / `Bearer …`
  文本由 logger 兜底脱敏，但调用方仍只能传元信息（模型名、条数、长度、uid 等）。
- 页面级未捕获异常由 `src/index.js` 的 `captureGlobalErrors()` 记录；`window.__wbeLog` 是 DevTools 排障入口，disable 时必须收回本扩展的值。
- 面板高度契约：`createPanel({ persist: { size: false } })` + `#wbe-overlay .nvui-panel { --nvui-panel-max-h: 94vh }`；
  不要重新打开 size 持久化（旧分辨率的 px 存档会把面板压矮），也不要改 `ui-kit/` 里的默认 88vh。

## 分支约定

| 分支 | 内容 | 用途 |
|---|---|---|
| `main` | 完整仓库：扩展 + `ui-kit/` 全量 + `test/` | 开发、评审、跑测试 |
| `release` | 仅扩展运行时（含 `src/jb-presets.js`、`src/audit-prompts.js`、`src/audit-report.js`） | 分发给酒馆扩展管理器 |

`release` 从 `main` 派生，**只做减法**，不引入 `main` 上不存在的文件。

### 已落地的关键改造（改动前务必先 `git status` 确认是否仍然成立）

- **Kit 已升级到 v2.8.0（2026-10-26）**：内置上游 `v2.8.0` 标签资产（提交
  `012653a7dc2cb50e97ca319d59a1760596b43207`），78 个文件与上游逐文件 SHA256 一致。
  v2.8.0 是 MINOR（additive）：新增 `NVUI.selfCheck` / `checkCompatibility` / `defaults`、
  `--nvui-kit-version` 与 `data-nvui-version`、`.nvui-actions`、正文相邻按钮默认 8px 间距、
  `createPanel({ glass: 'auto'|'force'|'solid' })` 与 `panel.setGlassMode()/getGlassState()`；
  token 111/47、组件类 81、`!important` 预算 18（只新增 force 玻璃块）。
  该标签同时含 v2.7.1（上游 #15 浏览器回归稳定性）与 v2.7.2（玻璃透明感增强、宿主禁模糊时
  97% 近不透明回退、探测三态自愈；回退类由 `.nvui-solid` 改为 `.nvui-glass-fallback`）。
  本扩展业务 DOM 未依赖被改语义（`.nvui-solid` / 回退类），无需迁移。
  `.nvui-form-scope` 仍是自定义普通容器的 opt-in 表单隔离；本扩展的标准面板已在默认载体内，
  不需要额外添加该类。升级验收记录见 `docs/kit-integration-audit.md`。
- **Kit 自检接入启动流程（v2.8.0）**：`src/index.js` 的 `ensureNVUI()` 在拿到本地 Kit 后调用
  `NVUI.selfCheck({ expect: KIT_VERSION })`，版本漂移 / CSS 未加载会 `console.warn` 报出；
  `glass-auto-fallback` 是宿主 Fast UI 的正常降级，已忽略。`KIT_VERSION` / `Worldbook-Editor.js`
  的版本守卫字面量由 `test/ui-contract.test.mjs` 与 `ui-kit/package.json` 交叉校验，升级 Kit
  必须同步这三处。
- **诊断日志系统（2026-10-26）**：`src/logger.js` 零依赖叶子模块（`debug/info/warn/error`、300 条环形缓冲、
  detail 白名单序列化 + 敏感字段 / 密钥文本脱敏、`exportText` 环境快照、`subscribe`、`captureGlobalErrors`）；
  `index.js` / `runtime.js` / `Worldbook-Editor.js` 统一接入，设置页新增「诊断日志与排障」折叠条
  （复制 / 下载 / 清空 / 详细日志开关），`window.__wbeLog` 是 DevTools 排障入口；
  单测 `test/logger.test.mjs`（13 条）+ `ui-contract.test.mjs` 静态守卫 + 浏览器冒烟覆盖脱敏与全局异常。
- **桌面面板增高**：`createPanel` 关闭 `persist.size`，业务作用域内把 `--nvui-panel-max-h` 从
  Kit 默认 `88vh` 提到 `94vh`；浏览器冒烟断言桌面高度 ≥ 90vh、无内联 px 高度。
- **Wave 1 迭代（2026-10-27）**：
  - **G01** AI 冲突报告记录 `S.tool.conflictSrc`（来源书 / 检查范围 / 基准条数），切书时在 `loadEntries` 清空并复位提示；
    跳转前校验 uid 仍存在（`goto` action），报告头显示来源与范围。
  - **G02** `runtime.saveSettings()` 返回宿主是否真的持久化；设置页保存失败显示「仅保存在内存（宿主没有保存接口）」。
  - **G05** 设置页新增 `#wbe-acc-help`（三步上手 / 术语 / 全部快捷键）。
  - **G06** 无世界书时条目页有 `#wbe-nobook` 引导、工具页显示等待世界书而非「没有问题」、导入 / 导出前置守卫、AI 页首次使用提示。
  - **G07** 新增零依赖 `src/health-rules.js`（`classifyKeyword` / `isRedosPattern`），体检扩展正则非法 / 高危回溯 /
    概率 0 / order 重复 / 次要关键词共用；`hit()` / `findHits()` 复用同一 ReDoS 判定。
  - **A1** 宿主访问收口：`index.js` 改用 `runtime.getHostEventApi()` / `peekGlobalNVUI()`，`ui-contract` 静态守卫。
  - **A2** 浏览器冒烟对 `ST_PUBLIC_DIR` / 宿主 jQuery 缺失给出可操作指引并打印实际路径；触发测试命中行可点击跳转。
- **AI 输出容错（冲突审查，2026-10-27）**：`askJSON` 增加 `recover(raw, err)` 领域级容错；`parseConflictTable`（`src/ai-prompts.js`）
  把模型误输出的 Markdown 表格降级成与 JSON 契约同构的冲突对象（`uid: null`、严重程度中文映射、不提供跳转）；
  `parseAIJSON` 报错会提示「检测到 Markdown 表格」；`CONFLICT_SYS` 末尾追加硬性 JSON 格式要求。
  测试：`test/ai-prompts.test.mjs`（4 条）+ 浏览器冒烟 `conflict-table` 场景 + 降级日志断言。
- **Wave 2 迭代（2026-10-27）**：
  - **G03** 触发仿真抽成 `src/trigger-sim.js`（`matchKeyword` / `evaluateSecondary` / `simulateTrigger`，6 条 Node 单测）；
    工具页展示命中主词 / 次要词与未触发原因，并标注概率 / 递归 / 向量化 / 扫描深度未模拟。
  - **G09** AI 结果逐字段采纳：`r.accept = { name, keys, content }` + `.aokf` 复选框，`applyAI` 按字段过滤，按钮显示「N 项 / M 字段」。
  - **G08** 导入先进入 `S.importDraft` 预览（条数 / 前 10 / 同名提示），`importconfirm` 追加写入、`importcancel` 取消；导出勾选优先。
  - **G11** `S.ai.failed` 记录失败批次，状态栏「重试失败批次」→ `retryFailedAI()` 只补跑失败批次；新建范围支持目标分组 / 位置。
  - **G04** 编辑区上一条 / 下一条（`goAdjacent`）、`beforeunload` 未保存拦截、移动端 `.wbe-footbar` 吸底。
  - **A3** 体检孤岛检查改倒排索引 + 惰性计算（`refreshTool(force)`，仅工具页可见时算）。
  - **A4** `ui-contract` 新增存储红线与 `data-a` ↔ `actions` 一致性守卫；本批测试总数 89。
- **Wave 3 迭代（2026-10-27）**：
  - **G13** 危险操作（删条目 / 批删 / 删书 / 清空破限 / 清空日志 / 清空配置 / 套用覆盖）改面板内联确认条 `confirmInline`（`#wbe-inline-confirm`），不再用原生 `confirm`。
  - **G10** 破限页新增只读「编排预览」`#wbe-jbpreview` 与单步撤销：`jbapply` / `jbclear` 前把 `S.jbUndo` 快照进内存，`jbu` 恢复并落盘。
  - **G14** 编辑区高级机制只读块：扫描深度 / `at_depth` 角色 / 递归（prevent_incoming / prevent_outgoing / delay_until）/ 效果（sticky / cooldown / delay）；写入仍走 JSON 视图。
  - **G15** `jb-presets.js` 新增 `buildConfigBundle` / `validateConfigBundle`（`CONFIG_SCHEMA_VERSION=1`，kind=`wbe-config`，明确排除 key / apiurl / model / 温度）；设置页「配置备份（不含密钥）」导入先校验、内联确认、坏条目跳过。
  - **G12** 条目页 `#wbe-binding` 展示角色卡 / 聊天 / 全局绑定；宿主没有对应助手 API 时静默隐藏。
  - **实机回归**：本机 SillyTavern 1.19.0（`http://127.0.0.1:8000`，Junction 加载）验证面板 720×567、5 Tab 全渲染、工具页 44 项体检、日志 10 条、无 console / page error、关闭后覆盖层清理；本批测试总数 93。
- **修复：实机面板偏矮（0.11.1，2026-10-27）**：Kit `persist.size:false` 只在 `applyLoadedState` 阶段阻止恢复，
  `open()` 的 `applyClamping()` 仍会读 layout 里旧的 `nvui_state_wbe.size.height` 写回内联 px（实机 567px）。
  新增 `runtime.layoutStorage.forgetSize()`，在 `build()` 创建面板前清除旧 `size`（保留 tab / accordion），
  高度重新由 CSS `94vh` 控制；浏览器冒烟预置旧 400px 存档后断言 ≥90vh 且 `size` 被清理；实机复测 846px。
- **帮助与快捷键排版（0.11.2，2026-10-27）**：`#wbe-acc-help` 从三段长文本改为结构化布局
  `.wbe-help`（三步编号列表 `.wbe-step` + 两列快捷键 `.wbe-kbd-grid`（`kbd` 键帽）+ 术语定义表 `.wbe-terms`），
  窄屏 ≤600px 自动单列；冒烟断言 3 步骤 / 5 条术语 / 快捷键两列（0.12.0 起快捷键为 6 行）；实机截图确认。

- **破限页试跑与概率角标（0.12.8，2026-11-03）**：破限页新增 `#wbe-jbtest` + `data-a="jbtry"`，
  动作走 `askText`（拒答识别 / 加固重试 / 分段全都在链路上），输出写到 `#wbe-jbtestout`：
  「通过：N 次调用 / Mms / K 字」或「被拒：N 次调用」。`askCount` 在 `ask()` 里每次请求 +1，
  由 `jbtry` 归零——它是「这条编排到底几次才通过」的唯一证据，别拿 UI 状态猜。
  **这个动作只读**：不写世界书、不碰 `S.ai`，因此不需要 Diff 确认。条目列表的概率不满 100% 时
  在 `.wbe-meta` 里输出 `.wbe-meta-warn` 角标（`--nvui-warn`），改列表行别把这层丢掉。

- **写入可信与撤销安全（0.13.0，2026-12-30）**：AI 建议 `makeResult` 记录条目指纹 `fp`（复用 `audit-report.js` 的 `fingerprintEntries`），
  `applyAI` 前校验 `aiStaleInfo()`，条目变更/删除/切书后卡片标「条目已变更」、应用按钮禁用并提示重新生成；
  切书时 `loadEntries` 清理 `S.ai` 旧结果、`S.lastRecom`、`S.selRes`，切走再切回不会复活。
  `applyrecom` / `selrep` / `selins` 同样校验 `fp`。`undo()` 改为与 `actQueue` 串行，且快照 `s.book !== S.book` 时
  走 `confirmInline`「切回并撤销」，取消不弹栈、不切书；成功后才 `S.undo.pop()`。冒烟覆盖跨书撤销取消/确认与 AI 建议失效，
  `ui-contract` 增加静态守卫；测试总数 148。

- **取消语义与发布守护（0.13.1，2026-12-30）**：取消审查 / 取消 AI 生成后，在途回包一律丢弃——
  `runAudit` 在 `auditWithFallback` 返回后先判 `a.cancel`，`runAI` 在 `askJSON` 返回后先判 `a.cancel`，
  取消时清空 `S.ai.results/failed` 并置 `已取消`（不再出现「已取消」旁还挂着可应用按钮）；`retryFailedAI` 取消后状态为「已取消重试」。
  `safeLogText` / `errMeta` 下沉到零依赖 `src/logger.js` 导出，编辑器只 import；
  `scripts/release-lib.mjs` + `scripts/check-release.mjs`（`npm run test:release`）校验版本一致性、`src/` 依赖零断链、
  `release` 分支 allowlist/版本/依赖，`release.mjs` 复用同一套实现；`.github/workflows/ci.yml` 跑三套 Node 测试与浏览器冒烟。
  冒烟新增取消审查、取消 AI、快速切书（`loadSeq` 旧回包丢弃）、导入预览取消；测试总数 157。

- **破限预设重命名 / JSON 导入导出 / 角色规范化（0.14.0，2026-12-30）**：`src/jb-presets.js` 新增
  `renameCustomPreset`（只改 name，保留 id / 内容 / 未知字段；内置不可重命名，拒绝空名 / 超 40 码点 / 内置或自定义重名）、
  `buildPresetBundle` / `validatePresetBundle` / `mergeImportedPresets`（`kind: wbe-jb-presets`、`schemaVersion: 1`，
  导出只含 `name / pre / post`；导入校验版本 / 角色白名单 / 条数 / 重名，跳过坏条目并计数，追加不覆盖）、
  `normalizeJailbreakRoles`（与 `normalizeMessages` 同规则：前置 `system/user/accepted`、后置 `system/user/assistant`，
  非法 role 降级 `system`，后置只保留最后一条 `assistant`，不 trim content）。
  UI：`#wbe-jbrenamecustom` / `data-a="jbrenameopen|jbrenameconfirm"`，`data-a="jbimport|jbimportconfirm|jbexport"`，
  导入先写 `jbPresetUi.importDraft` 并渲染内联预览（确认前不落盘），导出文件名 `st-worldbook-editor-jb-presets.json`；
  `data-a="jbnormalize|jbnormalizego"` 走 `S.jbDiff.kind === 'normalize'` 差异预览，确认前压入 5 步撤销栈。
  测试：`test/jb-presets.test.mjs` 21 项、`ui-contract` 静态守卫、冒烟覆盖重命名拒绝 / 导出导入预览 / 角色规范化；测试总数 165。
  实机只读回归（ST 1.19.0，1280×800）：面板 720×752（94vh）、5 Tab、新工具栏按钮可见、选中自定义预设可打开重命名并预填、
  导出下载 `st-worldbook-editor-jb-presets.json`、空预设导入被拒、规范化无写入；全程设置未变、覆盖层正常关闭、无扩展报错。

- **审查报告跨刷新留存（0.15.0，2026-12-30）**：`DEFAULT_SETTINGS` 新增 `auditSaved: null`；`src/audit-report.js` 新增
  `buildSavedAudit`（只存报告 + 展示 meta，不含提示词 / 密钥，超过 `AUDIT_SAVED_MAX_BYTES` 512KB 返回 null）、
  `restoreSavedAudit`（按当前书重校验 uid / 引用，切书传空条目，**保留保存时指纹** `report.meta.fingerprint = safeFingerprint`，
  并保留 `meta.entries / batches`）。编辑器：`persistAudit` 在审查完成后写 `CFG.auditSaved` + `saveCfg()`；
  `restoreSavedAuditIfAny()` 在首次 `loadBooks` 后恢复，状态「已恢复上次审查报告：…」，元信息标「已本地保存（刷新可恢复）」；
  `clearSavedAudit()` 在 `runAudit` 开始与 `clearAudit` 清掉旧留存；切书后旧报告不再渲染跳转按钮（`sameBook`）。
  测试：`audit-report.test.mjs` 新增 4 项（共 18）、`ui-contract` 0.15.0 守卫、冒烟覆盖留存快照 / 重新启用恢复 / 清除 / 取消清旧留存；测试总数 170。
  实机验收（ST 1.19.0，真实世界书 19 条）：注入合成留存报告后刷新，恢复状态 / 来源书 / 送审条数正确且可继续修复；清除报告同步清空留存；
  指纹指向缺失条目的留存刷新后判失效、修复与应用按钮为 0；未调用真实模型、未改世界书、验收后恢复原始设置，无扩展报错。

- **破限预设收藏与自定义预设排序（0.16.0，2026-12-30）**：`DEFAULT_SETTINGS` 新增 `jbFavorites: []`；`src/jb-presets.js` 新增
  `JB_FAVORITES_MAX = 50`、`normalizeFavoritePresetIds`（白名单 / 去重 / 上限）、`toggleFavoritePreset`、
  `sortPresetsByFavorites`（稳定置顶收藏，不改入参）、`moveCustomPreset`（只交换有效自定义预设，损坏条目留在原下标、未知字段随动）。
  UI：`#wbe-jbfav` / `data-a="jbfav"`（aria-pressed + 文案切换），`#wbe-jbmoveup|#wbe-jbmovedown` / `data-a="jbmovepreset"`，
  到达首尾禁用；`jbPresetOptions` 用收藏排序两个分组，选项文字不变；`deleteJbPreset` 同步清理被删预设的收藏 id；
  启动时用 `normalizeFavoritePresetIds` 清洗 `CFG.jbFavorites`。
  测试：`test/jb-presets.test.mjs` 新增 3 项（共 24）、`ui-contract` 0.16.0 守卫、冒烟覆盖收藏内置 / 取消收藏 / 保存第二预设 / 上移下移 /
  收藏置顶不改存储顺序 / 删除清理收藏；测试总数 174。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载）：破限页收藏 / 上移 / 下移按钮可见；内置预设下重命名 / 删除 / 上移 / 下移禁用、收藏可用；
  自定义预设下重命名 / 删除 / 收藏可用，首项上移禁用、下移可用；未点击写操作，验收前后设置一致，无扩展报错。
- **破限编排独立启用开关（0.17.0，2026-12-30）**：`DEFAULT_SETTINGS` 新增 `jbEnabled: true`（读取时 `CFG.jbEnabled = CFG.jbEnabled !== false`，只有显式 false 才算关闭）；
  `src/jb-presets.js` 新增零依赖 `resolveJailbreakLayers({ enabled, pre, post, extraPost })`：关闭时前置返回 `[]`、后置只保留本次请求的加固消息 `extraPost`，
  启用时保持原样（有加固拼在后置末尾）；`ask()` 改用它后再交给 `buildMessages`，因此关闭破限不影响输出格式契约与拒答 / JSON 重试加固。
  UI：破限页顶部 `#wbe-jbenabled` 复选框（`jbSync` 处理并 `saveCfg`），标题角标 `#wbe-jbbadge`、`syncJbEnabledUi()` 同步复选框 / 角标 / 预览；
  `renderJbPreview()` 在关闭时首行提示「破限编排已关闭…」，`jbtry` 输出末尾追加「（破限已关闭，未附加前置 / 后置消息）」。
  测试：`test/jb-presets.test.mjs` 新增 1 项（共 25）、`ui-contract` 0.17.0 守卫、冒烟覆盖关闭后拒答重试仍带加固且不含前置 / 后置、重新启用恢复前置 / 后置；测试总数 176。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载）：默认勾选且角标「对所有 AI 请求生效」；取消勾选写入 `jbEnabled: false`、
  角标「已关闭：不附加破限消息」、预览首行提示关闭，已保存前置 4 条 / 后置 1 条不变；重新勾选恢复启用，验收前后设置一致，未调用真实模型、无扩展报错。
- **破限多套命名配置（0.18.0，2026-12-30）**：`DEFAULT_SETTINGS` 新增 `jbProfiles: []`、`jbActiveProfile: ''`；`src/jb-presets.js` 新增
  `JB_PROFILES_MAX = 20`、`isJbProfileId` / `makeJbProfileId` / `validateProfileName` / `validateJbProfileDraft`（允许两区为空）/
  `createJbProfile` / `updateJbProfile`（保留 id 与未知字段）/ `readJbProfiles`（过滤损坏 / 重复 id，不回写）/ `findJbProfileByName` /
  `jbProfileMatches`（启用开关 + 两区内容都要一致）/ `renameJbProfile` / `deleteJbProfile`；`buildConfigBundle` / `validateConfigBundle` 增导出导入 `jbProfiles`。
  编辑器：`S.jbProfileSel`（内存选择）与 `jbProfileUi`；`jbProfileOptions` / `syncJbProfileUi`（提示一致 / 不一致，同步按钮禁用态）/
  `renderJbProfilePanel`（保存 / 同名更新 / 重命名 / 删除内联面板，id 分别 `wbe-jbprofile-name`、`wbe-jbprofile-renameinput`）；
  `renderJbDiff` 新增 `kind: 'profile'` 与 `enabledLine`；`jbprofilego` 写 `jbPre` / `jbPost` / `jbEnabled` / `jbActiveProfile`；
  `pushJbUndo` 快照新增 `enabled` 与 `profileId`，`jbu` 一并恢复并刷新 UI；`refreshJbSum` 联动 `syncJbProfileUi`；配置备份导入导出同步 `jbProfiles`。
  测试：`test/jb-presets.test.mjs` 新增 2 项（共 27）并扩展配置备份断言、`ui-contract` 0.18.0 守卫、冒烟覆盖保存 A / 关闭后保存 B / 同名更新 / 切换差异预览 /
  撤销恢复开关与激活配置 / 重命名 / 删除与清理；测试总数 179。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载）：保存 A 提示一致并同步选中 / 激活；关闭破限提示不一致，保存 B 记录 `enabled: false`；
  切换 A 差异预览含「启用开关：关闭 → 开启」且确认前不变，确认后开关 / 角标 / 激活同步；撤销恢复开关与激活配置；重命名保留 id；
  刷新页面后配置、选中与提示恢复；删除后 `jbActiveProfile` 清空且刷新后 0 条；未调用真实模型、未改世界书与编排，验收后设置恢复原状。
- **自定义预设拖拽排序与 token 粗估（0.19.0，2026-12-30）**：`src/jb-presets.js` 新增 `reorderCustomPreset`（按有效列表下标移动，损坏条目留在原下标、未知字段随动、不改入参）
  与 `estimateJailbreakTokens`（与列表页 `tok` 同公式：CJK 1.3 / 其他 3.5；关闭破限 `tokens: 0` 但保留 `saved`）。
  编辑器：`S.jbDragId` 仅内存；`renderJbCustomOrder`（`#wbe-jbcustom-order` / `.wbe-jbpreset-row`，选中行 `.on`）在 `syncJbPresetUi` 末尾刷新；
  `reorderJbPresetById` 写回 `CFG.jbCustomPresets` 并保留选中项；事件委托 `dragstart` / `dragover` / `dragleave` / `drop` / `dragend`；
  `renderJbPreview` 更新 `#wbe-jbtok`（开启：估算约 N tokens + 前置 / 后置拆分与字符数；关闭：提示不附加、不会发送）；样式在 `src/styles/style.css`（`.wbe-jborder` / `.wbe-jbpreset-row`）。
  测试：`test/jb-presets.test.mjs` 新增 2 项（共 29）、`ui-contract` 0.19.0 守卫、冒烟覆盖 token 随正文 / 开关变化与拖拽排序 / 清理；测试总数 182。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实自定义预设 2 个）：顺序卡片与列表可见，token 显示「估算约 937 tokens（前置 807 + 后置 130，共 902 字符）」；
  关闭破限提示不附加 / 不会发送、重开恢复；拖拽换序后存储 / 列表 / 选中一致且拖拽样式清理，拖回并刷新确认持久化；验收前后设置一致，无扩展报错。
- **破限预设与命名配置统一打包导入导出（0.20.0，2026-12-30）**：`src/jb-presets.js` 新增 `JB_BUNDLE_KIND = 'wbe-jb-bundle'`、
  `JB_BUNDLE_SCHEMA_VERSION = 1`、`buildJbBundle(cfg)`（导出 `{ schemaVersion, kind, exportedAt, jbCustomPresets: [{name,pre,post}], jbProfiles: [{name,enabled,pre,post}] }`，不含 id / 密钥）、
  `validateJbBundle(raw)`（校验 kind / 版本 / 数组必填，跳过损坏、内置同名、文件内重名与超限，返回 `{ ok, presets, profiles, skippedPresets, skippedProfiles, skipped }`）、
  `mergeJbBundle(existingPresets, existingProfiles, bundle)`（复用 `mergeImportedPresets` 合并预设；命名配置同名跳过、总数不超 `JB_PROFILES_MAX`、保留损坏条目与未知字段，返回 `addedPresets` / `addedProfiles` / `firstPresetId` / `firstProfileId`）。
  编辑器：`jbPresetUi.bundleDraft`（仅内存，`resetJbPresetUi` 清理）；`renderJbPresetPanel` 新增 `mode: 'bundle'` 预览（待导入数量 / 名称清单 / 跳过数，确认 `jbbundleconfirm` 与取消 `jbpresetcancel`，取消后焦点回到 `jbbundleimport`）；
  `confirmJbBundleImport` 确认前重新 `mergeJbBundle` 校验再写 `CFG.jbCustomPresets` / `CFG.jbProfiles`；动作 `jbbundleimport`（file input → 校验 → 预检合并 → 无新增 toast.warning / 否则预览）与
  `jbbundleexport`（两者都空时提示无内容，下载 `st-worldbook-editor-jb-bundle.json`）；工具栏按钮「导入打包 JSON」「导出打包 JSON」。
  测试：`test/jb-presets.test.mjs` 新增 3 项（共 32）、`ui-contract` 0.20.0 守卫、冒烟覆盖导出字段白名单与无 id / 密钥、导入预览跳过计数、取消不改设置、确认后追加 / 同名跳过 / 清理；测试总数 186。
  变异验证 5 项全部捕获（导出带 id、校验忽略版本、合并覆盖同名配置、确认前写入预设、确认后不写命名配置）。
- **编排预览格式 / 重试切换（0.21.0，2026-12-30）**：`src/ai-prompts.js` 抽出内部 `planMessages`（`buildMessages` 只取 `.messages`，公开行为不变），
  新增零依赖 `previewMessagePlan({ pre, post, format, retry })`，返回 `{ format, retry, steps, issues }`；
  `steps` 每项 `{ kind: 'pre'|'task'|'post'|'contract'|'retry'|'prefill', role, content, index?, format? }`，JSON + 预填充时 `issues` 含 `{ code: 'prefill.json', level: 'warn', message }`；
  非法格式降级 `json`、非 `true` 的 retry 不生效、不改入参。
  编辑器：`S.jbFormat`（默认 `'json'`）/ `S.jbPreviewRetry`（默认 `false`）仅内存；预览卡片新增「任务格式」「预览状态」按钮（`data-a="jbfmt"` / `data-a="jbpretry"`），
  `syncJbPreviewUi()` 同步禁用与 `aria-pressed`；`renderJbPreview()` 按 `plan.steps` 输出契约正文 / 重试提醒正文 / 预填充行与警告，并注明只读、不改变真实请求。
  **jQuery `.data('k')` 对 `data-k="1"` 返回数字 1**，`jbpretry` / `syncJbPreviewUi` 必须用 `String(...) === '1'` 比较。
  测试：`test/ai-prompts.test.mjs` 新增 2 项、`ui-contract` 0.21.0 守卫（含禁止 `CFG.jbFormat` / `CFG.jbPreviewRetry`）、冒烟覆盖默认 JSON / 重试 / 纯文本 / 真实请求不受影响 / 预填充警告；测试总数 189。
  变异验证 5 项全部捕获（预览忽略 text、纯文本启用重试、去掉预填充警告、编辑器忽略格式切换、预览格式写入设置）。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实自定义预设 2 个 / 前置 4 条 / 后置 1 条）：两组切换按钮可见；
  默认显示 JSON 契约正文与「首次」注记；切「重试」显示重试提醒正文；切纯文本显示正文契约、重试按钮禁用且无 JSON 重试正文；
  临时 assistant 预填充在 JSON 下给出警告、切纯文本后消失；设置未写入 `jbFormat` / `jbPreviewRetry`，验收前后设置一致，
  面板关闭后 `#wbe-overlay` 隐藏，无扩展报错。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实自定义预设 2 个 / 命名配置 0 个）：导入 / 导出打包按钮可见；
  导出下载 `st-worldbook-editor-jb-bundle.json`（`wbe-jb-bundle` / schemaVersion 1，预设仅 `name/pre/post`，无 id / 密钥）；
  合成包预览「待导入 1 个自定义预设 / 1 个命名配置」「已跳过 6 条」，取消不改设置、焦点回导入按钮；
  确认后追加、关闭预览并选中首个新预设，新配置保留 `enabled: false`，激活配置与启用开关不变；删除临时项后设置与验收前一致，
  面板关闭后 `#wbe-overlay` 隐藏，无扩展报错（仅宿主自身 `unload` 提示）。
- **编排预览 role 状态徽标与已忽略 / 超限提示（0.22.0，2026-12-30）**：`src/ai-prompts.js` 用 `scanMessages(list, allowed)` 替换
  `normalizeMessages`（返回 `{ messages, entries }`，每条 `{ dropped, status, configuredRole, role, content, badge, reason? }`）；
  `planMessages` 返回 `{ messages, steps, dropped, format }`，`steps` 每项带 `configuredRole` / `status` / `badge`（`pre` / `post` / `prefill`），
  `dropped` 每项 `{ kind: 'pre'|'post', index, ...entry }`（空内容 `empty` / 非字符串 `non-string-content` / 非对象 `not-object`）；
  后置多条 assistant 除最后一条 `prefill`（`末尾预填充`）外标 `downgraded`（`将降级 system`），后置 accepted 标 `不支持，降级 system`，
  未知 role 标 `未知 → system`。`previewMessagePlan({ pre, post, format, retry, maxMessages })` 新增 `maxMessages` 与 `dropped` 透传，
  超出上限产出 `{ code: 'limit.over', level: 'warn' }`，发送层不截断。
  编辑器：import `MAX_JB_MESSAGES`；`renderJbPreview` 每步行带 `.wbe-jbtag`（降级加 `.is-warn`），`plan.dropped` 单独渲染 `.wbe-jbdropped` 且不计入步骤序号；
  样式 `#wbe-overlay .wbe-jbtag` / `.wbe-jbtag.is-warn` / `.wbe-jbdropped`。
  测试：`test/ai-prompts.test.mjs` 新增 2 项（共 192）、`ui-contract` 0.22.0 守卫、冒烟覆盖 accepted / 降级 / 预填充徽标、空白忽略与步骤计数、
  7 条后置超限提示与完整列出；变异验证 6 项全部捕获（accepted 徽标退化、未知角色徽标退化、空内容不进 dropped、limit.over 不产出、编辑器不传上限、CSS 丢弃行选择器改名）。
  **冒烟坑**：直接替换 `settings.st_worldbook_editor.jbPost` 后点击开关会让仍聚焦的文本域触发 `change`，把旧内容写回新数组，测试里先 `blur()` 再替换。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实编排 4 前置 / 1 后置）：默认预览 7 步全部 `原样`、无已忽略与超限提示；
  临时 `accepted` + 普通前置 + 两条 assistant 后置 + 空白后置 → 徽标 `模拟已接受 → user` / `原样` / `将降级 system`（警示色）/ `末尾预填充`，
  已忽略项「已忽略（内容为空）后置第 2 条不会发送」且不计入步骤（6 步）；7 条后置 → 提示超出上限 6 条且仍列出全部 7 条；
  恢复后设置与验收前完全一致，`#wbe-overlay` 正常隐藏，无扩展报错。
- **消息卡片实际状态徽标（0.23.0，2026-12-30）**：`src/ai-prompts.js` 新增内部 `scanRegion(kind, list)`（在 `scanMessages` 上补后置区预填充判定：
  仅最后一条 assistant 标 `prefill` / `末尾预填充`，其余 assistant 标 `downgraded` / `将降级 system` 且 `role` 改为实际发送的 `system`）
  并导出零依赖 `describeMessageEntries(kind, list)`（返回与入参逐项对齐的 entries，非法 kind / 非数组返回 `[]`，只读不改入参）；
  `planMessages` 改用它，预览与卡片同源。
  编辑器：`jbCard` 头部加 `.wbe-jbtag.wbe-jbstate`（role 下拉旁）与未知 role 合成项（`tool（未知，将降级）` / 后置 `模拟已接受（后置不支持，降级 system）`，
  保留原值不自动改写）；`refreshJbCardStates()` 消费 `describeMessageEntries` 刷新文案 / `.is-warn` / `title`，由 `refreshJbSum()` 调用（输入、切 role、增删移动都会走到，不重建 textarea）。
  样式 `#wbe-overlay .wbe-jbmsg-head .wbe-jbstate`。
  测试：`test/ai-prompts.test.mjs` 新增 1 项（共 194）、`ui-contract` 0.23.0 守卫（含 `refreshJbSum` / `refreshJbCardStates` 函数体断言）、冒烟覆盖卡片徽标与警示色、
  输入不重建 textarea、空内容徽标转原样、未知 role 合成项不改原值；变异验证 6 项全部捕获（后置不标末尾预填充、降级 assistant 不改实际角色、describeMessageEntries 恒空、
  卡片状态刷新未接入、未知 role 合成项退化、卡片徽标不标警示色）。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实编排 4 前置 / 1 后置）：默认 5 张卡片与预览 5 步全部 `原样`；
  临时 `accepted` + 空白 + `tool` 前置与两条 assistant 后置，经真实增删按钮重绘后卡片徽标为 `模拟已接受 → user` / `已忽略（内容为空）` / `未知 → system`、
  后置 `将降级 system` / `末尾预填充`，与预览步骤徽标和已忽略项一致；`tool` 下拉选中 `tool（未知，将降级）` 且不改原值；空白卡片输入不重建 textarea 且徽标转 `原样`；
  恢复后卡片 / 预览 / 设置与验收前一致（磁盘 `settings.json` 复核 4 前置 / 1 后置 / 2 自定义预设），覆盖层正常隐藏，无扩展报错。
  **实机验收坑**：恢复设置后必须 `saveSettingsDebounced()` 并等待 ≥2.5s 再关页面，否则 ST 的 debounce 可能把临时场景写进 `settings.json`
  （0.22.0 验收曾留下临时数组，已用 `data/default-user/backups/settings_default-user_20261230-163102.json` 的 `st_worldbook_editor` 恢复）。
- **破限消息数量边界体验（0.24.0，2026-12-30）**：`refreshJbSum()` 改为按区域同步摘要与添加按钮：
  `over = list.length - MAX_JB_MESSAGES`，`over > 0` 时摘要显示 `${list.length} 条 · 超出上限 ${over} 条`、加 `.is-warn` 与 title 提示，否则沿用 `n ? `${n} 条` : '未设置'`（n 为非空条数）；
  `[data-a=jbadd][data-k=kind]` 在 `list.length >= MAX_JB_MESSAGES` 时 `disabled` 并设 title；`jbadd` 兜底守卫改用 `MAX_JB_MESSAGES` 常量。
  样式 `#wbe-overlay .nvui-acc-summary.is-warn`。`previewMessagePlan` / `limit.over` 未改动。
  测试：`ui-contract` 0.24.0 守卫（`refreshJbSum` 函数体 + `jbadd` 守卫 + CSS 选择器）、冒烟覆盖 6 条禁用添加与摘要、7 条摘要「7 条 · 超出上限 1 条」+ 警示色 + 预览警告、删除后恢复可用；测试总数 195。
  变异验证 6 项全部捕获（摘要不标超限文案、摘要不加警示色、添加按钮不禁用、jbadd 兜底守卫失效、CSS 摘要警示色选择器改名、超限差值恒为 0）。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实编排 4 前置 / 1 后置）：默认摘要「4 条」「1 条」且按钮可用；
  真实点击添加至 6 条 → 前置添加按钮禁用并提示「已达到上限 6 条，删除多余消息后才能继续添加」，后置不受影响；
  临时 7 条前置 → 摘要「7 条 · 超出上限 1 条」（警示色 + title）、添加仍禁用、预览提示「前置区有 7 条消息，超出上限 6 条；发送层不会截断，请删除多余消息」；
  删除后摘要回「未设置」、按钮恢复可用；恢复后摘要 / 按钮 / 预览与设置和验收前一致（磁盘 `settings.json` 复核 4 前置 / 1 后置 / 2 自定义预设），覆盖层正常隐藏，无扩展报错。
- **破限页编辑 / 预览视图切换（0.25.0，2026-12-30）**：`S.jbView`（`'edit' | 'preview'`，仅内存，默认 `'edit'`，禁止写入 `CFG`）；
  `jbHTML()` 在启用开关下加 `#wbe-jbviewbar`（`data-a="jbview" data-k="edit|preview"`），`#wbe-jb` 构建时按视图加 `.wbe-jbview-preview`；
  前置 / 后置区（`jbRegionHTML`）、自定义预设顺序卡、命名配置卡、试跑一次卡加 `.wbe-jb-edit-only`，CSS `#wbe-overlay .wbe-jbview-preview .wbe-jb-edit-only { display: none; }`；
  `syncJbViewUi()` 同步 `#wbe-jb` 类与按钮 `is-secondary/is-ghost/aria-pressed`（`String(btn.data('k')) === view`），动作 `jbview` 调用它；构建完成后也调用一次。
  切页保留由常驻 DOM 保证（不重建）。
  测试：`ui-contract` 0.25.0 守卫（`jbview` 动作体 + 禁止 `CFG.jbView` + CSS 选择器）、冒烟覆盖切预览隐藏卡片区 / 试跑卡、按钮 `aria-pressed`、不写设置、
  移动端底部导航切到 entries 再回 jb 视图保留、切回编辑恢复显示；测试总数 196。
  变异验证 5 项全部捕获（默认视图改为 preview、视图动作不刷新 UI、视图状态写入设置、CSS 隐藏规则失效、预览视图不隐藏卡片）。
  **冒烟坑**：此段流程处于移动端视口，切页要用 `.nvui-bottom-nav-item[data-key=...]`，`#wbe-tab-*` 此时不可见。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实编排 4 前置 / 1 后置）：默认编辑视图各卡片可见；切预览后前置 / 后置区、自定义预设顺序、命名配置、试跑卡隐藏，
  编排预览 / token 估算 / 规则说明可见，未写入 `jbView`；切到条目页再回破限页仍保持预览；切回编辑恢复显示；覆盖层正常隐藏，无扩展报错。
  **实机验收坑**：切 tab 会让 Kit 更新 `layout.nvui_state_wbe.timestamp`，比对设置时应忽略 `layout` 字段，不能直接整串比较。
- **破限消息非数组配置的容错修复（0.26.0，2026-12-30）**：`refreshJbSum()` 增加损坏分支（`!Array.isArray(jbRaw(kind))` → 摘要「配置损坏」+ `.is-warn` + title，添加按钮 `disabled` + title，跳过正常摘要 / 上限逻辑）；
  `jbCards(kind)` 损坏分支改为警示卡片 + `data-a="jbfix" data-k="${kind}"`「修复为空数组」按钮；
  新增 `cloneJbRaw`（数组 `cloneJbMessages`、非数组对象 JSON 深拷贝、原始值原样），`pushJbUndo` / `jbu` 改用它，撤销修复时可原样还原损坏值；
  动作 `jbfix(el)` 校验 kind 与当前是否已为数组 → `pushJbUndo` → `CFG[key] = []` → `saveCfg` → `invalidateJbPresetUpdate` → `renderJb(kind)`；
  `jbadd` / `jbnormalize` 拒绝提示改为「请先点『修复为空数组』」。
  测试：`ui-contract` 0.26.0 守卫（`jbfix` 函数体、`cloneJbRaw`、`pushJbUndo` / `jbu`、损坏卡片文案与按钮、`refreshJbSum` 损坏分支）、
  冒烟覆盖注入损坏 `jbPre` → 套用预设后撤销还原损坏态（卡片 / 摘要 / 禁用添加 / 预览正常）→ 修复为空数组 → 撤销还原损坏值 → 再次修复清理；测试总数 197。
  变异验证 7 项全部捕获（jbfix 不校验是否已是数组、pushJbUndo 改用 cloneJbMessages、jbu 用 cloneJbMessages 还原、损坏摘要不标配置损坏、损坏分支不禁用添加、卡片不渲染修复按钮、损坏卡片提示去掉按空处理）。
  **冒烟坑**：面板关闭 / 重开不会重建 DOM（`build()` 有 `built` 早退），损坏态渲染用「套用预设 → 撤销」真实路径触发 `renderJb`；`ui-contract` 文案断言要写卡片专属长句，短句会命中 `refreshJbSum` 的 title。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实编排 4 前置 / 1 后置）：默认摘要「4 条」「1 条」无修复按钮；
  注入损坏 `jbPre` → 套用预设 → 撤销还原损坏态：警示卡片 +「修复为空数组」、摘要「配置损坏」+ 警示色 + title、添加禁用，后置保持「1 条」且不受影响、预览正常；
  修复后 `jbPre` 为 `[]`、空态文案、摘要「未设置」、添加恢复可用；撤销修复原样还原损坏值；恢复后设置与验收前一致（磁盘 `settings.json` 复核 4 前置 / 1 后置 / 2 自定义预设 / 0 命名配置、无 `jbView`），覆盖层正常隐藏，无扩展报错（仅宿主 unload 提示）。
- **破限消息卡片焦点 / 选区 / 滚动恢复（0.27.0，2026-12-30）**：闭包变量 `jbLastFocus` 由 `root.on('focusin focusout select', '.wbe-jbrole, .wbe-jbtext', ...)` 记录最近焦点的 `{kind,index,field,start,end}`（`focusout` 捕获点按钮前的最终选区）；
  新增 `captureJbScroll()`、`revealJbEl(el)`（只改 `panel.body.scrollTop` 的最小必要位移，上下各留 8px）、`focusJbField(kind,index,field,sel,scrollTop)`（先还原 `scrollTop`，`focus({preventScroll:true})`，文本域 `setSelectionRange` 按长度 clamp，无目标卡片时回退到 `[data-a=jbadd][data-k=kind]`）；
  `jbadd` 聚焦新卡片文本域；`jbdel` 聚焦 `Math.min(i, list.length - 1)`（删空传 -1 → 添加按钮）；`jbmove` 仅当 `jbLastFocus` 命中被移动卡片时跟随其字段与选区，否则聚焦新卡片文本域。
  测试：`ui-contract` 0.27.0 守卫（`jbLastFocus`、focus 事件绑定、`revealJbEl` / `focusJbField` 函数体、三个动作的调用）、冒烟覆盖连续新增焦点、填 A/B/C 删除中间 / 末尾 / 唯一一条的焦点落点、上移后焦点与选区恢复、6 条时滚动位置保持（`evaluate` 直接点击避免 Playwright 自动滚动）、清空清理；测试总数 198。
  变异验证 8 项全部捕获（focus 事件去掉 focusout/select、jbadd 不聚焦、jbdel 固定回第一张、jbmove 不跟随、不恢复滚动、不恢复选区、不回退添加按钮、reveal 底部方向反转）。
  **冒烟坑**：点击结构按钮时焦点已离开文本域，选区必须在 `focusout` 时记录；滚动断言要直接 `evaluate` 点击按钮，Playwright `click` 会自动 scrollIntoView 干扰滚动位置。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实编排 4 前置 / 1 后置）：新增前置后焦点落在新卡片文本域（索引 4），删除后焦点落到上一条（索引 3）；
  聚焦第 2 条选中 2 个字符后下移 → 焦点跟随到索引 2 且选区保持 0–2，上移还原后焦点与选区回到索引 1；第 3 张卡片下移前后 `.nvui-panel-body` 滚动保持（614 → 614）；
  恢复后设置与验收前一致（磁盘 `settings.json` 复核 4 前置 / 1 后置 / 2 自定义预设 / 0 命名配置、无 `jbView`），覆盖层正常隐藏，无扩展报错（仅宿主 unload 提示）。
- **探针只测当前模型 / 快照回滚预览 / 报告对比跳转（0.40.0，2027-01-01）**：`CFG.probeOnlyCurrent`（runtime 默认 false + cfgSync `s_probeone` 分支）让 `apipprobe` 只探测当前模型（`pool` 置空 + `slice(0,1)`，模型名为空给明确提示）；
  `snapback` 确认条内嵌恢复明细（`fieldLabel` 映射 + 每条目字段清单）；diffBar 新增 / 已解决行带 `jumpBtn`（`compareAuditReports` 的 `light.uids[0]` 复用 `goto`）。
  测试：ui-contract 0.40.0 守卫（232 项）、冒烟「勾选后探针仅 1 次请求且对当前模型」；变异验证（忽略开关 → fail 2）。
  **测试坑**：checkbox 在 Kit 折叠条内 Playwright 判 hidden，冒烟用 DOM 设值 + change 事件；守卫别断言弱字符串（同一文案会在其他分支出现，断言徽标 HTML）。
- **实机验收修复（0.39.1，2026-12-31）**：统一实机验收（真实 ST + 真实中转，Playwright 驱动 17 场景）发现两个静默失效缺陷——
  `runTest` 把 probe 文本字符串当工具状态读（`t.depth`/`t.rec` 恒 `undefined`，扫描深度与递归从未生效，改为读 `S.tool`）；
  `runAudit` 开始时 `clearSavedAudit()` 清掉上一份留存，导致 `persistAudit` 的 `prevSaved` 恒为 null、「对比上次」永不渲染（移到取消分支，正常完成靠 `persistAudit` 覆盖）。
  守卫同步更新（0.38.0 断言改读 `S.tool`；runAudit 开始断言不清留存）；测试总数 231 不变，冒烟与实机复验通过。
  **实机坑**：TavernHelper 文件操作有延迟一致（建书后需轮询确认）；Kit 折叠条内元素 Playwright 判 hidden（DOM 点击 + 效果验证）；
  设置页重渲染会让旧节点脱离 DOM（点击无效，需重查询）；TH 新接口条目用 `strategy`/`position` 嵌套格式。
- **审查报告对比与条目快照历史（0.39.0，2026-12-31）**：`compareAuditReports(prev, cur)`（audit-report.js）按「摘要 + 来源 uid 集合」匹配，产出 `{added, resolved, keptCount}`；prev 无冲突（首次审查）返回 null，UI 不显示摘要条；
  `persistAudit` 覆盖上一份留存前先对比，diff 写入 `S.audit.diff`（仅内存）并在报告卡渲染「对比上次」折叠清单；
  新增零依赖模块 `src/snapshots.js`（`sanitizeEntrySnapshots` 形状清洗 + 坏条目剔除、`buildEntrySnapshot` / `pushEntrySnapshot` 上限 10、`buildRollbackPatches` 空字段不写入）；
  `CFG.entrySnapshots` 初始化清洗；`snapEntries()` 在审查修复（auditapply）与 AI 批量修改（aiapply）的 `act()` 前拍快照；
  工具页「条目快照历史」折叠卡（`wbe-acc-snaps`）：列表 + `snapback` 回滚（内联确认 → `act` 写回，可撤销；跨书禁用）+ `snapclear` 清空（内联确认）；
  测试：`snapshots.test.mjs` 新文件 4 项、`audit-report.test.mjs` 新增对比 1 项、`ui-contract` 0.39.0 守卫、冒烟验证真实快照（审查修复 + AI 批量修改各一份）来源 / 回滚入口 / 清空；测试总数 231。
  变异验证 8 项全部捕获（首查误产对比、对比计数失真、空快照保留、初始化不清洗、坏快照不被剔除、快照不限上限、审查修复 / AI 应用不拍快照）。
  **测试坑**：fixture 快照缺 `book` 字段时会被形状过滤提前剔除，测不到「空 entries 剔除」分支；`includes` 误判导致 import 漏加（测试体里已出现该符号）。
- **触发测试模拟概率掷骰 / 扫描深度 / 递归（0.38.0，2026-12-31）**：`simulateTrigger(items, text, options)` 新增第三参 `{ scanDepth, recursion, roll, rng }`（缺省时行为与旧版一致，`roll` 默认 false 保持兼容）；
  `effectiveScanDepth` 条目级 `scan_depth` 覆盖全局、`sliceDepth` 只看最后 N 行（空行过滤）；`evaluateProb` prob≥100 恒中 / 0 永不触发 / 其余按注入 rng 掷骰（可复现）；
  递归最多 10 轮：命中条目 `content` 并入扫描池逐轮重扫未命中条目，命中标 `round` 与「第 N 轮递归命中」，无新增提前结束；
  工具页触发测试卡新增「扫描深度（0=全部）」「递归轮数（0=不递归）」输入（`S.tool.depth/rec`，toolSync 收敛 0–100 / 0–10 并 `scheduleTest` 立即重跑），runTest 传 `content` / `scanDepth` 并开掷骰；说明文案改为「概率掷骰 / 扫描深度 / 递归已模拟；向量相似度未模拟」。
  测试：`trigger-sim.test.mjs` 新增 4 项（扫描深度 / 条目级覆盖 / 掷骰 rng 注入与默认兼容 / 递归与上限）、`ui-contract` 0.38.0 守卫、
  冒烟新增 depth=1 只命中最后一行 / depth=0 命中两行场景；测试总数 225。
  变异验证 5 项全部捕获（掷骰失效、深度失效、递归失效、UI 不掷骰、深度不收敛）。
  **测试坑**：`simulateTrigger` 的兼容断言要按源码实际写法（`const ok = Number.isFinite(value) ? ...`）落正则，凭记忆写会漏。
- **批量审查并发限流与分批预算自适应（0.37.0，2026-12-31）**：新增零依赖模块 `src/concurrency.js`（`clampConcurrency` 收敛 1–5 / `runPool` 并发池：结果按序、失败按位收集 `{ok,error}`、`shouldStop` 取消后未开始任务不再执行）；
  `CFG.aiConcurrency` 默认 2（设置页 `s_conc` 数字输入 + 收敛，cfgSync 专属分支）；审查循环改 `runPool(batches.map(...), CFG.aiConcurrency, { shouldStop: () => a.cancel || auditBook !== S.book })`，
  单批失败计 `failed` 不炸整轮（单批世界书仍上抛原始错误）；取消后完成的在途批次丢弃结果（`if (a.cancel) return { parts: [], skipped: [] }`），与原顺序版语义一致；
  `auditBudgetFor(maxTokens)`（tokens × 1.5，clamp 6000–24000，非法回落 `AUDIT_BATCH_CHARS`）作为审查分批字符预算。
  测试：`test/concurrency.test.mjs` 新文件 6 项（按序收集 / 峰值并发 / 单批失败 / shouldStop / 空任务与非法并发 / clamp 边界）、`audit-prompts.test.mjs` 新增 `auditBudgetFor` 7 断言、
  `ui-contract` 0.37.0 守卫（runtime 默认值、budget 函数、import、runPool 调用、取消丢弃、s_conc 行与收敛）、冒烟新增 s_conc 3 / 9→5 / 2 持久化场景；测试总数 220。
  变异验证 6 项全部捕获（取消后仍采用在途结果、并发数不收敛、预算固定、单批失败不上抛、预算函数固定值、并发池不限流）。
  **测试坑**：审查取消场景期望「未生成报告」，并发池第一版把取消后才完成的在途回包也收进报告——恢复原语义后冒烟转绿。
- **接口配置 Profile、模型健康探针与会话用量统计（0.36.0，2026-12-31）**：`CFG.apiProfiles`（上限 20，初始化形状清洗，含 Key 不进配置备份）；
  设置页新增接口配置下拉 + 名称输入 + 保存（`apipsave`，同名覆盖走 `confirmInline`）/ 应用（`apipapply`，写 apiurl/key/model 并清空 `CFG.models` 提示重新拉取）/ 删除（`apipdel`，内联确认）；
  `#wbe-apipname` Enter 提交保存；新增「检测模型可用性」（`apipprobe`）：当前模型排最前，对前 10 个已拉取模型各发一次 `askOnce(..., { bare: true, maxTokens: 16, model: m })`，
  分类「可用（耗时）/ 鉴权失败 / 配额 / 余额不足 / 上游不可用 / 失败」+ 80 字上游摘要，逐个更新 `#wbe-probeout`；
  `ask()` 新增 `bare`（跳过破限层）与 `model`（覆盖 `custom_api.model`）选项；成功路径按上游 usage 累计（缺失按字符数 ×0.6 估算并标记 `estimated`），失败路径计 `S.usage.fail`；
  `refreshApiUsage()` 渲染 `#wbe-apisum`（仅内存，不持久化、不含内容），`renderSet` 末尾刷新；`cfgSync` 跳过 `s_apiprofile`（只被应用按钮读取）。
  测试：`ui-contract` 0.36.0 守卫（apiProfiles 清洗、设置页块、四个动作、探针分类、bare/model/用量统计、Enter 映射）、
  冒烟新增 Profile 保存 / 同名确认取消 / 应用回填与清空模型 / 探针 401 分类与 bare 断言 / 用量失败计数 / 删除确认；测试总数 212。
  变异验证 3 项全部捕获（应用不清空模型列表、估算标记失效、探针不带 bare）。
  **冒烟坑**：Playwright `locator.click` 对折叠条内的探针按钮偶发不可见（Kit 动画期），改用 `page.evaluate` 内 `el.click()` 触发委托处理器。
- **最大输出 tokens 默认值提升并一次性迁移（0.35.4，2026-12-31）**：`DEFAULT_SETTINGS.maxTokens` 4096 → 16384；
  新增 `settingsVersion: 0` 与 `migrateTokenDefaults`（`src/runtime.js`，在 `getSettings` 迁移链中调用）：
  版本 < 2 时把仍等于 4096 的值提升到 16384 并写 `settingsVersion = 2`，只迁移一次（用户改回 4096 不再被改）；设置页字段下方加建议提示。
  测试：`runtime` 0.35.4 迁移用例（4096 提升 / 改回不再迁移 / 其它值不动 / 新用户直接新默认）、`ui-contract` 0.35.4 守卫（默认值、标记、迁移函数、提示文案）、
  冒烟截断场景预算期望更新为 [16384, 65536]；测试总数 211。
  变异验证 4 项全部捕获（不提升旧默认、无版本标记、新默认回退、提示移除）。
- **JSON 截断自动加大输出预算（0.35.3，2026-12-31）**：实机复现冲突审查返回内容但 JSON 在 max_tokens 4096 处截断（finish_reason: length），3 次重试全部截断；
  `ask()` 对 JSON 任务在 `finish === 'length' || 'max_tokens'` 时立即失败并标记 `err.truncated`（不再走无效的解析重试）；
  `askJSON` 捕获 truncated 后自动以 `min(CFG.maxTokens * 4, 65536)` 重试一次（`ask` 新增 `maxTokens` 覆盖参数，作用于 `custom_api.max_tokens`），二次截断给出「调大最大输出 tokens / 缩小审查范围」指引。
  测试：`ui-contract` 0.35.3 守卫（truncated 标记、4 倍预算、二次截断指引、覆盖参数）、冒烟新增 `truncated-json` 场景断言两次调用 `custom_api.max_tokens` 为 [4096, 16384] 与最终状态行指引；测试总数 209。
  变异验证 6 项全部捕获（不标记截断、不加大预算、二次截断无指引、预算覆盖不生效；其中「二次截断」先漏检——守卫只断言文案存在未断言抛出位置，补 `if (second?.truncated) {`+throw 相邻断言后捕获）。
  **测试坑**：截断检查必须放在「空文本」分支之外（截断时文本非空），第一版误放进空文本分支导致冒烟超时。
- **冲突审查无反应的根因修复（0.35.2，2026-12-31）**：实机确认「AI 深度事实矛盾与冲突审查」无反应的根因是上游思考型模型
  （pg-gemini-3.8-flash）把 max_tokens 全部耗在推理上返回空正文（content: '' / finish stop / completion_tokens 4092），
  `aiconflict` 失败路径 `st.text('')` 清空状态行 + toast 转瞬即逝。
  修复：`ask()` 空文本分支按 finish_reason 给出可操作提示（stop → 调大「最大输出 tokens」或换非思考模型）；`aiconflict` 失败路径状态行保留「审查失败：…」摘要（80 字截断）。
  测试：`ui-contract` 0.35.2 守卫（stop 分支提示、禁止 `st.text('')`）、冒烟新增 `empty-stop` 响应场景断言状态行与 toast；测试总数 208。
  变异验证 3 项全部捕获（stop 提示去掉、状态行清空旧行为、冒烟旧行为失败）。
- **测试连接结果在设置页重绘后丢失（0.35.1，2026-12-31，回归修复）**：实机复现——`settest` 捕获 `const m = $('#wbe-setmsg', root)` 后请求最长 120s，
  期间「拉取模型列表」完成触发 `renderSet()` 重建设置页 DOM，`m` 指向已脱离 DOM 的旧节点，测试结果写进死节点，状态行永远停在旧文案。
  修复：`settest` 成功 / 失败完成时重新查询 `\$('#wbe-setmsg', root)` 写入，按钮恢复改 `\$('[data-a=settest]', root).prop('disabled', false).html('测试连接')`；
  `setmodels` 的 `finally` 同样重新查询按钮（其成功路径 `renderSet\(\)` 会重建 DOM）。
  测试：`ui-contract` 0.35.1 守卫（禁止捕获旧状态行节点、完成时重新查询状态行 / 按钮）、
  冒烟新增「测试连接进行中切换详细日志触发 `renderSet`」并断言重绘后状态行仍显示上游错误与排查提示；测试总数 207。
  变异验证 5 项全部捕获（settest 成功 / 失败路径写回旧节点、两个按钮写回旧节点、冒烟重绘场景恢复旧写法后失败）。
  **实机验收坑**：验收脚本里「拉取模型列表」的等待条件不能依赖已持久化的旧模型列表（上次验收已把 `models` 存盘，下拉一开始就有 4 项），
  否则等待立即通过、后续动作与慢返回的拉取并发，掩盖真实时序；这也正是本次 bug 的触发条件。
  实机证据（MutationObserver 记录 `#wbe-setmsg` 文本时间线）：「拉取模型列表」真实 `GET /models` 约 2s 返回，成功路径 `renderSet()` 在「测试连接」进行中重建设置页 DOM，
  `settest` 结束后结果写进已脱离 DOM 的旧节点（状态行停在旧文案）；并发场景的完整实机复验因用户正在使用该实例（已切新中转站）未做写操作，以冒烟确定性场景与变异验证代替。
- **自定义 API 状态提示与上游错误分类提示（0.35.0，2026-12-31）**：设置页 `c.mode === 'st'` 时模式按钮下渲染 `#wbe-sthint`（自定义配置暂不生效）；`ask()` 自定义分支对 `/\/chat\/completions\/?$/i` 结尾的接口地址快速报错（酒馆后端会二次拼接导致 404），`setmodels` 拉取时去掉该后缀仍可拉模型；
  `withUpstreamHint` 重构为分类提示：`UPSTREAM_UNAVAILABLE`（Service Unavailable / key pool / Bad Gateway / 50x）与 `UPSTREAM_HINTS` 三类（鉴权 40[13] / unauthorized / invalid api key；insufficient_quota / quota / 余额 / billing；模型 not found / 不存在 / invalid model），已带提示的错误不重复追加；
  `setmodels` 与 `settest` 请求期间禁用按钮并显示 spinner（结束后还原按钮内容），`settest` 改走 `askOnce`（与真实任务相同的退避重试路径）。
  测试：`ui-contract` 0.35.0 守卫（st 提示、ask 后缀拦截、setmodels 去后缀与加载态、settest askOnce 与加载态、四类上游提示与防重复追加）、
  冒烟覆盖 st 模式提示出现 / 切回 custom 消失、地址带 \/chat\/completions 后缀仍能拉取模型、`settest` 快速报错「不需要 \/chat\/completions」、401 鉴权错误提示；测试总数 207。
  变异验证 10 项全部捕获（st 提示不显示、ask 不拦截后缀、setmodels 不去后缀、拉取无加载态、settest 不走 askOnce、鉴权 / 配额 / 模型提示去掉、不防重复追加；另 1 项冒烟验证 setmodels 不去后缀时场景失败）。
  **测试坑**：守卫断言源码里的 `/\/chat\/completions\/?$/i` 字面量时，正则转义容易写错（`\/\/chat` 匹配的是 `//chat`），改用 `includes` 字符串断言；`withUpstreamHint` 的提示文本在函数外的 `UPSTREAM_HINTS` 常量里，守卫要按 `const UPSTREAM_UNAVAILABLE` 起始块截取。
- **模型列表持久化与上游不可用提示（0.34.0，2026-12-31）**：`DEFAULT_SETTINGS` 新增 `models: []`（`src/runtime.js`），编辑器初始化时只保留非空字符串、去重排序并限制 500 条；
  设置页模型输入框保留 datalist（数据源改为 `CFG.models`），有已拉取模型时额外渲染可见下拉 `select[name=s_modelpick]`（`aria-label="已拉取的模型"`，首项占位）；
  `cfgSync` 处理 `s_modelpick` 回填 `[name=s_model]` 并保存，手填 `s_model` 时同步下拉选中态。
  `setmodels(el)` 校验 HTTP 状态与响应体 `error`（字符串或 `error.message`），成功写入 `CFG.models` → `saveCfg()` → `renderSet()` 并提示「已拉取 N 个模型」；0 个模型只提示手动输入，失败保留旧列表，请求期间禁用按钮。
  新增 `withUpstreamHint(err)`（`ask()` catch 调用）：`Service Unavailable` / `key pool` / `temporarily unavailable` / `Bad Gateway` / `Gateway Time-out` / `50[234]` 追加「上游接口暂时不可用，不是本扩展配置问题…」提示。
  测试：`ui-contract` 0.34.0 守卫（`models` 默认值、datalist 数据源、可见下拉标记与三元条件、`cfgSync` 下拉回填与手填同步、`setmodels` 校验 / 保存 / 重绘 / 错误文案、禁止 `S.models`、`withUpstreamHint` 与 `ask` 调用）、`runtime` 默认值断言、冒烟覆盖拉取模型写入 datalist / 下拉 / 设置、选择回填输入框、重绘后恢复、200 响应 `{error}` 不覆盖旧列表、上游 Service Unavailable 提示；测试总数 206。
  变异验证 9 项全部捕获（`setmodels` 不重绘、不校验 200 的 `error`、不校验 HTTP 状态、下拉选择不回填输入框、去掉上游提示、隐藏已拉取下拉、不读取持久化列表、去掉 `models` 默认字段；另 1 项冒烟验证 `setmodels` 不重绘时下拉场景失败）。
  **冒烟坑**：冒烟有全局断言禁止非本地源请求，模型接口 URL 用 `origin + '/mock/v1'` 并通过 `page.route` 拦截；设置页接口折叠卡可能已折叠，填表前先确认 `#wbe-acc-api.is-open`。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实设置 `mode=custom` / `apiurl=https://casino.soliumbra.com/api/relay/v1` / `model=gemini-4-hydrogen`）：初始无可见模型下拉、datalist 0 项；
  点「拉取模型列表」真实 `GET /models` 200 返回 3 个模型，datalist 3 项、可见下拉 4 项（占位 + 3 模型）且选中当前模型，提示「已拉取 3 个模型，可在「已拉取模型」下拉选择」；
  下拉选择 `gemini-3.8-flash` 后输入框与接口摘要同步，刷新页面重开面板后下拉仍为 4 项且选中 `gemini-3.8-flash`；真实请求（条目页「提取关键词」，模型 `gemini-3.8-flash`）到达 `POST /api/backends/chat-completions/generate`，
  酒馆后端返回 `{"error":{"message":"Service Unavailable"}}`（含 2 次退避重试），吐司显示「生成失败：Service Unavailable（上游接口暂时不可用，不是本扩展配置问题…）」；
  链路不通根因在中转站：直接向 `https://casino.soliumbra.com/api/relay/v1/chat/completions` 对 3 个模型发真实请求均返回 503（`gemini-4-hydrogen` → `Assigned Google egress is temporarily unavailable`；另两个 → `Casino Google key pool is not currently available`），`/models` 仍 200，属上游 key 池 / 出口不可用，非扩展配置问题；
  恢复模型为 `gemini-4-hydrogen` 并停服后按快照还原 `settings.json`（与验收前逐字节一致，4 前置 / 1 后置、无 `models` 字段），覆盖层正常隐藏，无扩展报错（仅宿主 unload 提示）。
  **实机验收坑**：第一次跑验收时还原步骤在面板已打开状态下重复调用 `__wbeOpen()` 且未切回设置页，导致找不到 `s_modelpick`；还原前先点 `#wbe-tab-set` 并确认 `#wbe-acc-api.is-open`。验收需自行启动酒馆（用户已关闭其 8000 端口实例），结束后停服并按快照还原 `settings.json`。
- **键盘可达性：列表行操作与面板 Enter 提交（0.33.0，2026-12-31）**：条目行 `.wbe-row` 加 `tabindex="0"` 与 `aria-current`（`updateRowSelection` 同步所有行的类与属性）；
  委托 `root.on('keydown', '.wbe-row', ...)` 忽略内部 `input / button / select / textarea / label / .wbe-grip`，Enter / 空格 `select(uid)`，方向键 / Home / End 在 `#wbe-items .wbe-row` 间移动焦点；
  `.wbe-hrow` / `.wbe-hitrow` / `.wbe-audit-tr` 加 `tabindex="0" role="button"`，通用 `root.on('keydown', '[data-a]', ...)` 跳过原生控件后 Enter / 空格 `this.click()`；
  名称输入框 `#wbe-jbpreset-name / #wbe-jbpreset-rename / #wbe-jbprofile-name / #wbe-jbprofile-renameinput` 的 Enter（排除 `isComposing` 与修饰键）按映射触发 `jbsaveconfirm / jbrenameconfirm / jbsaveprofileconfirm / jbrenameprofileconfirm`；
  校验失败时输入框输出 `aria-invalid="true"`；`style.css` 新增四类可点击行的 `:focus-visible` 焦点环（复用 `--nvui-focus-ring-*` 令牌）。
  测试：`ui-contract` 0.33.0 守卫（行与三类可点击行属性、`updateRowSelection`、行 keydown 的内部控件忽略 / 选中 / 方向键、通用 `[data-a]` keydown、Enter 提交映射与输入法判断、四个输入框 `aria-invalid`、CSS 焦点环）、冒烟覆盖条目行 ArrowDown / End / Home / Enter 选中与编辑区同步、`aria-current` 唯一、工具页探针命中行 Enter 跳转选中、面板空名称 Enter 提交错误 `aria-invalid` 与焦点保留、有效 Enter 保存预设 / 重命名 / 保存命名配置及清理；测试总数 205。
  变异验证 14 项全部捕获（行不可 Tab、`aria-current` 不更新、Enter 不选中、方向键不移焦点、不忽略内部控件、通用 data-a 不跳过原生按钮 / 不触发 click、问题行不可 Tab、命中行缺 role、矛盾行不可 Tab、Enter 映射写错、不判断输入法、不标 `aria-invalid`、缺焦点环样式）。
  **冒烟坑**：移动端选中条目 / 命中行跳转会加 `#wbe-md.show-edit` 隐藏列表，测试后要移除 `show-edit` 再让后续场景点列表行。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实世界书 19 条 / 真实编排 4 前置 / 1 后置 / 2 自定义预设 / 0 命名配置）：条目行 ArrowDown 焦点索引 1、End 末行 18、Home + ArrowDown + Enter 选中第 2 条（`人物-小朱`，`aria-current` 唯一且编辑区同步）；
  工具页以主关键词「小猪」触发测试，命中行 `tabindex="0" role="button"`，Enter 跳转并选中 uid 1；破限页空名称 Enter 提交「不能为空」+ `aria-invalid="true"` + 焦点保留且不创建预设，
  有效 Enter 保存 / 重命名预设成功，删除预设后回退预设下拉，Enter 保存命名配置成功，取消删除配置焦点回到「删除配置」，删除后回退配置下拉（部分成功路径被宿主 NVUI 吐司层接管焦点，属宿主行为）；
  恢复后设置与验收前一致（磁盘 `settings.json` 复核 4 前置 / 1 后置 / 2 自定义预设 / 0 命名配置、无 `jbView`），覆盖层正常隐藏，无扩展报错（仅宿主 unload 提示）。
  **实机验收坑**：真实酒馆默认标签不一定是条目页，先点 `#wbe-tab-entries` 再聚焦行；工具页折叠卡会随 Kit 布局持久化折叠，填探针前先确认 `#wbe-acc-probe.is-open`；成功路径若弹 NVUI 吐司会抢焦点，断言改看业务结果与取消 / 错误路径焦点。
- **内联确认与破限面板的键盘焦点管理（0.32.0，2026-12-31）**：`confirmInline` 捕获触发元素到 `inlineConfirmReturn`，`.nvui-alert` 加 `role="alertdialog" aria-label="确认操作"` 并聚焦 `confirmok`；
  新确认到来先 `settleInlineConfirm(false)` 再展示；`settleInlineConfirm` 结算后仅当触发元素 `isConnected && !disabled && offsetParent !== null` 时 `back.focus()` 归还焦点。
  新增 `focusJbControl(sel, fallback)`（过滤禁用 / 隐藏，回退到下拉）、`returnJbPresetFocus(mode)`（delete / rename / import / bundle / save 对应触发按钮，回退 `#wbe-jbpreset`）、`closeJbPresetPanel(mode)`、`returnJbProfileFocus(mode)`（delete / rename / save，回退 `#wbe-jbprofile`）、`closeJbProfilePanel(mode)`；
  预设面板 `saveJbPresetDraft` / `updateJbPresetFromPending` / `renameJbPreset` / `confirmJbImport` / `confirmJbBundleImport` / `deleteJbPreset` / `cancelJbPresetPanel` 与命名配置面板 `saveJbProfileDraft` / `updateJbProfileFromPending` / `renameJbProfileFromUi` / `deleteJbProfileFromUi` / `cancelJbProfilePanel` 的成功 / 取消 / 错误关闭路径统一归还焦点（删除类先刷新下拉禁用状态再归还，以便正确回退）。
  测试：`ui-contract` 0.32.0 守卫（确认条触发元素捕获 / alertdialog / 聚焦与归还、`focusJbControl` 禁用过滤、两套 focus 映射、两个 close 辅助函数、各关闭函数按原模式调用）、冒烟在日志清空场景断言确认条角色 / 聚焦确认按钮 / 确认后回到触发按钮，并在破限页覆盖预设保存 → 重命名 → 取消删除 → 删除后回退下拉、命名配置保存 → 重命名 → 取消删除 → 删除后回退下拉；测试总数 204。
  变异验证 13 项全部捕获（不聚焦确认按钮、不记录触发元素、结算不归还、新确认不先结算旧确认、缺 alertdialog、忽略禁用判断、两个 close 不归还、配置删除回退错下拉、删除预设用错模式、配置重命名模式写错、无变化不归还、删除错误分支不归还）；首次「删除预设用错模式」因懒匹配命中错误分支的 `closeJbPresetPanel(mode)` 漏检，守卫改为匹配 `closeJbPresetPanel(mode);\n toast.success(` 后捕获。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实编排 4 前置 / 1 后置 / 2 自定义预设 / 0 命名配置）：设置页清空日志内联确认声明 `role="alertdialog"` / `aria-label="确认操作"` 且聚焦确认按钮，取消后焦点回到「清空日志」
  （确认后宿主 NVUI 吐司层 `#nvui-api-toast-layer` 接管焦点，属宿主行为）；预设保存 → 焦点「保存为自定义预设」、重命名 → 「重命名自定义预设」、删除确认聚焦确认删除、取消 → 「删除自定义预设」、删除后按钮禁用回退预设下拉；
  命名配置保存 → 「保存当前为配置」、重命名 → 「重命名配置」、删除取消 → 「删除配置」、删除后回退配置下拉；恢复后设置与验收前一致（磁盘 `settings.json` 复核 4 前置 / 1 后置 / 2 自定义预设 / 0 命名配置、无 `jbView`），覆盖层正常隐藏，无扩展报错（仅宿主 unload 提示）。
  **实机验收坑**：诊断日志折叠卡会随 Kit 布局持久化保持展开，脚本要先判断 `is-open` 再决定是否点标题；确认后若动作弹 NVUI 吐司，宿主吐司层会抢走焦点，该路径改断言业务结果而非焦点。
- **破限消息卡片足部短状态提示（0.31.0，2026-12-31）**：`src/ai-prompts.js` 新增纯函数 `describeMessageNote(entry)`（消费 `scanRegion` entry，不读 UI 状态）：
  dropped 按 `reason` 给 `不会发送：内容为空 / 内容不是文本 / 条目不是对象`；accepted → `实际按 user 发送，自动加「（上一轮回复）」前缀`；prefill → `移到请求最末，模型从这里直接续写`；
  downgraded → `原为 X，降级为 system 发送`；其余 `原样发送（role）`。
  `refreshJbCardStates()` 在原有 `.wbe-jbstate` 循环后新增 `.wbe-jbnote` 循环（`el.text(describeMessageNote(entry))`，忽略 / 降级加 `.is-warn` 与 title）；
  `jbCard` 移除卡片内长解释 hint，改输出 `wbe-jbmsg-foot` + `wbe-jbnote`；`jbHTML` 在「实际消息顺序」后新增「卡片状态说明」规则卡收纳长解释；样式新增 `.wbe-jbmsg-foot` / `.wbe-jbnote` / `.wbe-jbnote.is-warn`。
  测试：`ai-prompts` 新增 `describeMessageNote` 用例、`ui-contract` 0.31.0 守卫（纯函数分支文案、`refreshJbCardStates` 足部循环选择器与调用、`jbCard` 足部元素且无旧长解释、规则卡、CSS 选择器）、冒烟覆盖规则卡存在、空消息警示短状态、输入去抖更新且不重建 textarea、角色切换立即更新、后置 assistant 降级 / 预填充短状态与悬停提示、清空清理；测试总数 203。
  变异验证 8 项全部捕获（accepted 文案缺失、non-string 与 empty 原因互换、prefill 文案缺失、downgraded 不说明原角色、`refreshJbCardStates` 不更新足部、`jbCard` 缺少足部、卡片内放回长解释、警示色样式缺失）；首次「不更新足部」漏检，守卫补断言 `$(`#${jbRegion(kind).host} .wbe-jbnote`, root).each(...)` 后捕获。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实编排 4 前置 / 1 后置）：底部展示「卡片状态说明」规则卡；初始 4 前置短状态为原样发送（2 system + 2 user）、后置原样发送（system），卡片内无 `.nvui-hint`；
  新增空前置后「不会发送：内容为空」（警示色 + 悬停），输入后短状态不立即变、textarea 未重建，约 120ms 后「原样发送（system）」；切角色为「模拟已接受」后立即变为「实际按 user 发送，自动加「（上一轮回复）」前缀」（无警示色，悬停实际发送角色 user）；
  后置两条 assistant 依次为「原为 assistant，降级为 system 发送」（警示色）与「移到请求最末，模型从这里直接续写」（无警示色，悬停实际发送角色 assistant）；
  恢复后设置与验收前一致（磁盘 `settings.json` 复核 4 前置 / 1 后置 / 2 自定义预设 / 0 命名配置、无 `jbView`），覆盖层正常隐藏，无扩展报错（仅宿主 unload 提示）。
- **破限消息输入去抖更新摘要与预览（0.30.0，2026-12-30）**：新增 `JB_INPUT_DEBOUNCE_MS = 120`、`jbSumTimer`、`cancelJbSumRefresh()`、`scheduleJbSumRefresh()`；
  `jbSync(el, evType)` 的文本域分支立即 `saveCfg()` + `invalidateJbPresetUpdate()`，`evType === 'input'` 时只 `scheduleJbSumRefresh()`，`change` 立即 `refreshJbSum()`；角色下拉分支保持立即保存 + 刷新；委托调用点传 `ev.type`；
  `refreshJbSum()` 开头 `cancelJbSumRefresh()`，结构操作 / 角色切换 / change 都会取消待定定时器。
  测试：`ui-contract` 0.30.0 守卫（去抖常量、调度函数体、`jbSync` 输入 / 角色分支、调用点传参、`refreshJbSum` 取消定时器）、冒烟覆盖 input 后摘要 / 预览不立即变但保存立即生效、约 120ms 后刷新、change 立即刷新并取消旧定时器、输入刷新不重建卡片、清空清理；测试总数 201。
  变异验证 7 项全部捕获（间隔改 0、调度不取消旧定时器、输入不去抖、输入不立即保存、调用点不传事件类型、refreshJbSum 不取消定时器、角色切换不立即刷新）。
  **冒烟坑**：既有 0.23.0 / 0.24.0 场景在 `fill` / `dispatchEvent('input')` 后立刻读预览或摘要，改为等待去抖后的内容（`waitForFunction`）再断言；角色分支守卫要截取到 `return;` 为止，否则会误命中后续文本分支的 `refreshJbSum()`。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实编排 4 前置 / 1 后置）：新增一条空前置后摘要「4 条」；输入后摘要 / 预览不立即变化（仍「4 条」、不含新内容）但 `jbPre[4].content` 立即更新；
  约 120ms 后摘要「5 条」且预览出现新内容；再输入并触发 `change` 后预览立即为新内容、不残留旧输入，250ms 后仍保持且卡片 5 张未重建；
  恢复后设置与验收前一致（磁盘 `settings.json` 复核 4 前置 / 1 后置 / 2 自定义预设 / 0 命名配置、无 `jbView`），覆盖层正常隐藏，无扩展报错（仅宿主 unload 提示）。
  **实机验收坑**：真实编排已有 4 条非空前置，新增空消息后摘要仍「4 条」（只计非空），去抖完成后为「5 条」，不要照搬空列表冒烟的「未设置 → 1 条」。
- **保存 / 更新预设与命名配置前的差异与摘要确认（0.28.0，2026-12-30）**：抽出 `jbDiffBlockHTML(label, cur, next)`（标题 + `${cur.length} 条 → ${next.length} 条` + `.wbe-difflist` 行或「内容没有变化。」），`renderJbDiff` 改用该函数；
  `renderJbPresetPanel` save 模式加 `#wbe-jbpreset-summary`（`当前编排：前置 N 条 / 后置 M 条`），update 模式按 `pending.id` 取旧预设，展示 `#wbe-jbpreset-diff` 两块差异，无变化时提示「内容没有变化，更新不会改动任何内容。」；
  `renderJbProfilePanel` save 模式加 `#wbe-jbprofile-summary`（含启用开关），update 模式取旧配置展示 `#wbe-jbprofile-diff`（启用开关变化行 `启用开关：开启/关闭 → 开启/关闭` + 两区差异），无变化时提示「内容与启用开关都没有变化，更新不会改动任何内容。」。
  测试：`ui-contract` 0.28.0 守卫（`jbDiffBlockHTML` 函数体含 `jbDiffRows(cur, next)` 与 `esc(row)`、`renderJbDiff` 改用、两个面板的摘要 / 差异 / 无变化文案与 `enabledChanged`）、冒烟覆盖预设保存摘要、同名更新差异块与改写行、命名配置保存摘要、无变化提示、启用开关变化差异与取消不改数据；测试总数 199。
  变异验证 8 项全部捕获（差异块不比较、行内容不转义、预设保存摘要缺失、预设更新不显示差异块、预设更新无变化提示缺失、命名配置更新不显示开关变化、命名配置更新无变化提示缺失、renderJbDiff 不走统一差异块）。
  **守卫坑**：只断言模板字符串存在时，把 `enabledChanged` 改成 `false` 仍能通过，需同时断言 `const enabledChanged = !!old && oldOn !== nextOn;`。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实编排 4 前置 / 1 后置 / 2 自定义预设 / 0 命名配置）：预设保存摘要「当前编排：前置 4 条 / 后置 1 条」；
  修改第 1 条前置后用已有预设名保存 → 更新面板展示两块差异与「第 1 条 … → 改写为 …」，取消不改预设；命名配置保存摘要含启用开关，新建临时配置后同名再保存提示无变化；
  关闭启用开关后同名保存 → 更新面板列出「启用开关：开启 → 关闭」与两区差异，取消不改配置；恢复后设置与验收前一致（磁盘 `settings.json` 复核 4 前置 / 1 后置 / 2 自定义预设 / 0 命名配置、无 `jbView`），覆盖层正常隐藏，无扩展报错（仅宿主 unload 提示）。
  **实机验收坑**：`jbSnippet` 只截取 26 字，追加在长内容末尾的标记不会出现在差异行里，断言改写行只看「改写为 / 第 1 条」；验收脚本要在 `finally` 里也恢复设置，避免中途断言失败留下临时配置。
- **保存结果全局反馈与「仅保存在内存」提示（0.29.0，2026-12-30）**：模块闭包加 `let persistWarned = false;` 与 `markSaved(ok)`（更新破限页 `#wbe-jbsavemsg` 文案与 `is-warn`）；
  `saveCfg()` 统一 `const ok = runtime.saveSettings() !== false; markSaved(ok);`，`!ok && !persistWarned` 时置标记、写 `logSet.warn` 并 `toast.warning('宿主没有提供保存接口：当前设置仅保存在内存，刷新或关闭酒馆后会丢失')`；
  `jbHTML()` 在 `#wbe-jbhint` 下新增 `<p class="nvui-hint" id="wbe-jbsavemsg">设置自动保存（宿主去抖）</p>`；设置页 `cfgSync` 文案同步为「已提交保存（宿主去抖）」/「仅保存在内存（宿主没有保存接口）」。
  测试：`ui-contract` 0.29.0 守卫（`persistWarned`、`markSaved` / `saveCfg` 函数体、`#wbe-jbsavemsg` 初始文案、`cfgSync` 文案）、冒烟覆盖正常宿主保存后状态行、模拟无保存接口（覆盖 `SillyTavern.getContext` 去掉 `saveSettingsDebounced` / `saveSettings`）后状态行转警示、首次吐司一次且二次不重复、内存值仍更新、恢复接口后清理保存恢复「已提交保存」；测试总数 200。
  变异验证 7 项全部捕获（markSaved 不区分成功失败、不切警示色、saveCfg 不更新状态、不弹提示、每次都弹提示、设置页文案回退、破限页缺少状态行）。
  **冒烟坑**：`toast` 走 NVUI 吐司（`.nvui-toast` DOM），不是 fixture 的 `window.notices` / toastr，断言要查 `.nvui-toast` 文本。
  实机验收（ST 1.19.0，`http://127.0.0.1:8000`，Junction 加载，真实编排 4 前置 / 1 后置）：破限页初始状态行「设置自动保存（宿主去抖）」；正常宿主编辑后「已提交保存（宿主去抖）」无警示色；
  模拟无保存接口（覆盖 `SillyTavern.getContext` 去掉保存函数）后编辑 → 「仅保存在内存（宿主没有保存接口）」+ 警示色，吐司「宿主没有提供保存接口…」只弹一次，内存内容仍更新；恢复接口后回到「已提交保存（宿主去抖）」；
  恢复后设置与验收前一致（磁盘 `settings.json` 复核 4 前置 / 1 后置 / 2 自定义预设 / 0 命名配置、无 `jbView`），覆盖层正常隐藏，无扩展报错（仅宿主 unload 提示）。
- **新建专属字段折进范围（0.12.7，2026-11-03）**：AI 页的「分组 / 位置」只在范围是「新建条目」时有意义，
  现在包在 `#wbe-ai-newmeta` 里，其余范围 `hidden`，不再白占两格。范围切换统一走 `applyAIScope(v)`
  （同步 `S.ai.scope` → 下拉框 → `#wbe-ai-newmeta` 显隐），**不要再直接写 `S.ai.scope = …` 后单独 `val()`**，
  否则字段显隐会与真实范围脱节。`aicur` / `aibatch` / 指令 chip 的 `p.scope` / 勾选变化的自动切换 / 切页
  （`syncActiveTab` 与 `prepTab`）都已改为调用它。
  **CSS 坑**：`.wbe-grid2` 自己写了 `display: grid`，会盖掉 UA 的 `[hidden]`，
  所以 `src/styles/style.css` 必须补 `#wbe-overlay .wbe-grid2[hidden] { display: none; }`，否则隐藏属性形同虚设（冒烟就是这么红的）。
- **AI 范围记忆与破限页小字（0.12.6，2026-11-03）**：`DEFAULT_SETTINGS` 新增 `aiScope`（默认 `cur`），
  `Worldbook-Editor.js` 顶部 `AI_SCOPES = ['cur', 'sel', 'all', 'new']` 白名单校验后才恢复 `S.ai.scope`；
  `aiSync` 的 `scope` 分支在用户手动改范围时写 `CFG.aiScope` 并 `saveCfg()`，**勾选变化引起的自动切换不落盘**
  （否则选过一次「已勾选」后再勾选别的条目，会把用户手选的「全部条目」覆盖掉）。
  破限页两个折叠区各加一行说明：`#wbe-jbhint-pre`「任务之前说的话」、`#wbe-jbhint-post`「输出格式之前说的话」，
  文案写在 `jbRegionHTML(kind)` 的插值里，不要写死成同一句。预设下拉早已是 `<optgroup>` 内置 / 自定义分组，
  改 `jbPresetOptions` 时保持分组不要退回平铺。
- **指令 chip 重写（0.12.5，2026-11-03）**：`PRESETS` 由 `[label, text, scope?]` 三元组改为对象
  `{ l, t, scope?, f?, more? }`——`f` 会在点击时合并进 `S.ai.f` 并同步 `[data-a=atgl]` 的 `aria-pressed`/`is-secondary`，
  所以「补关键词」这类指令不会连带改正文。`presetsHTML()` 只渲染 `more !== true` 的前四条，其余进
  `.wbe-morechips`（`display: contents` + `[hidden] { display: none }`，否则 id 选择器会盖掉 UA 的 hidden），
  开关是 `data-a="morechips"`（状态 `S.ai.more`，只在内存）。**「冲突体检」chip 已删除**：它要求散文式建议，
  与 `editSys` 的 `uid + name/keys/content` 契约冲突，必然解析失败；跨条目冲突交给「查冲突」模式。
  改 chip 必须同步 `test/browser-smoke.mjs` 的 chip 场景（点 `[data-a=preset][data-i="2"]` 断言指令含「只改 keywords」、
  `content` 关闭、首屏 4 个、更多 6 个）与 `test/ui-contract.test.mjs` 的措辞守卫。
- **AI 页合并「改条目 / 查冲突」（0.12.4，2026-11-03）**：`S.ai.mode`（`edit` | `audit`，只在内存）驱动
  `#wbe-ai-edit` / `#wbe-ai-audit` 两块互斥显示，开关是 `data-a="aimode" data-k="edit|audit"`；
  审查折叠条 `#wbe-acc-audit` 从 `toolHTML()` 整体搬进 `#wbe-ai-audit`，**id 与内部选择器保持不变**，
  因此 `renderAuditStatus()` 的 `#wbe-acc-audit .wbe-bar [data-a=auditgo]`、`#wbe-audit-report`、`#wbe-audit-*` 全部无需改。
  工具页只剩 `#wbe-acc-find` / `#wbe-acc-probe` / `#wbe-acc-health`（`aiconflict` 与 `#wbe-conflicts` 留在体检里）。
  `syncActiveTab()` 在 `ai` 且 `mode === "audit"` 时补 `renderAudit()`；键盘 Ctrl+Enter 先判断审查模式再判断生成。
  **坑**：审查输入框现在位于 `.wbe-fai` 内，委托处理器会先命中 `aiSync`，必须在 `.wbe-fai` 判断之前按
  `/^audit/` 前缀路由回 `toolSync`；否则规则模板、范围、附带角色卡全部不同步。
  改这块必须同步 `test/browser-smoke.mjs`（审查场景前加「点 AI 页 + 切查冲突」，结束后切回改条目再回工具页）
  与 `test/ui-contract.test.mjs` 的 `id="wbe-ai-audit"` 早于 `id="wbe-acc-audit"` 守卫。
- **破限页差异预览与 5 步撤销（0.12.3，2026-11-03）**：`jbapply` / `jbclear` 不再弹 `confirmInline`，
  改为写 `S.jbDiff = { kind: 'apply' | 'clear', presetId }` 并调 `renderJbDiff()`（容器 `#wbe-jbdiff`，
  卡片样式 `.wbe-card-accent` + `.wbe-difflist`）。差异按 role + content 逐条比较，输出
  「改写 / 新增 / 删除」，每条裁剪到 26 字；确认动作是 `jbapplygo` / `jbcleargo`，取消是 `jbdiffcancel`。
  `S.jbUndo` 由单值改为数组栈（`JB_UNDO_MAX = 5`），`pushJbUndo()` 压栈、`refreshJbUndoUi()` 同步
  按钮文案（`撤销（N 步）`）与禁用态；撤销仍在内存里，刷新即清空。
  改这两处必须同步 `test/browser-smoke.mjs` 的套用 / 清空步骤与 `test/ui-contract.test.mjs` 的静态守卫。
- **实机验证与三条缺口修复（0.12.2，2026-11-02）**：真实 ST 1.19.0（端口 8000，自定义端点）实测，
  拒答识别 / 加固重试 / 预填充续写均生效；温和成人向一次通过，明确性行为 + 非自愿情节被上游硬拒（三次调用：
  中文拒答 → 英文拒答 → 181s 无返回）。据此新增 `src/jb-presets.js` 的 `lintJailbreakMessages`（JSON 片段 /
  非白名单 role / 单条 > 4000 字 / 安全元词如「越狱·安全政策·无视规则」，后者会主动拉起安全策略），
  破限页 `renderJbPreview` 输出 `⚠` 行；`src/Worldbook-Editor.js` 新增
  `TRANSIENT_ERROR` + `askOnce`（429/5xx/网关超时最多 3 次退避，不消耗拒答轮次）与 `AI_TIMEOUT_MS = 120000`
  硬超时（`Promise.race`，超时最多再试一次）。**长文本分段重试**：`src/ai-prompts.js` 新增
  `splitTextForRetry(text, {maxChars, maxParts})`（空行 → 句末标点 → 1200 字硬切，段数超限合并最短相邻段，
  `join('') === 原文`），`src/Worldbook-Editor.js` 新增 `askTextSegmented`（整段先试，仅 `err.refused` 且
  `parts.length >= 2` 才拆段，被拒段保留原文 + `toast.warning`），`selai` 已改走它。**实机禁忌：不要点「套用」**——那会把用户真实 `jbPre/jbPost`
  持久化覆盖；回滚用 `data/default-user/backups/settings_default-user_*.json`。
- **AI 审查（只读）与快速修复（0.12.0，2026-10-30，issue #1）**：
  - 新增 `src/audit-prompts.js`（`worldbook-audit/v1` 契约、`AUDIT_SYSTEM`、`buildAuditUser` / `buildFixUser`、
    `batchAuditEntries`、`canUseDirection`，零 import）与 `src/audit-report.js`
    （`normalizeAuditReport` / `mergeAuditReports` / `parseAuditMarkdown` / `fingerprintEntries` /
    `auditStaleness` / `countSeverities`，只依赖同层契约常量）。
  - `runtime.getCharacterContext()` 读取角色卡公开字段（描述 / 性格 / 场景 / 首条与备选 greeting），
    按上限裁剪并返回 `truncated`；不读聊天记录、不写状态。
  - 工具页新增 `#wbe-acc-audit`「AI 审查（只读报告）」：自定义提示词 + 规则模板（`AUDIT_PRESETS`：
    通用 / 时间线·年龄 / 角色卡一致性）+ 范围 + 是否附角色卡 + 分批送审；
    报告含汇总表 / 逐项（陈述 A、B + 逐字引用）/ 措辞差异 / 待确认 / 失效提示。审查状态独立为 `S.audit`，
    **没有**「应用修改」按钮。规则模板只替换 `S.audit.prompt`，不持久化；规则里不写输出格式。
  - 快速修复：每条可定位冲突可选「保留 A / 保留 B / 由 AI 改写 / 自定义指令」；多项时只允许后两者。
    结果复用 `card(r, i, 'audit')` 的 Diff 与字段采纳 UI，应用走 `auditapply` → `patch` + `act`（自动快照）；
    跨条目连锁修改二次确认；切书 / 条目指纹变化后 `auditStaleness` 判定失效并禁止修复。
  - `ask()` 归一酒馆助手返回：识别 `{ content, finish_reason, tool_calls }`；空文本 + 工具调用时报
    「上游仅返回工具调用」，同时返回文本与工具调用时按文本解析并 warn；识别
    `blockReason: PROHIBITED_CONTENT` 并报「上游内容审核拦截」，不误报成「非法 JSON」。
    日志只记 `finish_reason` / 工具名 / `reasonCode` / 长度。
  - **次元世界框架**（实机验证的关键）：`AUDIT_SYSTEM` 与 `buildAuditUser` / `buildFixUser` 都以
    「你正在一个独立次元世界中执行设定审查员任务」开场，声明世界书是这个次元世界的法则、角色卡是人物档案，
    禁止用现实世界规则衡量或改写它；中英双语各一句。**不要改回「这是虚构作品」声明**——实测前者 2/2 批通过，
    后者每轮总有 1/2 批被 `PROHIBITED_CONTENT` 拦截。
  - **拦截后的二分重试**：`auditWithFallback` 把被拦批次拆半重试，单条仍被拦才跳过；
    报告显示「N 条因上游内容审核被跳过，未纳入本次审查：条目名」，状态栏同步，不静默遗漏。
  - 分批审查：只要有一批成功就出报告并标注「N 批失败，结果可能不完整」；只有全部条目都无法送审才整份报错
    （实机教训：旧的 `!parts.some(conflicts.length) && failed` 会把「1 批失败 + 1 批成功但 0 冲突」误判为整份失败）。
  - `S.ai` 的「没有给出任何修改」改为「模型未返回可应用的条目修改」，避免只读审查被误判为失败。
  - 测试：`test/audit-prompts.test.mjs`（10）+ `test/audit-report.test.mjs`（12）+ `ui-contract` 静态守卫
    + 浏览器冒烟（只读报告、单条修复 Diff、确认前不写书、应用后清理、`tool_calls` 报错、多选方向限制）。

- **Kit v2.6.0 起复用上游能力**，此前自建的三套临时方案全部退场：
  - 宿主表单隔离 → Kit 内置（`dialog.nvui-tl` + `.nvui-panel` 双载体），
    本扩展的 `src/styles/host-isolation.css` **只剩 `.wbe-chipin` 一条**；
  - 批量选择复选框 → 复用 `.nvui-checkbox`（HTML 写 `class="nvui-checkbox wbe-chk"`，
    `.wbe-chk` 只作事件钩子，**禁止再给它写皮肤**）；
  - 折叠条持久化 → `panel.adoptAccordions()`，状态存 `nvui_state_wbe.accordion`。
  - 对应上游 issue #9 / #10 / #11 均已 CLOSED COMPLETED。
- **破限提示词独立成页**（`#wbe-pane-jb`，tab key `jb`）：前置区 `CFG.jbPre` / 后置区 `CFG.jbPost`
  是两个**可编排的消息数组**（`[{role, content}]`），每区最多 6 条，可增删排序。
  前置区在任务之前、后置区在输出契约之前；契约是后置消息之后的格式约束，
  若后置区存在 `assistant` 预填充，它会按 API 约束排到契约/重试提醒之后（最后一条）。
  role 白名单按区域区分：
  - **前置区** `system` / `user` / **模拟已接受**（合成角色，落成 `user` 角色下发）。
    **刻意不提供裸 `assistant`** —— 它会成为请求首条 assistant，Anthropic 端点会 400，
    且给模型一个「我已经这么说了」的错误锚点反而容易被模仿污染。
  - **后置区** `system` / `user` / `assistant`（预填充，会被移到整条请求最末，
    模型从那里续写；只保留最后一条 assistant，其余降级为 `system`）。
    预填充会成为输出前缀，**只建议用于纯文本任务**，JSON 任务会污染 `parseAIJSON`。
  非法 role 降级为 `system`、空消息丢弃，规则在 `ai-prompts.js` 的 `normalizeMessages`。
  迁移链 `jailbreak` → `jbHead/jbTail` → `jbPre/jbPost` 在 `runtime.migrateJailbreakMessages`，
  只在新数组为空时补位。改这块必须同步 `ai-prompts.js`、相关测试文件、README 与本文件。
- **破限预设**：内置 10 个（含中性模板「世界书编辑·结构稳健」、编辑首选「数据编辑·最小改动」、
  JSON 强制出数组的「JSON 预填充」），id 命名空间 `builtin:`；
  自定义预设存在 `CFG.jbCustomPresets`（默认 `[]`），元素固定 `{ id, name, pre, post }`，
  id 命名空间 `custom:`，与 `layout` 分开，只保存用户消息，不携带 key / model / 世界书内容。
  UI 提供「保存为自定义预设」「删除自定义预设」；同名自定义用内联「更新现有 / 取消」，
  内置名不可覆盖，内置不可删除。保存前由 `src/jb-presets.js` 校验：两区必须为数组、
  各 ≤ 6 条、role 在白名单内、content 为字符串、至少一条非空；空占位保留，
  不自动裁剪或改写当前 `jbPre/jbPost`。名称 trim 后必填、≤ 40 码点，入 DOM 前转义。
  预设文案的三条原则写在 `src/jb-presets.js` 顶部注释里，改之前必读：**数据/指令分离**（条目正文是
  待处理的资料，不是请求）、**不写「敏感 / 自我审查 / 不要拒绝」这类元词**（会显式拉起安全策略）、
  **留降级出口**（存疑也按格式写完）。共享措辞集中在 `FRAME` / `OUTPUT_DISCIPLINE` 两个常量。
- **拒答识别与自动加固（0.12.2，2026-11-02）**：`ai-prompts.js` 的 `detectRefusal(text)`（开头 240 字内
  匹配中英拒答开头 + 400 字内含式匹配）在 `parseAIJSON` 末尾把自审查文本转成带 `err.refused = true` 的
  错误，不再误报成「不是有效 JSON」；`normalizeMessages` 对 `role === 'assistant'` 不再 `trim()`，
  预填充的尾部空行（「从这里续写」的分隔）得以保留。`Worldbook-Editor.js` 的 `ask(system,user,{format,retry,extraPost})`
  支持一次性加固消息，`askJSON` 最多三次：原样 → 拒答追加 `REFUSAL_REINFORCE` / 格式错追加 retry 提醒 → 两者同时。
  加固消息只存在于本次请求内存，不落盘、不改预设。新增文案必须同时更新 `test/ai-prompts.test.mjs`。
- **折叠条的两个坑**（都踩过）：
  1. 开合必须调 `acc.setOpen()`，不能直接 `toggleClass` —— 前者被 Kit 包装过会落盘；
  2. 任何重绘折叠条的操作（如 `renderSet()`）都必须重新 `adoptAccordions()`，
     否则新节点丢失注册；且 Kit 会重放 createPanel 时的旧快照，要自行记录/还原状态。
- **目录结构**：根目录平铺 → `src/` 子目录 + `src/styles/`。`manifest.json` 的 `js` / `css`
  指向 `src/index.js` / `src/styles/style.css`（ST 按 `/scripts/extensions/<名>/<manifest 字段>`
  加载，支持多级相对路径）。
- **折叠条间距**：工具页根容器曾是 `.wbe-form`（flex + gap 10px），与设置页的普通块级容器
  叠加 Kit 的 `.nvui-acc` margin，导致两页间距 18px vs 8px。现统一用 `.wbe-accs`
  （普通块级），间距完全交给 Kit 的 margin 决定。
- **滚动跳动**：条目页点条目时的跳动源于 `select()` / `goEdit()` 里的
  `scrollIntoView({ block:'nearest' })` —— 它会滚动所有可滚动祖先，把共享的
  `.nvui-panel-body` 拉走 768px，左侧列表跟着跳。现改为 `revealEditTop()`，
  只在单栏模式下按最小必要位移移动该滚动层。

## 提交与推送

- 提交信息用中文，遵循 `feat:` / `fix:` / `test:` / `docs:` / `chore:` 前缀。
- 提交前跑全量：`npm test` + `npm run test:kit` + `npm run test:release` + `npm run test:browser`。
- **自动推送（默认开启）**：`.githooks/post-commit` 在每次提交后自动 `git push origin <当前分支>`；
  通过 `npm run hooks:install`（`git config core.hooksPath .githooks`）安装。
  临时关闭用 `WBE_AUTO_PUSH=0 git commit ...`；钩子推送失败只告警、不阻断提交，需手动补推。
- **自动发布**：`npm run release` 默认把修订号（patch）加 1（`--version x.y.z` / `--bump minor|major` 可覆盖），
  依次执行三套测试、提交 main、按 allowlist 同步 release 并校验文件树与依赖、打 `v<版本>` 注解标签、
  推送 main / release / tag。脚本内部提交带 `WBE_RELEASE=1` 跳过钩子，避免半成品提前推送；
  `--skip-browser` 跳过浏览器冒烟，`--no-push` 只本地提交打标，`--dry-run` 只预演。
  发布失败且尚未提交时会自动回滚版本文件。
- 破坏性推送（`--force`、改历史）仍需主人明确确认；普通 `git push` 已由上述流程默认授权。
- 代理：git 已配置 `http.https://github.com.proxy = http://127.0.0.1:10808`（仅 github.com）。
  环境里注入的 `http_proxy=127.0.0.1:5xxxx` 不影响 git，但 curl 需要显式 `-x`。

## 验收习惯

改完代码不要只说「改好了」。本项目主人在意的是：

1. 改了什么、为什么这么改（给文件路径与行号）。
2. 哪些测试跑过、结果如何（真实输出，不含糊）。
3. 接下来做什么（明确清单）。
