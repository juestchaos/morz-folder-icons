/**
 * 浮层 / 视图 UI 测试（jsdom）
 * 用法： NODE_PATH=<jsdom 目录> node test-ui.js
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
/* 配置落盘是 v4 的分库结构（byVault），测试统一用当前库那一份 */
const curCfg = () => {
  const c = store.config;
  if (c && c.byVault) return c.byVault[c.last] || { folders: {}, rules: [] };
  return c || { folders: {}, rules: [] };
};
const vaultFS = {};
const caps = { deco: null, menus: [], views: null, status: [], commands: [], events: {} };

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
    command(s) { caps.commands.push(s); },
    statusBar(s) { caps.status.push(s); },
    notice(m) { ctx._last = m; console.log('  [notice] ' + m); },
  },
  views: {
    register(s) { caps.views = s; },
    open() {
      const host = document.getElementById('workspace');
      host.replaceChildren();
      caps.views.render(host, { close() {} });
    },
  },
  vault: {
    on(evt, cb) { caps.events[evt] = cb; },
    async list() { return []; },
    async exists(p) { return Object.prototype.hasOwnProperty.call(vaultFS, p); },
    async read(p) { return Object.prototype.hasOwnProperty.call(vaultFS, p) ? vaultFS[p] : ''; },
    async create(p, t) { vaultFS[p] = t; return true; },
    async write(p, t) { vaultFS[p] = t; return true; },
  },
  active: { path: () => 'notes/项目/a.md' },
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

(async () => {
  await plugin.activate(ctx);

  check('右键菜单注册了文件入口（when:file）',
    caps.menus.filter((m) => m.when === 'file').length === 2 &&
    !!menuOf('设置文件图标') && !!menuOf('清除文件图标'),
    caps.menus.map((m) => m.label + ':' + m.when).join(' / '));

  const ws = document.getElementById('workspace');
  const placeholderHTML = ws.innerHTML;

  /* 1) 记录光标位置后触发右键菜单项 */
  document.dispatchEvent(new dom.window.MouseEvent('contextmenu', {
    bubbles: true, clientX: 320, clientY: 240,
  }));
  menuOf('设置文件夹图标').run({ workspaceId: 'ws1', path: 'notes/项目', name: '项目' });
  await wait(30);

  const pop = document.querySelector('.fi-pop');
  check('弹出浮层', !!pop);
  check('浮层挂在 body，不占工作区', pop && pop.parentElement === document.body);
  check('工作区内容未被替换', ws.innerHTML === placeholderHTML);

  const left = parseInt(pop.style.left, 10);
  const top = parseInt(pop.style.top, 10);
  check('浮层定位到光标附近', left === 320 && top > 240 && top < 320, 'left=' + left + ' top=' + top);

  check('浮层有标题与关闭按钮',
    !!pop.querySelector('.fi-pop-head .nm') && !!pop.querySelector('.fi-pop-head .x'));
  check('浮层标题为文件夹名', pop.querySelector('.fi-pop-head .nm').textContent === '项目');
  check('浮层内无 Tab（规则不进浮层）', pop.querySelectorAll('.fi-tab').length === 0);
  check('显示图标来源（未设置）', pop.querySelector('.fi-src') && pop.querySelector('.fi-src').textContent.indexOf('未设置') >= 0, pop.querySelector('.fi-src') ? pop.querySelector('.fi-src').textContent : 'none');

  const cells = () => pop.querySelectorAll('.fi-cell');
  check('网格首批 120 个', cells().length === 120, '实际 ' + cells().length);
  check('每格有 SVG', pop.querySelectorAll('.fi-cell .fi-svg svg').length === cells().length);

  /* 1.5) 滚动加载：全屏视图里滚动条在外层容器上，所以监听必须挂 document 捕获阶段 */
  const beforeScroll = cells().length;
  document.dispatchEvent(new dom.window.Event('scroll'));
  await wait(90);
  check('document 上的 scroll 能触发续批', cells().length > beforeScroll,
    beforeScroll + ' → ' + cells().length);

  /* 2) 搜索 */
  let input = pop.querySelector('.fi-search');
  input.value = '会议';
  input.dispatchEvent(new dom.window.Event('input'));
  await wait(250);
  check('中文搜索命中较少结果', cells().length > 0 && cells().length < 20, String(cells().length));
  check('"会议"命中 calendar', Array.from(cells()).some((b) => b.dataset.name === 'calendar'),
    Array.from(cells()).slice(0, 5).map((b) => b.dataset.name).join(','));

  /* 3) 点选后保持打开 */
  const calCell = Array.from(cells()).find((b) => b.dataset.name === 'calendar');
  calCell.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(120);
  check('点选后浮层仍打开', !!document.querySelector('.fi-pop'));
  check('配置已写入', (curCfg().folders['notes/项目'] || {}).icon === 'calendar',
    JSON.stringify(curCfg().folders));
  check('手动选择写入最近使用（置顶）',
    Array.isArray(store.config.recent) && store.config.recent[0] === 'calendar',
    JSON.stringify(store.config.recent));
  check('选中格有高亮', !!pop.querySelector('.fi-cell.on'));
  check('来源提示改为已单独设置', pop.querySelector('.fi-src') && pop.querySelector('.fi-src').textContent.indexOf('单独设置') >= 0, pop.querySelector('.fi-src') ? pop.querySelector('.fi-src').textContent : 'none');

  const d = caps.deco.decorate({ kind: 'directory', path: 'notes/项目', name: '项目' });
  check('文件树装饰已生效', !!d && d.icon.indexOf('<') === 0);

  /* 3.5) 颜色：只作用于当前文件夹，非法值不落盘 */
  const colIn = () => document.querySelectorAll('.fi-pop .fi-in')[0];
  check('有取色器', !!document.querySelector('.fi-pop .fi-sw'));
  check('颜色输入框提示跟随主题', colIn().placeholder.indexOf('跟随主题') >= 0, colIn().placeholder);

  colIn().value = '不是颜色';
  colIn().dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await wait(60);
  check('非法颜色不落盘',
    !(curCfg().folders['notes/项目'] || {}).color,
    JSON.stringify(curCfg().folders['notes/项目']));
  check('非法颜色标红', colIn().classList.contains('bad'));

  colIn().value = '#60a5fa';
  colIn().dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await wait(80);
  check('合法颜色落盘', (curCfg().folders['notes/项目'] || {}).color === '#60a5fa',
    JSON.stringify(curCfg().folders['notes/项目']));
  const dcol = caps.deco.decorate({ kind: 'directory', path: 'notes/项目', name: '项目' });
  check('装饰带 color', !!dcol && dcol.color === '#60a5fa', JSON.stringify(dcol && dcol.color));
  check('其它文件夹未被污染',
    !(curCfg().folders['Notes/Case'] || {}).color,
    JSON.stringify(curCfg().folders['Notes/Case']));

  colIn().value = '';
  colIn().dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await wait(80);
  const dno = caps.deco.decorate({ kind: 'directory', path: 'notes/项目', name: '项目' });
  check('清空颜色后回到跟随主题', !!dno && !('color' in dno), JSON.stringify(dno));

  /* 恢复成有颜色状态，供后续断言使用 */
  colIn().value = '#60a5fa';
  colIn().dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await wait(60);


  /* 4) 浮层内部点击不应关闭 */
  pop.querySelector('.fi-foot').dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
  await wait(20);
  check('浮层内 mousedown 不关闭', !!document.querySelector('.fi-pop'));

  /* 5) 点外部关闭 */
  document.body.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
  await wait(20);
  check('点外部关闭浮层', !document.querySelector('.fi-pop'));

  /* 6) 最近使用 + Esc 关闭 */
  menuOf('设置文件夹图标').run({ workspaceId: 'ws1', path: 'notes/项目', name: '项目' });
  await wait(30);
  check('可再次打开', !!document.querySelector('.fi-pop'));
  check('重开时回显已选图标',
    !!document.querySelector('.fi-cell.on') &&
    document.querySelector('.fi-cell.on').dataset.name === 'calendar');
  const recentRow = document.querySelector('.fi-pop .fi-recent');
  check('无搜索词时顶部显示最近使用',
    !!recentRow && recentRow.style.display !== 'none' &&
    !!recentRow.querySelector('.fi-rcell[data-name="calendar"]'),
    recentRow ? recentRow.textContent : 'none');
  check('最近使用行不计入网格分批',
    document.querySelectorAll('.fi-pop .fi-cell').length === 120 &&
    document.querySelectorAll('.fi-pop .fi-rcell').length === 1,
    document.querySelectorAll('.fi-pop .fi-cell').length + ' / ' + document.querySelectorAll('.fi-pop .fi-rcell').length);
  const rSearch = document.querySelector('.fi-pop .fi-search');
  rSearch.value = '会议';
  rSearch.dispatchEvent(new dom.window.Event('input'));
  await wait(250);
  check('有搜索词时隐藏最近使用',
    document.querySelector('.fi-pop .fi-recent').style.display === 'none' &&
    document.querySelectorAll('.fi-pop .fi-rcell').length === 0);
  rSearch.value = '';
  rSearch.dispatchEvent(new dom.window.Event('input'));
  await wait(250);
  check('清空搜索词后最近使用恢复',
    document.querySelector('.fi-pop .fi-recent').style.display !== 'none' &&
    !!document.querySelector('.fi-pop .fi-rcell[data-name="calendar"]'));
  check('恢复搜索词后网格仍回到首批 120',
    document.querySelectorAll('.fi-pop .fi-cell').length === 120,
    String(document.querySelectorAll('.fi-pop .fi-cell').length));
  document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await wait(20);
  check('Esc 关闭浮层', !document.querySelector('.fi-pop'));

  /* 7) × 按钮关闭 */
  menuOf('设置文件夹图标').run({ workspaceId: 'ws1', path: 'notes/项目', name: '项目' });
  await wait(30);
  document.querySelector('.fi-pop-head .x').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(20);
  check('× 按钮关闭浮层', !document.querySelector('.fi-pop'));

  /* 8) 完整面板 → 转主区域视图 */
  menuOf('设置文件夹图标').run({ workspaceId: 'ws1', path: 'notes/项目', name: '项目' });
  await wait(30);
  const fullBtn = Array.from(document.querySelectorAll('.fi-pop .fi-btn')).find((b) => b.textContent === '完整面板');
  check('浮层内有「完整面板」', !!fullBtn);
  fullBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(60);
  check('完整面板关闭浮层', !document.querySelector('.fi-pop'));
  check('完整面板打开主区域视图', !!ws.querySelector('.fi-root'));
  check('视图有 3 个 Tab', ws.querySelectorAll('.fi-tab').length === 3, Array.from(ws.querySelectorAll('.fi-tab')).map((b) => b.textContent).join('/'));
  check('视图显示目标路径', ws.querySelector('.fi-target code').textContent === 'notes/项目');

  /* 9) 规则页 */
  const rulesTab = Array.from(ws.querySelectorAll('.fi-tab')).find((b) => b.textContent === '名称规则');
  rulesTab.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(50);
  check('规则页可切换', !!ws.querySelector('.fi-lead'));
  const addBtn = Array.from(ws.querySelectorAll('.fi-btn')).find((b) => /新增规则/.test(b.textContent));
  addBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(80);
  check('新增规则写入配置', curCfg().rules.length === 1, JSON.stringify(curCfg().rules));
  check('新增规则默认作用域 folder',
    curCfg().rules[0].scope === 'folder', JSON.stringify(curCfg().rules[0]));

  /* 9.1) 规则行：图标要能点开挑选，而不是让人手填 lucide 名 */
  const ruleRow = () => ws.querySelector('.fi-row:not(.fi-row-head)');
  check('规则行有可点图标按钮', !!ruleRow().querySelector('.fi-iconbtn'));
  check('规则行有图标名按钮', !!ruleRow().querySelector('.fi-namebtn'));
  check('规则行只剩关键词一个输入框', ruleRow().querySelectorAll('input').length === 1,
    String(ruleRow().querySelectorAll('input').length));
  const scopeSel = ruleRow().querySelectorAll('select')[0];
  check('规则行有作用域选择列', !!scopeSel &&
    Array.from(scopeSel.options).map((o) => o.value).join('/') === 'folder/file/any' &&
    scopeSel.value === 'folder',
    scopeSel ? Array.from(scopeSel.options).map((o) => o.value).join('/') + '=' + scopeSel.value : 'none');
  check('作用域列有独立列头',
    ws.querySelector('.fi-row-head').children[1].textContent === '适用对象',
    ws.querySelector('.fi-row-head').textContent);
  check('规则行有列头', !!ws.querySelector('.fi-row-head'),
    ws.querySelector('.fi-row-head') ? ws.querySelector('.fi-row-head').textContent : 'none');
  check('列头与数据行格子数一致（否则列宽会错位）',
    ws.querySelector('.fi-row-head').children.length === ruleRow().children.length,
    ws.querySelector('.fi-row-head').children.length + ' vs ' + ruleRow().children.length);

  /* 宿主全局 CSS 不保证 border-box：插件必须自带兜底，否则 100% 宽的输入框会压到下一列 */
  const cssTxt = Array.from(document.querySelectorAll('style')).map((s) => s.textContent).join('\n');
  check('样式里锁了 border-box', cssTxt.indexOf('box-sizing:border-box') >= 0);
  check('规则行控件统一高度', cssTxt.indexOf('.fi-row select,.fi-row .fi-in,.fi-row .fi-btn,.fi-iconbtn,.fi-namebtn{height:28px') >= 0);

  ruleRow().querySelector('.fi-iconbtn').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(80);
  const pickPop = document.querySelector('.fi-pop-pick');
  check('点规则图标弹出挑选浮层', !!pickPop);
  check('挑选浮层挂在 body', pickPop && pickPop.parentElement === document.body);
  check('挑选浮层有搜索框与网格', !!pickPop && !!pickPop.querySelector('.fi-search') && pickPop.querySelectorAll('.fi-cell').length > 0);
  check('挑选浮层不显示文件夹来源行', !!pickPop && !pickPop.querySelector('.fi-src'));
  check('挑选浮层不复用文件夹标题', !!pickPop && !pickPop.querySelector('.fi-target'));

  const rsIn = pickPop.querySelector('.fi-search');
  rsIn.value = 'rocket';
  rsIn.dispatchEvent(new dom.window.Event('input'));
  await wait(260);
  const rocketCell = Array.from(pickPop.querySelectorAll('.fi-cell')).find((b) => b.dataset.name === 'rocket');
  check('搜索能命中 rocket', !!rocketCell);
  rocketCell.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(220);
  check('选中后挑选浮层关闭', !document.querySelector('.fi-pop-pick'));
  check('规则图标已更新', curCfg().rules[0].icon === 'rocket', JSON.stringify(curCfg().rules[0]));
  check('规则挑选图标也写入最近使用（置顶）',
    Array.isArray(store.config.recent) && store.config.recent[0] === 'rocket',
    JSON.stringify(store.config.recent));
  check('按钮回显新图标名',
    ruleRow().querySelector('.fi-namebtn').textContent.indexOf('rocket') >= 0,
    ruleRow().querySelector('.fi-namebtn').textContent);
  check('规则页重绘后仍停在规则页', !!ws.querySelector('.fi-lead') && !!ruleRow());

  /* 关键词才决定命中范围：只影响名字带它的文件夹 */
  const patIn = ruleRow().querySelector('input');
  patIn.value = '会议';
  patIn.dispatchEvent(new dom.window.Event('input'));
  await wait(140);
  const dHit = caps.deco.decorate({ kind: 'directory', path: 'notes/会议', name: '会议' });
  const dMiss = caps.deco.decorate({ kind: 'directory', path: 'notes/随便', name: '随便' });
  check('规则只套中关键词命中的文件夹',
    !!dHit && dHit.icon.indexOf('<') === 0 && (!dMiss || dHit.icon !== dMiss.icon),
    JSON.stringify([!!dHit, !!dMiss]));

  /* 作用域切换：folder → file 后只套文件（默认去扩展名）；再切回 folder */
  const liveScope = ruleRow().querySelectorAll('select')[0];
  liveScope.value = 'file';
  liveScope.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await wait(80);
  check('作用域切换落盘为 file', curCfg().rules[0].scope === 'file', JSON.stringify(curCfg().rules[0]));
  const dFileScope = caps.deco.decorate({ kind: 'file', path: 'notes/会议纪要.md', name: '会议纪要.md' });
  const dDirAfter = caps.deco.decorate({ kind: 'directory', path: 'notes/会议', name: '会议' });
  check('file 作用域规则命中文件 stem',
    !!dFileScope && dFileScope.icon.indexOf('<') === 0, JSON.stringify(!!dFileScope));
  check('file 作用域规则不命中文件夹', dDirAfter === null, JSON.stringify(dDirAfter));
  liveScope.value = 'folder';
  liveScope.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await wait(80);
  check('作用域可切回 folder',
    curCfg().rules[0].scope === 'folder' && !!caps.deco.decorate({ kind: 'directory', path: 'notes/会议', name: '会议' }));

  /* 取消按钮不该改配置 */
  ruleRow().querySelector('.fi-namebtn').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(80);
  const pickPop2 = document.querySelector('.fi-pop-pick');
  check('图标名按钮也能打开挑选浮层', !!pickPop2);
  const cancelBtn = Array.from(pickPop2.querySelectorAll('.fi-btn')).find((b) => b.textContent === '取消');
  check('挑选浮层有取消按钮', !!cancelBtn);
  cancelBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(60);
  check('取消后关闭且不改图标', !document.querySelector('.fi-pop-pick') && curCfg().rules[0].icon === 'rocket',
    JSON.stringify(curCfg().rules[0]));

  /* 10) 总览（无目标） */
  menuOf('文件夹图标总览').run({ workspaceId: 'ws1', path: 'notes/项目', name: '项目', kind: 'background' });
  await wait(50);
  check('总览列出已配置文件夹', ws.querySelectorAll('.fi-cell').length === 1);

  /* 10.1) 文件图标：右键入口、同一浮层、与文件夹共用路径表 */
  const clearFileMenu = menuOf('清除文件图标');
  check('未设文件图标时清除入口禁用',
    clearFileMenu.enabled({ workspaceId: 'ws1', path: 'notes/项目/a.md' }) === false);
  menuOf('设置文件图标').run({ workspaceId: 'ws1', path: 'notes/项目/a.md', name: 'a.md' });
  await wait(40);
  const fpop = document.querySelector('.fi-pop');
  check('文件右键打开选择浮层', !!fpop && !!fpop.querySelector('.fi-pop-head .nm') &&
    fpop.querySelector('.fi-pop-head .nm').textContent === 'a.md');
  check('文件浮层来源提示未设置',
    !!fpop && !!fpop.querySelector('.fi-src') && fpop.querySelector('.fi-src').textContent.indexOf('未设置') >= 0,
    fpop && fpop.querySelector('.fi-src') ? fpop.querySelector('.fi-src').textContent : 'none');
  const fSearch = fpop.querySelector('.fi-search');
  fSearch.value = 'star';
  fSearch.dispatchEvent(new dom.window.Event('input'));
  await wait(250);
  const starCell = Array.from(fpop.querySelectorAll('.fi-cell')).find((b) => b.dataset.name === 'star');
  check('文件选择面板搜索命中 star', !!starCell);
  if (starCell) starCell.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(150);
  check('文件图标写入同一张路径表',
    (curCfg().folders['notes/项目/a.md'] || {}).icon === 'star',
    JSON.stringify(curCfg().folders['notes/项目/a.md']));
  const dFileRow = caps.deco.decorate({ kind: 'file', path: 'notes/项目/a.md', name: 'a.md' });
  const dFolderRow = caps.deco.decorate({ kind: 'directory', path: 'notes/项目', name: '项目' });
  check('文件行装饰生效', !!dFileRow && dFileRow.icon.indexOf('<') === 0);
  /* 前置步骤给 notes/项目 设过 #60a5fa：文件行不得继承文件夹颜色，文件夹自己的颜色保留，别的项不被带色 */
  check('文件行不继承文件夹颜色且不串到别的项',
    !!dFileRow && !!dFolderRow &&
    !('color' in dFileRow) &&
    dFolderRow.color === '#60a5fa' &&
    (() => {
      const dOther = caps.deco.decorate({ kind: 'directory', path: 'notes/会议', name: '会议' });
      return !!dOther && !('color' in dOther);
    })(),
    JSON.stringify([dFileRow && dFileRow.color, dFolderRow && dFolderRow.color]));
  document.body.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
  await wait(30);
  check('清除文件入口在有记录时可用',
    clearFileMenu.enabled({ workspaceId: 'ws1', path: 'notes/项目/a.md' }) === true);
  await clearFileMenu.run({ workspaceId: 'ws1', path: 'notes/项目/a.md' });
  await wait(80);
  check('清除文件图标生效',
    !curCfg().folders['notes/项目/a.md'] &&
    caps.deco.decorate({ kind: 'file', path: 'notes/项目/a.md', name: 'a.md' }) === null);

  /* 10.2) 最近使用：去重置顶、限长 12、选择面板顶部一行 */
  menuOf('设置文件夹图标').run({ workspaceId: 'ws1', path: 'notes/recent', name: 'recent' });
  await wait(40);
  const rp = document.querySelector('.fi-pop');
  const rIn = rp.querySelector('.fi-search');
  /* 13 个都在 src/lucide-icons.json 里的图标：依次使用后最早的 house 应被挤出前 12 */
  const seq = ['house', 'heart', 'bell', 'book', 'audio-lines', 'camera', 'image', 'file',
    'inbox', 'star', 'rocket', 'calendar', 'folder'];
  for (let i = 0; i < seq.length; i++) {
    const nm = seq[i];
    rIn.value = nm;
    rIn.dispatchEvent(new dom.window.Event('input'));
    await wait(20);
    const cell = Array.from(rp.querySelectorAll('.fi-cell')).find((b) => b.dataset.name === nm);
    if (cell) cell.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    await wait(30);
  }
  const recNow = store.config.recent;
  check('最近使用去重置顶且最多 12 个',
    Array.isArray(recNow) && recNow.length === 12 && recNow[0] === 'folder' &&
    new Set(recNow).size === 12 && recNow.indexOf('house') === -1,
    JSON.stringify(recNow));
  rIn.value = '';
  rIn.dispatchEvent(new dom.window.Event('input'));
  await wait(20);
  const rcells = Array.from(rp.querySelectorAll('.fi-rcell'));
  check('最近使用顶栏展示 12 个且最新置顶',
    rcells.length === 12 && rcells[0].dataset.name === 'folder',
    rcells.slice(0, 3).map((b) => b.dataset.name).join(',') + ' / ' + rcells.length);
  document.body.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
  await wait(30);

  /* 11) 数据页：存储内容可见 */
  const dataTab = Array.from(ws.querySelectorAll('.fi-tab')).find((b) => b.textContent === '数据');
  dataTab.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(60);
  const code = ws.querySelector('.fi-code');
  check('数据页展示 JSON', !!code && code.textContent.indexOf('notes/项目') >= 0, code ? code.textContent.slice(0, 40) : 'none');
  check('数据页含版本号 v', !!code && code.textContent.indexOf('"v": 4') >= 0);
  const ta = ws.querySelector('.fi-code-input');
  ta.value = JSON.stringify({ folders: { 'a/b': { icon: 'star' }, 'bad': { icon: 'no-such-icon' } } });
  const impBtn = Array.from(ws.querySelectorAll('.fi-btn')).find((b) => b.textContent === '恢复');
  impBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(120);
  check('导入只接受有效条目', !!curCfg().folders['a/b'] && !curCfg().folders['bad'], JSON.stringify(Object.keys(curCfg().folders)));

  /* 12) 数据页文案：不能出现开发话术 */
  const pageText = ws.textContent;
  check('数据页没有 ctx.storage 之类的开发话术',
    pageText.indexOf('ctx.') < 0 && pageText.indexOf('宿主') < 0 && pageText.indexOf('main.js') < 0,
    ['ctx.', '宿主', 'main.js'].filter((k) => pageText.indexOf(k) >= 0).join(','));

  /* 13) 存储位置：默认插件私有，切到库内文件后真的落盘 */
  const segOn = () => (ws.querySelector('.fi-seg-b.on') || {}).textContent;
  check('默认存插件私有存储', segOn() === '插件私有存储', String(segOn()));
  check('未开启时库里没有文件', !Object.keys(vaultFS).length, JSON.stringify(Object.keys(vaultFS)));

  const toVault = Array.from(ws.querySelectorAll('.fi-seg-b')).find((b) => b.textContent === '库内文件');
  toVault.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(160);
  check('切到库内文件后写盘', !!vaultFS['.folder-icons.json'], JSON.stringify(Object.keys(vaultFS)));
  let fileData = null;
  try { fileData = JSON.parse(vaultFS['.folder-icons.json']); } catch (e) { fileData = null; }
  check('库文件是分库结构 v4 且带稳定 uuid',
    !!fileData && fileData.v === 4 && !!fileData.byVault &&
    typeof fileData.vaultId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(fileData.vaultId),
    JSON.stringify(fileData && Object.keys(fileData)));
  check('库文件只写当前库一份', !!fileData && Object.keys(fileData.byVault).length === 1 &&
    fileData.last === fileData.vaultId && !!fileData.byVault[fileData.vaultId],
    JSON.stringify(fileData && Object.keys(fileData.byVault || {})));
  check('库文件内容与当前设置一致', !!fileData && JSON.stringify(fileData.byVault).indexOf('a/b') >= 0, String(vaultFS['.folder-icons.json']).slice(0, 80));
  check('切换后选中态更新', segOn() === '库内文件', String(segOn()));

  /* 14) 库内模式下的后续改动要同步进文件 */
  const vaultId0 = fileData && fileData.vaultId;
  const beforeTxt = vaultFS['.folder-icons.json'];
  menuOf('设置文件夹图标').run({ workspaceId: 'ws1', path: 'x/y', name: 'y' });
  await wait(60);
  document.querySelector('.fi-pop .fi-cell').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(200);
  check('库内模式下改动同步到文件',
    vaultFS['.folder-icons.json'] !== beforeTxt && vaultFS['.folder-icons.json'].indexOf('x/y') >= 0,
    String(vaultFS['.folder-icons.json']).slice(0, 60));
  let fileData2 = null;
  try { fileData2 = JSON.parse(vaultFS['.folder-icons.json']); } catch (e) { fileData2 = null; }
  check('后续写盘沿用同一个稳定 uuid', !!fileData2 && fileData2.vaultId === vaultId0,
    JSON.stringify([vaultId0, fileData2 && fileData2.vaultId]));
  document.body.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
  await wait(40);

  /* 15) 外部改动库文件（其它设备同步 / 手改）→ 自动读回 */
  vaultFS['.folder-icons.json'] = JSON.stringify({ folders: { 'ext/only': { icon: 'rocket' } }, rules: [] });
  check('已注册库文件改动监听', typeof caps.events.modify === 'function', Object.keys(caps.events).join(','));
  if (caps.events.modify) caps.events.modify('.folder-icons.json');
  await wait(520);
  check('外部改动库文件后自动读回', !!curCfg().folders['ext/only'],
    JSON.stringify(Object.keys(curCfg().folders)));

  /* 16) 「读库根目录的文件」按钮 */
  vaultFS['.folder-icons.json'] = JSON.stringify({ folders: { 'btn/only': { icon: 'star' } }, rules: [] });
  const fromFileBtn = Array.from(ws.querySelectorAll('.fi-btn')).find((b) => b.textContent === '读库根目录的文件');
  check('数据页有「读库根目录的文件」', !!fromFileBtn);
  fromFileBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(150);
  check('从库文件恢复成功', !!curCfg().folders['btn/only'],
    JSON.stringify(Object.keys(curCfg().folders)));

  /* 17) 表情图标：搜索中文名 / 英文关键词 / 字符本身，选中写入 emoji: 名字 */
  menuOf('设置文件夹图标').run({ workspaceId: 'ws1', path: 'emoji/测试', name: '测试' });
  await wait(40);
  const epop = document.querySelector('.fi-pop');
  check('表情：浮层默认仍是图标网格（首批 120）',
    !!epop && epop.querySelectorAll('.fi-cell').length === 120,
    epop ? String(epop.querySelectorAll('.fi-cell').length) : 'none');
  const esearch = epop.querySelector('.fi-search');
  esearch.value = '火箭';
  esearch.dispatchEvent(new dom.window.Event('input'));
  await wait(250);
  check('表情：中文名「火箭」命中 🚀',
    Array.from(epop.querySelectorAll('.fi-cell')).some((b) => b.dataset.name === 'emoji:🚀'),
    Array.from(epop.querySelectorAll('.fi-cell')).slice(0, 4).map((b) => b.dataset.name).join(','));
  esearch.value = 'happy';
  esearch.dispatchEvent(new dom.window.Event('input'));
  await wait(250);
  check('表情：英文关键词 happy 命中 😀',
    Array.from(epop.querySelectorAll('.fi-cell')).some((b) => b.dataset.name === 'emoji:😀'),
    Array.from(epop.querySelectorAll('.fi-cell')).slice(0, 4).map((b) => b.dataset.name).join(','));
  esearch.value = '😀';
  esearch.dispatchEvent(new dom.window.Event('input'));
  await wait(250);
  const emojiCell = Array.from(epop.querySelectorAll('.fi-cell')).find((b) => b.dataset.name === 'emoji:😀');
  check('表情：搜索 emoji 字符本身命中 😀 且用真实字符渲染',
    !!emojiCell && !!emojiCell.querySelector('.fi-emoji') &&
    emojiCell.querySelector('.fi-emoji').textContent === '😀' && !emojiCell.querySelector('svg'),
    emojiCell ? emojiCell.textContent : 'none');
  if (emojiCell) emojiCell.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(150);
  check('选中表情写入 emoji: 名字',
    (curCfg().folders['emoji/测试'] || {}).icon === 'emoji:😀',
    JSON.stringify(curCfg().folders['emoji/测试']));
  check('选中表情进入最近使用并置顶',
    Array.isArray(store.config.recent) && store.config.recent[0] === 'emoji:😀',
    JSON.stringify(store.config.recent));
  check('来源提示显示表情真实字符',
    !!epop.querySelector('.fi-src .fi-emoji') &&
    epop.querySelector('.fi-src .fi-emoji').textContent === '😀');
  const dEmojiSvg = caps.deco.decorate({ kind: 'directory', path: 'emoji/测试', name: '测试' });
  check('装饰结果：默认 svg 档返回 <text> 表情片段',
    !!dEmojiSvg && dEmojiSvg.icon.indexOf('<text ') === 0 && dEmojiSvg.icon.indexOf('😀') >= 0,
    dEmojiSvg ? dEmojiSvg.icon : 'null');

  /* 最近使用一行同时容纳 Lucide 与 emoji（清空搜索词后显示） */
  esearch.value = '';
  esearch.dispatchEvent(new dom.window.Event('input'));
  await wait(250);
  const eRecentCell = epop.querySelector('.fi-recent .fi-rcell[data-name="emoji:😀"]');
  check('最近使用一行同时容纳 Lucide 与 emoji',
    !!eRecentCell && !!eRecentCell.querySelector('.fi-emoji') &&
    eRecentCell.querySelector('.fi-emoji').textContent === '😀' && !eRecentCell.querySelector('svg') &&
    epop.querySelectorAll('.fi-recent .fi-rcell svg').length >= 1,
    epop.querySelector('.fi-recent') ? epop.querySelector('.fi-recent').textContent : 'none');

  /* 18) 「表情」分区：无搜索词即可翻到，保持分批渲染与续批 */
  const emojiTabBtn = epop.querySelector('.fi-fbtn[data-mode="emoji"]');
  check('选择面板有「表情」分区按钮',
    !!emojiTabBtn && !!epop.querySelector('.fi-fbtn[data-mode="lucide"]'));
  if (emojiTabBtn) emojiTabBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(60);
  const eCells1 = epop.querySelectorAll('.fi-cell');
  check('无搜索词切到表情分区：首批 120 个且全是真实字符',
    eCells1.length === 120 &&
    Array.from(eCells1).every((b) => b.dataset.name.indexOf('emoji:') === 0) &&
    epop.querySelectorAll('.fi-cell .fi-emoji').length === eCells1.length &&
    epop.querySelectorAll('.fi-cell .fi-svg svg').length === 0,
    eCells1.length + ' / emoji=' + epop.querySelectorAll('.fi-cell .fi-emoji').length);
  const eMore = Array.from(epop.querySelectorAll('.fi-body .fi-empty'))
    .find((d) => d.textContent.indexOf('滚动加载更多') >= 0);
  if (eMore) eMore.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(40);
  check('表情分区可续批且全部仍是表情',
    epop.querySelectorAll('.fi-cell').length > 120 &&
    Array.from(epop.querySelectorAll('.fi-cell')).every((b) => b.dataset.name.indexOf('emoji:') === 0),
    String(epop.querySelectorAll('.fi-cell').length));
  document.body.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
  await wait(30);

  /* 19) 文件也能用表情；角标按字素簇安全截断；颜色语义不变 */
  menuOf('设置文件图标').run({ workspaceId: 'ws1', path: 'emoji/文件.md', name: '文件.md' });
  await wait(40);
  const fpop2 = document.querySelector('.fi-pop');
  const fSearch2 = fpop2.querySelector('.fi-search');
  fSearch2.value = 'emoji:😀';
  fSearch2.dispatchEvent(new dom.window.Event('input'));
  await wait(250);
  const fEmojiCell = Array.from(fpop2.querySelectorAll('.fi-cell')).find((b) => b.dataset.name === 'emoji:😀');
  if (fEmojiCell) fEmojiCell.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(150);
  check('文件行也能选表情',
    (curCfg().folders['emoji/文件.md'] || {}).icon === 'emoji:😀',
    JSON.stringify(curCfg().folders['emoji/文件.md']));
  const fDeco = caps.deco.decorate({ kind: 'file', path: 'emoji/文件.md', name: '文件.md' });
  check('文件行装饰为 <text> 表情片段',
    !!fDeco && fDeco.icon.indexOf('<text ') === 0 && fDeco.icon.indexOf('😀') >= 0,
    fDeco ? fDeco.icon : 'null');
  const fColorIn = fpop2.querySelectorAll('.fi-in')[0];
  const fBadgeIn = fpop2.querySelectorAll('.fi-in')[1];
  fColorIn.value = '#22c55e';
  fColorIn.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await wait(80);
  fBadgeIn.value = '😀😎🎉🚀';
  fBadgeIn.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await wait(80);
  check('角标按字素簇截断：4 个 emoji 只留 3 个完整字素',
    (curCfg().folders['emoji/文件.md'] || {}).badge === '😀😎🎉',
    JSON.stringify((curCfg().folders['emoji/文件.md'] || {}).badge));
  const family = '👨‍👩‍👧‍👦';
  fBadgeIn.value = family;
  fBadgeIn.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await wait(80);
  check('角标不拆开组合表情（ZWJ 家庭完整保留）',
    (curCfg().folders['emoji/文件.md'] || {}).badge === family,
    JSON.stringify((curCfg().folders['emoji/文件.md'] || {}).badge));
  const fDecoBadge = caps.deco.decorate({ kind: 'file', path: 'emoji/文件.md', name: '文件.md' });
  const dNoColor = caps.deco.decorate({ kind: 'directory', path: 'emoji/测试', name: '测试' });
  check('emoji 记录不改颜色语义（自己的颜色保留、别的项不继承）',
    !!fDecoBadge && fDecoBadge.color === '#22c55e' && fDecoBadge.badge === family &&
    !!dNoColor && !('color' in dNoColor),
    JSON.stringify({ color: fDecoBadge && fDecoBadge.color, other: dNoColor && dNoColor.color }));
  document.body.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }));
  await wait(30);

  /* 20) 表情名的配置清洗 / 导入导出 / 规则行显示 */
  const dataTab2 = Array.from(ws.querySelectorAll('.fi-tab')).find((b) => b.textContent === '数据');
  dataTab2.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(60);
  const ta2 = ws.querySelector('.fi-code-input');
  ta2.value = JSON.stringify({
    folders: {
      'imp/ok': { icon: 'emoji:😀', color: '#60a5fa', badge: '😀😎🎉🚀' },
      'imp/family': { icon: 'emoji:🚀', badge: family },
      'imp/lucide': { icon: 'star' },
      'imp/empty': { icon: 'emoji:' },
      'imp/text': { icon: 'emoji:abc' },
      'imp/mixed': { icon: 'emoji:😀<script>' },
      'imp/plain': { icon: '任意字符串' },
      'imp/noicon': { color: '#fff' },
    },
    rules: [
      { id: 'er1', type: 'contains', p: '表情', icon: 'emoji:🚀', scope: 'any' },
      { id: 'er2', type: 'contains', p: '坏', icon: 'emoji:bad', scope: 'folder' },
      { id: 'er3', type: 'contains', p: '坏2', icon: 'not-an-icon', scope: 'folder' },
      { id: 'er4', type: 'contains', p: '普通', icon: 'star', scope: 'folder' },
    ],
    recent: ['emoji:😀', 'star', 'emoji:bad', 'emoji:', 'emoji:😀', 'emoji:🚀', 'emoji:😀<x>'],
  });
  const impBtn2 = Array.from(ws.querySelectorAll('.fi-btn')).find((b) => b.textContent === '恢复');
  impBtn2.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(180);
  const fAfter = curCfg().folders;
  const rAfter = curCfg().rules;
  const recAfter = store.config.recent;
  check('导入清洗：合法 emoji 记录保留（文件夹 + 文件）',
    (fAfter['imp/ok'] || {}).icon === 'emoji:😀' && (fAfter['imp/family'] || {}).icon === 'emoji:🚀' &&
    (fAfter['imp/lucide'] || {}).icon === 'star' && !fAfter['imp/noicon'],
    JSON.stringify(Object.keys(fAfter)));
  check('导入清洗：非法/空 emoji 名与任意字符串被丢弃',
    !fAfter['imp/empty'] && !fAfter['imp/text'] && !fAfter['imp/mixed'] && !fAfter['imp/plain'],
    JSON.stringify(Object.keys(fAfter)));
  check('导入清洗：emoji 记录保留颜色与字素簇安全角标',
    (fAfter['imp/ok'] || {}).color === '#60a5fa' &&
    (fAfter['imp/ok'] || {}).badge === '😀😎🎉' &&
    (fAfter['imp/family'] || {}).badge === family,
    JSON.stringify([fAfter['imp/ok'], fAfter['imp/family']]));
  check('导入清洗：规则放行 emoji 并丢弃非法图标名',
    rAfter.length === 2 && rAfter.some((r) => r.icon === 'emoji:🚀' && r.scope === 'any') &&
    rAfter.some((r) => r.icon === 'star') &&
    !rAfter.some((r) => r.icon === 'emoji:bad' || r.icon === 'not-an-icon'),
    JSON.stringify(rAfter));
  check('最近使用过滤：保留合法 emoji 与 Lucide、丢弃非法并去重',
    Array.isArray(recAfter) && recAfter[0] === 'emoji:😀' && recAfter[1] === 'star' &&
    recAfter[2] === 'emoji:🚀' && recAfter.length === 3,
    JSON.stringify(recAfter));
  const codeAfter = ws.querySelector('.fi-code');
  const outTxt = codeAfter ? codeAfter.textContent : '';
  check('导出快照包含 emoji 图标名且不含被清洗的脏值',
    outTxt.indexOf('"emoji:😀"') >= 0 && outTxt.indexOf('"emoji:🚀"') >= 0 &&
    outTxt.indexOf('emoji:bad') < 0 && outTxt.indexOf('emoji:abc') < 0 && outTxt.indexOf('任意字符串') < 0,
    outTxt.slice(0, 80));

  /* 规则行显示 emoji；规则命中的文件夹与文件都得到表情装饰 */
  const rulesTab2 = Array.from(ws.querySelectorAll('.fi-tab')).find((b) => b.textContent === '名称规则');
  rulesTab2.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  await wait(60);
  const erow = Array.from(ws.querySelectorAll('.fi-row:not(.fi-row-head)')).find((r) => {
    const btn = r.querySelector('.fi-namebtn');
    return btn && btn.textContent.indexOf('🚀') >= 0;
  });
  check('名称规则行显示 emoji 字符与真实预览',
    !!erow && !!erow.querySelector('.fi-iconbtn .fi-emoji') &&
    erow.querySelector('.fi-iconbtn .fi-emoji').textContent === '🚀' &&
    !erow.querySelector('.fi-iconbtn svg'),
    erow ? erow.querySelector('.fi-namebtn').textContent : 'none');
  const dRuleFolder = caps.deco.decorate({ kind: 'directory', path: 'emoji/表情目录', name: '表情目录' });
  const dRuleFile = caps.deco.decorate({ kind: 'file', path: 'emoji/表情文件.md', name: '表情文件.md' });
  check('规则里的 emoji 同时作用于文件夹与文件',
    !!dRuleFolder && !!dRuleFile && dRuleFolder.icon === dRuleFile.icon &&
    dRuleFolder.icon.indexOf('<text ') === 0 && dRuleFolder.icon.indexOf('🚀') >= 0,
    JSON.stringify([!!dRuleFolder, !!dRuleFile]));

  /* 输出 */
  console.log('');
  let fail = 0;
  for (const r of results) {
    console.log((r.ok ? '  PASS  ' : '  FAIL  ') + r.n + (r.e ? '   [' + r.e + ']' : ''));
    if (!r.ok) fail++;
  }
  console.log('\n' + (fail ? fail + ' 项失败' : '全部 ' + results.length + ' 项通过'));
  process.exit(fail ? 1 : 0);
})();
