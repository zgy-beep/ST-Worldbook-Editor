import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { dirname, resolve, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const stripComments = css => css.replace(/\/\*[\s\S]*?\*\//g,'');
// 同时包含未跟踪的新文件，避免新加的样式/模块在依赖检查里被漏掉
const trackedFiles = () => execSync('git ls-files --cached --others --exclude-standard',{cwd:repoRoot,encoding:'utf8'}).trim().split('\n').filter(Boolean);
// 动态枚举 src/ 下的运行时 JS 文件，新加模块自动纳入静态守卫，不用手工登记
const srcJsFiles = () => trackedFiles().filter(file => file.startsWith('src/') && file.endsWith('.js')).sort();

test('extension manifest references local assets and exported lifecycle hooks',async()=>{
  const manifest=JSON.parse(read('manifest.json'));
  const packageJson=JSON.parse(read('package.json'));
  assert.equal(manifest.version,packageJson.version,'manifest.json 与 package.json 版本必须一致');
  assert.match(manifest.version,/^\d+\.\d+\.\d+$/);
  // 版本一致性：README / AGENTS / 业务样式头注释都必须跟 manifest 同版本
  assert.ok(read('README.md').includes(`当前版本：\`${manifest.version}\``),'README 当前版本未同步');
  assert.ok(read('AGENTS.md').includes(`当前版本 \`${manifest.version}\``),'AGENTS.md 当前版本未同步');
  assert.ok(read('src/styles/style.css').includes(`v${manifest.version}`),'style.css 头注释版本未同步');
  for(const key of ['js','css']) assert.ok(existsSync(new URL('../'+manifest[key],import.meta.url)));
  const source=read(manifest.js);
  for(const hook of Object.values(manifest.hooks)) assert.match(source,new RegExp(`export (?:async )?function ${hook}\\(`));
  assert.deepEqual(manifest.requires,[]);
});

test('business CSS obeys Kit tokens, scoping, and host compatibility constraints',()=>{
  const css=stripComments(read('src/styles/style.css'));
  const tokens=read('ui-kit/tokens.css');
  const defined=new Set([...tokens.matchAll(/(--nvui-[\w-]+)\s*:/g)].map(m=>m[1]));
  for(const match of css.matchAll(/var\((--nvui-[\w-]+)/g)) assert.ok(defined.has(match[1]),match[1]);
  assert.doesNotMatch(css,/!important|#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
  assert.doesNotMatch(css,/z-index\s*:\s*\d|position\s*:\s*fixed|--SmartTheme/);
  // Strip at-rules before checking each ordinary selector's scope.
  for(const match of css.matchAll(/([^{}]+)\{/g)) {
    const selector=match[1].trim();if(selector.startsWith('@')) continue;
    for(const part of selector.split(',')) assert.ok(part.trim().startsWith('#wbe-overlay'),part);
  }
});

test('host isolation layer is scoped, token-only, and the only place allowed to use !important',()=>{
  const css=stripComments(read('src/styles/host-isolation.css'));
  // 允许 !important（对抗宿主主题的全局 !important），但禁止颜色字面量。
  assert.doesNotMatch(css,/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
  assert.doesNotMatch(css,/--SmartTheme/);
  // 必须全部限定在 #wbe-overlay 内，不能污染酒馆宿主。
  for(const match of css.matchAll(/([^{}]+)\{/g)) {
    const selector=match[1].trim();if(selector.startsWith('@')) continue;
    for(const part of selector.split(',')) assert.ok(part.trim().startsWith('#wbe-overlay'),part);
  }
  // 必须真的用上 !important，否则等于没隔离。
  assert.match(css,/!important/);
  // 取值只能走 Kit 令牌。
  const tokens=read('ui-kit/tokens.css');
  const defined=new Set([...tokens.matchAll(/(--nvui-[\w-]+)\s*:/g)].map(m=>m[1]));
  for(const match of css.matchAll(/var\((--nvui-[\w-]+)/g)) assert.ok(defined.has(match[1]),match[1]);
  // 业务样式必须导入这一层，否则宿主主题一装就失效。
  assert.match(stripComments(read('src/styles/style.css')),/@import\s+url\(['"]?\.?\/host-isolation\.css['"]?\)/);
});

test('Kit version and desktop geometry match the requested 2.8.0 standard',()=>{
  const kitVersion=JSON.parse(read('ui-kit/package.json')).version;
  assert.equal(kitVersion,'2.8.0');
  assert.match(read('ui-kit/tokens.css'),/--nvui-panel-width:\s*720px/);
  // v2.8.0 新增 --nvui-kit-version 令牌，必须与 package.json 同版本
  assert.match(read('ui-kit/tokens.css'),new RegExp(`--nvui-kit-version:\\s*["']?${kitVersion.replace(/\./g,'\\.')}`));
  // 业务侧的 Kit 版本守卫不能漂移：升级 Kit 时必须同步 index.js / Worldbook-Editor.js
  for(const file of ['src/index.js','src/Worldbook-Editor.js']) {
    assert.match(read(file),new RegExp(`['"]${kitVersion.replace(/\./g,'\\.')}['"]`),`${file} 的 Kit 版本守卫未同步到 ${kitVersion}`);
  }
  assert.doesNotMatch(read('src/Worldbook-Editor.js'),/cdn\.jsdelivr|2147483647|showModal\(/);
});

test('Kit v2.8.0 self-check is wired into the bootstrap',()=>{
  const source=read('src/index.js');
  assert.match(source,/const KIT_VERSION = '2\.8\.0'/);
  // 运行时自检：版本 / CSS / 玻璃回退一次性诊断
  assert.match(source,/selfCheck\(/);
  assert.match(source,/expect:\s*KIT_VERSION/);
  // 玻璃自动回退是宿主正常降级，不能当成异常反复告警
  assert.match(source,/KIT_SELF_CHECK_IGNORED_ISSUES/);
});

test('diagnostic logger is a zero-dependency leaf wired into bootstrap and settings UI',()=>{
  const loggerSource=read('src/logger.js');
  // 叶子模块：不得 import 任何东西（Node 单测 / 无宿主环境都要能加载）
  assert.doesNotMatch(loggerSource,/^\s*import\s/m);
  // 脱敏红线：敏感字段名 + 运行时密钥形态
  assert.match(loggerSource,/SENSITIVE_KEY/);
  for(const pattern of ['api[-_]?key','authorization','Bearer','sk-']) {
    assert.ok(loggerSource.includes(pattern),`日志脱敏缺少 ${pattern}`);
  }
  // 三个运行时模块统一走 logger，不再各自裸 console
  for(const file of ['src/index.js','src/runtime.js','src/Worldbook-Editor.js']) {
    assert.match(read(file),/from '\.\/logger\.js'/,`${file} 未接入 logger`);
  }
  // 入口：全局异常捕获 + DevTools 排障句柄
  const indexSource=read('src/index.js');
  assert.match(indexSource,/captureGlobalErrors/);
  assert.match(indexSource,/__wbeLog/);
  // 运行时给日志导出提供宿主版本快照
  assert.match(read('src/runtime.js'),/export function getHostInfo/);
  // 设置页：诊断日志折叠条 + 四个动作
  const editorSource=read('src/Worldbook-Editor.js');
  assert.match(editorSource,/wbe-acc-diag/);
  for(const action of ['logcopy','logsave','logclear','logdebug']) {
    assert.match(editorSource,new RegExp(`data-a="${action}"`));
  }
  // 错误日志只传元信息摘要：safeLogText / errMeta 由 logger.js 统一导出，编辑器不得自持实现，
  // 也禁止把原始 err / err.message 直接交给 logger（可能携带模型原文）
  assert.match(loggerSource,/export function errMeta\(/);
  assert.match(loggerSource,/export function safeLogText\(/);
  assert.match(editorSource,/import \{[^}]*errMeta[^}]*safeLogText[^}]*\} from '\.\/logger\.js'/);
  assert.doesNotMatch(editorSource,/function errMeta\(/);
  assert.doesNotMatch(editorSource,/function safeLogText\(/);
  assert.doesNotMatch(editorSource,/log(?:AI|IO|Set)?\.(?:debug|info|warn|error)\([^;\n]*,\s*err\s*\)/);
  assert.doesNotMatch(editorSource,/log(?:AI|IO|Set)?\.(?:debug|info|warn|error)\([^;\n]*error:\s*err\b(?!Meta)/);
  // 面板增高契约：关闭 size 持久化（防旧 px 存档压矮）+ 业务作用域内把高度 token 提到 94vh
  assert.match(editorSource,/persist: \{ size: false/);
  assert.match(stripComments(read('src/styles/style.css')),/--nvui-panel-max-h:\s*94vh/);
});

test('form controls reuse Kit components instead of re-skinning them',()=>{
  const js=read('src/Worldbook-Editor.js');
  // 批量选择复选框必须复用 Kit 的 .nvui-checkbox（不再自绘皮肤）
  assert.match(js,/class="nvui-checkbox wbe-chk"/);
  // 折叠条交给 Kit 接管持久化，而不是自己往 layout 里塞自定义键
  assert.match(js,/panel\.adoptAccordions\(/);
  assert.doesNotMatch(js,/wbe_acc_state/);
  // 业务样式不得重画 .nvui-checkbox 的皮肤
  assert.doesNotMatch(stripComments(read('src/styles/style.css')),/#wbe-overlay \.wbe-chk\s*\{/);
  // 上游已内置 .nvui-input / select / textarea 的宿主隔离，隔离层不再重复实现
  const isolation=stripComments(read('src/styles/host-isolation.css'));
  assert.doesNotMatch(isolation,/nvui-input/);
});

test('module and asset paths stay resolvable after the src/ reorganisation',()=>{
  const files=new Set(trackedFiles());
  const onDisk=p=>files.has(relative(repoRoot,p).split(sep).join('/'));
  // 运行时依赖边：JS import + CSS @import，必须全部命中仓库内文件。
  // 只检查本扩展自己的 src/ 运行时文件；ui-kit/ 是自包含的独立项目，
  // 其模板目录里的 import 是给使用者参考的示例路径，不是真实依赖。
  const edges=[];
  for(const file of files){
    if(!file.startsWith('src/')) continue;
    if(!file.endsWith('.js')&&!file.endsWith('.css')) continue;
    const source=read(file);
    if(file.endsWith('.js')){
      for(const m of source.matchAll(/(?:^|\n)\s*(?:import[\s\S]*?from\s*|import\s*\(\s*)['"](\.[^'"]+)['"]/g)) edges.push([file,m[1]]);
    } else {
      for(const m of stripComments(source).matchAll(/@import\s+url\(['"]?([^'")]+)['"]?\)/g)) edges.push([file,m[1]]);
    }
  }
  assert.ok(edges.length>=7,`依赖边过少：${edges.length}`);
  for(const [file,spec] of edges){
    const target=resolve(repoRoot,file,'..',spec);
    assert.ok(onDisk(target),`断链：${file} -> ${spec}`);
  }
});

test('host access stays inside runtime.js and Wave 1 safeguards are wired',()=>{
  // A1：只有 runtime.js 可以直接访问 SillyTavern.getContext()
  const stripJsComments=source=>source
    .replace(/\/\*[\s\S]*?\*\//g,'')
    .replace(/(^|\n)[ \t]*\/\/[^\n]*/g,'$1');
  const srcFiles=srcJsFiles();
  assert.ok(srcFiles.includes('src/Worldbook-Editor.js'),'未枚举到 src/ 运行时模块');
  for(const file of srcFiles){
    if(file==='src/runtime.js') continue;
    assert.doesNotMatch(stripJsComments(read(file)),/globalThis\.SillyTavern|SillyTavern\.getContext/,
      `${file} 不应直接访问宿主 context，请通过 runtime.js`);
  }
  assert.match(read('src/runtime.js'),/export function getHostEventApi/);
  assert.match(read('src/index.js'),/getHostEventApi/);
  assert.match(read('src/index.js'),/peekGlobalNVUI/);

  // G02：保存结果可见（宿主没有保存接口时 UI 如实提示）
  assert.match(read('src/runtime.js'),/return persistSettings\(\)/);
  assert.match(read('src/Worldbook-Editor.js'),/仅保存在内存/);

  // G01：冲突报告来源绑定 + 跳转前 uid 校验
  const editor=read('src/Worldbook-Editor.js');
  assert.match(editor,/conflictSrc/);
  assert.match(editor,/来源《/);
  assert.match(editor,/该条目不存在/);

  // G05 / G06：帮助入口、无书引导、导入导出守卫、AI 首次使用提示
  assert.match(editor,/wbe-acc-help/);
  assert.match(editor,/wbe-nobook/);
  assert.match(editor,/请先选择或新建世界书/);
  assert.match(editor,/首次使用/);

  // §9.1 A2：触发命中行可跳转
  assert.match(editor,/wbe-hitrow[^`]*data-a="goto"/);

  // G07：体检规则复用零依赖纯函数模块
  assert.match(editor,/from '\.\/health-rules\.js'/);
  const rules=read('src/health-rules.js');
  assert.doesNotMatch(rules,/^\s*import\s/m);
  assert.match(rules,/invalid-regex/);
  assert.match(rules,/redos/);
});

test('storage red lines and Wave 2 contracts are wired',()=>{
  const stripJsComments=source=>source
    .replace(/\/\*[\s\S]*?\*\//g,'')
    .replace(/(^|\n)[ \t]*\/\/[^\n]*/g,'$1');
  const srcFiles=srcJsFiles();
  // A4：存储红线（任何模块都不得清空宿主 localStorage）
  for(const file of srcFiles){
    assert.doesNotMatch(stripJsComments(read(file)),/localStorage\.clear\s*\(/,`${file} 不得调用 localStorage.clear()`);
  }
  assert.match(read('src/runtime.js'),/st_worldbook_editor/);

  const editor=read('src/Worldbook-Editor.js');
  // 业务层不直接碰宿主设置存储 / context
  assert.doesNotMatch(stripJsComments(editor),/extensionSettings|SillyTavern\.getContext/);

  // G03：触发仿真抽成可测纯函数模块
  assert.match(editor,/from '\.\/trigger-sim\.js'/);
  assert.match(read('src/trigger-sim.js'),/from '\.\/health-rules\.js'/);

  // G08：导入先预览、确认后追加；导出「勾选优先」
  assert.match(editor,/wbe-import-preview/);
  assert.match(editor,/importconfirm/);
  assert.match(editor,/S\.checked\.size \? picked\(\) : S\.entries/);

  // G09：AI 结果逐字段采纳
  assert.match(editor,/aokf/);
  assert.match(editor,/采纳「/);

  // G11：分批失败保留部分结果 + 重试失败批次
  assert.match(editor,/aicretry/);
  assert.match(editor,/retryFailedAI/);

  // G04：上一条/下一条、离开页面前拦截、移动端吸底保存栏
  assert.match(editor,/data-a="preved"/);
  assert.match(editor,/beforeunload/);
  assert.match(stripComments(read('src/styles/style.css')),/position:\s*sticky/);

  // A4：data-a ↔ actions 一一对应（静态守卫，防止按钮没有处理函数）
  const actionsStart=editor.indexOf('const actions = {');
  const actionsBlock=editor.slice(actionsStart, editor.indexOf('\n  };', actionsStart));
  const actions=new Set([...actionsBlock.matchAll(/(?:^|\n)\s{4}(?:async\s+)?([A-Za-z_$][\w$]*)\s*(?:\(|:|,)/g)].map(match=>match[1]));
  const dataAs=new Set([...editor.matchAll(/data-a="([A-Za-z_$][\w$-]*)"/g)].map(match=>match[1]));
  for(const key of dataAs){
    assert.ok(actions.has(key),`data-a="${key}" 没有对应的 action`);
  }
});

test('Wave 3 contracts are wired',()=>{
  const editor=read('src/Worldbook-Editor.js');
  // G13：危险操作改用面板内联确认
  assert.match(editor,/wbe-inline-confirm/);
  assert.match(editor,/confirmInline/);
  // G14：高级机制只读展示
  assert.match(editor,/高级机制（只读）/);
  assert.match(editor,/advancedInfo/);
  // G10：破限编排预览 + 撤销栈（0.12.3 起 5 步）
  assert.match(editor,/wbe-jbpreview/);
  assert.match(editor,/jbUndo/);
  assert.match(editor,/data-a="jbu"/);
  assert.match(editor,/JB_UNDO_MAX = 5/);
  // 0.12.3：套用 / 清空先出差异预览，确认后才写盘（不再用确认条打断）
  assert.match(editor,/wbe-jbdiff/);
  assert.match(editor,/jbapplygo/);
  assert.match(editor,/jbcleargo/);
  // 0.12.8：列表概率不满 100% 时直接标出；破限页试跑只读且必须给出调用次数
  assert.match(editor, /wbe-meta-warn/);
  assert.ok(editor.includes('A.prob(e) < 100 ?'), '概率不满 100% 才输出角标');
  assert.ok(editor.includes('通过：${askCount} 次调用'), '试跑结果必须给出真实调用次数');
  assert.ok(read('src/styles/style.css').includes('#wbe-overlay .wbe-meta-warn'), '概率角标要有样式');
  // 0.12.8：记住上次的 AI 范围（白名单校验后再恢复，避免脏值）+ 两区小字说明
  assert.match(editor,/const AI_SCOPES = \['cur', 'sel', 'all', 'new'\]/);
  assert.match(editor,/AI_SCOPES\.includes\(CFG\.aiScope\)/);
  assert.match(editor,/if \(CFG\.aiScope !== a\.scope\) \{ CFG\.aiScope = a\.scope; saveCfg\(\); \}/);
  assert.match(editor,/wbe-jbhint-\$\{kind\}/);
  // 0.12.8：新建专属字段折进范围，切换统一走 applyAIScope
  assert.match(editor,/id="wbe-ai-newmeta"/);
  assert.match(editor,/function applyAIScope\(v\)/);
  assert.match(editor,/\$\('#wbe-ai-newmeta', root\)\.prop\('hidden', v !== 'new'\)/);
  // G15：配置备份（不含密钥），校验逻辑放在 jb-presets 纯函数
  assert.match(editor,/wbe-acc-backup/);
  assert.match(editor,/buildConfigBundle/);
  assert.match(editor,/validateConfigBundle/);
  const presets=read('src/jb-presets.js');
  assert.match(presets,/export function buildConfigBundle/);
  assert.match(presets,/export function validateConfigBundle/);
  // G12：世界书绑定可视化
  assert.match(editor,/wbe-binding/);
  assert.match(editor,/renderBinding/);
});

test('AI 审查（只读）与快速修复契约已接入（issue #1）',()=>{
  const editor=read('src/Worldbook-Editor.js');
  // 1. 独立状态与入口，不复用 S.ai.results 的「修改结果为空」语义
  assert.match(editor,/audit: \{/);
  assert.match(editor,/wbe-acc-audit/);
  assert.match(editor,/data-a="auditgo"/);
  // 0.12.8：审查区并入 AI 页的「查冲突」模式（工具页只留本地能力）
  assert.match(editor,/data-a="aimode"/);
  assert.match(editor,/id="wbe-ai-audit"/);
  assert.match(editor,/id="wbe-ai-edit"/);
  assert.ok(editor.indexOf('id="wbe-acc-audit"') > editor.indexOf('id="wbe-ai-audit"'), '审查折叠条必须在 AI 页模式容器内');
  // P1：指令 chip 的措辞要写明「只改什么」，低频动作收进「更多指令」，跨条目冲突交给查冲突模式
  assert.match(editor, /\{ l: '润色', t: '[^']*不改事实/);
  assert.match(editor, /\{ l: '补关键词', t: '[^']*只改 keywords/);
  assert.match(editor, /data-a="morechips"/);
  assert.match(editor, /more: true/);
  assert.doesNotMatch(editor, /\{ l: '冲突体检'/);
  assert.match(editor,/只读：审查不产生条目修改/);
  // 编辑模式文案必须准确，且不得再出现旧的误判文案
  assert.match(editor,/模型未返回可应用的条目修改/);
  assert.doesNotMatch(editor,/AI 没有给出任何修改/);
  // 2. 报告与来源世界书 / 条目指纹绑定，切书与条目变更后失效
  assert.match(editor,/auditStaleness/);
  assert.match(editor,/审查结果已失效/);
  // 3. 修复必须进 Diff：复用结果卡片的 audit 分组 + 独立应用动作，且跨条目要二次确认
  assert.match(editor,/card\(result, index, 'audit'\)/);
  assert.match(editor,/data-a="auditapply"/);
  assert.match(editor,/跨条目连锁修改/);
  assert.match(editor,/confirmInline/);
  // 4. tool_calls 兼容：识别 finish_reason，空文本给明确错误而不是「没有修改」
  assert.match(editor,/finish_reason/);
  assert.match(editor,/上游仅返回工具调用/);
  assert.match(editor,/readToolCalls/);
  // 4b. 内容审核拦截必须单独提示，不能误报成非法 JSON
  assert.match(editor,/内容审核拦截/);
  assert.match(editor,/PROHIBITED_CONTENT/);
  // 4d. 次元世界框架与拦截后的二分重试（不要改回「虚构作品」声明）
  assert.match(editor,/auditWithFallback/);
  assert.match(editor,/因上游内容审核被跳过/);
  const auditPrompts=read('src/audit-prompts.js');
  assert.match(auditPrompts,/次元世界框架/);
  assert.match(auditPrompts,/alternate dimension/);
  assert.doesNotMatch(auditPrompts,/虚构创作素材/);
  // 4c. 审查规则预设只替换规则文本，不写输出格式
  assert.match(editor,/AUDIT_PRESETS/);
  assert.match(editor,/name="auditpreset"/);
  // 5. 角色卡 / greeting 读取走 runtime，业务层不越层访问宿主 context
  assert.match(read('src/runtime.js'),/export function getCharacterContext/);
  assert.match(editor,/runtime\.getCharacterContext/);
  // 6. 纯函数边界：audit-prompts 零 import；audit-report 只依赖同层契约常量
  assert.doesNotMatch(read('src/audit-prompts.js'),/^\s*import\s/m);
  for(const spec of read('src/audit-report.js').matchAll(/from\s+'([^']+)'/g)) {
    assert.equal(spec[1],'./audit-prompts.js',`audit-report 只能依赖同层契约常量，发现 ${spec[1]}`);
  }
  // 7. 契约版本与白名单在纯函数模块里集中定义
  assert.match(read('src/audit-prompts.js'),/worldbook-audit\/v1/);
  assert.match(read('src/audit-report.js'),/normalizeAuditReport/);
  assert.match(read('src/audit-report.js'),/mergeAuditReports/);
  // 8. 审查报告区必须有汇总表 / 逐项 / 措辞差异 / 待确认 / 失效提示
  assert.match(editor,/wbe-audit-table/);
  assert.match(editor,/措辞差异（非矛盾）/);
  assert.match(editor,/待确认/);
  assert.match(editor,/报告已失效/);
});


test('0.13.1 release guard, CI and cancel-race contracts are wired',()=>{
  const editor=read('src/Worldbook-Editor.js');
  // 取消审查 / 取消 AI：在途回包必须丢弃，不得残留报告或可应用建议
  assert.ok(editor.includes('if (a.cancel) break;'),'取消后必须丢弃在途回包');
  assert.match(editor,/a\.status = '已取消审查（未生成报告）'/);
  assert.match(editor,/a\.results = \[\]; a\.failed = \[\];\r?\n\s+a\.status = '已取消';/);
  assert.match(editor,/已取消重试/);
  // 重试入口必须复位上次取消标记，否则重试会被立即打断
  assert.match(editor,/a\.busy = true; a\.cancel = false; a\.status = `重试/);
  // 日志摘要统一由 logger 导出（编辑器不再自持实现）
  assert.match(read('src/logger.js'),/export function safeLogText\(/);
  assert.match(read('src/logger.js'),/export function errMeta\(/);
  // 发布守护脚本与 CI
  const pkg=JSON.parse(read('package.json'));
  assert.ok(pkg.scripts['test:release'],'缺少 npm run test:release');
  assert.ok(existsSync(new URL('../scripts/check-release.mjs',import.meta.url)));
  assert.ok(existsSync(new URL('../scripts/release-lib.mjs',import.meta.url)));
  const ci=read('.github/workflows/ci.yml');
  for(const cmd of ['npm test','npm run test:kit','npm run test:release','npm run test:browser']) {
    assert.ok(ci.includes(cmd),`CI 缺少 ${cmd}`);
  }
});

test('0.14.0 custom preset rename, JSON import/export and role normalization are wired',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const presets=read('src/jb-presets.js');
  for(const fn of ['renameCustomPreset','normalizeJailbreakRoles','buildPresetBundle','validatePresetBundle','mergeImportedPresets']) {
    assert.match(presets,new RegExp(`export function ${fn}\\(`));
  }
  assert.match(presets,/PRESET_BUNDLE_KIND = 'wbe-jb-presets'/);
  for(const token of [
    'jbrenameopen','jbrenameconfirm','wbe-jbpreset-rename',
    'jbimport','jbimportconfirm','jbexport','st-worldbook-editor-jb-presets.json',
    'jbnormalize','jbnormalizego','renameCustomPreset','normalizeJailbreakRoles',
    'buildPresetBundle','validatePresetBundle','mergeImportedPresets',
  ]) {
    assert.ok(editor.includes(token),`缺少 ${token}`);
  }
  // 导入先预览、确认前不写盘；规范化角色走差异预览 + 撤销栈
  assert.match(editor,/待导入 \${added\.length\} 个自定义预设/);
  assert.match(editor,/将规范化 \${d\.changed \|\| 0\} 处角色/);
  assert.match(editor,/pushJbUndo\('规范化角色'\)/);
});

test('0.15.0 audit report persistence is bound to source book and fingerprints',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const report=read('src/audit-report.js');
  const runtime=read('src/runtime.js');
  // 设置里新增本地留存字段（默认 null），报告恢复逻辑走纯函数
  assert.match(runtime,/auditSaved: null/);
  assert.match(report,/export const AUDIT_SAVED_VERSION = 1/);
  assert.match(report,/export const AUDIT_SAVED_MAX_BYTES = 512 \* 1024/);
  assert.match(report,/export function buildSavedAudit\(/);
  assert.match(report,/export function restoreSavedAudit\(/);
  // 恢复时保留保存时的指纹，避免条目变更后重新计算指纹导致误判为未失效
  assert.match(report,/report\.meta\.fingerprint = safeFingerprint;/);
  // 来源书不一致时不得拿另一本书的条目做 uid / 引用校验
  assert.match(report,/entries: sameBook \? entries : \[\]/);
  for(const token of [
    'buildSavedAudit','restoreSavedAudit','persistAudit','restoreSavedAuditIfAny',
    'clearSavedAudit','已恢复上次审查报告','已本地保存（刷新可恢复）',
  ]) {
    assert.ok(editor.includes(token),`缺少 ${token}`);
  }
  assert.match(editor,/persistAudit\(report, a\.meta\)/);
  assert.match(editor,/function clearAudit\(\) \{[\s\S]*?clearSavedAudit\(\);[\s\S]*?renderAudit\(\);/);
  // 0.39.0 修复：runAudit 开始不得清留存，否则 persistAudit 的 prevSaved 恒为 null，「对比上次」永不渲染
  assert.doesNotMatch(editor,/a\.fix = null; a\.fixDraft = null; a\.lastFix = null;\r?\n\s+clearSavedAudit\(\);/);
  // 切换世界书后旧报告的跳转按钮不得指向新书同 uid 条目
  assert.match(editor,/const sameBook = String\(S\.audit\.report\?\.meta\?\.book \?\? ''\) === String\(S\.book\);/);
});

test('0.16.0 preset favorites and custom preset ordering are wired',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const presets=read('src/jb-presets.js');
  const runtime=read('src/runtime.js');
  assert.match(runtime,/jbFavorites: \[\]/);
  assert.match(presets,/export const JB_FAVORITES_MAX = 50/);
  for(const fn of ['normalizeFavoritePresetIds','toggleFavoritePreset','sortPresetsByFavorites','moveCustomPreset']) {
    assert.match(presets,new RegExp(`export function ${fn}\\(`));
  }
  for(const token of [
    'jbfav','jbmovepreset','wbe-jbfav','wbe-jbmoveup','wbe-jbmovedown',
    'toggleFavoritePreset','sortPresetsByFavorites','moveCustomPreset','normalizeFavoritePresetIds','jbFavorites',
  ]) {
    assert.ok(editor.includes(token),`缺少 ${token}`);
  }
  // 收藏只影响下拉排序，不改写自定义预设存储顺序；删除预设要同步清理收藏 id
  assert.match(editor,/sortPresetsByFavorites\(list\.filter\(preset => preset\.builtin\), fav\)/);
  assert.match(editor,/sortPresetsByFavorites\(list\.filter\(preset => !preset\.builtin\), fav\)/);
  assert.match(editor,/if \(favs\.includes\(id\)\) CFG\.jbFavorites = favs\.filter\(item => item !== id\);/);
});

test('0.17.0 jailbreak enable switch gates pre/post but keeps retry reinforcement',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const presets=read('src/jb-presets.js');
  const runtime=read('src/runtime.js');
  assert.match(runtime,/jbEnabled: true/);
  assert.match(presets,/export function resolveJailbreakLayers\(/);
  for(const token of [
    'resolveJailbreakLayers','jbEnabled','wbe-jbenabled','wbe-jbbadge','syncJbEnabledUi',
    '破限编排已关闭','已关闭：不附加破限消息',
  ]) {
    assert.ok(editor.includes(token),'缺少 '+token);
  }
  assert.match(editor,/CFG\.jbEnabled = CFG\.jbEnabled !== false;/);
  assert.match(editor,/const layers = bare \? \{ pre: \[\], post: \[\] \} : resolveJailbreakLayers\(\{ enabled: CFG\.jbEnabled !== false, pre: CFG\.jbPre, post: CFG\.jbPost, extraPost \}\);/);
  assert.ok(editor.includes('bare ? { pre: [], post: [] }'), 'bare 应跳过破限层');
  assert.match(editor,/if \(el\.id === 'wbe-jbenabled'\)/);
  assert.match(editor,/syncJbEnabledUi\(\);/);
});

test('0.18.0 jailbreak named profiles save/switch/rename/delete are wired',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const presets=read('src/jb-presets.js');
  const runtime=read('src/runtime.js');
  assert.match(runtime,/jbProfiles: \[\]/);
  assert.match(runtime,/jbActiveProfile: ''/);
  assert.match(presets,/export const JB_PROFILES_MAX = 20/);
  for(const fn of ['isJbProfileId','makeJbProfileId','validateProfileName','validateJbProfileDraft','createJbProfile','updateJbProfile','readJbProfiles','findJbProfileByName','jbProfileMatches','renameJbProfile','deleteJbProfile']) {
    assert.match(presets,new RegExp('export function '+fn+'\\('));
  }
  for(const token of [
    'JB_PROFILES_MAX','createJbProfile','deleteJbProfile','findJbProfileByName','jbProfileMatches',
    'readJbProfiles','renameJbProfile','updateJbProfile','validateJbProfileDraft','validateProfileName',
    'wbe-jbprofile','wbe-jbprofile-hint','wbe-jbprofile-panel','jbProfileOptions','syncJbProfileUi',
    'jbsaveprofile','jbapplyprofile','jbprofilego','jbrenameprofileopen','jbdelprofileopen',
    'kind: \'profile\'','enabledLine','profileId',
  ]) {
    assert.ok(editor.includes(token),'缺少 '+token);
  }
  assert.match(editor,/CFG\.jbEnabled = profile\.enabled !== false;/);
  assert.match(editor,/enabled: jbEnabled\(\),\s*profileId: CFG\.jbActiveProfile \|\| '',/);
  assert.match(editor,/if \(typeof undo\.enabled === 'boolean'\) CFG\.jbEnabled = undo\.enabled;/);
  assert.match(presets,/jbProfiles: readJbProfiles\(cfg\.jbProfiles\)/);
  assert.match(editor,/CFG\.jbProfiles = jbProfiles;/);
});

test('0.19.0 custom preset drag ordering and token estimate are wired',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const presets=read('src/jb-presets.js');
  const css=read('src/styles/style.css');
  for(const fn of ['reorderCustomPreset','estimateJailbreakTokens']) {
    assert.match(presets,new RegExp('export function '+fn+'\\('));
  }
  for(const token of [
    'reorderCustomPreset','estimateJailbreakTokens','wbe-jbcustom-order','wbe-jbtok',
    'renderJbCustomOrder','reorderJbPresetById','wbe-jbpreset-row','jbDragId',
    '估算约 ','破限已关闭：当前不附加前置 / 后置消息','dragstart','dragover','drop',
  ]) {
    assert.ok(editor.includes(token),'缺少 '+token);
  }
  assert.match(editor,/data-id="\$\{esc\(preset\.id\)\}"/);
  assert.match(css,/#wbe-overlay \.wbe-jborder/);
  assert.match(css,/#wbe-overlay \.wbe-jbpreset-row\.is-dragover/);
});

test('0.20.0 jailbreak preset + profile bundle export/import is wired',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const presets=read('src/jb-presets.js');
  assert.match(presets,/export const JB_BUNDLE_KIND = 'wbe-jb-bundle';/);
  assert.match(presets,/export const JB_BUNDLE_SCHEMA_VERSION = 1;/);
  for(const fn of ['buildJbBundle','validateJbBundle','mergeJbBundle']) {
    assert.match(presets,new RegExp('export function '+fn+'\\('));
  }
  for(const token of [
    'buildJbBundle','validateJbBundle','mergeJbBundle','jbbundleimport','jbbundleexport','jbbundleconfirm',
    'bundleDraft','st-worldbook-editor-jb-bundle.json','confirmJbBundleImport',
    '导入打包 JSON','导出打包 JSON',
  ]) {
    assert.ok(editor.includes(token),'缺少 '+token);
  }
  assert.match(presets,/jbCustomPresets: readCustomPresets\(cfg\.jbCustomPresets\)\.map/);
  assert.match(presets,/jbProfiles: readJbProfiles\(cfg\.jbProfiles\)\.map/);
  assert.match(editor,/const merged = mergeJbBundle\(list, profiles, \{ presets: draft\.presets, profiles: draft\.profiles \}\);/);
  assert.match(editor,/CFG\.jbCustomPresets = merged\.presets;\s*CFG\.jbProfiles = merged\.profiles;/);
});

test('0.21.0 jailbreak preview format/retry switch is wired and memory-only',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const prompts=read('src/ai-prompts.js');
  assert.match(prompts,/export function previewMessagePlan\(/);
  assert.match(prompts,/function planMessages\(/);
  assert.match(prompts,/prefill\.json/);
  for(const token of [
    'previewMessagePlan','syncJbPreviewUi','jbfmt','jbpretry','jbFormat','jbPreviewRetry',
    'data-a="jbfmt"','data-a="jbpretry"','结构化 JSON','重试（仅 JSON）',
    '【输出格式契约（','【重试提醒（JSON 重试时追加）】',
  ]) {
    assert.ok(editor.includes(token),'缺少 '+token);
  }
  assert.match(prompts,/存在 assistant 预填充且当前格式为 JSON/);
  assert.match(editor,/S\.jbFormat = next;/);
  assert.match(editor,/S\.jbPreviewRetry = next;/);
  assert.equal(editor.includes('CFG.jbFormat'), false, '预览格式不得写入设置');
  assert.equal(editor.includes('CFG.jbPreviewRetry'), false, '预览重试状态不得写入设置');
  assert.match(editor,/const messages = buildMessages\(\{ system, user, style: CFG\.style, pre: layers\.pre, post: layers\.post, format, retry \}\);/);
});

test('0.22.0 jailbreak preview role badges, dropped hints and limit warning are wired',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const prompts=read('src/ai-prompts.js');
  const css=read('src/styles/style.css');
  for(const token of [
    'configuredRole','dropped','limit.over','未知 → system','不支持，降级 system',
    '将降级 system','模拟已接受 → user','末尾预填充','已忽略（内容为空）','已忽略（类型异常）','已忽略（非对象）',
  ]) {
    assert.ok(prompts.includes(token),'ai-prompts 缺少 '+token);
  }
  for(const token of [
    'MAX_JB_MESSAGES','maxMessages: MAX_JB_MESSAGES','plan.dropped','wbe-jbtag','wbe-jbdropped',
    'step.badge','step.status','entry.badge','已忽略',
  ]) {
    assert.ok(editor.includes(token),'editor 缺少 '+token);
  }
  assert.match(css,/#wbe-overlay \.wbe-jbtag\s*\{/);
  assert.match(css,/#wbe-overlay \.wbe-jbtag\.is-warn\s*\{/);
  assert.match(css,/#wbe-overlay \.wbe-jbdropped\s*\{/);
});

test('0.23.0 jailbreak message cards show send-state badges from pure function',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const prompts=read('src/ai-prompts.js');
  const css=read('src/styles/style.css');
  assert.match(prompts,/export function describeMessageEntries\(kind, list\)/);
  assert.match(prompts,/function scanRegion\(kind, list\)/);
  for(const token of [
    'describeMessageEntries','refreshJbCardStates','wbe-jbstate',
    '未知，将降级','模拟已接受（后置不支持，降级 system）','实际发送角色：',
  ]) {
    assert.ok(editor.includes(token),'editor 缺少 '+token);
  }
  const stateBody = editor.match(/function refreshJbCardStates\(\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(stateBody, /describeMessageEntries\(kind, jbList\(kind\)\)/);
  const sumBody = editor.match(/function refreshJbSum\(\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(sumBody, /refreshJbCardStates\(\)/);
  assert.match(sumBody, /renderJbPreview\(\)/);
  assert.match(css,/#wbe-overlay \.wbe-jbmsg-head \.wbe-jbstate\s*\{/);
});

test('0.24.0 jailbreak message count boundary marks over-limit summary and disables add',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const css=read('src/styles/style.css');
  const sumBody=editor.match(/function refreshJbSum\(\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(sumBody,/超出上限 \$\{over\} 条/);
  assert.match(sumBody,/toggleClass\('is-warn', over > 0\)/);
  assert.match(sumBody,/prop\('disabled', list\.length >= MAX_JB_MESSAGES\)/);
  assert.match(sumBody,/已达到上限 \$\{MAX_JB_MESSAGES\} 条，删除多余消息后才能继续添加/);
  assert.match(editor,/if \(list\.length >= MAX_JB_MESSAGES\) return toast\.warning/);
  assert.match(css,/#wbe-overlay \.nvui-acc-summary\.is-warn\s*\{/);
});

test('0.25.0 jailbreak page edit/preview view switch is memory-only and hides edit-only cards',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const css=read('src/styles/style.css');
  assert.match(editor,/jbView: 'edit',/);
  assert.match(editor,/function syncJbViewUi\(\) \{[\s\S]*?\n  \}/);
  assert.ok(editor.includes("data-a=\"jbview\" data-k=\"edit\""));
  assert.ok(editor.includes("data-a=\"jbview\" data-k=\"preview\""));
  assert.ok(editor.includes('wbe-jbview-preview'));
  assert.ok(editor.includes('wbe-jb-edit-only'));
  const viewBody=editor.match(/jbview\(el\) \{[\s\S]*?\n    \}/)?.[0] || '';
  assert.match(viewBody,/String\(el\.data\('k'\)\) === 'preview'/);
  assert.match(viewBody,/S\.jbView = next/);
  assert.match(viewBody,/syncJbViewUi\(\)/);
  assert.match(editor,/refreshJbSum\(\);\s*\n\s*syncJbViewUi\(\);/);
  assert.equal(editor.includes('CFG.jbView'),false,'视图状态不得写入设置');
  assert.match(css,/#wbe-overlay \.wbe-jbview-preview \.wbe-jb-edit-only\s*\{\s*display: none;\s*\}/);
});

test('0.26.0 non-array jailbreak config can be repaired with undo safety',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const fixBody=editor.match(/jbfix\(el\) \{[\s\S]*?\n    \}/)?.[0] || '';
  assert.match(fixBody,/kind !== 'pre' && kind !== 'post'/);
  assert.match(fixBody,/if \(Array\.isArray\(CFG\[key\]\)\) return toast\.info/);
  assert.match(fixBody,/pushJbUndo\(`修复\$\{label\}`\)/);
  assert.match(fixBody,/CFG\[key\] = \[\]/);
  assert.match(fixBody,/saveCfg\(\)/);
  assert.match(fixBody,/renderJb\(kind\)/);
  // 撤销快照按原样保留非数组损坏值，撤销修复时能还原
  assert.match(editor,/const cloneJbRaw = value => \{[\s\S]*?\n  \};/);
  assert.match(editor,/pre: cloneJbRaw\(CFG\.jbPre\),\s*\n\s*post: cloneJbRaw\(CFG\.jbPost\)/);
  assert.match(editor,/CFG\.jbPre = cloneJbRaw\(undo\.pre\);/);
  assert.match(editor,/CFG\.jbPost = cloneJbRaw\(undo\.post\);/);
  // 损坏卡片给出修复按钮与警示文案
  assert.ok(editor.includes('data-a="jbfix" data-k="${kind}"'));
  assert.ok(editor.includes('修复为空数组'));
  assert.ok(editor.includes('当前不是消息数组；发送时会按空处理，保存自定义预设会被拒绝'));
  assert.ok(editor.includes('只清空这一区，另一区不受影响'));
  // 损坏摘要标「配置损坏」并禁用添加
  const sumBody=editor.match(/function refreshJbSum\(\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(sumBody,/const broken = !Array\.isArray\(jbRaw\(kind\)\)/);
  assert.match(sumBody,/sum\.text\('配置损坏'\)/);
  assert.match(sumBody,/add\.prop\('disabled', true\)/);
  // 添加 / 规范化提示引导到修复按钮
  assert.match(editor,/请先点「修复为空数组」/);
});

test('0.27.0 jailbreak message cards restore focus, selection and scroll after structural actions',()=>{
  const editor=read('src/Worldbook-Editor.js');
  assert.match(editor,/let jbLastFocus = null;/);
  assert.match(editor,/root\.on\('focusin focusout select', '\.wbe-jbrole, \.wbe-jbtext'/);
  const revealBody=editor.match(/function revealJbEl\(el\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(revealBody,/body\.scrollTop \+= r\.top - b\.top - 8/);
  assert.match(revealBody,/body\.scrollTop \+= r\.bottom - b\.bottom \+ 8/);
  const focusBody=editor.match(/function focusJbField\(kind, index, field, sel, scrollTop\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(focusBody,/body\.scrollTop = scrollTop/);
  assert.match(focusBody,/el\.focus\(\{ preventScroll: true \}\)/);
  assert.match(focusBody,/el\.setSelectionRange\(Math\.min\(a, b\), Math\.max\(a, b\)\)/);
  assert.match(focusBody,/\[data-a=jbadd\]\[data-k=\$\{kind\}\]/);
  const addBody=editor.match(/jbadd\(el\) \{[\s\S]*?\n    \}/)?.[0] || '';
  assert.match(addBody,/captureJbScroll\(\)/);
  assert.match(addBody,/focusJbField\(kind, list\.length - 1, 'text', null, scrollTop\)/);
  const delBody=editor.match(/jbdel\(el\) \{[\s\S]*?\n    \}/)?.[0] || '';
  assert.match(delBody,/captureJbScroll\(\)/);
  assert.match(delBody,/focusJbField\(kind, list\.length \? Math\.min\(i, list\.length - 1\) : -1, 'text', null, scrollTop\)/);
  const moveBody=editor.match(/jbmove\(el\) \{[\s\S]*?\n    \}/)?.[0] || '';
  assert.match(moveBody,/jbLastFocus && jbLastFocus\.kind === kind && jbLastFocus\.index === i/);
  assert.match(moveBody,/focusJbField\(kind, j, follow \? follow\.field : 'text'/);
});

test('0.28.0 preset and profile save/update panels show summary and diffs',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const blockBody=editor.match(/function jbDiffBlockHTML\(label, cur, next\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(blockBody,/const rows = jbDiffRows\(cur, next\)/);
  assert.match(blockBody,/esc\(row\)/);
  const diffBody=editor.match(/function renderJbDiff\(\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(diffBody,/jbDiffBlockHTML\('前置区（任务之前）', curPre, nextPre\)/);
  assert.match(diffBody,/jbDiffBlockHTML\('后置区（输出契约之前）', curPost, nextPost\)/);
  const presetBody=editor.match(/function renderJbPresetPanel\(\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.ok(presetBody.includes('id="wbe-jbpreset-summary"'));
  assert.match(presetBody,/当前编排：前置 \$\{jbList\('pre'\)\.length\} 条 \/ 后置 \$\{jbList\('post'\)\.length\} 条/);
  assert.match(presetBody,/id="wbe-jbpreset-diff"/);
  assert.ok(presetBody.includes('内容没有变化，更新不会改动任何内容。'));
  assert.match(presetBody,/jbDiffBlockHTML\('前置区（任务之前）', oldPre, nextPre\)/);
  assert.match(presetBody,/jbDiffBlockHTML\('后置区（输出契约之前）', oldPost, nextPost\)/);
  const profileBody=editor.match(/function renderJbProfilePanel\(\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.ok(profileBody.includes('id="wbe-jbprofile-summary"'));
  assert.match(profileBody,/启用开关：\$\{jbEnabled\(\) \? '开启' : '关闭'\}/);
  assert.match(profileBody,/id="wbe-jbprofile-diff"/);
  assert.ok(profileBody.includes('内容与启用开关都没有变化，更新不会改动任何内容。'));
  assert.match(profileBody,/const enabledChanged = !!old && oldOn !== nextOn;/);
  assert.match(profileBody,/启用开关：\$\{oldOn \? '开启' : '关闭'\} → \$\{nextOn \? '开启' : '关闭'\}/);
  assert.match(profileBody,/jbDiffBlockHTML\('前置区（任务之前）', oldPre, nextPre\)/);
});

test('0.29.0 save status is surfaced globally with memory-only fallback',()=>{
  const editor=read('src/Worldbook-Editor.js');
  assert.match(editor,/let persistWarned = false;/);
  const markBody=editor.match(/const markSaved = ok => \{[\s\S]*?\n  \};/)?.[0] || '';
  assert.match(markBody,/已提交保存（宿主去抖）/);
  assert.match(markBody,/仅保存在内存（宿主没有保存接口）/);
  assert.match(markBody,/toggleClass\('is-warn', !ok\)/);
  const saveBody=editor.match(/const saveCfg = \(\) => \{[\s\S]*?\n  \};/)?.[0] || '';
  assert.match(saveBody,/const ok = runtime\.saveSettings\(\) !== false;/);
  assert.match(saveBody,/markSaved\(ok\)/);
  assert.match(saveBody,/if \(!ok && !persistWarned\)/);
  assert.match(saveBody,/persistWarned = true;/);
  assert.match(saveBody,/toast\.warning\(/);
  assert.ok(editor.includes('id="wbe-jbsavemsg"'));
  assert.ok(editor.includes('设置自动保存（宿主去抖）'));
  const cfgBody=editor.match(/function cfgSync\(el\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(cfgBody,/已提交保存（宿主去抖）/);
  assert.match(cfgBody,/仅保存在内存（宿主没有保存接口）/);
});

test('0.30.0 jailbreak message typing debounces summary/preview refresh while saving immediately',()=>{
  const editor=read('src/Worldbook-Editor.js');
  assert.match(editor,/const JB_INPUT_DEBOUNCE_MS = 120;/);
  assert.match(editor,/let jbSumTimer = null;/);
  const scheduleBody=editor.match(/function scheduleJbSumRefresh\(\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(scheduleBody,/cancelJbSumRefresh\(\)/);
  assert.match(scheduleBody,/setTimeout\(\(\) => \{[\s\S]*?refreshJbSum\(\);[\s\S]*?\}, JB_INPUT_DEBOUNCE_MS\)/);
  const syncBody=editor.match(/function jbSync\(el, evType\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(syncBody,/list\[i\]\.content = el\.value;/);
  assert.match(syncBody,/saveCfg\(\);\s*\n\s*invalidateJbPresetUpdate\(\);\s*\n\s*if \(evType === 'input'\) \{\s*\n\s*scheduleJbSumRefresh\(\);\s*\n\s*return;/);
  const roleBranch=syncBody.match(/if \(el\.classList\.contains\('wbe-jbrole'\)\) \{[\s\S]*?return;\s*\n\s*\}/)?.[0] || '';
  assert.match(roleBranch,/refreshJbSum\(\);/);
  assert.match(editor,/jbSync\(this, ev\.type\)/);
  const sumBody=editor.match(/function refreshJbSum\(\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(sumBody,/^function refreshJbSum\(\) \{\s*\n\s*cancelJbSumRefresh\(\);/);
});

test('0.31.0 jailbreak message cards show foot status notes and move long hints to rule card',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const prompts=read('src/ai-prompts.js');
  const css=read('src/styles/style.css');
  assert.match(prompts,/export function describeMessageNote\(entry\)/);
  const noteBody=prompts.match(/export function describeMessageNote\(entry\) \{[\s\S]*?\n\}/)?.[0] || '';
  for(const token of ['不会发送：条目不是对象','不会发送：内容不是文本','不会发送：内容为空','（上一轮回复）','移到请求最末，模型从这里直接续写','降级为','原样发送（']) {
    assert.ok(noteBody.includes(token),'describeMessageNote 缺少 '+token);
  }
  assert.match(editor,/describeMessageNote/);
  const stateBody=editor.match(/function refreshJbCardStates\(\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(stateBody,/\$\(`#\$\{jbRegion\(kind\)\.host\} \.wbe-jbnote`, root\)\.each\(function \(\) \{/);
  assert.match(stateBody,/el\.text\(describeMessageNote\(entry\)\)/);
  const cardBody=editor.slice(editor.indexOf('function jbCard(kind, msg, index, total) {'),editor.indexOf('function jbCards(kind) {'));
  assert.ok(cardBody.includes('wbe-jbmsg-foot'));
  assert.ok(cardBody.includes('class="wbe-jbnote"'));
  assert.equal(cardBody.includes('模拟已接受：把这段话'),false,'卡片内不再重复长解释');
  assert.equal(cardBody.includes('预填充：会被移到'),false,'卡片内不再重复长解释');
  const htmlBody=editor.slice(editor.indexOf('function jbHTML() {'),editor.indexOf('const updTok'));
  assert.ok(htmlBody.includes('<b>卡片状态说明</b>'));
  assert.ok(htmlBody.includes('不会成为请求首条 assistant'));
  assert.match(css,/#wbe-overlay \.wbe-jbmsg-foot\s*\{/);
  assert.match(css,/#wbe-overlay \.wbe-jbnote\s*\{/);
  assert.match(css,/#wbe-overlay \.wbe-jbnote\.is-warn\s*\{/);
});

test('0.32.0 inline confirm and jailbreak panels manage keyboard focus',()=>{
  const editor=read('src/Worldbook-Editor.js');
  assert.match(editor,/let inlineConfirmReturn = null;/);
  const confirmBody=editor.match(/function confirmInline\(message, \{ confirmText = '确认', danger = true \} = \{\}\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(confirmBody,/const trigger = active && root\[0\] && root\[0\]\.contains\(active\) && active !== document\.body \? active : null;/);
  assert.match(confirmBody,/inlineConfirmReturn = trigger;/);
  assert.match(confirmBody,/role="alertdialog" aria-label="确认操作"/);
  assert.match(confirmBody,/const ok = \$\('\[data-a=confirmok\]', anchor\)\[0\];/);
  assert.match(confirmBody,/ok\.focus\(\)/);
  assert.match(confirmBody,/if \(inlineConfirmResolve\) settleInlineConfirm\(false\);/);
  const settleBody=editor.match(/function settleInlineConfirm\(value\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(settleBody,/const back = inlineConfirmReturn;/);
  assert.match(settleBody,/back\.isConnected && !back\.disabled && back\.offsetParent !== null/);
  assert.match(settleBody,/back\.focus\(\)/);
  const focusBody=editor.match(/function focusJbControl\(sel, fallback\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(focusBody,/!this\.disabled && this\.offsetParent !== null/);
  assert.match(focusBody,/pick\(sel\) \|\| pick\(fallback\)/);
  const returnPreset=editor.match(/function returnJbPresetFocus\(mode\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(returnPreset,/if \(mode === 'delete'\) focusJbControl\('\[data-a=jbdelopen\]', '#wbe-jbpreset'\);/);
  assert.match(returnPreset,/else if \(mode === 'rename'\) focusJbControl\('\[data-a=jbrenameopen\]', '#wbe-jbpreset'\);/);
  assert.match(returnPreset,/else if \(mode === 'import'\) focusJbControl\('\[data-a=jbimport\]', '#wbe-jbpreset'\);/);
  assert.match(returnPreset,/else if \(mode === 'bundle'\) focusJbControl\('\[data-a=jbbundleimport\]', '#wbe-jbpreset'\);/);
  assert.match(returnPreset,/else focusJbControl\('\[data-a=jbsaveopen\]', '#wbe-jbpreset'\);/);
  const returnProfile=editor.match(/function returnJbProfileFocus\(mode\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(returnProfile,/if \(mode === 'delete'\) focusJbControl\('\[data-a=jbdelprofileopen\]', '#wbe-jbprofile'\);/);
  assert.match(returnProfile,/else if \(mode === 'rename'\) focusJbControl\('\[data-a=jbrenameprofileopen\]', '#wbe-jbprofile'\);/);
  assert.match(returnProfile,/else focusJbControl\('\[data-a=jbsaveprofile\]', '#wbe-jbprofile'\);/);
  const closePreset=editor.match(/function closeJbPresetPanel\(mode\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(closePreset,/resetJbPresetUi\(\);\s*\n\s*renderJbPresetPanel\(\);\s*\n\s*returnJbPresetFocus\(mode\);/);
  const closeProfile=editor.match(/function closeJbProfilePanel\(mode\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(closeProfile,/resetJbProfileUi\(\);\s*\n\s*renderJbProfilePanel\(\);\s*\n\s*returnJbProfileFocus\(mode\);/);
  const presetExpect={
    saveJbPresetDraft:/closeJbPresetPanel\('save'\)/,
    updateJbPresetFromPending:/closeJbPresetPanel\('update'\)/,
    renameJbPreset:/closeJbPresetPanel\('rename'\)/,
    confirmJbImport:/closeJbPresetPanel\('import'\)/,
    confirmJbBundleImport:/closeJbPresetPanel\('bundle'\)/,
    deleteJbPreset:/const mode = jbPresetUi\.mode \|\| 'delete';[\s\S]*?closeJbPresetPanel\(mode\);\s*\n\s*toast\.success\(/,
    cancelJbPresetPanel:/closeJbPresetPanel\(jbPresetUi\.mode\)/,
  };
  const bodyOf=fn=>editor.match(new RegExp(`function ${fn}\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}`))?.[0] || '';
  for(const [fn,re] of Object.entries(presetExpect)) {
    assert.match(bodyOf(fn), re, fn+' 应在关闭面板后按原模式归还焦点');
  }
  const profileExpect={
    saveJbProfileDraft:/closeJbProfilePanel\('save'\)/,
    updateJbProfileFromPending:/closeJbProfilePanel\('update'\)/,
    renameJbProfileFromUi:/returnJbProfileFocus\('rename'\)/,
    deleteJbProfileFromUi:/returnJbProfileFocus\('delete'\)/,
    cancelJbProfilePanel:/closeJbProfilePanel\(jbProfileUi\.mode\)/,
  };
  for(const [fn,re] of Object.entries(profileExpect)) {
    assert.match(bodyOf(fn), re, fn+' 应在关闭面板后按原模式归还焦点');
  }
  assert.match(bodyOf('renameJbPreset'), /if \(result\.unchanged\) \{\s*\n\s*closeJbPresetPanel\('rename'\);/);
  assert.match(bodyOf('renameJbProfileFromUi'), /if \(result\.unchanged\) \{\s*\n\s*closeJbProfilePanel\('rename'\);/);
  assert.match(bodyOf('deleteJbProfileFromUi'), /if \(!result\.ok\) \{[\s\S]*?returnJbProfileFocus\('delete'\);\s*\n\s*toast\.error\(result\.error\);/);
  assert.match(bodyOf('deleteJbProfileFromUi'), /returnJbProfileFocus\('delete'\);\s*\n\s*toast\.success\(/);
  assert.match(bodyOf('saveJbProfileDraft'), /closeJbProfilePanel\('save'\);\s*\n\s*syncJbProfileUi\(\);/);
  assert.match(bodyOf('updateJbProfileFromPending'), /closeJbProfilePanel\('update'\);\s*\n\s*syncJbProfileUi\(\);/);
});

test('0.33.0 rows and panel forms are keyboard operable',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const css=read('src/styles/style.css');
  assert.ok(editor.includes('data-uid="${esc(e.uid)}" tabindex="0" aria-current='));
  assert.match(editor,/r\.setAttribute\('aria-current', on \? 'true' : 'false'\)/);
  assert.ok(editor.includes('class="wbe-hrow" data-a="goto" data-u="${esc(u)}" tabindex="0" role="button"'));
  assert.ok(editor.includes('class="wbe-hitrow ${(TYPE[hit.type] || [])[1] || \'\'}" data-a="goto" data-u="${esc(hit.uid)}" tabindex="0" role="button"'));
  assert.ok(editor.includes('class="wbe-audit-tr" data-a="auditjump" data-id="${esc(conflict.id)}" tabindex="0" role="button"'));
  const rowKey=editor.match(/root\.on\('keydown', '\.wbe-row', function \(ev\) \{[\s\S]*?\n    \}\);/)?.[0] || '';
  assert.match(rowKey,/t\.closest\('input, button, select, textarea, label, \.wbe-grip'\)/);
  assert.match(rowKey,/ev\.key === 'Enter' \|\| ev\.key === ' '/);
  assert.match(rowKey,/select\(\+\$\(this\)\.data\('uid'\)\)/);
  assert.match(rowKey,/ev\.key === 'ArrowDown' \|\| ev\.key === 'ArrowUp' \|\| ev\.key === 'Home' \|\| ev\.key === 'End'/);
  assert.match(rowKey,/next\.focus\(\)/);
  const dataAKey=editor.match(/root\.on\('keydown', '\[data-a\]', function \(ev\) \{[\s\S]*?\n    \}\);/)?.[0] || '';
  assert.match(dataAKey,/this\.matches\('button, a, input, select, textarea'\)/);
  assert.match(dataAKey,/this\.click\(\)/);
  const enter=editor.match(/root\.on\('keydown', '#wbe-jbpreset-name, #wbe-jbpreset-rename, #wbe-jbprofile-name, #wbe-jbprofile-renameinput, #wbe-apipname', function \(ev\) \{[\s\S]*?\n    \}\);/)?.[0] || '';
  assert.match(enter,/ev\.isComposing \|\| ev\.key !== 'Enter'/);
  for(const token of ["'wbe-jbpreset-name': 'jbsaveconfirm'","'wbe-jbpreset-rename': 'jbrenameconfirm'","'wbe-jbprofile-name': 'jbsaveprofileconfirm'","'wbe-jbprofile-renameinput': 'jbrenameprofileconfirm'"]) assert.ok(enter.includes(token),'Enter 提交映射缺少 '+token);
  for(const id of ['wbe-jbpreset-name','wbe-jbpreset-rename','wbe-jbprofile-name','wbe-jbprofile-renameinput']) {
    const m=editor.match(new RegExp(`<input id="${id}"[^>]*>`))?.[0] || '';
    assert.ok(m.includes(`\${ui.error ? ' aria-invalid="true"' : ''}`), id+' 应在错误时标 aria-invalid');
  }
  for(const sel of ['.wbe-row:focus-visible','.wbe-hrow:focus-visible','.wbe-hitrow:focus-visible','.wbe-audit-tr:focus-visible']) assert.ok(css.includes('#wbe-overlay '+sel),'缺少焦点环 '+sel);
  assert.match(css,/outline: var\(--nvui-focus-ring-w\) solid var\(--nvui-focus-ring-color\);/);
});

test('0.34.0 fetched models persist and stay visible as a selectable list',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const runtime=read('src/runtime.js');
  assert.match(runtime,/models: \[\],/);
  assert.ok(editor.includes('datalist id="wbe-models">${c.models.map(m =>'));
  assert.ok(editor.includes("${c.models.length ? row('已拉取模型', `<select class=\"nvui-input\" name=\"s_modelpick\" aria-label=\"已拉取的模型\">"));
  assert.ok(editor.includes('aria-label="已拉取的模型"'));
  assert.ok(editor.includes('从已拉取的 ${c.models.length} 个模型中选择'));
  assert.match(editor,/CFG\.models = \[\.\.\.new Set\(\(Array\.isArray\(CFG\.models\)/);
  const cfg=editor.match(/function cfgSync\(el\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(cfg,/if \(n === 's_modelpick'\)/);
  assert.match(cfg,/CFG\.model = el\.value;/);
  assert.match(cfg,/\$\('\[name=s_model\]', root\)\.val\(el\.value\)/);
  assert.match(cfg,/CFG\.models\.includes\(CFG\.model\) \? CFG\.model : ''/);
  const setmodels=editor.match(/async setmodels\(el\) \{[\s\S]*?\n    \},/)?.[0] || '';
  assert.match(setmodels,/if \(!r\.ok\) throw new Error\(upstreamErr/);
  assert.match(setmodels,/if \(upstreamErr\) throw new Error\(upstreamErr\)/);
  assert.match(setmodels,/CFG\.models = list;/);
  assert.match(setmodels,/saveCfg\(\);/);
  assert.match(setmodels,/renderSet\(\);/);
  assert.match(setmodels,/toast\.error\(\`拉取失败：\$\{err\?\.message \|\| err\}/);
  assert.doesNotMatch(editor,/S\.models/);
  const hint=editor.match(/function withUpstreamHint\(err\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(hint,/UPSTREAM_UNAVAILABLE\.test\(msg\)/);
  assert.match(hint,/上游接口暂时不可用，不是本扩展配置问题/);
  const ask=editor.match(/async function ask\(system, user[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(ask,/throw withUpstreamHint\(err\);/);
});

test('0.35.0 custom API fields communicate state and upstream errors get actionable hints',()=>{
  const editor=read('src/Worldbook-Editor.js');
  // st 模式提示：自定义配置暂不生效
  assert.ok(editor.includes("${c.mode === 'st' ? '<p class=\"nvui-hint\" id=\"wbe-sthint\">当前使用酒馆当前连接的 API，下方「接口地址 / API Key / 模型」等自定义配置暂不生效</p>' : ''}"));
  // ask 自定义分支：误带 /chat/completions 后缀快速报错
  assert.ok(editor.includes("if (/\\/chat\\/completions\\/?$/i.test(CFG.apiurl.trim())) throw new Error('接口地址末尾不需要 /chat/completions"));
  // setmodels：拉取时容忍并去掉 /chat/completions 后缀
  const setmodels=editor.match(/async setmodels\(el\) \{[\s\S]*?\n    \},/)?.[0] || '';
  assert.ok(setmodels.includes(".replace(/\\/chat\\/completions\\/?$/i, '')"));
  // 拉取 / 测试按钮的加载状态
  assert.match(setmodels,/拉取中…/);
  assert.match(setmodels,/\$\('\[data-a=setmodels\]', root\)\.prop\('disabled', false\)\.html\('拉取模型列表'\)/);
  const settest=editor.match(/async settest\(el\) \{[\s\S]*?\n    \},/)?.[0] || '';
  assert.match(settest,/await askOnce\('你是测试助手。', '只回复：OK'\)/);
  assert.match(settest,/测试中…/);
  // 请求期间设置页可能重绘：完成时必须重新查询状态行与按钮，不得捕获旧节点
  assert.doesNotMatch(settest,/const m = \$\('#wbe-setmsg/);
  assert.match(settest,/\$\('#wbe-setmsg', root\)\.text\(`成功（/);
  assert.match(settest,/\$\('#wbe-setmsg', root\)\.text\('失败：'/);
  assert.match(settest,/\$\('\[data-a=settest\]', root\)\.prop\('disabled', false\)\.html\('测试连接'\)/);
  // 上游错误分类提示：不可用 / 鉴权 / 配额 / 模型不存在，且不重复追加
  const hintBlock=editor.match(/const UPSTREAM_UNAVAILABLE[\s\S]*?\n  \}/)?.[0] || '';
  const hint=hintBlock.match(/function withUpstreamHint\(err\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(hint,/UPSTREAM_UNAVAILABLE\.test\(msg\)/);
  assert.match(hint,/UPSTREAM_HINTS\.find\(item => item\.re\.test\(msg\)\)/);
  for(const line of [
    "{ re: /\\b40[13]\\b|unauthorized|forbidden|invalid[ _-]?(api[ _-]?)?key|api[ _-]?key/i, hint: '（鉴权失败：请检查「设置」里的 API Key 是否正确、是否有该模型 / 接口的权限）' },",
    "{ re: /insufficient_quota|\\bquota\\b|余额|balance|billing/i, hint: '（配额 / 余额不足：请检查中转站的额度或账单）' },",
    "{ re: /model.{0,40}(not found|不存在|not available)|invalid model|does not exist/i, hint: '（模型不存在或不可用：请在「设置」里换成已拉取列表中的模型名后重试）' },",
  ]) assert.ok(hintBlock.includes(line),'缺少上游错误分类：'+line.slice(0,60));
  assert.ok(hintBlock.includes('/不是本扩展配置问题|请检查「设置」里的 API Key|请检查中转站的额度|换成已拉取列表中的模型名/'));
});

test('0.35.2 empty upstream text gets actionable hints and conflict status keeps the error',()=>{
  const editor=read('src/Worldbook-Editor.js');
  assert.match(editor,/String\(reply\.finish\)\.toLowerCase\(\) === 'stop'/);
  assert.match(editor,/思考型模型常把输出预算耗在推理上/);
  assert.match(editor,/可在「设置」里调大「最大输出 tokens」，或换用非思考模型 \/ 精简预设后重试/);
  const cf=editor.match(/async aiconflict\(el\) \{[\s\S]*?\n    \},/)?.[0] || '';
  assert.match(cf,/审查失败：' \+ String\(err\?\.message \|\| err\)\.slice\(0, 80\)/);
  assert.doesNotMatch(cf,/st\.text\(''\)/);
});

test('0.35.3 truncated JSON output escalates the token budget once',()=>{
  const editor=read('src/Worldbook-Editor.js');
  assert.match(editor,/if \(format === 'json' && \(finish === 'length' \|\| finish === 'max_tokens'\)\)/);
  assert.match(editor,/err\.truncated = true;/);
  assert.match(editor,/const bumped = Math\.min\(\(CFG\.maxTokens \|\| 4096\) \* 4, 65536\);/);
  assert.match(editor,/max_tokens: maxTokens \|\| CFG\.maxTokens/);
  assert.match(editor,/JSON 输出被 max_tokens 截断，加大输出预算重试一次/);
  assert.match(editor,/输出再次被「最大输出 tokens」截断（本次已自动加大到/);
  assert.match(editor,/if \(second\?\.truncated\) \{\s*\n\s*throw new Error\(`输出再次被/);
});

test('0.35.4 default max tokens is raised for thinking models with one-time migration',()=>{
  const runtime=read('src/runtime.js');
  assert.match(runtime,/maxTokens: 16384,/);
  assert.match(runtime,/settingsVersion: 0,/);
  assert.match(runtime,/function migrateTokenDefaults\(settings\)/);
  assert.match(runtime,/if \(settings\.maxTokens === 4096\) settings\.maxTokens = 16384;/);
  assert.match(runtime,/settings\.settingsVersion = 2;/);
  assert.match(runtime,/migrateTokenDefaults\(settings\)/);
  const editor=read('src/Worldbook-Editor.js');
  assert.ok(editor.includes('思考型模型建议 ≥ 16384（推理也占输出预算）；不足时 JSON 任务会自动加大预算重试一次'));
});

test('0.36.0 api profiles, health probe and session usage are wired',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const runtime=read('src/runtime.js');
  assert.match(runtime,/apiProfiles: \[\],/);
  // 初始化清洗：形状过滤 + 上限
  assert.match(editor,/CFG\.apiProfiles = \(Array\.isArray\(CFG\.apiProfiles\) \? CFG\.apiProfiles : \[\]\)/);
  assert.match(editor,/\.filter\(p => p\.id && p\.name\)/);
  assert.match(editor,/\.slice\(0, 20\);/);
  // setHTML 接口配置块
  assert.ok(editor.includes('name="s_apiprofile" aria-label="已保存的接口配置"'));
  assert.ok(editor.includes('<input id="wbe-apipname" class="nvui-input is-path" placeholder="配置名称" aria-label="接口配置名称">'));
  for(const a of ['apipsave','apipapply','apipdel','apiprobe']) assert.ok(editor.includes('data-a="'+a+'"'),'设置页缺少 '+a);
  assert.ok(editor.includes('<p class="nvui-hint" id="wbe-apisum"></p>'));
  assert.ok(editor.includes('<div id="wbe-probeout"></div>'));
  // cfgSync 不把接口配置下拉当普通设置同步
  const cfg=editor.match(/function cfgSync\(el\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(cfg,/if \(n === 's_apiprofile'\) return;/);
  // 保存 / 应用 / 删除动作
  const save=editor.match(/apipsave\(\) \{[\s\S]*?\n    \},/)?.[0] || '';
  assert.match(save,/const existing = CFG\.apiProfiles\.find\(p => p\.name === name\);/);
  assert.match(save,/id: 'apip:' \+ Date\.now\(\)\.toString\(36\)/);
  assert.ok(save.includes('confirmInline(`已存在同名配置'),'同名覆盖应走内联确认');
  assert.match(save,/saveCfg\(\);/);
  const apply=editor.match(/apipapply\(\) \{[\s\S]*?\n    \},/)?.[0] || '';
  assert.match(apply,/CFG\.apiurl = p\.apiurl; CFG\.key = p\.key; CFG\.model = p\.model;/);
  assert.match(apply,/CFG\.models = \[\];/);
  assert.match(apply,/已应用配置/);
  const del=editor.match(/apipdel\(\) \{[\s\S]*?\n    \},/)?.[0] || '';
  assert.ok(del.includes('confirmInline(`删除接口配置'),'删除应走内联确认');
  assert.match(del,/CFG\.apiProfiles = CFG\.apiProfiles\.filter\(item => item\.id !== id\);/);
  // 健康探针：bare 探测 + 分类
  const probe=editor.match(/async apiprobe\(el\) \{[\s\S]*?\n    \},/)?.[0] || '';
  assert.match(probe,/askOnce\('你是探测助手。', '只回复：OK', \{ bare: true, maxTokens: 16, model: m \}\)/);
  assert.match(probe,/const ordered = \[CFG\.model, \.\.\.pool\.filter\(m => m !== CFG\.model\)\]\.filter\(Boolean\)\.slice\(0, CFG\.probeOnlyCurrent \? 1 : 10\)/);
  for(const label of ['鉴权失败','配额 / 余额不足','上游不可用','失败']) assert.ok(probe.includes(label),'探针缺少分类 '+label);
  assert.match(probe,/finally \{ el\.prop\('disabled', false\); \}/);
  // ask 支持 bare / model / 用量统计
  assert.match(editor,/\{ format = 'text', retry = false, extraPost = \[\], maxTokens, bare = false, model \} = \{\}/);
  assert.match(editor,/model: model \|\| CFG\.model,/);
  assert.match(editor,/function readUsage\(value\)/);
  assert.match(editor,/usage: readUsage\(value\)/);
  assert.match(editor,/S\.usage\.fail \+= 1;/);
  assert.match(editor,/usage\.estimated = true;/);
  assert.match(editor,/refreshApiUsage\(\);/);
  const usageFn=editor.match(/function refreshApiUsage\(\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(usageFn,/\$\('#wbe-apisum', root\)/);
  assert.match(usageFn,/本次会话：/);
  assert.match(editor,/renderLogs\(\);\s*\n\s*refreshApiUsage\(\);\s*\n  \}\s*\n  function cfgSync\(el\) \{/);
  // Enter 提交：apipname -> apipsave（0.33.0 守卫已覆盖选择器行）
  const enter=editor.match(/root\.on\('keydown', '#wbe-jbpreset-name[\s\S]*?\n    \}\);/)?.[0] || '';
  assert.match(enter,/'wbe-apipname': 'apipsave',/);
});

test('0.37.0 audit concurrency limit and adaptive batch budget are wired',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const runtime=read('src/runtime.js');
  const audit=read('src/audit-prompts.js');
  assert.match(runtime,/aiConcurrency: 2,/);
  assert.match(audit,/export function auditBudgetFor\(maxTokens\)/);
  assert.match(audit,/Math\.min\(24000, Math\.max\(6000, Math\.round\(n \* 1\.5\)\)\)/);
  assert.match(editor,/import \{ clampConcurrency, runPool \} from '\.\/concurrency\.js';/);
  assert.match(editor,/auditBudgetFor,/);
  // 审查：自适应预算 + 并发池
  assert.match(editor,/const auditBudget = auditBudgetFor\(CFG\.maxTokens\);/);
  assert.match(editor,/batchAuditEntries\(targets, auditBudget\)/);
  assert.match(editor,/await runPool\(batches\.map\(\(batchEntries, i\) => async \(\) => \{/);
  assert.match(editor,/CFG\.aiConcurrency, \{ shouldStop: \(\) => a\.cancel \|\| auditBook !== S\.book \}\)/);
  assert.match(editor,/if \(a\.cancel\) return \{ parts: \[\], skipped: \[\] \};/, '取消后完成的在途批次应丢弃结果');
  assert.match(editor,/if \(batches\.length === 1\) throw r\.error;/);
  // 设置页：并发数输入 + 收敛
  assert.ok(editor.includes('name="s_conc" type="number" step="1" min="1" max="5"'), '设置页应有并发数输入');
  const cfg=editor.match(/function cfgSync\(el\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(cfg,/CFG\.aiConcurrency = clampConcurrency\(el\.value\);/);
  assert.ok(editor.includes('批量审查同时进行的 AI 请求数（1–5）'), '应有并发数说明文案');
});

test('0.38.0 trigger simulation covers dice roll, scan depth and recursion',()=>{
  const sim=read('src/trigger-sim.js');
  const editor=read('src/Worldbook-Editor.js');
  assert.match(sim,/export function effectiveScanDepth\(item, globalDepth\)/);
  assert.match(sim,/const roll = opt\.roll === true;/);
  assert.match(sim,/const maxRounds = Math\.max\(0, Math\.min\(10, Math\.floor\(Number\(opt\.recursion\) \|\| 0\)\)\);/);
  assert.match(sim,/触发概率 \$\{pct\}%，本次掷骰未通过/);
  assert.match(sim,/第 \$\{round\} 轮递归命中/);
  assert.match(sim,/function sliceDepth\(text, depth\)/);
  // 兼容：不传 options 时行为不变（roll 默认 false）
  assert.match(sim,/const ok = Number\.isFinite\(value\) \? value \* 100 < pct : false;/);
  // 编辑器接线
  assert.match(editor,/tool: \{ find: '', rep: '', re: false, probe: '', depth: 0, rec: 0,/);
  assert.ok(editor.includes('name="t_depth" type="number" step="1" min="0" max="100"'), '应有扫描深度输入');
  assert.ok(editor.includes('name="t_rec" type="number" step="1" min="0" max="10"'), '应有递归轮数输入');
  const sync=editor.match(/function toolSync\(el\) \{[\s\S]*?\n  \}/)?.[0] || '';
  assert.match(sync,/t\.depth = Math\.min\(100, Math\.max\(0, Math\.floor\(Number\(el\.value\) \|\| 0\)\)\);/);
  assert.match(sync,/t\.rec = Math\.min\(10, Math\.max\(0, Math\.floor\(Number\(el\.value\) \|\| 0\)\)\);/);
  assert.match(editor,/simulateTrigger\(view, t, \{ scanDepth: Number\(S\.tool\.depth\) \|\| 0, recursion: Number\(S\.tool\.rec\) \|\| 0, roll: true, rng: Math\.random \}\)/);
  assert.match(editor,/scanDepth: A\.scanDepth\(e\), content: e\.content,/);
  assert.ok(editor.includes('模拟「常驻 / 主关键词 + 次要逻辑 + 概率掷骰（可复现伪随机）+ 扫描深度（只看最后 N 行）+ 递归触发（命中条目正文并入扫描池）」'), '说明文案应更新');
  assert.ok(editor.includes('向量相似度未模拟'), '保留向量相似度边界说明');
});

test('0.39.0 report diff and entry snapshot history are wired',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const report=read('src/audit-report.js');
  const runtime=read('src/runtime.js');
  assert.match(runtime,/entrySnapshots: \[\],/);
  assert.match(report,/export function compareAuditReports\(prev, cur\)/);
  assert.match(report,/return \{ added, resolved, keptCount \};/);
  assert.match(editor,/import \{ buildEntrySnapshot, buildRollbackPatches, pushEntrySnapshot, sanitizeEntrySnapshots \} from '\.\/snapshots\.js';/);
  assert.match(editor,/compareAuditReports,/);
  // 报告对比：persistAudit 覆盖前对比 + 渲染摘要条
  assert.match(editor,/const prevSaved = CFG\.auditSaved;/);
  assert.match(editor,/S\.audit\.diff = prevSaved \? compareAuditReports\(prevSaved\.report, report\) : null;/);
  assert.match(editor,/diff: null,/);
  assert.ok(editor.includes('<span class="nvui-badge is-info">对比上次</span> 新增 ${a.diff.added.length} · 已解决 ${a.diff.resolved.length} · 仍在 ${a.diff.keptCount}'), '报告卡应有对比摘要');
  assert.ok(editor.includes('<span class="nvui-badge is-success">已解决</span>'), '应渲染已解决清单');
  // 快照：初始化清洗 + 两个写入口 + 回滚 / 清空动作
  assert.match(editor,/CFG\.entrySnapshots = sanitizeEntrySnapshots\(CFG\.entrySnapshots\);/);
  assert.match(editor,/function snapEntries\(book, edits, source\)/);
  assert.match(editor,/snapEntries\(S\.book, edits, '审查修复'\);/);
  assert.match(editor,/snapEntries\(S\.book, edits, 'AI 批量修改'\);/);
  assert.match(editor,/data-a="snapback" data-k="\$\{esc\(snap\.id\)\}"/);
  assert.match(editor,/confirmInline\(`回滚 \$\{patches\.length\} 个条目到 \$\{new Date\(snap\.at\).toLocaleString\(\)\} 的快照值？/);
  assert.match(editor,/confirmInline\(`清空全部 \$\{CFG\.entrySnapshots\.length\} 份条目快照？/);
  assert.match(editor,/data-a="snapclear"/);
  const toolAcc=editor.match(/id="wbe-acc-snaps"[\s\S]*?wbe-acc-health/)?.[0] || '';
  assert.ok(toolAcc.includes('wbe-snaplist') && toolAcc.includes('条目快照历史'), '工具页应有快照历史折叠卡');
  assert.match(editor,/renderSnaps\(\);/);

  // 孤儿快照：来源书不在列表内 → 「来源书已删除」标记 + 禁用回滚（renderSnaps 与 snapback 双保险）
  assert.match(editor,/const knownBooks = Array\.isArray\(S\.books\) \? S\.books : \[\];/);
  assert.ok(editor.includes('<span class="nvui-badge is-warn">来源书已删除</span>'), '孤儿快照应有删除标记徽标');
  assert.match(editor,/if \(Array\.isArray\(S\.books\) && S\.books\.length > 0 && !S\.books\.includes\(snap\.book\)\)/);

test('0.40.0 probe only-current, snapback preview and diff jump are wired',()=>{
  const editor=read('src/Worldbook-Editor.js');
  const runtime=read('src/runtime.js');
  assert.match(runtime,/probeOnlyCurrent: false,/);
  assert.match(editor,/name="s_probeone"\$\{c\.probeOnlyCurrent \? ' checked' : ''\}/);
  assert.match(editor,/else if \(n === 's_probeone'\) \{/);
  assert.match(editor,/CFG\.probeOnlyCurrent = el\.checked;/);
  assert.match(editor,/const pool = CFG\.probeOnlyCurrent \? \[\] : \(CFG\.models \|\| \[\]\)\.slice\(0, 10\);/);
  assert.match(editor,/CFG\.probeOnlyCurrent && !CFG\.model/);
  // 快照回滚确认条内嵌恢复明细
  assert.match(editor,/将恢复：\$\{detail\}/);
  assert.match(editor,/const fieldLabel = \{ name: '标题', content: '内容', key: '关键词' \};/);
  // 报告对比条目可跳转（复用 goto，取第一个 uid）
  assert.match(editor,/const jumpBtn = c => Array\.isArray\(c\.uids\) && c\.uids\.length/);
  assert.match(editor,/data-a="goto" data-u="\$\{esc\(c\.uids\[0\]\)\}"/);
});
});

test('AI suggestions and cross-book undo are guarded by fingerprints and confirmation',()=>{
  const editor=read('src/Worldbook-Editor.js');
  // 0.13.0：AI 建议按条目指纹绑定，切书 / 条目变更后失效并禁用应用
  assert.match(editor,/fingerprintEntries/);
  assert.match(editor,/const entryFingerprint = entry =>/);
  assert.match(editor,/function resultStale/);
  assert.match(editor,/function aiStaleInfo/);
  assert.match(editor,/fp: entryFingerprint\(entry\)/);
  assert.match(editor,/AI 建议已失效/);
  assert.match(editor,/条目已变更/);
  assert.match(editor,/data-a="aiapply"\$\{stale\.stale \? ' disabled' : ''\}/);
  // 切书即清理旧建议 / 推荐 / 选区改写，避免切走再切回后复活
  assert.match(editor,/旧建议已失效/);
  assert.match(editor,/S\.lastRecom = null/);
  assert.match(editor,/S\.selRes = null/);
  // 跨书撤销必须走内联确认，并且与写操作共用队列
  assert.match(editor,/撤销将切回世界书/);
  assert.match(editor,/confirmText: '切回并撤销'/);
  assert.match(editor,/const job = actQueue\.then\(async \(\) => \{/);
  assert.match(editor,/const s = S\.undo\[S\.undo\.length - 1\]/);
});
