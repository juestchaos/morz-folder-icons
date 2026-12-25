/**
 * 本地 mock host 测试：不依赖 Morz 客户端，验证核心链路
 * 用法： NODE_PATH=<jsdom 目录> node test.js
 */
'use strict';

/* --- jsdom：动态追加记录改走真实菜单 / 浮层 / 规则页，需要完整 DOM --- */
const { JSDOM } = require('jsdom');
const dom = new JSDOM(
  '<!doctype html><html><head></head><body><div id="workspace"></div></body></html>',
  { pretendToBeVisual: true }
);
global.window = dom.window;
global.document = dom.window.document;
global.DocumentFragment = dom.window.DocumentFragment;
global.Event = dom.window.Event;

const path = require('path');
const store = {};
/* 配置落盘是 v4 的分库结构（byVault），测试统一用当前库那一份 */
const curCfg = () => {
  const c = store.config;
  if (c && c.byVault) return c.byVault[c.last] || { folders: {}, rules: [], aliases: [] };
  return c || { folders: {}, rules: [], aliases: [] };
};
const captured = { deco: [], menus: [], commands: [], views: [], schema: [], status: [] };
let renameHandler = null;
let refreshCount = 0;
/* 设置项可改：模拟用户在设置页切换「表情显示方式」后宿主触发 onChange */
let settingsVal = { defaultIcon: 'folder', enabled: true, color: '#ff0000' };
let settingsOnChange = null;

const ctx = {
  lifecycle: { onUnload() {} },
  storage: {
    async get(k) { return store[k]; },
    async set(k, v) { store[k] = JSON.parse(JSON.stringify(v)); },
  },
  settings: {
    /* 模拟旧版残留：全局 color 项已删除，历史配置里可能还留着，必须被忽略 */
    async get() { return settingsVal; },
    onChange(f) { settingsOnChange = f; },
    defineSchema(f) { captured.schema = f; },
  },
  ui: {
    decorateFileTree(spec) {
      captured.deco.push(spec);
      return { refresh() { refreshCount++; } };
    },
    fileTreeMenu(spec) { captured.menus.push(spec); },
    command(spec) { captured.commands.push(spec); },
    statusBar(spec) { captured.status.push(spec); },
    notice(m, o) { console.log('  [notice]', m, o ? JSON.stringify(o) : ''); },
  },
  views: {
    register(spec) { captured.views.push(spec); },
    open() {
      const host = document.getElementById('workspace');
      host.replaceChildren();
      captured.views[captured.views.length - 1].render(host, { close() {} });
    },
  },
  vault: {
    on(evt, cb) { if (evt === 'rename') renameHandler = cb; },
    async list() { return vaultFiles.map((p) => ({ path: p })); },
    async exists(p) { return true; },
  },
  active: { path: () => 'notes/项目/a.md' },
  timers: {
    throttle: (f) => f,
    debounce: (f) => f,
    setTimeout: (f, ms) => setTimeout(f, ms),
  },
};

let vaultFiles = ['notes/项目/a.md', 'notes/其他/b.md'];

/* 预置：一条正常配置 + 一条反斜杠+尾斜杠的脏 key + 一条大小写不一致的 key + 一条规则 */
store.config = {
  folders: {
    'notes/项目': { icon: 'rocket' },
    'notes\\周报\\': { icon: 'inbox' },
    'Notes/Case': { icon: 'star' },
  },
  rules: [
    /* 关键词还没填的规则排在最前：任何类型都不该命中，否则一把套住所有文件夹 */
    { id: 'r0', type: 'startsWith', p: '', icon: 'inbox' },
    { id: 'r1', type: 'contains', p: '会议', icon: 'calendar' },
  ],
};

const plugin = require(path.join(__dirname, 'main.js'));

const results = [];
const check = (name, cond, extra) => {
  results.push({ name, ok: !!cond, extra: extra || '' });
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const menuOf = (label) => captured.menus.find((m) => m.label.indexOf(label) === 0);
const press = (node, type) => node.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true }));

/**
 * 通过插件公开入口（右键菜单 → 浮层点选）给某个路径设图标 / 颜色。
 * 不直接改 curCfg()：那是插件存储的落盘副本（mock 写入时会深拷贝），
 * 改它不等于改插件内存里的当前库配置。
 */
async function setIcon(kind, p, icon, color) {
  const name = p.split('/').pop();
  menuOf(kind === 'file' ? '设置文件图标' : '设置文件夹图标').run({ path: p, name });
  await wait(30);
  const pop = document.querySelector('.fi-pop');
  const input = pop.querySelector('.fi-search');
  input.value = icon;
  input.dispatchEvent(new dom.window.Event('input'));
  await wait(60);
  const cell = Array.from(pop.querySelectorAll('.fi-cell')).find((b) => b.dataset.name === icon);
  press(cell, 'click');
  await wait(60);
  if (color) {
    const col = pop.querySelector('.fi-in');
    col.value = color;
    col.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await wait(60);
  }
  press(document.body, 'mousedown');
  await wait(20);
}

async function openRulesView() {
  menuOf('文件夹图标总览').run({ path: '', name: '' });
  await wait(40);
  const ws = document.getElementById('workspace');
  const tab = Array.from(ws.querySelectorAll('.fi-tab')).find((b) => b.textContent === '名称规则');
  press(tab, 'click');
  await wait(40);
}

/** 通过「名称规则」页新增一条规则：走真实输入 / 选择事件，不直接改配置数组 */
async function addRule(type, p, icon, scope) {
  const ws = document.getElementById('workspace');
  if (!ws.querySelector('.fi-lead')) await openRulesView();
  const addBtn = Array.from(ws.querySelectorAll('.fi-btn')).find((b) => b.textContent.indexOf('新增规则') >= 0);
  press(addBtn, 'click');
  await wait(50);
  let rows = ws.querySelectorAll('.fi-row:not(.fi-row-head)');
  let row = rows[rows.length - 1];
  const typeSel = row.querySelectorAll('select')[1];
  typeSel.value = type;
  typeSel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await wait(40);
  const pat = row.querySelector('input');
  pat.value = p;
  pat.dispatchEvent(new dom.window.Event('input'));
  await wait(40);
  press(row.querySelector('.fi-iconbtn'), 'click');
  await wait(40);
  const pickPop = document.querySelector('.fi-pop-pick');
  const ps = pickPop.querySelector('.fi-search');
  ps.value = icon;
  ps.dispatchEvent(new dom.window.Event('input'));
  await wait(60);
  const pcell = Array.from(pickPop.querySelectorAll('.fi-cell')).find((b) => b.dataset.name === icon);
  press(pcell, 'click');
  await wait(60);
  rows = ws.querySelectorAll('.fi-row:not(.fi-row-head)');
  row = rows[rows.length - 1];
  const scopeSel = row.querySelectorAll('select')[0];
  scopeSel.value = scope;
  scopeSel.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await wait(40);
}

(async () => {
  await plugin.activate(ctx);

  check('decorateFileTree 注册 1 次', captured.deco.length === 1);
  check('decorateFileTree 带 id', captured.deco[0].id === 'folder-icons');
  check('fileTreeMenu 注册 5 项', captured.menus.length === 5,
    captured.menus.map((m) => m.when).join('/'));
  check('右键 when 覆盖 folder/file/any',
    captured.menus.filter((m) => m.when === 'folder').length === 2 &&
    captured.menus.filter((m) => m.when === 'file').length === 2 &&
    captured.menus.some((m) => m.when === 'any'));
  check('注册了 3 个命令', captured.commands.length === 3);
  check('注册了视图', captured.views.length === 1 && captured.views[0].id === 'folder-icons:view');
  check('settings schema 6 项（新增表情显示方式）',
    captured.schema.length === 6 &&
    captured.schema.some((x) => x.key === 'emojiDisplay' && typeof x.label === 'string' && /[一-龥]/.test(x.label)),
    JSON.stringify(captured.schema.map((x) => x.key)));
  check('全局颜色项已移除（颜色按文件夹独立）', !captured.schema.some((x) => x.key === 'color'));
  /* 设置页文案用用户语言：表情显示方式标签不得出现开发者术语，且须说明三档中文写法与默认值 */
  const emojiSchemaItem = captured.schema.find((x) => x.key === 'emojiDisplay');
  const emojiLabel = (emojiSchemaItem && emojiSchemaItem.label) || '';
  check('表情显示方式标签无开发者术语（svg/badge/lucide/DOM/路径/JSON）',
    !!emojiSchemaItem && !/svg|badge|lucide|\bdom\b|路径|json/i.test(emojiLabel) &&
    !/ctx\.|宿主|main\.js/.test(emojiLabel), emojiLabel);
  check('表情显示方式标签写明三档中文写法与默认值',
    emojiLabel.indexOf('直接显示') >= 0 && emojiLabel.indexOf('显示为角标') >= 0 &&
    emojiLabel.indexOf('换成线条图标') >= 0 && /默认直接显示/.test(emojiLabel), emojiLabel);

  /* v2 扁平配置无损升级到 v4 分库结构 */
  check('落盘升级为 v4 分库结构',
    !!store.config && store.config.v === 4 && !!store.config.byVault && !store.config.byWs,
    JSON.stringify(Object.keys(store.config || {})));
  check('顶层带 recent 数组', Array.isArray(store.config.recent), JSON.stringify(store.config.recent));
  check('每个分区带 aliases 数组', Array.isArray(curCfg().aliases), JSON.stringify(curCfg().aliases));
  check('旧规则迁移补默认作用域 folder',
    curCfg().rules.length === 2 && curCfg().rules.every((r) => r.scope === 'folder'),
    JSON.stringify(curCfg().rules.map((r) => r.scope)));

  const deco = captured.deco[0].decorate;

  const d1 = deco({ kind: 'directory', path: 'notes/项目', name: '项目' });
  check('已配置文件夹 → rocket 图标', d1 && d1.icon && d1.icon.startsWith('<'),
    d1 ? d1.icon.slice(0, 60) + '…' : 'null');
  check('未配置文件夹 → 回退全局默认 folder', !!deco({ kind: 'directory', path: 'notes/其他', name: '其他' }));
  check('文件 → 不装饰', deco({ kind: 'file', path: 'notes/项目/a.md', name: 'a.md' }) === null);
  check('命中名称规则 会议 → calendar', !!deco({ kind: 'directory', path: 'notes/会议', name: '会议' }));
  /* 空关键词规则若被当成「匹配全部」，会议文件夹会先吃到 inbox，两者图标就会相同 */
  const dMeet = deco({ kind: 'directory', path: 'notes/会议', name: '会议' });
  const dNone = deco({ kind: 'directory', path: 'zzz/随便', name: '随便' });
  check('关键词为空的规则不套用任何文件夹',
    !!dMeet && !!dNone && dMeet.icon !== dNone.icon);
  check('装载时把反斜杠/尾斜杠的 key 归一',
    !!curCfg().folders['notes/周报'] && !curCfg().folders['notes\\周报\\'],
    JSON.stringify(Object.keys(curCfg().folders)));
  check('脏 key 归一后仍能命中', !!deco({ kind: 'directory', path: 'notes/周报/', name: '周报' }));
  check('大小写不一致仍能命中', !!deco({ kind: 'directory', path: 'notes/case', name: 'case' }));

  /* 没有 ctx.workspace.list() 时，认不出的 workspaceId 退回 default，不崩 */
  const dNoList = deco({ kind: 'directory', path: 'notes/项目', name: '项目', workspaceId: 'raw-unlisted' });
  check('无 workspace.list 时未知库退回 default（feature-detect）',
    !!dNoList && dNoList.icon === d1.icon, JSON.stringify(!!dNoList));

  /* 颜色按文件夹孤立：settings 里残留旧版全局 color 也不得外溢 */
  check('无 color 记录的文件夹不传 color 字段',
    d1 && !('color' in d1), JSON.stringify(d1));
  check('仅有全局默认图标的文件夹也不传 color 字段',
    (() => { const t = deco({ kind: 'directory', path: 'notes/其他', name: '其他' }); return t && !('color' in t); })(),
    JSON.stringify(deco({ kind: 'directory', path: 'notes/其他', name: '其他' })));

  /* 反向：文件夹自己带 color 时必须传下去（写入路径由 test-ui 走真实 UI 覆盖） */

  /* 文件图标：与文件夹共用一张表（经右键菜单与浮层写入） */
  await setIcon('file', 'notes/项目/doc.md', 'star', '#60a5fa');
  const fRec = deco({ kind: 'file', path: 'notes/项目/doc.md', name: 'doc.md' });
  check('文件行命中记录 → 带图标', !!fRec && fRec.icon && fRec.icon.startsWith('<') && fRec.icon !== d1.icon,
    JSON.stringify(fRec && fRec.tooltip));
  check('文件记录自己的 color 生效且不影响文件夹',
    !!fRec && fRec.color === '#60a5fa' && !('color' in d1),
    JSON.stringify([fRec && fRec.color, d1 && d1.color]));
  check('无记录的文件仍不吃文件夹默认图标（全局 badge 除外）',
    deco({ kind: 'file', path: 'notes/项目/未配置.txt', name: '未配置.txt' }) === null);

  /* 参考图标：借几条临时文件夹记录拿到对应 lucide 的渲染结果 */
  await setIcon('folder', 'ref/inbox', 'inbox');
  await setIcon('folder', 'ref/star', 'star');
  await setIcon('folder', 'ref/book', 'book');
  const markInbox = deco({ kind: 'directory', path: 'ref/inbox', name: 'inbox' }).icon;
  const markStar = deco({ kind: 'directory', path: 'ref/star', name: 'star' }).icon;
  const markBook = deco({ kind: 'directory', path: 'ref/book', name: 'book' }).icon;

  /* 名称规则作用域：file 只匹配文件，folder 只匹配文件夹，any 两边都命中（经规则页新增） */
  await addRule('startsWith', '周报', 'inbox', 'file');
  await addRule('contains', '.txt', 'star', 'file');
  await addRule('contains', '综述', 'book', 'any');
  const fStem = deco({ kind: 'file', path: 'notes/x/周报-第1周.md', name: '周报-第1周.md' });
  check('文件规则默认按 stem 匹配（去掉扩展名）',
    !!fStem && fStem.icon === markInbox, JSON.stringify(!!fStem));
  const fExt = deco({ kind: 'file', path: 'notes/x/data.txt', name: 'data.txt' });
  check('文件规则保留 basename 口径（可匹配扩展名）',
    !!fExt && fExt.icon === markStar, JSON.stringify(!!fExt));
  check('文件名不中的文件不被规则误伤',
    deco({ kind: 'file', path: 'notes/x/data.md', name: 'data.md' }) === null);
  check('folder 作用域规则不套到文件上',
    deco({ kind: 'file', path: 'notes/x/会议.md', name: '会议.md' }) === null);
  const fAny = deco({ kind: 'file', path: 'notes/x/综述.md', name: '综述.md' });
  const dAny = deco({ kind: 'directory', path: 'notes/综述', name: '综述' });
  check('any 作用域同时命中文件与文件夹',
    !!fAny && !!dAny && fAny.icon === markBook && dAny.icon === markBook,
    JSON.stringify([!!fAny, !!dAny]));

  /* 改名迁移：目录整体移动（旧目录已无文件） */
  const before = refreshCount;
  vaultFiles = ['archive/新项目/a.md', 'notes/其他/b.md'];
  renameHandler('notes/项目/a.md', 'archive/新项目/a.md');
  await new Promise((r) => setTimeout(r, 600));
  const d2 = deco({ kind: 'directory', path: 'archive/新项目', name: '新项目' });
  check('文件夹改名后图标跟随', d2 && d2.icon === d1.icon);
  check('改名后触发 refresh', refreshCount === before + 1);
  check('旧 key 已清理', !curCfg().folders['notes/项目'],
    JSON.stringify(Object.keys(curCfg().folders)));

  /* 文件记录跟着文件改名走；文件夹里的文件记录也随目录迁移 */
  await setIcon('file', 'archive/新项目/draft.md', 'star');
  vaultFiles = ['archive/新项目/a.md', 'archive/新项目/draft.md', 'archive/新项目/final.md', 'notes/其他/b.md'];
  renameHandler('archive/新项目/draft.md', 'archive/新项目/final.md');
  await new Promise((r) => setTimeout(r, 80));
  check('文件改名后记录跟随',
    !!curCfg().folders['archive/新项目/final.md'] && !curCfg().folders['archive/新项目/draft.md'],
    JSON.stringify(Object.keys(curCfg().folders)));
  const dFinal = deco({ kind: 'file', path: 'archive/新项目/final.md', name: 'final.md' });
  check('文件改名后装饰仍命中', !!dFinal && dFinal.icon === markStar, JSON.stringify(!!dFinal));

  /* 跨目录移动单个文件：记录跟着文件走，不碰目录配置 */
  await setIcon('file', 'move/note.md', 'book');
  vaultFiles = ['dest/note.md', 'archive/新项目/a.md', 'notes/其他/b.md'];
  renameHandler('move/note.md', 'dest/note.md');
  await new Promise((r) => setTimeout(r, 600));
  check('跨目录移动文件后记录跟随',
    !!curCfg().folders['dest/note.md'] && !curCfg().folders['move/note.md'],
    JSON.stringify(Object.keys(curCfg().folders)));

  /* 反例：只移动单个文件，不应改动文件夹图标 */
  await setIcon('folder', 'notes/其他', 'star');
  vaultFiles = ['notes/其他/b.md', 'inbox/c.md'];
  renameHandler('notes/其他/b.md', 'inbox/b.md');
  await new Promise((r) => setTimeout(r, 600));
  check('单文件移动不误改文件夹图标', !!curCfg().folders['notes/其他'],
    JSON.stringify(Object.keys(curCfg().folders)));

  /* ===== 表情图标（一等图标源） ===== */
  const setEmojiDisplay = async (mode) => {
    settingsVal = Object.assign({}, settingsVal, { emojiDisplay: mode });
    if (settingsOnChange) await settingsOnChange();
    await wait(40);
  };

  /* 参考图标：先拿 Lucide 的基准渲染片段 */
  await setEmojiDisplay('svg');
  await setIcon('folder', 'emoji/ref-folder', 'folder');
  await setIcon('file', 'emoji/ref-file', 'file');
  await setIcon('folder', 'emoji/ref-drama', 'drama');
  await setIcon('folder', 'emoji/ref-sparkles', 'sparkles');
  await setIcon('folder', 'emoji/ref-rocket', 'rocket');
  const markFolderRef = deco({ kind: 'directory', path: 'emoji/ref-folder', name: 'ref-folder' }).icon;
  const markFileRef = deco({ kind: 'file', path: 'emoji/ref-file', name: 'ref-file' }).icon;
  const markDramaRef = deco({ kind: 'directory', path: 'emoji/ref-drama', name: 'ref-drama' }).icon;
  const markSparklesRef = deco({ kind: 'directory', path: 'emoji/ref-sparkles', name: 'ref-sparkles' }).icon;
  const markRocketRef = deco({ kind: 'directory', path: 'emoji/ref-rocket', name: 'ref-rocket' }).icon;
  check('Lucide 参考图标可用（folder / file / drama / sparkles / rocket）',
    !!markFolderRef && !!markFileRef && !!markDramaRef && !!markSparklesRef && !!markRocketRef);

  /* 1) svg 档（默认）：<text> 片段，文件夹和文件都能用；颜色按项独立 */
  await setIcon('folder', 'emoji/svg', 'emoji:😀', '#60a5fa');
  await setIcon('file', 'emoji/svg/a.md', 'emoji:🚀');
  const dSvg = deco({ kind: 'directory', path: 'emoji/svg', name: 'svg' });
  const dSvgFile = deco({ kind: 'file', path: 'emoji/svg/a.md', name: 'a.md' });
  check('svg 档：文件夹 emoji 返回受控 <text> 片段',
    !!dSvg && dSvg.icon.indexOf('<text ') === 0 && dSvg.icon.indexOf('😀') >= 0 &&
    dSvg.icon.indexOf('text-anchor="middle"') >= 0 && !('badge' in dSvg),
    dSvg ? dSvg.icon : 'null');
  check('svg 档：文件也能用 emoji，且颜色互不串用',
    !!dSvgFile && dSvgFile.icon.indexOf('<text ') === 0 && dSvgFile.icon.indexOf('🚀') >= 0 &&
    !('color' in dSvgFile) && !!dSvg && dSvg.color === '#60a5fa',
    JSON.stringify([dSvgFile && dSvgFile.icon, dSvgFile && dSvgFile.color, dSvg && dSvg.color]));

  /* 2) badge 档：中性 Lucide 图标 + 角标放 emoji 字符 */
  await setEmojiDisplay('badge');
  const dBadgeFolder = deco({ kind: 'directory', path: 'emoji/svg', name: 'svg' });
  const dBadgeFile = deco({ kind: 'file', path: 'emoji/svg/a.md', name: 'a.md' });
  check('badge 档：文件夹用 folder 线条图标，角标放 emoji',
    !!dBadgeFolder && dBadgeFolder.icon === markFolderRef && dBadgeFolder.badge === '😀',
    dBadgeFolder ? JSON.stringify({ badge: dBadgeFolder.badge, color: dBadgeFolder.color }) : 'null');
  check('badge 档：文件用 file 线条图标，角标放 emoji',
    !!dBadgeFile && dBadgeFile.icon === markFileRef && dBadgeFile.badge === '🚀',
    dBadgeFile ? JSON.stringify({ badge: dBadgeFile.badge }) : 'null');
  check('badge 档：emoji 记录不改颜色语义',
    !!dBadgeFolder && dBadgeFolder.color === '#60a5fa' && !('color' in dBadgeFile),
    JSON.stringify([dBadgeFolder && dBadgeFolder.color, dBadgeFile && dBadgeFile.color]));

  /* 3) lucide 档：近义线条图标；表里没映射的回退通用图标 */
  await setEmojiDisplay('lucide');
  await setIcon('folder', 'emoji/melt', 'emoji:🫠');
  const dLucFolder = deco({ kind: 'directory', path: 'emoji/svg', name: 'svg' });
  const dLucFile = deco({ kind: 'file', path: 'emoji/svg/a.md', name: 'a.md' });
  const dLucMelt = deco({ kind: 'directory', path: 'emoji/melt', name: 'melt' });
  check('lucide 档：文件夹 emoji 换成近义线条图标且不占角标',
    !!dLucFolder && dLucFolder.icon === markDramaRef && !('badge' in dLucFolder) && dLucFolder.color === '#60a5fa',
    dLucFolder ? JSON.stringify({ badge: dLucFolder.badge, color: dLucFolder.color }) : 'null');
  check('lucide 档：文件 emoji 同样换成线条图标且不占角标',
    !!dLucFile && dLucFile.icon === markRocketRef && !('badge' in dLucFile) && !('color' in dLucFile),
    dLucFile ? JSON.stringify({ badge: dLucFile.badge }) : 'null');
  check('lucide 档：无映射表情回退到通用图标',
    !!dLucMelt && dLucMelt.icon === markSparklesRef && !('badge' in dLucMelt),
    dLucMelt ? dLucMelt.icon.slice(0, 40) : 'null');

  /* 3b) 设置页中文写法（与 schema 标签一致）：经 normEmojiDisplay 归一后装饰形态与对应档位一致 */
  await setEmojiDisplay('直接显示');
  const dZhSvgFolder = deco({ kind: 'directory', path: 'emoji/svg', name: 'svg' });
  const dZhSvgFile = deco({ kind: 'file', path: 'emoji/svg/a.md', name: 'a.md' });
  check('中文「直接显示」→ svg 档：<text> 表情片段且不占角标',
    !!dZhSvgFolder && dZhSvgFolder.icon.indexOf('<text ') === 0 && dZhSvgFolder.icon.indexOf('😀') >= 0 &&
    !('badge' in dZhSvgFolder) && dZhSvgFolder.color === '#60a5fa' &&
    !!dZhSvgFile && dZhSvgFile.icon.indexOf('<text ') === 0 && dZhSvgFile.icon.indexOf('🚀') >= 0 &&
    !('badge' in dZhSvgFile) && !('color' in dZhSvgFile),
    JSON.stringify([dZhSvgFolder && dZhSvgFolder.icon, dZhSvgFile && dZhSvgFile.icon]));

  await setEmojiDisplay('显示为角标');
  const dZhBadgeFolder = deco({ kind: 'directory', path: 'emoji/svg', name: 'svg' });
  const dZhBadgeFile = deco({ kind: 'file', path: 'emoji/svg/a.md', name: 'a.md' });
  check('中文「显示为角标」→ badge 档：folder/file 线条图标 + 角标放表情',
    !!dZhBadgeFolder && dZhBadgeFolder.icon === markFolderRef && dZhBadgeFolder.badge === '😀' &&
    dZhBadgeFolder.color === '#60a5fa' &&
    !!dZhBadgeFile && dZhBadgeFile.icon === markFileRef && dZhBadgeFile.badge === '🚀' &&
    !('color' in dZhBadgeFile),
    JSON.stringify([dZhBadgeFolder && dZhBadgeFolder.badge, dZhBadgeFile && dZhBadgeFile.badge]));

  await setEmojiDisplay('换成线条图标');
  const dZhLucFolder = deco({ kind: 'directory', path: 'emoji/svg', name: 'svg' });
  const dZhLucFile = deco({ kind: 'file', path: 'emoji/svg/a.md', name: 'a.md' });
  const dZhLucMelt = deco({ kind: 'directory', path: 'emoji/melt', name: 'melt' });
  check('中文「换成线条图标」→ lucide 档：近义线条图标、无映射回退通用、不占角标',
    !!dZhLucFolder && dZhLucFolder.icon === markDramaRef && !('badge' in dZhLucFolder) &&
    dZhLucFolder.color === '#60a5fa' &&
    !!dZhLucFile && dZhLucFile.icon === markRocketRef && !('badge' in dZhLucFile) &&
    !('color' in dZhLucFile) &&
    !!dZhLucMelt && dZhLucMelt.icon === markSparklesRef && !('badge' in dZhLucMelt),
    JSON.stringify([dZhLucFolder && dZhLucFolder.icon === markDramaRef,
      dZhLucFile && dZhLucFile.icon === markRocketRef,
      dZhLucMelt && dZhLucMelt.icon === markSparklesRef]));

  /* 其余常见中文别名：角标 / 徽标 → badge；线条图标 / 线条 / 图标 → lucide；未知值回退 svg */
  const zhAliasShapes = [];
  let zhAliasOk = true;
  for (const mode of ['角标', '徽标', '显示为徽标']) {
    await setEmojiDisplay(mode);
    const d = deco({ kind: 'directory', path: 'emoji/svg', name: 'svg' });
    const ok = !!d && d.icon === markFolderRef && d.badge === '😀' && d.color === '#60a5fa';
    if (!ok) zhAliasOk = false;
    zhAliasShapes.push(mode + ':' + ok);
  }
  check('中文别名「角标 / 徽标 / 显示为徽标」均归一到 badge 档', zhAliasOk, zhAliasShapes.join(' / '));

  const zhLucideShapes = [];
  let zhLucideOk = true;
  for (const mode of ['线条图标', '线条', '图标', '换为线条图标']) {
    await setEmojiDisplay(mode);
    const d = deco({ kind: 'directory', path: 'emoji/svg', name: 'svg' });
    const ok = !!d && d.icon === markDramaRef && !('badge' in d) && d.color === '#60a5fa';
    if (!ok) zhLucideOk = false;
    zhLucideShapes.push(mode + ':' + ok);
  }
  check('中文别名「线条图标 / 线条 / 图标 / 换为线条图标」均归一到 lucide 档', zhLucideOk, zhLucideShapes.join(' / '));

  await setEmojiDisplay('完全认不出的写法');
  const dUnknown = deco({ kind: 'directory', path: 'emoji/svg', name: 'svg' });
  check('未知表情显示方式安全回退 svg 档',
    !!dUnknown && dUnknown.icon.indexOf('<text ') === 0 && dUnknown.icon.indexOf('😀') >= 0 &&
    !('badge' in dUnknown) && dUnknown.color === '#60a5fa',
    dUnknown ? dUnknown.icon.slice(0, 40) : 'null');

  /* 4) 规则可用 emoji（文件夹与文件都命中）；最近使用去重置顶 */
  await setEmojiDisplay('svg');
  await addRule('contains', '表情', 'emoji:😀', 'any');
  const dRuleDir = deco({ kind: 'directory', path: 'emoji/规则表情', name: '规则表情' });
  const dRuleFile = deco({ kind: 'file', path: 'emoji/规则表情.md', name: '规则表情.md' });
  check('名称规则可用 emoji（文件夹与文件都命中）',
    !!dRuleDir && !!dRuleFile && dRuleDir.icon === dRuleFile.icon &&
    dRuleDir.icon.indexOf('<text ') === 0 && dRuleDir.icon.indexOf('😀') >= 0,
    JSON.stringify([!!dRuleDir, !!dRuleFile]));
  await setIcon('folder', 'emoji/r1', 'emoji:🚀');
  await setIcon('folder', 'emoji/r2', 'emoji:😀');
  const recNow = store.config.recent || [];
  check('emoji 进最近使用且去重置顶',
    recNow[0] === 'emoji:😀' && recNow.indexOf('emoji:🚀') >= 0 &&
    recNow.filter((x) => x === 'emoji:😀').length === 1 && recNow.length <= 12,
    JSON.stringify(recNow.slice(0, 5)));

  /* 输出 */
  console.log('');
  let fail = 0;
  for (const r of results) {
    console.log((r.ok ? '  PASS  ' : '  FAIL  ') + r.name + (r.extra ? '   [' + r.extra + ']' : ''));
    if (!r.ok) fail++;
  }
  console.log('\n' + (fail ? fail + ' 项失败' : '全部 ' + results.length + ' 项通过'));
  process.exit(fail ? 1 : 0);
})();
