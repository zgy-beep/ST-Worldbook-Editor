/**
 * SillyTavern 宿主运行时适配层。
 *
 * 设计约束：
 * - 只通过官方全局 `SillyTavern.getContext()` 取宿主能力，不静态导入 ST 内部模块；
 * - 每次调用都重新读取 context，不缓存早期空快照，也不缓存 TavernHelper 对象；
 * - 业务设置与面板布局都放在 extensionSettings[st_worldbook_editor] 下，
 *   但布局单独收在 `layout` 字段，不与业务配置混在一起；
 * - 只写自己的命名空间，不触碰其它扩展设置，也不遍历清理任意 `wbe_*` 键。
 */

import { getLogger } from './logger.js';

const log = getLogger().child('runtime');

export const EXTENSION_NAME = 'st_worldbook_editor';
export const LEGACY_SETTINGS_KEY = 'wbe_settings_v1';

/** 与原单文件脚本 CFG 兼容的默认值；破限提示词分首（jbHead）/ 尾（jbTail）两段。 */
export const DEFAULT_SETTINGS = Object.freeze({
  mode: 'st',
  apiurl: '',
  key: '',
  model: '',
  // 最近一次「拉取模型列表」的结果，供设置页下拉选择；只保存模型名，不含接口地址 / Key
  models: [],
  // 接口配置 Profile：命名的 apiurl / key / model 组合，一键切换；含 Key，不进「配置备份」
  apiProfiles: [],
  // 条目快照历史：AI 修改 / 审查修复应用前自动保存的条目原值（含正文，上限 10 份）；不进「配置备份」
  entrySnapshots: [],
  temp: 0.7,
  // 0.35.4：思考型模型的推理也占输出预算，4096 常常不够（实机：推理耗尽 4092 tokens 后正文为空 / JSON 截断）
  maxTokens: 16384,
  // 0.37.0：批量审查同时进行的 AI 请求数（1–5）；429 / 5xx 在 askOnce 里已有退避重试
  aiConcurrency: 2,
  // 0.40.0：健康探针只测当前模型（不遍历已拉取的模型列表，省 token）
  probeOnlyCurrent: false,
  style: '',
  presets: [],
  sort: '',
  flt: '',
  groupFlt: '',
  tpl: '',
  // 破限消息编排：前置区在任务之前，后置区在输出契约之前
  jbPre: [],
  jbPost: [],
  // 用户另存的自定义预设；元素形状 { id, name, pre, post }，与 layout 分开
  jbCustomPresets: [],
  // 破限预设收藏：只存 builtin:/custom: id 列表，下拉里收藏项排在各自分组前面
  jbFavorites: [],
  // 破限编排总开关：关闭后 AI 请求不附加前置 / 后置消息（预设与内容保留，重试加固仍生效）
  jbEnabled: true,
  // 破限命名配置：完整保存前置 / 后置消息与启用开关，元素 { id, name, enabled, pre, post }
  jbProfiles: [],
  // 上次切换到的命名配置 id（仅用于记住下拉选择，不改变当前编排）
  jbActiveProfile: '',
  // 上次使用的 AI 范围（cur / sel / all / new）：续用同一批条目时不用每次重选
  aiScope: 'cur',
  // 上次 AI 审查报告（worldbook-audit/v1）本地留存：刷新后可恢复，来源书或条目指纹不匹配时判定失效
  auditSaved: null,
  // 诊断日志：开启后记录 debug 级（AI 请求元信息、保存/加载细节等），默认关闭
  debug: false,
  // 一次性默认值迁移标记：< 2 时执行 migrateTokenDefaults，完成后写 2，用户改回旧值也不会再迁移
  settingsVersion: 0,
});

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const BLOCKED_LAYOUT_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

let migrationChecked = false;
let warnedNoContext = false;
/** 异步保存未确认落盘前，保留 wbe_settings_v1 备份，避免刷新/写盘失败导致旧配置丢失。 */
let saveInFlight = null;
let legacyRemovalPending = false;

function warn(...args) {
  // 统一进诊断日志（控制台镜像由 logger 负责，前缀仍是 [ST-Worldbook-Editor/runtime]）
  log.warn(args[0], args.length > 2 ? args.slice(1) : args[1]);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cloneValue(value) {
  // 数组要深一层：DEFAULT_SETTINGS 是冻结的，浅拷贝会让元素共享冻结引用，
  // 后续修改 settings.jbPre[i].content 会静默失败。
  if (Array.isArray(value)) return value.map(item => (isObject(item) ? { ...item } : item));
  if (isObject(value)) return { ...value };
  return value;
}

function cloneForStorage(value) {
  if (value === null || value === undefined) return value;
  try {
    if (typeof structuredClone === 'function') return structuredClone(value);
  } catch {
    /* 退回 JSON 克隆 */
  }
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

/**
 * 实时获取宿主 context。不要把它缓存在模块变量里：ST 设置加载、
 * 重新导入设置等场景都可能替换 extensionSettings 引用。
 */
function getHostContext() {
  try {
    const st = globalThis.SillyTavern;
    if (st && typeof st.getContext === 'function') {
      const context = st.getContext();
      if (context && typeof context === 'object') return context;
    }
  } catch (err) {
    warn('读取 SillyTavern.getContext() 失败', err);
  }

  if (!warnedNoContext) {
    warnedNoContext = true;
    warn('未找到 SillyTavern.getContext()，请确认扩展由 SillyTavern 加载');
  }
  return null;
}

function getExtensionSettingsStore() {
  const context = getHostContext();
  if (!context) return null;
  const store = context.extensionSettings || context.extension_settings;
  return store && typeof store === 'object' && !Array.isArray(store) ? store : null;
}

function requireExtensionSettingsStore() {
  const store = getExtensionSettingsStore();
  if (!store) {
    throw new Error('无法访问 SillyTavern extensionSettings；请确认扩展在酒馆页面内加载');
  }
  return store;
}

/**
 * 落盘。优先使用 getContext().saveSettingsDebounced；
 * 返回是否成功拿到宿主保存函数，便于迁移时决定是否删除旧 localStorage 备份。
 */
function persistSettings() {
  const context = getHostContext();
  const fn = context
    ? (typeof context.saveSettingsDebounced === 'function'
      ? context.saveSettingsDebounced
      : (typeof context.saveSettings === 'function' ? context.saveSettings : null))
    : null;

  if (!fn) {
    warn('宿主未提供 saveSettingsDebounced，设置只存在于内存中');
    return false;
  }

  try {
    const result = fn.call(context);
    if (result && typeof result.then === 'function') {
      const promise = Promise.resolve(result).then(
        () => {
          if (saveInFlight === promise) saveInFlight = null;
          if (legacyRemovalPending) {
            legacyRemovalPending = false;
            removeLegacySettings();
          }
        },
        err => {
          warn('保存扩展设置失败', err);
          if (saveInFlight === promise) saveInFlight = null;
        },
      );
      saveInFlight = promise;
    }
    return true;
  } catch (err) {
    warn('保存扩展设置失败', err);
    return false;
  }
}

function publicSaveSettings() {
  // 返回布尔给 UI 做「已保存 / 仅保存在内存」反馈（G02）
  return persistSettings();
}

function readLegacySettings() {
  let storage = null;
  try {
    storage = globalThis.localStorage || null;
  } catch {
    return null;
  }
  if (!storage) return null;

  try {
    const raw = storage.getItem(LEGACY_SETTINGS_KEY);
    if (raw === null || raw === undefined || raw === '') return null;
    const parsed = JSON.parse(raw);
    if (!isObject(parsed)) {
      warn(`${LEGACY_SETTINGS_KEY} 不是 JSON 对象，已跳过迁移`);
      return null;
    }
    return parsed;
  } catch (err) {
    warn(`读取旧设置 ${LEGACY_SETTINGS_KEY} 失败，已跳过迁移`, err);
    return null;
  }
}

function removeLegacySettings() {
  try {
    globalThis.localStorage?.removeItem(LEGACY_SETTINGS_KEY);
  } catch (err) {
    warn(`清理旧设置 ${LEGACY_SETTINGS_KEY} 失败`, err);
  }
}

/** 旧 localStorage 只补空缺；已有 ST 设置中的真实值优先。 */
function mergeLegacySettings(current, legacy) {
  const merged = { ...legacy };
  for (const key of Object.keys(current)) {
    if (current[key] !== undefined) merged[key] = current[key];
  }
  return merged;
}

function fillDefaults(settings) {
  let changed = false;
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (!hasOwn(settings, key) || settings[key] === undefined) {
      settings[key] = cloneValue(DEFAULT_SETTINGS[key]);
      changed = true;
    }
  }
  return changed;
}

function ensureLayout(settings) {
  if (!isObject(settings.layout)) {
    settings.layout = {};
    return true;
  }
  return false;
}

/**
 * 破限字段的迁移链：jailbreak（最老，单条）→ jbHead / jbTail（上一版，首尾两段）
 * → jbPre / jbPost（本版，可编排的消息数组）。
 *
 * 每一代都只在新数组为空时补位，避免覆盖用户已经在新版里编辑过的内容；
 * 迁移完成后删除所有旧键，防止多份数据并存、后续不知道该读哪个。
 */
/**
 * 0.35.4：把仍等于旧默认值的 maxTokens（4096）一次性提升到 16384。
 * 只动「从未改过」的值：手动设过其它值（含改回 4096）一律尊重（settingsVersion 标记只迁移一次）。
 */
function migrateTokenDefaults(settings) {
  const version = typeof settings.settingsVersion === 'number' ? settings.settingsVersion : 0;
  if (version >= 2) return false;
  if (settings.maxTokens === 4096) settings.maxTokens = 16384;
  settings.settingsVersion = 2;
  return true;
}

function migrateJailbreakMessages(settings) {
  const readText = key => (typeof settings[key] === 'string' ? settings[key].trim() : '');
  const oldest = readText('jailbreak');
  const legacyHead = readText('jbHead');
  const legacyTail = readText('jbTail');

  let changed = false;
  const preEmpty = !Array.isArray(settings.jbPre) || settings.jbPre.length === 0;
  const postEmpty = !Array.isArray(settings.jbPost) || settings.jbPost.length === 0;

  if (preEmpty) {
    const head = legacyHead || oldest;
    if (head) { settings.jbPre = [{ role: 'system', content: head }]; changed = true; }
  }
  if (postEmpty && legacyTail) {
    settings.jbPost = [{ role: 'system', content: legacyTail }];
    changed = true;
  }

  for (const key of ['jailbreak', 'jbHead', 'jbTail']) {
    if (hasOwn(settings, key)) { delete settings[key]; changed = true; }
  }
  return changed;
}

/**
 * 取（并在首次使用时初始化/迁移）扩展设置对象。
 * 返回的是 extensionSettings 内的真实引用，调用方可以直接修改后 saveSettings()。
 */
export function getSettings() {
  const store = requireExtensionSettingsStore();
  const existing = store[EXTENSION_NAME];
  let settings = isObject(existing) ? existing : {};
  let changed = !isObject(existing);
  let legacyToRemove = false;

  if (!migrationChecked) {
    const legacy = readLegacySettings();
    if (legacy) {
      settings = mergeLegacySettings(settings, legacy);
      legacyToRemove = true;
      changed = true;
    } else {
      migrationChecked = true;
    }
  }

  if (fillDefaults(settings)) changed = true;
  if (migrateTokenDefaults(settings)) changed = true;
  if (migrateJailbreakMessages(settings)) changed = true;
  if (ensureLayout(settings)) changed = true;

  if (store[EXTENSION_NAME] !== settings) {
    store[EXTENSION_NAME] = settings;
    changed = true;
  }

  const saved = changed ? persistSettings() : true;
  if (legacyToRemove) {
    // 仅在同步保存确认或异步 Promise resolve 后才删旧键；失败时保留备份并允许下次重试迁移
    if (saved && !saveInFlight) {
      removeLegacySettings();
      migrationChecked = true;
    } else {
      legacyRemovalPending = true;
    }
  }
  if (changed) log.info('扩展设置已初始化或补全默认值', { legacyMigrated: legacyToRemove, saved });

  return settings;
}

/** 兼容旧入口名；调用方应优先使用 getSettings()。 */
export const ensureSettings = getSettings;

/** 保存扩展设置；返回宿主是否真的提供了保存函数（false = 仅内存，UI 需如实提示）。 */
export function saveSettings() {
  return publicSaveSettings();
}

/**
 * 只清空本扩展自己的命名空间与旧 localStorage 键。
 * 不调用 localStorage.clear()，也不删除任意其它 `wbe_*` 键或其它扩展设置。
 */
export function resetSettings() {
  migrationChecked = true;
  legacyRemovalPending = false;

  const store = getExtensionSettingsStore();
  if (!store) return null;

  const current = store[EXTENSION_NAME];
  let target = isObject(current) && Object.isExtensible(current) ? current : {};

  for (const key of Object.keys(target)) {
    try {
      delete target[key];
    } catch {
      target = {};
      break;
    }
  }

  fillDefaults(target);
  target.layout = {};
  store[EXTENSION_NAME] = target;
  if (persistSettings() && !saveInFlight) removeLegacySettings();
  else legacyRemovalPending = true;
  return target;
}

/**
 * 实时读取酒馆助手（Tavern Helper / JS-Slash-Runner）暴露的全局对象。
 * 不在模块加载时缓存，也不依赖任何安装目录名或 iframe 注入变量。
 */
export function getHelper() {
  try {
    // 标准扩展运行在酒馆顶层窗口；Node 单测没有 window 时回退到 globalThis。
    const helper = (typeof window !== 'undefined' ? window.TavernHelper : undefined)
      || globalThis.TavernHelper;
    return helper && (typeof helper === 'object' || typeof helper === 'function') ? helper : null;
  } catch (err) {
    warn('读取 window.TavernHelper 失败', err);
    return null;
  }
}

/**
 * 宿主环境快照（只读，供诊断日志 / 问题反馈使用）。
 * 只读 context 上已有的版本字段，不探测内部模块，也不改变任何状态。
 */
export function getHostInfo() {
  const context = getHostContext();
  if (!context) return { version: null, platform: null };
  const version = context.version ?? context.tavernVersion ?? null;
  const platform = context.platform ?? null;
  return {
    version: version === null || version === undefined ? null : String(version),
    platform: platform === null || platform === undefined ? null : String(platform),
  };
}

const CHARACTER_TEXT_LIMIT = 4000;
const CHARACTER_GREETING_LIMIT = 3000;
const CHARACTER_ALT_LIMIT = 1200;
const CHARACTER_ALT_MAX = 6;

function readCardText(value, limit) {
  if (typeof value !== 'string') return { text: '', truncated: false };
  const text = value.trim();
  if (text.length <= limit) return { text, truncated: false };
  return { text: text.slice(0, limit), truncated: true };
}

/**
 * 当前角色卡的只读快照，供「AI 审查」把角色卡 / greeting 作为审查来源。
 *
 * 边界：
 * - 只读 `context.characters[characterId]` 上**已公开**的卡面字段；
 * - 不读取聊天记录、不读取世界书绑定、不写任何状态；
 * - 超长字段按上限裁剪并返回 `truncated`，由 UI 如实展示，而不是静默截断。
 *
 * @returns {{name: string, description: string, personality: string, scenario: string,
 *   firstMessage: string, alternateGreetings: string[], hasCard: boolean, truncated: boolean}|null}
 */
export function getCharacterContext() {
  const context = getHostContext();
  if (!context) return null;

  const list = Array.isArray(context.characters) ? context.characters : null;
  const rawIndex = context.characterId ?? context.this_chid;
  const index = rawIndex === null || rawIndex === undefined || rawIndex === '' ? NaN : Number(rawIndex);
  const card = (list && Number.isInteger(index) && index >= 0 ? list[index] : null)
    || (context.character && typeof context.character === 'object' ? context.character : null);

  const name = typeof card?.name === 'string' && card.name.trim()
    ? card.name.trim()
    : (typeof context.name2 === 'string' ? context.name2.trim() : '');
  if (!name && !card) return null;

  const description = readCardText(card?.description, CHARACTER_TEXT_LIMIT);
  const personality = readCardText(card?.personality, CHARACTER_TEXT_LIMIT);
  const scenario = readCardText(card?.scenario, CHARACTER_TEXT_LIMIT);
  const greeting = readCardText(card?.first_mes ?? card?.firstMessage, CHARACTER_GREETING_LIMIT);

  const alternates = [];
  let truncated = description.truncated || personality.truncated || scenario.truncated || greeting.truncated;
  const altSource = Array.isArray(card?.alternate_greetings)
    ? card.alternate_greetings
    : (Array.isArray(card?.alternateGreetings) ? card.alternateGreetings : []);
  for (const item of altSource.slice(0, CHARACTER_ALT_MAX)) {
    const alt = readCardText(item, CHARACTER_ALT_LIMIT);
    if (alt.truncated) truncated = true;
    if (alt.text) alternates.push(alt.text);
  }
  if (altSource.length > CHARACTER_ALT_MAX) truncated = true;

  log.debug('读取角色卡上下文', {
    hasCard: !!card,
    nameLength: name.length,
    descriptionLength: description.text.length,
    alternates: alternates.length,
    truncated,
  });

  return {
    name,
    description: description.text,
    personality: personality.text,
    scenario: scenario.text,
    firstMessage: greeting.text,
    alternateGreetings: alternates,
    hasCard: !!card,
    truncated,
  };
}

/**
 * 宿主事件入口（APP_READY / APP_INITIALIZED）。只读 context、不缓存。
 * index.js 的生命周期监听通过这里拿事件源，保证「只有 runtime.js 接触 getContext」。
 */
export function getHostEventApi() {
  const context = getHostContext();
  const types = context?.eventTypes || context?.event_types || {};
  return {
    source: context?.eventSource || null,
    ready: types.APP_READY || 'app_ready',
  };
}

function isSafeLayoutKey(key) {
  return typeof key === 'string' && key.length > 0 && !BLOCKED_LAYOUT_KEYS.has(key);
}

function normalizeLayoutKey(key) {
  const value = typeof key === 'string' ? key : String(key ?? '');
  return isSafeLayoutKey(value) ? value : null;
}

/**
 * NVUI Kit v2.8.0 的 StorageAdapter 实现。
 *
 * 已核对本地 ui-kit/nvui-api.js（v2.8.0，未改持久化格式）：
 * - persist 读取使用 get(key) / set(key, value)；
 * - clearLayoutState 优先调用 delete(key)，没有 delete 时才退回 set(key, null)。
 *
 * 对外按本项目契约暴露 get/set/remove，并额外提供不可枚举的 delete 别名，
 * 让 Kit 的 clearLayoutState 直接走 remove；set(key, null) 同样执行删除。
 */
export const layoutStorage = {
  get(key) {
    const storageKey = normalizeLayoutKey(key);
    if (!storageKey) return null;
    const settings = getSettings();
    const layout = settings.layout;
    if (!hasOwn(layout, storageKey)) return null;
    return cloneForStorage(layout[storageKey]);
  },

  set(key, value) {
    const storageKey = normalizeLayoutKey(key);
    if (!storageKey) return;
    const settings = getSettings();
    const layout = settings.layout;

    if (value === null || value === undefined) {
      if (hasOwn(layout, storageKey)) {
        delete layout[storageKey];
        persistSettings();
      }
      return;
    }

    layout[storageKey] = cloneForStorage(value);
    persistSettings();
  },

  /**
   * 删除某个面板布局状态里遗留的 size（宽度 / 高度 / 最大化）。
   *
   * 背景：本扩展 createPanel 已关闭 `persist.size`，但 Kit v2.8.0 在
   * `open()` → `applyClamping()` 时仍会读取 layout 里的旧 `size.height` 并写回内联 px，
   * 导致旧分辨率存档把面板钳回 400~600px（实机 567px），CSS token 的 94vh 失效。
   * 启动前清掉旧 size，只保留 tab / accordion 状态即可让 CSS 高度重新生效。
   */
  forgetSize(key) {
    const storageKey = normalizeLayoutKey(key);
    if (!storageKey) return false;
    const settings = getSettings();
    const layout = settings.layout;
    const state = layout[storageKey];
    if (!state || typeof state !== 'object' || !hasOwn(state, 'size') || state.size == null) return false;
    delete state.size;
    persistSettings();
    return true;
  },

  remove(key) {
    const storageKey = normalizeLayoutKey(key);
    if (!storageKey) return;
    const settings = getSettings();
    const layout = settings.layout;
    if (!hasOwn(layout, storageKey)) return;
    delete layout[storageKey];
    persistSettings();
  },
};

Object.defineProperty(layoutStorage, 'delete', {
  value: layoutStorage.remove,
  enumerable: false,
  configurable: false,
  writable: false,
});

function getGlobalNVUI() {
  try {
    return globalThis.NVUI || null;
  } catch {
    return null;
  }
}

/** 只读窥视全局 NVUI（给 index.js 的「已有其它插件实例」回退用；不缓存）。 */
export function peekGlobalNVUI() {
  return getGlobalNVUI();
}

/**
 * 创建 UI 运行时。
 *
 * @param {{ NVUI?: object }} [options]
 * @returns {{
 *   getSettings: typeof getSettings,
 *   saveSettings: typeof saveSettings,
 *   resetSettings: typeof resetSettings,
 *   getHelper: typeof getHelper,
 *   getHostInfo: typeof getHostInfo,
 *   getCharacterContext: typeof getCharacterContext,
 *   layoutStorage: typeof layoutStorage,
 *   NVUI: object|null,
 *   EXTENSION_NAME: string
 * }}
 */
export function createRuntime(options = {}) {
  const injectedNVUI = options && isObject(options) && options.NVUI ? options.NVUI : null;

  return {
    getSettings,
    saveSettings,
    resetSettings,
    getHelper,
    getHostInfo,
    getCharacterContext,
    layoutStorage,
    get NVUI() {
      return injectedNVUI || getGlobalNVUI();
    },
    EXTENSION_NAME,
  };
}
