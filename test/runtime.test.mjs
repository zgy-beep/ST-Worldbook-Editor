import test from 'node:test';
import assert from 'node:assert/strict';

let moduleId=0;
async function fixture(initial={}, legacy=null) {
  const values=new Map();
  if(legacy!==null) values.set('wbe_settings_v1',JSON.stringify(legacy));
  values.set('wbe_other_plugin','keep');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>values.get(key)??null, setItem:(key,value)=>values.set(key,String(value)), removeItem:key=>values.delete(key),
  }});
  let store=initial;
  let saves=0;
  globalThis.SillyTavern={getContext:()=>({extensionSettings:store,saveSettingsDebounced:()=>saves++})};
  const module=await import(`../src/runtime.js?case=${moduleId++}`);
  return {runtime:module.createRuntime(),values,get store(){return store},set store(value){store=value},get saves(){return saves}};
}

test('settings migrate legacy fields while keeping existing ST values and unknown fields',async()=>{
  const f=await fixture({st_worldbook_editor:{key:'current',presets:[],customFuture:true},other:{keep:true}},
    {key:'old',style:'保留地名',temp:0.3,unknownLegacy:7});
  const cfg=f.runtime.getSettings();
  assert.equal(cfg.key,'current');assert.equal(cfg.style,'保留地名');assert.equal(cfg.temp,0.3);
  assert.equal(cfg.customFuture,true);assert.equal(cfg.unknownLegacy,7);
  assert.deepEqual(cfg.jbPre,[]);assert.deepEqual(cfg.jbPost,[]);assert.deepEqual(cfg.jbCustomPresets,[]);
  assert.equal(cfg.aiScope,'cur','上次 AI 范围默认当前条目');
  assert.deepEqual(cfg.models,[],'已拉取模型列表默认空数组');
  for(const gone of ['jailbreak','jbHead','jbTail'])
    assert.equal(Object.prototype.hasOwnProperty.call(cfg,gone),false,`旧键 ${gone} 应已迁移并删除`);
  assert.deepEqual(f.store.other,{keep:true});assert.ok(f.saves>0);
  assert.equal(f.runtime.getSettings(),cfg);
});

test('破限字段迁移链：jailbreak → jbHead/jbTail → jbPre/jbPost',async()=>{
  // 最老一代：单条 jailbreak 进入前置区
  const oldest=await fixture({st_worldbook_editor:{key:'k',jailbreak:'最老的破限'}},null);
  const o=oldest.runtime.getSettings();
  assert.deepEqual(o.jbPre,[{role:'system',content:'最老的破限'}]);
  assert.deepEqual(o.jbPost,[]);
  assert.equal(Object.prototype.hasOwnProperty.call(o,'jailbreak'),false);

  // 上一代：jbHead / jbTail 分别进入前置区与后置区
  const prev=await fixture({st_worldbook_editor:{key:'k',jbHead:'首段',jbTail:'尾段'}},null);
  const p=prev.runtime.getSettings();
  assert.deepEqual(p.jbPre,[{role:'system',content:'首段'}]);
  assert.deepEqual(p.jbPost,[{role:'system',content:'尾段'}]);
  assert.equal(Object.prototype.hasOwnProperty.call(p,'jbHead'),false);
  assert.equal(Object.prototype.hasOwnProperty.call(p,'jbTail'),false);

  // 已有新数组时不覆盖用户编辑，但仍清掉旧键
  const already=await fixture({st_worldbook_editor:{key:'k',jbPre:[{role:'user',content:'新版内容'}],jbHead:'旧首段'}},null);
  const a=already.runtime.getSettings();
  assert.deepEqual(a.jbPre,[{role:'user',content:'新版内容'}],'新数组非空时不得被旧字段覆盖');
  assert.equal(Object.prototype.hasOwnProperty.call(a,'jbHead'),false);
});

test('0.35.4 legacy default maxTokens is lifted to the new default exactly once',async()=>{
  const lifted=await fixture({st_worldbook_editor:{maxTokens:4096}});
  const cfg=lifted.runtime.getSettings();
  assert.equal(cfg.maxTokens,16384,'仍等于旧默认值 4096 应一次性提升到 16384');
  assert.equal(cfg.settingsVersion,2,'迁移后写入版本标记');
  cfg.maxTokens=4096;
  assert.equal(lifted.runtime.getSettings().maxTokens,4096,'用户改回 4096 后不得再次迁移');
  const kept=await fixture({st_worldbook_editor:{maxTokens:2048}});
  assert.equal(kept.runtime.getSettings().maxTokens,2048,'手动设置过的其它值不动');
  const fresh=await fixture();
  assert.equal(fresh.runtime.getSettings().maxTokens,16384,'新用户直接使用新默认值');
});

test('custom jb presets live in business settings, survive re-read, and stay out of layout',async()=>{
  const f=await fixture();const cfg=f.runtime.getSettings();
  const preset={id:'custom:persist',name:'保留预设',pre:[{role:'system',content:'前置'}],post:[{role:'system',content:'后置'}]};
  cfg.jbCustomPresets=[preset];
  const again=f.runtime.getSettings();
  assert.equal(again,cfg);
  assert.deepEqual(again.jbCustomPresets,[preset]);
  assert.equal(again.layout.jbCustomPresets,undefined);
  assert.deepEqual(f.store.st_worldbook_editor.jbCustomPresets,[preset]);
});

test('layout storage isolates its keys, clones values, and supports Kit delete semantics',async()=>{
  const f=await fixture();const cfg=f.runtime.getSettings();
  const value={tab:'ai',size:{width:720}};
  f.runtime.layoutStorage.set('nvui_state_wbe',value);value.size.width=999;
  assert.equal(f.runtime.layoutStorage.get('nvui_state_wbe').size.width,720);
  const read=f.runtime.layoutStorage.get('nvui_state_wbe');read.size.width=300;
  assert.equal(f.runtime.layoutStorage.get('nvui_state_wbe').size.width,720);
  assert.equal(cfg.tab,undefined);assert.equal(cfg.size,undefined);
  f.runtime.layoutStorage.delete('nvui_state_wbe');assert.equal(f.runtime.layoutStorage.get('nvui_state_wbe'),null);
  f.runtime.layoutStorage.set('__proto__',{polluted:true});assert.equal({}.polluted,undefined);
});

test('reset clears only this extension and retains the live settings reference',async()=>{
  const f=await fixture({other:{keep:true}},{key:'old'});
  const cfg=f.runtime.getSettings();cfg.jbPre=[{role:'system',content:'用户自填'}];cfg.jbCustomPresets=[{id:'custom:x',name:'x',pre:[],post:[]}];cfg.layout.a={tab:'ai'};
  const reset=f.runtime.resetSettings();assert.equal(reset,cfg);assert.equal(cfg.key,'');assert.deepEqual(cfg.jbPre,[]);assert.deepEqual(cfg.jbPost,[]);assert.deepEqual(cfg.jbCustomPresets,[]);
  assert.deepEqual(cfg.layout,{});assert.deepEqual(f.store.other,{keep:true});
  assert.equal(f.values.get('wbe_other_plugin'),'keep');assert.equal(f.values.has('wbe_settings_v1'),false);
});

test('runtime reads current host settings and helper instead of caching early snapshots',async()=>{
  const f=await fixture();f.runtime.getSettings();f.store={st_worldbook_editor:{style:'新引用'}};
  assert.equal(f.runtime.getSettings().style,'新引用');
  globalThis.TavernHelper={getWorldbookNames:()=>['第一本']};const one=f.runtime.getHelper();
  globalThis.TavernHelper={getWorldbookNames:()=>['第二本']};assert.notEqual(f.runtime.getHelper(),one);
  assert.deepEqual(f.runtime.getHelper().getWorldbookNames(),['第二本']);delete globalThis.TavernHelper;
});

test('missing context cannot cause an empty settings snapshot to be persisted',async()=>{
  const f=await fixture();delete globalThis.SillyTavern;
  assert.throws(()=>f.runtime.getSettings(),/extensionSettings/);assert.equal(f.saves,0);
  globalThis.SillyTavern={getContext:()=>({extensionSettings:f.store,saveSettingsDebounced(){}})};
  assert.equal(f.runtime.getSettings().mode,'st');
});

test('saveSettings reports whether the host really persisted (G02)',async()=>{
  // 1) 宿主提供 saveSettingsDebounced：返回 true，且调用计数增加
  const normal=await fixture({st_worldbook_editor:{key:'k'}});
  normal.runtime.getSettings();
  const before=normal.saves;
  assert.equal(normal.runtime.saveSettings(),true);
  assert.ok(normal.saves>before);

  // 2) 宿主没有保存接口：返回 false；内存里的设置仍然更新（UI 应据此提示「仅保存在内存」）
  const store={st_worldbook_editor:{key:'k'}};
  globalThis.SillyTavern={getContext:()=>({extensionSettings:store})};
  const module=await import(`../src/runtime.js?case=${moduleId++}`);
  const runtime=module.createRuntime();
  const cfg=runtime.getSettings();
  assert.equal(runtime.saveSettings(),false);
  cfg.style='仅保存在内存';
  assert.equal(runtime.saveSettings(),false);
  assert.equal(store.st_worldbook_editor.style,'仅保存在内存');
});

test('host event api is exposed by runtime for the lifecycle layer (A1 boundary)',async()=>{
  const source={on(){},removeListener(){}};
  globalThis.SillyTavern={getContext:()=>({eventSource:source,eventTypes:{APP_READY:'app_ready'},extensionSettings:{}})};
  const module=await import(`../src/runtime.js?case=${moduleId++}`);
  assert.deepEqual(module.getHostEventApi(),{source,ready:'app_ready'});
  globalThis.SillyTavern={getContext:()=>({extensionSettings:{}})};
  assert.deepEqual(module.getHostEventApi(),{source:null,ready:'app_ready'});
});

test('getCharacterContext 只读取卡面公开字段并标注截断',async()=>{
  const card={
    name:'唐小康', description:'港务局职员', personality:'谨慎', scenario:'雨季',
    first_mes:'你终于来了。', alternate_greetings:['备选开场','第二条备选'],
  };
  globalThis.SillyTavern={getContext:()=>({extensionSettings:{},characters:[card],characterId:0})};
  const module=await import(`../src/runtime.js?case=${moduleId++}`);
  const ctx=module.getCharacterContext();
  assert.equal(ctx.name,'唐小康');
  assert.equal(ctx.description,'港务局职员');
  assert.equal(ctx.firstMessage,'你终于来了。');
  assert.deepEqual(ctx.alternateGreetings,['备选开场','第二条备选']);
  assert.equal(ctx.hasCard,true);
  assert.equal(ctx.truncated,false);
  // 不得把聊天记录等无关字段带出来
  assert.deepEqual(Object.keys(ctx).sort(),
    ['alternateGreetings','description','firstMessage','hasCard','name','personality','scenario','truncated']);

  const long={name:'长卡',description:'字'.repeat(5000),alternate_greetings:Array.from({length:8},(_,i)=>`备选${i}`)};
  globalThis.SillyTavern={getContext:()=>({extensionSettings:{},characters:[long],characterId:0})};
  const longCtx=module.getCharacterContext();
  assert.equal(longCtx.description.length,4000);
  assert.equal(longCtx.truncated,true);
  assert.equal(longCtx.alternateGreetings.length,6);
});

test('getCharacterContext 在无角色卡 / 无 context 时返回 null',async()=>{
  globalThis.SillyTavern={getContext:()=>({extensionSettings:{}})};
  const module=await import(`../src/runtime.js?case=${moduleId++}`);
  assert.equal(module.getCharacterContext(),null);

  globalThis.SillyTavern={getContext:()=>({extensionSettings:{},name2:'只给了名字'})};
  const named=module.getCharacterContext();
  assert.equal(named.name,'只给了名字');
  assert.equal(named.hasCard,false);
  assert.equal(named.description,'');
});

test('异步保存未确认前保留旧备份，resolve 后删除；reject 则保留', async () => {
  let resolveSave = null, rejectSave = null;
  const values = new Map([['wbe_settings_v1', JSON.stringify({ style: '旧文风', key: 'old-key' })]]);
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key),
  } });
  globalThis.SillyTavern = { getContext: () => ({
    extensionSettings: {},
    saveSettingsDebounced: () => new Promise((resolve, reject) => { resolveSave = resolve; rejectSave = reject; }),
  }) };
  const module = await import(`../src/runtime.js?case=${moduleId++}`);
  const cfg = module.createRuntime().getSettings();
  assert.equal(cfg.style, '旧文风', '旧设置应已合并进新命名空间');
  assert.equal(values.has('wbe_settings_v1'), true, '异步保存未 resolve 前不得删除旧备份');
  resolveSave();
  await new Promise(done => setImmediate(done));
  assert.equal(values.has('wbe_settings_v1'), false, '保存确认后才清理旧备份');

  values.set('wbe_settings_v1', JSON.stringify({ style: '待保留的旧文风' }));
  const module2 = await import(`../src/runtime.js?case=${moduleId++}`);
  assert.equal(module2.createRuntime().getSettings().style, '待保留的旧文风');
  assert.equal(values.has('wbe_settings_v1'), true);
  rejectSave(new Error('disk full'));
  await new Promise(done => setImmediate(done));
  assert.equal(values.has('wbe_settings_v1'), true, '保存失败必须保留旧备份');
});
