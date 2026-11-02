---
alwaysApply: false
paths: src/ai-prompts.js, src/worldbook-api.js
---

# AI 提示词与世界书接口层

改动 `src/ai-prompts.js` 或 `src/worldbook-api.js` 时适用。

## `ai-prompts.js`

- **必须保持零运行时依赖**——不 import 酒馆助手、不碰 `window`/`document`，
  否则 Node 单测跑不起来。这是它能被 `test/ai-prompts.test.mjs` 覆盖的前提。
- 消息顺序**固定**：
  前置消息（按序）→ 任务 system（含 style）→ 任务 user → **后置消息（按序）**
  → 输出契约 system →（json 且 retry 时）强化 JSON 提醒 system。
- **破限是两个消息数组**（`pre` / `post`，元素 `{role, content}`），不是两段文本。
  role 白名单按区域区分（见 `PRE_ROLES` / `POST_ROLES`）：
  - **前置区**：`system` / `user` / **模拟已接受**（`accepted` 是**合成角色**，
    不是真实 API role）。`normalizeMessages` 把它落成 `user` 角色并加
    「（上一轮回复）」前缀。
    **不要在前置区放裸 `assistant`** —— 它会成为请求首条 assistant，
    Anthropic 官方端点会 400（首条必须 user/system）；OpenAI 兼容端点虽接受，
    但等于给模型一个「我已经这么说了」的错误锚点，容易被模仿污染。
  - **后置区**：`system` / `user` / `assistant`。`assistant` 是**预填充**，
    会被移到整条请求最末，模型从那里续写（Chat Completion 的 API 约束）。
    只取**最后一条** assistant，其余降级为 `system` 且保持原位。
    预填充会成为输出前缀，**只建议用于纯文本任务**。
- **非法 role 降级为 system、空 content 丢弃**，在 `normalizeMessages` 里统一处理；
  不要为了「清理」把整条消息丢掉——用户写的内容比 role 更重要。
  但**「模拟已接受」不是非法 role**，它有专属分支，不要误降级。
- **输出契约必须压轴**：它是格式硬约束，排在它后面的任何指令都会削弱 JSON/正文稳定性。
  所以后置消息永远位于契约**之前**，不可越过。
- 任一条为空则跳过；`pre` / `post` 为空数组、`null` 或非数组时都不追加任何消息。不要内置破限文案。
- `format='text'` 时只要求正文，**不追加** JSON 重试提醒。
- 输出契约有两种：结构化任务用 `JSON_OUTPUT_CONTRACT`，纯文本用 `TEXT_OUTPUT_CONTRACT`。
  两者都要求「不输出思考过程/说明/Markdown」。
- `buildMessages()` 的 `system` 与 `user` 为空或非字符串时**抛 `TypeError`**，不要静默降级。
- `parseAIJSON()` 负责剥思考块、抽 JSON、修尾逗号；格式错误时由调用方重试**一次**，
  重试通过 `retry: true` 追加 `RETRY_REMINDER`。

## `audit-prompts.js` / `audit-report.js`

- 审查与编辑是**两套契约**，不要合并：
  - 编辑：`uid` + 允许修改的字段 → 进 Diff；
  - 审查：`worldbook-audit/v1` 报告 → 只读展示，**不产出条目修改**，审查区不得出现「应用修改」按钮。
- `audit-prompts.js` 必须零 import；`audit-report.js` 只允许 import `./audit-prompts.js`（契约常量）。
  白名单（类型 / 严重程度 / 性质 / 修复模式）只在 `audit-prompts.js` 定义，别处只引用。
- 模型输出不可信：uid 必须属于当前世界书，quote 必须能在原文逐字找到；
  不可定位的项不提供跳转与快速修复；Markdown 表格降级解析也不伪造 uid。
- 报告必须与来源世界书 + 涉及条目指纹绑定；切书或条目变更后 `auditStaleness` 判定失效，禁止修复。
- 修复只允许改报告项涉及的 uid；跨条目连锁修改必须二次确认；结果仍走 Diff，绝不直接写书。
- `S.audit` 与 `S.ai` 不得互相复用结果数组；`ask()` 的 `tool_calls` 空文本必须明确报错，不解析工具参数。

## `worldbook-api.js`

- 这是**兼容层**，不是业务层。所有酒馆助手接口调用都收敛到这里。
- 新旧接口并存，用 `call(api, [新名, 旧名])` 探测第一个存在的方法，
  缺失时抛**明确中文错误**（如「酒馆助手缺少 xxx 接口，请启用或更新酒馆助手」）。
- `getHelper` 是**注入的回调**，不是直接引用全局——每次调用都要重新解析。
- `mergeEntry` 对 `strategy` 与 `position` 做**深一层合并**，
  `strategy.keys_secondary` 还要再深一层。扁平覆盖会丢字段。
- `setEntries` 用 `updateWorldbookWith` 回调式写入前，
  要先校验 uid 仍存在，不存在则抛错让用户重新载入世界书。
- 写操作**永不静默失败**，错误必须冒泡到 UI 层提示。
