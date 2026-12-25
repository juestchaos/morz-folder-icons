/**
 * 多库（多 workspace）隔离测试
 * 场景：E:\test 与 D:\test 是两个笔记库，里面都有同名的 projects/ 目录。
 * 验证图标不会互相串用，且升级前的旧配置不会丢。
 *
 * 用法： NODE_PATH=<jsdom 目录> node test-multiws.js
 */
'use strict';

const { JSDOM } = require('jsdom');
const path = require('path');

const dom = new JSDOM(
  '<!doctype html><html><head></head><body><div id="workspace"></div></body></html>',
  { pretendToBeVisual: true }
);
global.window = dom.window;
global.document = dom.window.document;
global.DocumentFragment = dom.window.DocumentFragment;
global.Event = dom.window.Event;

const store = {};
const vaultFS = {};
const caps = { deco: null, menus: [], views: null, events: {} };
/* 宿主 ctx.workspace.list() 的模拟：稳定 id + 路径；测试中途可改路径模拟根目录变化 */
let wsItems = [
  { id: 'ws-e-test', path: 'E:\\test' },
  { id: 'ws-d-test', path: 'D:\\test' },
];

/* 升级前的老数据：一份扁平配置，没有库的概念 */
store.config = {
  folders: { 'projects/alpha': { icon: 'rocket' } },
  rules: [],
};

const ctx = {
  lifecycle: { onUnload() {} },
  storage: {
    async get(k) { return store[k]; },
    async set(k, v) { store[k] = JSON.parse(JSON.stringify(v)); },
  },
  settings: {
    async get() { return { defaultIcon: '', enabled: true }; },
    onChange() {},
    defineSchema() {},
  },
  ui: {
    decorateFileTree(s) { caps.deco = s; return { refresh() {} }; },
    fileTreeMenu(s) { caps.menus.push(s); },
    command() {},
    statusBar() {},
    notice(m) { console.log('  [notice] ' + m); },
  },
  views: {
    register(s) { caps.views = s; },
    open() {
      const host = document.getElementById('workspace');
      host.replaceChildren();
      caps.views.render(host, { close() {} });
    },
  },
  workspace: {
    list() { return Promise.resolve(wsItems.slice()); },
  },
  vault: {
    on(evt, cb) { caps.events[evt] = cb; },
    async list() { return []; },
    async exists(p) { return Object.prototype.hasOwnProperty.call(vaultFS, p); },
    async read(p) { return Object.prototype.hasOwnProperty.call(vaultFS, p) ? vaultFS[p] : ''; },
    async create(p, t) { vaultFS[p] = t; return true; },
    async write(p, t) { vaultFS[p] = t; return true; },
  },
  active: { path: () => 'projects/alpha/a.md' },
  timers: {
    throttle: (f) => f,
    debounce: (f) => f,
    setTimeout: (f, ms) => setTimeout(f, ms),
  },
};

const plugin = require(path.join(__dirname, 'main.js'));

const results = [];
const check = (n, c, e) => results.push({ n, ok: !!c, e: e || '' });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const menuOf = (label) => caps.menus.find((m) => m.label.indexOf(label) === 0);

const ROOT_E = 'ws-e-test';
const ROOT_D = 'ws-d-test';

/** 模拟宿主渲染一行文件树；带 workspaceId 时插件应据此切库 */
const rowOf = (ws, p) => caps.deco.decorate({
  kind: 'directory', path: p, name: p.split('/').pop(), workspaceId: ws,
});

(async () => {
  await plugin.activate(ctx);

  /* 1) 旧扁平配置迁移：不丢，且已变成 v4 分库结构 */
  check('旧配置未丢失', !!rowOf(ROOT_E, 'projects/alpha'),
    '升级后 projects/alpha 应仍带图标');
  await wait(90);   // 切库后有一次限流落盘
  check('落盘升级为 v4 分库结构',
    !!store.config.byVault && store.config.v === 4 && !store.config.byWs,
    JSON.stringify(Object.keys(store.config || {})));
  check('旧库标识已换成稳定库 id（workspace.list 的 id）',
    !!store.config.byVault && !!store.config.byVault[ROOT_E] && !store.config.byVault.default,
    JSON.stringify(Object.keys((store.config && store.config.byVault) || {})));
  check('旧规则迁移默认作用域 folder',
    !!store.config.byVault && store.config.byVault[ROOT_E].rules !== undefined &&
    Array.isArray(store.config.byVault[ROOT_E].aliases) &&
    Array.isArray(store.config.recent),
    JSON.stringify(Object.keys(store.config.byVault[ROOT_E])));

  /* 2) 换到另一个库：同名路径不应继承上一个库的图标 */
  check('另一库的同名目录不串图标', !rowOf(ROOT_D, 'projects/alpha'),
    'D 库的 projects/alpha 本来没设过图标');

  /* 3) 在 D 库设一个图标 */
  menuOf('设置文件夹图标').run({ workspaceId: ROOT_D, path: 'projects/beta', name: 'beta' });
  await wait(80);
  const cell = document.querySelector('.fi-pop .fi-cell');
  check('浮层已打开', !!cell);
  if (cell) cell.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(200);
  document.body.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
  await wait(60);

  const dIcon = (rowOf(ROOT_D, 'projects/beta') || {}).icon;
  check('D 库设置成功', !!dIcon);
  const sharedRecent = Array.isArray(store.config.recent) ? store.config.recent.slice() : [];
  check('最近使用存在配置顶层（跨库共用）',
    sharedRecent.length >= 1 && !store.config.byVault[ROOT_D].recent,
    JSON.stringify(sharedRecent));

  /* 4) 两个库各自独立：D 有 beta，E 没有；E 有 alpha，D 没有 */
  check('D 库看不到 E 库的 alpha', !rowOf(ROOT_D, 'projects/alpha'));
  check('E 库看不到 D 库的 beta', !rowOf(ROOT_E, 'projects/beta'));
  check('E 库自己的 alpha 还在', !!rowOf(ROOT_E, 'projects/alpha'));

  /* 5) 落盘确实分了两份 */
  const byVault = (store.config && store.config.byVault) || {};
  const keys = Object.keys(byVault);
  check('两个库各存一份', keys.length === 2, JSON.stringify(keys));
  check('E 库只含 alpha',
    keys.length === 2 && !!byVault[ROOT_E].folders['projects/alpha'] && !byVault[ROOT_E].folders['projects/beta'],
    JSON.stringify(keys.map((k) => Object.keys(byVault[k].folders))));
  check('D 库只含 beta',
    keys.length === 2 && !!byVault[ROOT_D].folders['projects/beta'] && !byVault[ROOT_D].folders['projects/alpha'],
    JSON.stringify(keys.map((k) => Object.keys(byVault[k].folders))));
  check('切库后顶层最近使用仍保留',
    Array.isArray(store.config.recent) && store.config.recent.length >= 1 &&
    sharedRecent.every((n) => store.config.recent.indexOf(n) !== -1),
    JSON.stringify(store.config.recent));

  /* 6) 重启后（重新 activate）仍按库还原 */
  await wait(60);
  await plugin.activate(ctx);
  const e2 = (rowOf(ROOT_E, 'projects/alpha') || {}).icon;
  const d2 = (rowOf(ROOT_D, 'projects/beta') || {}).icon;
  const x2 = rowOf(ROOT_E, 'projects/beta');
  check('重启后 E 库 alpha 仍在', !!e2);
  check('重启后 D 库 beta 仍在', !!d2);
  check('重启后仍不串库', !x2, 'E 库不该出现 D 库的 beta');

  /* 7) 宿主不给 workspaceId 时退化：沿用最近一次的库（上一步刚渲染过 E 库），不应崩 */
  const noWs = caps.deco.decorate({ kind: 'directory', path: 'projects/alpha', name: 'alpha' });
  check('无 workspaceId 时退化为当前库', !!noWs, '当前库是 E，alpha 应命中');

  /* 8) 数据页把识别结果说清楚 */
  ctx.views.open();
  const tabs = document.querySelectorAll('.fi-tab');
  if (tabs[2]) tabs[2].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(80);
  const txt = document.getElementById('workspace').textContent;
  check('数据页说明记忆范围', txt.indexOf('记忆范围') >= 0, txt.slice(0, 40));
  check('数据页列出按库分开', txt.indexOf('个库') >= 0);

  /* 9) 库内文件模式：文件里记的是别的库名，也要认它自己的键，不能落到空白的 default */
  store.storeMode = 'vault';
  vaultFS['.folder-icons.json'] = JSON.stringify({
    v: 3,
    byWs: { 'ws-v': { folders: { 'v/one': { icon: 'star' } }, rules: [] } },
    last: 'ws-v',
  });
  await plugin.activate(ctx);
  check('库内文件：认自己文件里的库名',
    !!(rowOf('ws-v', 'v/one') || {}).icon,
    'v/one 应命中 star');
  check('库内文件：不把本库配置写给别的库',
    !rowOf(ROOT_E, 'v/one'));

  let vf = null;
  try { vf = JSON.parse(vaultFS['.folder-icons.json']); } catch (e) { vf = null; }
  check('库内文件升级为 v4 并写稳定 uuid',
    !!vf && vf.v === 4 && typeof vf.vaultId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(vf.vaultId) &&
    !!vf.byVault && !!vf.byVault[vf.vaultId],
    JSON.stringify(vf && Object.keys(vf)));
  check('库内文件里旧库 key 降级为别名',
    !!vf && vf.byVault[vf.vaultId].aliases.indexOf('ws-v') >= 0,
    JSON.stringify(vf && vf.byVault[vf.vaultId].aliases));
  const vaultUuid = vf && vf.vaultId;

  /* 10) 库内模式下写盘只写当前库那一份，不把其它库的配置带进这个库 */
  let leftE = false;
  try { leftE = vaultFS['.folder-icons.json'].indexOf(ROOT_E) >= 0; } catch (e) { leftE = false; }
  check('库文件不含其它库的数据', !leftE, String(vaultFS['.folder-icons.json']).slice(0, 80));

  /* 10.1) 库目录改名：路径只作别名，稳定 uuid 不变，记录不丢 */
  wsItems = [{ id: 'ws-v', path: 'V:\\old', active: true }];
  await plugin.activate(ctx);
  check('库目录改名后按路径别名仍命中（旧路径）',
    !!(rowOf('V:\\old', 'v/one') || {}).icon, 'V:\\old 应命中 v/one');
  wsItems = [{ id: 'ws-v', path: 'V:\\new', active: true }];
  await plugin.activate(ctx);
  check('库目录改名后按活动工作区别名仍命中（新路径）',
    !!(rowOf('V:\\new', 'v/one') || {}).icon, 'V:\\new 应命中 v/one');
  let vf2 = null;
  try { vf2 = JSON.parse(vaultFS['.folder-icons.json']); } catch (e) { vf2 = null; }
  check('库目录改名后稳定 uuid 不变',
    !!vf2 && vf2.vaultId === vaultUuid && !!vf2.byVault[vaultUuid].folders['v/one'],
    JSON.stringify([vaultUuid, vf2 && vf2.vaultId]));

  /* 11) 插件存储的 v3 分库配置迁移到 v4：按列表路径挂稳定 id，未知库保留独立 uuid 别名 */
  store.storeMode = 'plugin';
  wsItems = [
    { id: ROOT_E, path: 'E:\\test' },
    { id: ROOT_D, path: 'D:\\test' },
  ];
  store.config = {
    v: 3,
    byWs: {
      'E:\\test': {
        folders: { 'p/one': { icon: 'star' } },
        rules: [{ id: 'r1', type: 'contains', p: 'x', icon: 'rocket' }],
      },
      'ws-unknown': { folders: { q: { icon: 'inbox' } }, rules: [] },
    },
    last: 'E:\\test',
    recent: ['calendar', 'rocket'],
  };
  await plugin.activate(ctx);
  const bv = (store.config && store.config.byVault) || {};
  check('v3 配置落盘为 v4',
    store.config.v === 4 && !store.config.byWs && Object.keys(bv).length === 2,
    JSON.stringify(Object.keys(bv)));
  check('v3 旧 key 路径经 workspace.list 归到稳定 id 并留作别名',
    !!bv[ROOT_E] && !!bv[ROOT_E].folders['p/one'] &&
    bv[ROOT_E].aliases.indexOf('E:\\test') >= 0,
    JSON.stringify(bv[ROOT_E] && bv[ROOT_E].aliases));
  const unkKey = Object.keys(bv).find((k) => k !== ROOT_E);
  check('v3 未知库保留独立 uuid 并记旧 key 别名',
    !!unkKey && unkKey !== 'default' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(unkKey) &&
    !!bv[unkKey].folders.q && bv[unkKey].aliases.indexOf('ws-unknown') >= 0,
    JSON.stringify(unkKey));
  check('v3 旧规则迁移默认 scope=folder',
    !!bv[ROOT_E] && bv[ROOT_E].rules.length === 1 && bv[ROOT_E].rules[0].scope === 'folder',
    JSON.stringify(bv[ROOT_E] && bv[ROOT_E].rules));
  check('顶层 recent 无损迁移',
    JSON.stringify(store.config.recent) === JSON.stringify(['calendar', 'rocket']),
    JSON.stringify(store.config.recent));
  check('迁移后 last 指向稳定 id 且旧路径 key 可命中',
    store.config.last === ROOT_E && !!(rowOf('E:\\test', 'p/one') || {}).icon,
    String(store.config.last));

  /* 12) 根目录变化生成的新 workspaceId：经 workspace.list 认回同一个稳定库并记成别名 */
  wsItems = [{ id: ROOT_E, path: 'E:\\moved' }, { id: ROOT_D, path: 'D:\\test' }];
  const movedHit = rowOf('E:\\moved', 'p/one');
  await wait(60);
  check('根目录变化后同一稳定库记录不丢', !!movedHit && movedHit.icon === (rowOf(ROOT_E, 'p/one') || {}).icon,
    JSON.stringify(!!movedHit));
  check('新路径已登记为别名',
    !!((store.config.byVault[ROOT_E] || {}).aliases || []).includes('E:\\moved'),
    JSON.stringify((store.config.byVault[ROOT_E] || {}).aliases));

  /* 13) 表情图标同样按库隔离，最近使用跨库共用 */
  menuOf('设置文件夹图标').run({ workspaceId: ROOT_D, path: 'emoji/d', name: 'd' });
  await wait(60);
  const epop = document.querySelector('.fi-pop');
  const ein = epop && epop.querySelector('.fi-search');
  if (ein) {
    ein.value = '😀';
    ein.dispatchEvent(new dom.window.Event('input'));
    await wait(40);
    const ecell = Array.from(epop.querySelectorAll('.fi-cell')).find((b) => b.dataset.name === 'emoji:😀');
    if (ecell) ecell.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await wait(120);
  }
  document.body.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
  await wait(60);
  check('D 库可用表情图标',
    ((store.config.byVault[ROOT_D] || {}).folders['emoji/d'] || {}).icon === 'emoji:😀' &&
    (rowOf(ROOT_D, 'emoji/d') || {}).icon.indexOf('😀') >= 0,
    JSON.stringify((store.config.byVault[ROOT_D] || {}).folders['emoji/d']));
  check('表情图标不串到另一个库', !rowOf(ROOT_E, 'emoji/d'));
  check('表情图标进入顶层最近使用',
    Array.isArray(store.config.recent) && store.config.recent[0] === 'emoji:😀',
    JSON.stringify(store.config.recent.slice(0, 3)));

  /* 输出 */
  console.log('');
  let fail = 0;
  for (const r of results) {
    if (r.ok) console.log('  PASS  ' + r.n + (r.e ? '   [' + r.e + ']' : ''));
    else { fail++; console.log('  FAIL  ' + r.n + '   [' + r.e + ']'); }
  }
  console.log('');
  console.log(fail ? fail + ' 项失败' : '全部 ' + results.length + ' 项通过');
  process.exit(fail ? 1 : 0);
})();
