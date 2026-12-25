'use strict';

/* ==========================================================
 * folder-icons — 为 Morz 文件树的文件夹设置 Lucide 图标
 * 依赖 build.js 注入的全局变量：LUCIDE / ZH_ALIAS
 *
 * 交互面：
 *   - 文件树右键 → 光标处浮层（主路径，不占工作区）
 *   - 主区域视图 → 总览 / 名称规则（低频、需要空间）
 * ========================================================== */

const STORE_KEY = 'config';
const MODE_KEY = 'storeMode';
const VIEW_ID = 'folder-icons:view';
/* 库内存储模式下的文件名，固定放在库根目录 */
const VAULT_FILE = '.folder-icons.json';

let C = null;                       // ctx
/* 'plugin' = 插件私有存储（本机默认）；'vault' = 库根目录下的 .folder-icons.json */
let storeMode = 'plugin';
let lastWritten = '';               // 本插件最近一次写进库文件的原文，用来识别「自己写的」事件

/* ---------------- 多库隔离 ----------------
 * 宿主的 ctx.storage 只按「插件 id」隔离，不区分笔记库。若 E:\test 和 D:\test 里都有
 * projects/ 这种同名目录，扁平存一份配置就会互相串用——在 A 库设的图标跑到 B 库去。
 * v4 起按「稳定库 id」分区：byVault[稳定 id] = { folders, rules, aliases }。
 * 库根目录会变、路径会改名，所以 workspaceId / 路径只进 aliases，不再当主键；
 * 识别不到时用 ctx.workspace.list() 的稳定 id 兜底，再退回 default。
 * cfg 始终指向「当前库」那一份；recent 放在顶层跨库共用。
 */
const CONFIG_V = 4;
const RECENT_MAX = 12;
let byVault = {};                   // { 稳定库id: { folders, rules, aliases } }
let currentWs = 'default';
let cfg = { folders: {}, rules: [], aliases: [] };   // 与 byVault[currentWs] 同一个对象
let legacyPending = false;          // 升级前的扁平配置，等认出真实库时整份搬过去
let wsList = [];                    // ctx.workspace.list() 缓存（decorate 必须同步）
let wsListBusy = false;             // workspace.list() 正在后台刷新
let wsListTryAt = 0;                // 上次因认不出库标识而触发刷新的时间（限流）
let recent = [];                    // 最近使用过的图标（跨库共用、去重置顶、最多 12 个）
let scopeMigrated = false;          // 迁移旧规则时是否补过 scope 默认值
let wsDiag = { entryWs: null };     // entry 是否带 workspaceId：null 未知 / true 有 / false 没有
let wsRepaint = false;              // 装饰过程中途切了库，需要补一次重绘
let ui = {
  enabled: true, defaultIcon: '', badge: '',
  showTooltip: true, rulesEnabled: true, emojiDisplay: 'svg',
};

let decoHandle = null;
let activeContainer = null;         // 主区域视图容器
let gridTeardown = null;            // 上一份图标网格的滚动监听清理函数
let gridOwner = null;               // 这套监听挂在哪块容器上，浮层关闭时据此回收
let viewTab = 'icons';
let target = { path: '', name: '', kind: '' };
let queryTxt = '';
let regexCache = new Map();
let idxLower = new Map();           // 小写路径 -> 真实 key，保证大小写兜底也是 O(1)

/* 浮层状态 */
let popEl = null;
let popCleanup = [];
let pointer = { x: 0, y: 0 };

/* ---------------- 图标渲染 ---------------- */

/* 内置表情表：一等图标源，不联网、不依赖外部数据。
 * 每条：[emoji 字符, 中文名, 英文关键词, 近义 Lucide 回退名(可缺省)]
 * 图标名统一存成 "emoji:<字符>"；装饰时只查一次对象，保持同步 O(1)。 */
const EMOJI_GROUPS = [
  ['表情', [
    ['😀', '咧嘴笑', 'grin happy smile face', 'drama'],
    ['😃', '开心笑', 'happy grin joy face', 'drama'],
    ['😄', '大笑', 'laugh joy happy face', 'drama'],
    ['😁', '露齿笑', 'grin teeth happy face', 'drama'],
    ['😂', '笑哭', 'tears joy laugh cry face', 'drama'],
    ['🤣', '笑翻', 'rofl rolling laugh face', 'drama'],
    ['😊', '微笑', 'smile blush happy face', 'heart'],
    ['😇', '天使', 'angel halo innocent face', 'sparkles'],
    ['🙂', '轻微微笑', 'slight smile face', 'sparkles'],
    ['😉', '眨眼', 'wink face', 'drama'],
    ['😍', '花痴', 'love heart eyes face', 'heart'],
    ['😘', '飞吻', 'kiss love face', 'heart'],
    ['😜', '吐舌眨眼', 'wink tongue playful face', 'drama'],
    ['🤔', '思考', 'think thinking face', 'brain'],
    ['🤨', '挑眉', 'raised eyebrow skeptical face', 'eye'],
    ['😐', '无表情', 'neutral meh face', 'eye'],
    ['😴', '困', 'sleep sleepy tired face', 'moon'],
    ['😎', '酷', 'cool sunglasses face', 'glasses'],
    ['🥳', '庆祝', 'party celebrate face', 'party-popper'],
    ['😭', '大哭', 'cry sad tears face', 'cloud-rain'],
    ['😡', '生气', 'angry mad rage face', 'flame'],
    ['😱', '惊恐', 'shock scream fear face', 'ghost'],
    ['🤯', '爆炸头', 'explode mind blown face', 'zap'],
    ['🥶', '冷', 'cold freezing face', 'snowflake'],
    ['🥵', '热', 'hot sweating face', 'flame'],
    ['🤒', '生病', 'sick ill fever face', 'thermometer'],
    ['🫠', '融化脸', 'melt melting face'],
    ['👻', '鬼', 'ghost boo face', 'ghost'],
    ['💀', '骷髅', 'skull dead face', 'skull'],
    ['🤖', '机器人', 'robot bot face', 'bot'],
  ]],
  ['手势与人物', [
    ['👍', '赞', 'thumb up thumbs-up like good', 'thumbs-up'],
    ['👎', '踩', 'thumb down thumbs-down dislike bad', 'thumbs-down'],
    ['👏', '鼓掌', 'clap applause hands', 'hand'],
    ['🙏', '拜托', 'pray thanks please hands', 'hand-heart'],
    ['👌', '好的', 'ok okay hand', 'circle-check'],
    ['✌️', '胜利', 'victory peace two fingers', 'hand'],
    ['👋', '挥手', 'wave hello bye hand', 'hand'],
    ['💪', '肌肉', 'muscle strong biceps', 'biceps-flexed'],
    ['🤝', '握手', 'handshake deal agree', 'handshake'],
    ['🙌', '举手庆祝', 'raise hands hooray', 'hand'],
    ['🤞', '交叉手指', 'fingers crossed luck', 'hand'],
    ['👊', '碰拳', 'fist bump punch', 'hand'],
    ['✋', '举手', 'hand stop highfive', 'hand'],
    ['👀', '眼睛', 'eyes look see watch', 'eye'],
    ['🧠', '大脑', 'brain think smart', 'brain'],
    ['👶', '宝宝', 'baby child kid', 'baby'],
    ['🧑', '人', 'person adult human', 'user'],
    ['👥', '人群', 'people users group team', 'users'],
    ['🧑‍💻', '程序员', 'developer programmer coder', 'terminal'],
    ['🧐', '单片眼镜', 'inspect thinking detective', 'search'],
  ]],
  ['动物与自然', [
    ['🐶', '小狗', 'dog puppy pet', 'dog'],
    ['🐱', '小猫', 'cat kitten pet', 'cat'],
    ['🐭', '老鼠', 'mouse rat', 'mouse'],
    ['🐹', '仓鼠', 'hamster pet', 'mouse'],
    ['🐰', '兔子', 'rabbit bunny', 'rabbit'],
    ['🦊', '狐狸', 'fox', 'paw-print'],
    ['🐻', '熊', 'bear', 'paw-print'],
    ['🐼', '熊猫', 'panda', 'panda'],
    ['🐯', '老虎', 'tiger', 'paw-print'],
    ['🦁', '狮子', 'lion', 'paw-print'],
    ['🐮', '奶牛', 'cow', 'paw-print'],
    ['🐷', '猪', 'pig', 'paw-print'],
    ['🐸', '青蛙', 'frog', 'paw-print'],
    ['🐵', '猴子', 'monkey', 'paw-print'],
    ['🐔', '鸡', 'chicken hen', 'bird'],
    ['🐧', '企鹅', 'penguin', 'bird'],
    ['🐦', '小鸟', 'bird', 'bird'],
    ['🦆', '鸭子', 'duck', 'bird'],
    ['🦉', '猫头鹰', 'owl', 'bird'],
    ['🐴', '马', 'horse', 'paw-print'],
    ['🦄', '独角兽', 'unicorn', 'sparkles'],
    ['🐝', '蜜蜂', 'bee honey', 'bug'],
    ['🐛', '虫子', 'bug caterpillar', 'bug'],
    ['🦋', '蝴蝶', 'butterfly', 'bug'],
    ['🐌', '蜗牛', 'snail', 'snail'],
    ['🐞', '瓢虫', 'ladybug', 'bug'],
    ['🐢', '乌龟', 'turtle tortoise', 'turtle'],
    ['🐟', '鱼', 'fish', 'fish'],
    ['🐬', '海豚', 'dolphin', 'fish'],
    ['🌸', '樱花', 'flower blossom cherry', 'flower'],
    ['🌹', '玫瑰', 'rose flower love', 'rose'],
    ['🌻', '向日葵', 'sunflower flower sun', 'flower-2'],
    ['🌱', '嫩芽', 'sprout seedling plant', 'sprout'],
    ['🌿', '香草', 'herb leaf plant', 'leaf'],
    ['🍀', '四叶草', 'clover luck', 'clover'],
    ['🌵', '仙人掌', 'cactus plant', 'shrub'],
    ['🌲', '松树', 'pine tree evergreen', 'tree-pine'],
    ['🌳', '大树', 'tree green', 'tree-deciduous'],
    ['🍁', '枫叶', 'maple leaf autumn', 'leaf'],
    ['🔥', '火', 'fire flame hot', 'flame'],
    ['🌙', '月亮', 'moon night', 'moon'],
    ['🌈', '彩虹', 'rainbow', 'rainbow'],
    ['⭐', '星星', 'star', 'star'],
    ['✨', '闪光', 'sparkles shine magic', 'sparkles'],
  ]],
  ['食物与饮品', [
    ['🍎', '苹果', 'apple fruit', 'apple'],
    ['🍌', '香蕉', 'banana fruit', 'banana'],
    ['🍇', '葡萄', 'grape fruit', 'grape'],
    ['🍉', '西瓜', 'watermelon fruit', 'citrus'],
    ['🍓', '草莓', 'strawberry fruit', 'citrus'],
    ['🍒', '樱桃', 'cherry fruit', 'cherry'],
    ['🍍', '菠萝', 'pineapple fruit', 'citrus'],
    ['🥑', '牛油果', 'avocado fruit', 'avocado'],
    ['🥕', '胡萝卜', 'carrot vegetable', 'carrot'],
    ['🌽', '玉米', 'corn vegetable', 'wheat'],
    ['🍞', '面包', 'bread toast', 'wheat'],
    ['🥐', '可颂', 'croissant bread', 'croissant'],
    ['🍔', '汉堡', 'hamburger burger', 'hamburger'],
    ['🍕', '披萨', 'pizza', 'pizza'],
    ['🍣', '寿司', 'sushi', 'fish'],
    ['🍜', '面条', 'noodles ramen soup', 'soup'],
    ['🥗', '沙拉', 'salad vegetable', 'salad'],
    ['🍰', '蛋糕', 'cake dessert', 'cake-slice'],
    ['🧁', '纸杯蛋糕', 'cupcake dessert', 'cupcake'],
    ['🍪', '饼干', 'cookie dessert', 'cookie'],
    ['🍿', '爆米花', 'popcorn movie', 'popcorn'],
    ['🍦', '冰淇淋', 'ice cream dessert', 'ice-cream-cone'],
    ['☕', '咖啡', 'coffee cafe drink', 'coffee'],
    ['🍺', '啤酒', 'beer drink bar', 'beer'],
    ['🍷', '红酒', 'wine drink', 'wine'],
  ]],
  ['活动与运动', [
    ['⚽', '足球', 'soccer football ball', 'goal'],
    ['🏀', '篮球', 'basketball ball', 'goal'],
    ['🎾', '网球', 'tennis ball', 'goal'],
    ['🏐', '排球', 'volleyball ball', 'goal'],
    ['🏓', '乒乓球', 'pingpong table tennis', 'goal'],
    ['🏸', '羽毛球', 'badminton', 'goal'],
    ['🏊', '游泳', 'swim swimming', 'activity'],
    ['🚴', '骑行', 'bike cycling', 'bike'],
    ['🏃', '跑步', 'run running jog', 'footprints'],
    ['🏆', '奖杯', 'trophy win champion', 'trophy'],
    ['🥇', '金牌', 'gold medal first', 'medal'],
    ['🎯', '靶心', 'target goal bullseye', 'target'],
    ['🎨', '调色板', 'palette art paint', 'palette'],
    ['🎵', '音乐', 'music note song', 'audio-lines'],
    ['🎤', '麦克风', 'mic microphone sing', 'mic'],
    ['🎉', '庆祝', 'party celebrate tada', 'party-popper'],
  ]],
  ['出行与地点', [
    ['✈️', '飞机', 'plane airplane flight travel', 'plane'],
    ['🚗', '汽车', 'car auto drive', 'car'],
    ['🚌', '公交车', 'bus', 'bus'],
    ['🚲', '自行车', 'bike bicycle', 'bike'],
    ['🚂', '火车', 'train steam locomotive', 'train-front'],
    ['🚇', '地铁', 'subway metro', 'train-front'],
    ['🚢', '轮船', 'ship boat', 'ship'],
    ['⛵', '帆船', 'sailboat boat', 'ship'],
    ['⚓', '锚', 'anchor port', 'anchor'],
    ['🚀', '火箭', 'rocket launch space', 'rocket'],
    ['📍', '定位', 'pin location place', 'map-pin'],
    ['🧭', '指南针', 'compass navigate', 'compass'],
    ['🧳', '行李箱', 'luggage suitcase travel', 'luggage'],
    ['⛺', '帐篷', 'tent camp outdoor', 'tent'],
    ['🏠', '家', 'home house', 'house'],
    ['🏢', '办公楼', 'office building company', 'building'],
    ['🏨', '酒店', 'hotel', 'hotel'],
    ['🏖️', '海滩', 'beach', 'umbrella'],
  ]],
  ['物品与工具', [
    ['💻', '笔记本电脑', 'laptop computer', 'laptop'],
    ['📱', '手机', 'phone smartphone mobile', 'smartphone'],
    ['📷', '相机', 'camera photo', 'camera'],
    ['📺', '电视', 'tv television', 'tv'],
    ['👓', '眼镜', 'glasses', 'glasses'],
    ['👕', '衬衫', 'shirt clothes', 'shirt'],
    ['🎒', '背包', 'backpack bag school', 'backpack'],
    ['💼', '公文包', 'briefcase work', 'briefcase'],
    ['☂️', '雨伞', 'umbrella rain', 'umbrella'],
    ['🔑', '钥匙', 'key lock', 'key'],
    ['🔒', '锁', 'lock secure', 'lock'],
    ['🔨', '锤子', 'hammer tool', 'hammer'],
    ['🔧', '扳手', 'wrench tool fix', 'wrench'],
    ['✂️', '剪刀', 'scissors cut', 'scissors'],
    ['✏️', '铅笔', 'pencil write edit', 'pencil'],
    ['📌', '图钉', 'pin pushpin', 'map-pin'],
    ['📎', '回形针', 'paperclip attach', 'paperclip'],
    ['📁', '文件夹', 'folder', 'folder'],
    ['🗂️', '分类夹', 'divider organizer', 'folder-open'],
    ['📄', '文档', 'document page file', 'file-text'],
    ['📝', '备忘', 'memo note write', 'notebook-pen'],
    ['📚', '书', 'book books read', 'book'],
    ['📓', '笔记本', 'notebook journal', 'notebook'],
    ['🔖', '书签', 'bookmark', 'bookmark'],
    ['🔗', '链接', 'link url', 'link'],
    ['📦', '包裹', 'package box parcel', 'package'],
    ['💡', '灯泡', 'lightbulb idea light', 'lightbulb'],
    ['💰', '钱袋', 'money bag coins', 'banknote'],
    ['🎁', '礼物', 'gift present', 'gift'],
  ]],
  ['符号与标记', [
    ['❤️', '红心', 'heart love red', 'heart'],
    ['💛', '黄心', 'heart yellow', 'heart'],
    ['💙', '蓝心', 'heart blue', 'heart'],
    ['💚', '绿心', 'heart green', 'heart'],
    ['✅', '完成', 'check done complete yes', 'circle-check'],
    ['❌', '错误', 'cross wrong no error', 'circle-x'],
    ['⚠️', '警告', 'warning caution alert', 'siren'],
    ['🚫', '禁止', 'ban forbidden no', 'ban'],
    ['🔔', '铃铛', 'bell notification', 'bell'],
    ['⏰', '闹钟', 'alarm clock time', 'alarm-clock'],
    ['⏳', '沙漏', 'hourglass time wait', 'hourglass'],
    ['📅', '日历', 'calendar date schedule', 'calendar'],
    ['📆', '日程表', 'calendar schedule date', 'calendar-days'],
    ['🔍', '放大镜', 'search magnify find', 'search'],
    ['⚙️', '齿轮', 'settings gear cog', 'settings'],
    ['🛡️', '盾牌', 'shield protect security', 'shield'],
    ['🏁', '终点旗', 'flag finish race', 'flag'],
    ['📢', '喇叭', 'megaphone announce', 'megaphone'],
  ]],
];

const EMOJI = Object.create(null);       // 字符 → { z, e, c, l }
const EMOJI_LIST = [];                   // { ch, name, z, e, c, l, hay }，按类别顺序
(function buildEmojiTable() {
  for (let g = 0; g < EMOJI_GROUPS.length; g++) {
    const cat = EMOJI_GROUPS[g][0];
    const rows = EMOJI_GROUPS[g][1];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const ch = row[0];
      if (!ch || EMOJI[ch]) continue;      // 同字符只收一次
      const z = row[1] || '';
      const e = row[2] || '';
      const l = row[3] && LUCIDE[row[3]] ? row[3] : '';   // 映射表只留真实存在的 Lucide 名
      const rec = { z, e, c: cat, l };
      EMOJI[ch] = rec;
      EMOJI_LIST.push({
        ch,
        name: 'emoji:' + ch,
        z, e, c: cat, l,
        hay: (ch + ' ' + z + ' ' + e + ' ' + cat + ' emoji:' + ch).toLowerCase(),
      });
    }
  }
})();

const EMOJI_PREFIX = 'emoji:';
/* lucide 档的通用回退图标（表里没有近义映射时用） */
const EMOJI_GENERIC_LUCIDE = 'sparkles';

/** 取 "emoji:<字符>" 里的字符；字符不在内置表里时返回空串（任意字符串都不算合法图标名） */
function emojiCharOf(name) {
  if (typeof name !== 'string' || name.slice(0, EMOJI_PREFIX.length) !== EMOJI_PREFIX) return '';
  const ch = name.slice(EMOJI_PREFIX.length);
  return EMOJI[ch] ? ch : '';
}

function isEmojiName(name) {
  return !!emojiCharOf(name);
}

function isIconName(name) {
  return typeof name === 'string' && (!!LUCIDE[name] || !!emojiCharOf(name));
}

/** 界面显示用：表情显示真实字符，Lucide 保持原名 */
function iconLabel(name) {
  return emojiCharOf(name) || name || '';
}

/** 搜索表情：按中文名 / 英文关键词 / 类别 / 字符本身 / emoji:名字 命中 */
function searchEmoji(q) {
  const t = String(q || '').trim().toLowerCase();
  if (!t) return EMOJI_LIST.map((x) => x.name);
  const exact = [];
  const sub = [];
  for (let i = 0; i < EMOJI_LIST.length; i++) {
    const x = EMOJI_LIST[i];
    if (x.hay.indexOf(t) === -1) continue;
    if (x.ch === t || x.z === t) exact.push(x.name);
    else sub.push(x.name);
  }
  return exact.concat(sub);
}

/* 按字素簇截断（角标最多 3 个字素），避免把 emoji 截成半个代理对或拆开组合序列 */
let graphemeSeg = null;
try {
  if (typeof Intl !== 'undefined' && Intl && typeof Intl.Segmenter === 'function') {
    graphemeSeg = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  }
} catch (e) { graphemeSeg = null; }

function truncGraphemes(v, n) {
  const s = String(v == null ? '' : v);
  if (!s || n <= 0) return '';
  if (graphemeSeg) {
    let out = '';
    let count = 0;
    for (const seg of graphemeSeg.segment(s)) {
      if (count >= n) break;
      out += seg.segment;
      count++;
    }
    return out;
  }
  return Array.from(s).slice(0, n).join('');   // 老环境回退：至少不拆代理对
}

const MARK = Object.create(null);

/* 受控 SVG 文本片段：字符只来自内置表情表，24 格内居中。
   fill/stroke 显式覆盖宿主 svg 上的 fill="none" 与描边，避免继承成空心不可见。 */
function emojiTextMark(ch) {
  return '<text x="12" y="17" text-anchor="middle" font-size="15" fill="currentColor" stroke="none">' +
    ch + '</text>';
}

function markOf(name) {
  if (!name) return null;
  let m = MARK[name];
  if (m !== undefined) return m || null;
  const ech = emojiCharOf(name);
  if (ech) {
    MARK[name] = emojiTextMark(ech);
    return MARK[name];
  }
  const nodes = LUCIDE[name];
  if (!nodes) { MARK[name] = ''; return null; }
  let s = '';
  for (let i = 0; i < nodes.length; i++) {
    const p = nodes[i];
    if (p.charCodeAt(0) === 64) {            // '@circle cx=10,cy=10,r=8'
      const sp = p.indexOf(' ');
      const tag = p.slice(1, sp);
      const attrs = p.slice(sp + 1).split(',');
      let a = '';
      for (let j = 0; j < attrs.length; j++) {
        const eq = attrs[j].indexOf('=');
        a += ' ' + attrs[j].slice(0, eq) + '="' + attrs[j].slice(eq + 1) + '"';
      }
      s += '<' + tag + a + '/>';
    } else {
      s += '<path d="' + p + '"/>';
    }
  }
  MARK[name] = s;
  return s;
}

function svgEl(name, size) {
  /* 表情在面板/按钮里用真实字符渲染，不走 SVG path */
  const ech = emojiCharOf(name);
  if (ech) {
    const span = document.createElement('span');
    span.className = 'fi-svg fi-emoji';
    span.textContent = ech;
    span.style.fontSize = size + 'px';
    span.style.lineHeight = '1';
    return span;
  }
  const mark = markOf(name) || markOf('folder') || '';
  const span = document.createElement('span');
  span.className = 'fi-svg';
  span.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"' +
    ' stroke-linecap="round" stroke-linejoin="round" width="' + size + '" height="' + size + '">' +
    mark + '</svg>';
  return span;
}

/* ---------------- 检索 ---------------- */

const NAMES = Object.keys(LUCIDE).sort();
const ALIAS = Object.create(null);

function buildAliasIndex() {
  for (const kw in ZH_ALIAS) {
    const list = ZH_ALIAS[kw];
    for (let i = 0; i < list.length; i++) {
      const n = list[i];
      if (!LUCIDE[n]) continue;
      ALIAS[n] = ALIAS[n] ? ALIAS[n] + ' ' + kw : kw;
    }
  }
}

function searchIcons(q) {
  const t = String(q || '').trim().toLowerCase();
  if (!t) return NAMES;
  const pref = [], sub = [];
  for (let i = 0; i < NAMES.length; i++) {
    const n = NAMES[i];
    const hay = ALIAS[n] ? n + ' ' + ALIAS[n] : n;
    if (hay.indexOf(t) === -1) continue;
    if (n.indexOf(t) === 0) pref.push(n); else sub.push(n);
  }
  /* 前缀命中里短名优先：搜 cal 时 calendar 排在 calculator 前 */
  pref.sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
  return pref.concat(sub);
}

/* ---------------- 配置读写 ---------------- */

function wsKeyOf(v) {
  if (typeof v !== 'string') return 'default';
  const s = v.trim();
  return s || 'default';
}

function isObj(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function newPart() {
  return { folders: {}, rules: [], aliases: [] };
}

/** 生成稳定库 id（库内文件模式下直接写进 .folder-icons.json，跟着库走） */
function newVaultId() {
  try {
    if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch (e) { /* 落到下面的兜底 */ }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : ((r & 0x3) | 0x8);
    return v.toString(16);
  });
}

function isUuid(v) {
  return typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
}

/** 别名比较口径：路径分隔符/首尾斜杠归一，大小写不敏感 */
function foldAlias(v) {
  return normPath(String(v || '').trim()).toLowerCase();
}

function addAlias(part, raw) {
  if (!part || typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s || s === 'default') return false;
  if (!Array.isArray(part.aliases)) part.aliases = [];
  if (part.aliases.indexOf(s) !== -1) return false;
  part.aliases.push(s);
  return true;
}

function setAliases(part, list) {
  part.aliases = [];
  const arr = Array.isArray(list) ? list : [];
  for (let i = 0; i < arr.length; i++) {
    if (typeof arr[i] === 'string') addAlias(part, arr[i]);
  }
  return part.aliases;
}

/** workspaceId / 路径 → 已登记的稳定库 id；认不出返回空串 */
function findVaultKey(raw) {
  const s = wsKeyOf(raw);
  if (byVault[s]) return s;
  const keys = Object.keys(byVault);
  for (let i = 0; i < keys.length; i++) {
    const p = byVault[keys[i]];
    if (p && Array.isArray(p.aliases) && p.aliases.indexOf(s) !== -1) return keys[i];
  }
  const f = foldAlias(s);
  for (let i = 0; i < keys.length; i++) {
    if (foldAlias(keys[i]) === f) return keys[i];
  }
  for (let i = 0; i < keys.length; i++) {
    const p = byVault[keys[i]];
    if (!p || !Array.isArray(p.aliases)) continue;
    for (let j = 0; j < p.aliases.length; j++) {
      if (foldAlias(p.aliases[j]) === f) return keys[i];
    }
  }
  return '';
}

/* ---------------- 宿主工作区列表（可选 API，必须 feature-detect） ---------------- */

function pickField(obj, names) {
  for (let i = 0; i < names.length; i++) {
    const v = obj[names[i]];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

async function refreshWorkspaceList() {
  wsList = [];
  try {
    if (!C || !C.workspace || typeof C.workspace.list !== 'function') return;
    let l = C.workspace.list();
    if (l && typeof l.then === 'function') l = await l;
    let arr = l;
    if (!Array.isArray(arr)) {
      if (isObj(arr)) {
        const inner = arr.workspaces || arr.list || arr.items || arr.vaults;
        if (Array.isArray(inner)) arr = inner;
        else {
          const obj = arr;
          arr = Object.keys(obj).map((k) => {
            const v = obj[k];
            return isObj(v) ? Object.assign({ id: k }, v) : { id: k };
          });
        }
      } else arr = [];
    }
    const out = [];
    const pathFields = ['path', 'root', 'rootPath', 'dir', 'folder', 'fsPath', 'vaultPath'];
    for (let i = 0; i < arr.length; i++) {
      const it = arr[i];
      if (!isObj(it)) continue;
      const id = pickField(it, ['id', 'workspaceId', 'vaultId', 'stableId']);
      if (!id) continue;
      const aliases = [id];
      for (let j = 0; j < pathFields.length; j++) {
        const v = it[pathFields[j]];
        if (typeof v === 'string' && v.trim()) aliases.push(v.trim());
      }
      const active = !!(it.active || it.current || it.isActive || it.isCurrent);
      out.push({ id, aliases, active });
    }
    wsList = out;
  } catch (e) { wsList = []; }
}

/** 在缓存的列表里找 raw 对应的工作区；都不匹配时用活动/唯一工作区兜底 */
function workspaceItemFor(raw) {
  const s = wsKeyOf(raw);
  const f = foldAlias(s);
  for (let i = 0; i < wsList.length; i++) {
    const it = wsList[i];
    for (let j = 0; j < it.aliases.length; j++) {
      if (it.aliases[j] === s || foldAlias(it.aliases[j]) === f) return it;
    }
  }
  for (let i = 0; i < wsList.length; i++) if (wsList[i].active) return wsList[i];
  if (wsList.length === 1) return wsList[0];
  return null;
}

function stableIdFromList(raw) {
  const it = workspaceItemFor(raw);
  return it ? wsKeyOf(it.id) : '';
}

/**
 * 遇到列表里认不出的库标识时，在后台刷新一次 workspace.list()（feature-detect；
 * 不阻塞 decorate，保持装饰同步）。根目录改名后宿主可能换了工作区 id 或路径，
 * 列表跟上后再把新 id / 新路径登记成已有分区的别名并重绘一次。
 */
function refreshWorkspaceListSoon() {
  if (wsListBusy) return;
  if (!C || !C.workspace || typeof C.workspace.list !== 'function') return;
  const now = Date.now();
  if (now - wsListTryAt < 1000) return;      // 限流：避免认不出的每一行都触发请求
  wsListTryAt = now;
  wsListBusy = true;
  refreshWorkspaceList().then(() => {
    wsListBusy = false;
    if (bindWorkspaceAliases()) saveCfg().catch(() => {});
    scheduleWsRepaint();                     // 让按旧映射画过的行按新别名重画
  }).catch(() => { wsListBusy = false; });
}

/** 把列表里已知的稳定 id / 路径登记成已有分区的别名 */
function bindWorkspaceAliases() {
  let changed = false;
  if (!wsList.length) return false;
  for (let i = 0; i < wsList.length; i++) {
    const it = wsList[i];
    let targetKey = findVaultKey(it.id);
    if (!targetKey) {
      for (let j = 0; j < it.aliases.length && !targetKey; j++) targetKey = findVaultKey(it.aliases[j]);
    }
    if (!targetKey && storeMode === 'vault' && (it.active || wsList.length === 1)) targetKey = currentWs;
    if (!targetKey || !byVault[targetKey]) continue;
    for (let j = 0; j < it.aliases.length; j++) {
      if (addAlias(byVault[targetKey], it.aliases[j])) changed = true;
    }
  }
  return changed;
}

/**
 * workspaceId / 路径 → 稳定库 id。
 * 顺序：主键/别名命中 → ctx.workspace.list() 的稳定 id → default。
 * 库内文件模式只属于当前库：列表里属于别的库的 id 不直接切过去。
 */
function resolveVaultKey(raw) {
  const s = wsKeyOf(raw);
  const hit = findVaultKey(s);
  if (hit) return hit;
  const sid = stableIdFromList(s);
  if (sid) {
    const m = findVaultKey(sid);
    if (m) return m;
    if (storeMode !== 'vault') return sid;
  }
  const def = findVaultKey('default');
  if (def) return def;
  /* 列表还没跟上（例如库根目录刚改名、decorate 又必须同步）：插件模式先沿用当前库，
     随后由 refreshWorkspaceListSoon 按新列表归位；库内文件只属于当前库，仍退回 default 由调用方拦下 */
  if (storeMode !== 'vault' && byVault[currentWs]) return currentWs;
  return 'default';
}

/** 合并两个库分区：配置以 dst 为准，缺的补进来，别名并集 */
function mergeParts(dst, src) {
  if (!dst || !src) return;
  if (!Array.isArray(dst.aliases)) dst.aliases = [];
  const fk = Object.keys(src.folders || {});
  for (let i = 0; i < fk.length; i++) {
    if (!(fk[i] in dst.folders)) dst.folders[fk[i]] = src.folders[fk[i]];
  }
  const rules = Array.isArray(src.rules) ? src.rules : [];
  for (let i = 0; i < rules.length; i++) {
    if (dst.rules.indexOf(rules[i]) === -1) dst.rules.push(rules[i]);
  }
  const al = Array.isArray(src.aliases) ? src.aliases : [];
  for (let i = 0; i < al.length; i++) addAlias(dst, al[i]);
}

/** 让 cfg 指向某个库的分区；该库首次露面时才建表 */
function activateWs(key) {
  const k = wsKeyOf(key);
  if (!byVault[k]) byVault[k] = newPart();
  if (!Array.isArray(byVault[k].aliases)) byVault[k].aliases = [];
  currentWs = k;
  cfg = byVault[k];
  reindex();
  regexCache.clear();
}

/** 库内文件模式的稳定 uuid：第一次写盘时生成，之后一直沿用 */
function ensureVaultUuid() {
  if (isUuid(currentWs)) return currentWs;
  const id = newVaultId();
  const old = byVault[currentWs];
  if (old) {
    addAlias(old, currentWs);
    byVault[id] = old;
    delete byVault[currentWs];
  } else {
    byVault[id] = newPart();
  }
  currentWs = id;
  cfg = byVault[id];
  return id;
}

/**
 * 切到另一个库。返回是否真的切了。
 * key 可以是 workspaceId / 路径 / 稳定 id，先经别名归一。
 * 升级前的扁平配置属于「当时那个库」，第一次认出真实库标识时整份搬过去，避免升级后图标消失。
 */
function switchWs(key) {
  const k = resolveVaultKey(key);
  /* 库内文件只属于当前库：认不出的 id 不把当前库切走，避免把本库配置写到别处 */
  if (storeMode === 'vault' && k === 'default' && currentWs !== 'default') return false;
  if (k === currentWs) {
    const rawSame = typeof key === 'string' ? key.trim() : '';
    if (storeMode !== 'vault' && k !== 'default' && rawSame && rawSame !== k && byVault[k]) {
      if (addAlias(byVault[k], rawSame)) saveCfg().catch(() => {});
    }
    return false;
  }
  if (legacyPending && k !== 'default') {
    const old = byVault.default;
    const cur = byVault[k];
    const empty = !cur || (!Object.keys(cur.folders).length && !cur.rules.length);
    legacyPending = false;
    if (old) {
      if (empty) byVault[k] = old;
      else mergeParts(cur, old);
      delete byVault.default;
    }
  }
  activateWs(k);
  const raw = typeof key === 'string' ? key.trim() : '';
  if (storeMode !== 'vault' && k !== 'default' && raw && raw !== k) addAlias(cfg, raw);
  return true;
}

/* ---------------- 规则作用域 / 最近使用 ---------------- */

function normScope(v) {
  return v === 'file' || v === 'any' || v === 'folder' ? v : 'folder';
}

function normRule(r) {
  if (!isObj(r)) return null;
  if (typeof r.p !== 'string' || typeof r.icon !== 'string' || !isIconName(r.icon)) return null;
  const type = (r.type === 'startsWith' || r.type === 'regex' || r.type === 'contains') ? r.type : 'contains';
  return {
    id: (typeof r.id === 'string' && r.id) ? r.id : ('r' + Date.now()),
    type,
    p: r.p,
    icon: r.icon,
    scope: normScope(r.scope),
  };
}

function partOf(p) {
  const folders = (p && p.folders && typeof p.folders === 'object' && !Array.isArray(p.folders)) ? p.folders : {};
  const rawRules = (p && Array.isArray(p.rules)) ? p.rules : [];
  const rules = [];
  for (let i = 0; i < rawRules.length; i++) {
    const r = rawRules[i];
    if (!isObj(r)) { rules.push(r); continue; }
    const ok = r.scope === 'file' || r.scope === 'any' || r.scope === 'folder';
    if (!ok) scopeMigrated = true;
    rules.push(Object.assign({}, r, { scope: normScope(r.scope) }));
  }
  const out = { folders, rules, aliases: [] };
  setAliases(out, p && p.aliases);
  return out;
}

function parseRecent(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  for (let i = 0; i < list.length && out.length < RECENT_MAX; i++) {
    const n = list[i];
    if (typeof n !== 'string' || !isIconName(n) || out.indexOf(n) !== -1) continue;
    out.push(n);
  }
  return out;
}

function mergeRecent(a, b) {
  const out = [];
  const add = (list) => {
    if (!Array.isArray(list)) return;
    for (let i = 0; i < list.length && out.length < RECENT_MAX; i++) {
      const n = list[i];
      if (typeof n !== 'string' || !isIconName(n) || out.indexOf(n) !== -1) continue;
      out.push(n);
    }
  };
  add(a);
  add(b);
  return out;
}

function rememberRecent(name) {
  if (typeof name !== 'string' || !isIconName(name)) return;
  recent = [name].concat(recent.filter((x) => x !== name)).slice(0, RECENT_MAX);
}

/** 读库内文件的一份数据，整成「单个稳定 uuid 分区」 */
function loadVaultFile(data) {
  let vaultKey = (typeof data.vaultId === 'string' && data.vaultId.trim()) ? data.vaultId.trim() : '';
  const part = newPart();
  let dirty = data.v !== CONFIG_V;

  if (isObj(data.byVault)) {
    const ks = Object.keys(data.byVault);
    for (let i = 0; i < ks.length; i++) {
      if (!isObj(data.byVault[ks[i]])) continue;
      const p = partOf(data.byVault[ks[i]]);
      mergeParts(part, p);
      if (ks[i] !== vaultKey) addAlias(part, ks[i]);
    }
    if (!vaultKey || ks.length !== 1 || !data.byVault[vaultKey]) dirty = true;
  } else if (isObj(data.byWs)) {
    /* v3 库内文件：旧 key 全部降级成别名 */
    const ks = Object.keys(data.byWs);
    for (let i = 0; i < ks.length; i++) {
      if (!isObj(data.byWs[ks[i]])) continue;
      mergeParts(part, partOf(data.byWs[ks[i]]));
      addAlias(part, ks[i]);
    }
    dirty = true;
  } else if (isObj(data.folders)) {
    /* v2 扁平配置 */
    mergeParts(part, partOf(data));
    dirty = true;
  } else {
    dirty = true;
  }

  if (!vaultKey) { vaultKey = newVaultId(); dirty = true; }
  vaultKey = wsKeyOf(vaultKey);
  byVault = {};
  byVault[vaultKey] = part;
  return { key: vaultKey, dirty };
}

async function loadCfg() {
  await refreshWorkspaceList();
  try { storeMode = (await C.storage.get(MODE_KEY)) === 'vault' ? 'vault' : 'plugin'; }
  catch (e) { storeMode = 'plugin'; }

  let raw = null;
  try { raw = await C.storage.get(STORE_KEY); } catch (e) { raw = null; }
  const stored = raw;

  /* 库内模式：以库文件为准；文件不存在就用本机副本补写一份 */
  let seedVault = false;
  let fromFile = null;
  if (storeMode === 'vault') {
    fromFile = await readVaultCfg();
    if (fromFile) raw = fromFile;
    else if (raw) seedVault = true;
  }

  byVault = {};
  legacyPending = false;
  scopeMigrated = false;
  currentWs = 'default';
  cfg = newPart();
  let dirty = false;
  let startKey = 'default';

  if (storeMode === 'vault' && fromFile) {
    const r = loadVaultFile(fromFile);
    startKey = r.key;
    dirty = r.dirty;
  } else if (raw && isObj(raw.byVault)) {
    const ks = Object.keys(raw.byVault);
    for (let i = 0; i < ks.length; i++) {
      if (!isObj(raw.byVault[ks[i]])) continue;
      const k = wsKeyOf(ks[i]);
      const p = partOf(raw.byVault[ks[i]]);
      if (!byVault[k]) byVault[k] = p;
      else mergeParts(byVault[k], p);
    }
    if (Object.keys(byVault).length) {
      const oldLast = typeof raw.last === 'string' ? raw.last : '';
      startKey = (oldLast && findVaultKey(oldLast)) || Object.keys(byVault)[0];
    }
    if (raw.v !== CONFIG_V) dirty = true;
  } else if (raw && isObj(raw.byWs)) {
    /* v3 → v4：每个旧库分一个稳定 id，旧 key 留作路径别名 */
    const ks = Object.keys(raw.byWs);
    const keyMap = {};
    for (let i = 0; i < ks.length; i++) {
      const oldKey = ks[i];
      if (!isObj(raw.byWs[oldKey])) continue;
      const p = partOf(raw.byWs[oldKey]);
      let target = oldKey === 'default' ? 'default' : (stableIdFromList(oldKey) || newVaultId());
      target = wsKeyOf(target);
      keyMap[oldKey] = target;
      if (oldKey !== target) addAlias(p, oldKey);
      if (!byVault[target]) byVault[target] = p;
      else mergeParts(byVault[target], p);
    }
    if (Object.keys(byVault).length) {
      const oldLast = typeof raw.last === 'string' ? raw.last : '';
      startKey = (oldLast && (keyMap[oldLast] || findVaultKey(oldLast))) || Object.keys(byVault)[0];
    }
    dirty = true;
  } else if (raw && isObj(raw.folders)) {
    /* v2 扁平配置：插件模式下等认出真实库时整份搬过去；库内文件直接归本库 */
    const p = partOf(raw);
    if (storeMode === 'vault') {
      const id = newVaultId();
      byVault[id] = p;
      startKey = id;
      dirty = true;
    } else {
      byVault.default = p;
      legacyPending = true;
      startKey = 'default';
      dirty = true;
    }
  }

  /* recent 跨库共用：库内文件模式也保留本机那份 */
  recent = mergeRecent(raw && raw.recent, storeMode === 'vault' ? (stored && stored.recent) : null);

  if (scopeMigrated) dirty = true;
  activateWs(startKey);

  if (storeMode === 'vault') {
    if (!isUuid(currentWs)) { ensureVaultUuid(); dirty = true; }
  }
  if (bindWorkspaceAliases()) dirty = true;

  /* 路径口径统一：反斜杠 / 重复分隔符 / 首尾斜杠；跨库一起清。
     图标名同步清洗：只认 Lucide 或内置表里的 emoji:<字符>，脏数据不落盘 */
  const wkeys = Object.keys(byVault);
  for (let w = 0; w < wkeys.length; w++) {
    const box = byVault[wkeys[w]];
    const clean = {};
    const keys = Object.keys(box.folders || {});
    for (let i = 0; i < keys.length; i++) {
      const k = normPath(keys[i]);
      const r = box.folders[keys[i]];
      if (!k || clean[k]) { dirty = true; continue; }
      if (!isObj(r) || !isIconName(r.icon)) { dirty = true; continue; }
      if (k !== keys[i]) dirty = true;
      const rec = { icon: r.icon };
      if (typeof r.color === 'string' && r.color) rec.color = r.color;
      if (typeof r.badge === 'string' && r.badge) {
        const tb = truncGraphemes(r.badge, 3);
        if (tb !== r.badge || !tb) dirty = true;
        if (tb) rec.badge = tb;
      }
      clean[k] = rec;
    }
    box.folders = clean;

    const rawRules = Array.isArray(box.rules) ? box.rules : [];
    const rules = [];
    for (let i = 0; i < rawRules.length; i++) {
      const r = rawRules[i];
      /* icon 为空串是「还没挑图标」的占位规则，保留；其余必须是合法图标名 */
      if (!isObj(r) || (r.icon !== '' && !isIconName(r.icon))) { dirty = true; continue; }
      rules.push(r);
    }
    if (!Array.isArray(box.rules)) dirty = true;
    box.rules = rules;
  }
  reindex();
  regexCache.clear();

  if (seedVault) await writeVaultCfg(vaultSnapshot());
  if (dirty) await saveCfg();      // 归一 / 升级结果落盘，避免每次启动都重算
}

function snapshotOf() {
  return { v: CONFIG_V, byVault: byVault, last: currentWs, recent: recent.slice() };
}

/* 库内文件属于某个具体的库，只写这个库那一份，别把其它库的配置搬进来 */
function vaultSnapshot() {
  let key = currentWs;
  let temp = false;
  if (!isUuid(key)) { key = newVaultId(); temp = true; }
  const part = { folders: cfg.folders, rules: cfg.rules, aliases: (cfg.aliases || []).slice() };
  if (temp && currentWs !== 'default') addAlias(part, currentWs);
  const one = {};
  one[key] = part;
  return { v: CONFIG_V, vaultId: key, byVault: one, last: key, recent: recent.slice() };
}

async function saveCfg(opts) {
  try {
    await C.storage.set(STORE_KEY, snapshotOf());
  } catch (e) {
    C.ui.notice('保存失败：' + (e && e.message ? e.message : e), { kind: 'error' });
  }
  /* keepVaultFile：只更新本机副本，不回写库文件（外部改动读回时用，避免覆盖用户的排版） */
  if (storeMode === 'vault' && !(opts && opts.keepVaultFile)) await writeVaultCfg(vaultSnapshot());
}

/* ---------------- 库内文件存储 ---------------- */

async function readVaultCfg() {
  try {
    if (!(await C.vault.exists(VAULT_FILE))) return null;
    const txt = await C.vault.read(VAULT_FILE);
    if (!txt) return null;
    lastWritten = txt;
    const data = JSON.parse(txt);
    return (data && typeof data === 'object' && !Array.isArray(data)) ? data : null;
  } catch (e) {
    C.ui.notice('读取库内图标文件失败：' + (e && e.message ? e.message : e), { kind: 'error' });
    return null;
  }
}

async function writeVaultCfg(data) {
  const txt = JSON.stringify(data, null, 2) + '\n';
  try {
    if (await C.vault.exists(VAULT_FILE)) await C.vault.write(VAULT_FILE, txt);
    else await C.vault.create(VAULT_FILE, txt);
    lastWritten = txt;
    return true;
  } catch (e) {
    C.ui.notice('写入库内图标文件失败：' + (e && e.message ? e.message : e), { kind: 'error' });
    return false;
  }
}

/** 切换存储位置；切到库内时把当前数据立即写一份过去 */
async function setStoreMode(mode) {
  const next = mode === 'vault' ? 'vault' : 'plugin';
  if (next === storeMode) return true;
  if (next === 'vault') {
    ensureVaultUuid();                    // 库文件里写一次稳定 uuid，主键跟着换成它
    const ok = await writeVaultCfg(vaultSnapshot());
    if (!ok) return false;
  }
  storeMode = next;
  try { await C.storage.set(MODE_KEY, next); } catch (e) { /* noop */ }
  await saveCfg();
  return true;
}

/* 库文件被外部改动（其它设备同步、用户手改）时读回来 */
let vaultTouchTimer = null;
function onVaultFileTouched(p) {
  if (storeMode !== 'vault') return;
  if (typeof p !== 'string' || normPath(p) !== VAULT_FILE) return;
  if (vaultTouchTimer) { try { clearTimeout(vaultTouchTimer); } catch (e) { /* noop */ } }
  vaultTouchTimer = setTimeout(async () => {
    vaultTouchTimer = null;
    if (storeMode !== 'vault') return;
    let txt = '';
    try { txt = await C.vault.read(VAULT_FILE); } catch (e) { return; }
    if (!txt || txt === lastWritten) return;      // 自己刚写的那次，忽略
    const res = importCfg(txt, true);
    if (typeof res === 'string') {
      C.ui.notice('库内图标文件读不了：' + res, { kind: 'error' });
      return;
    }
    lastWritten = txt;
    await saveCfg({ keepVaultFile: true });   // 本机副本跟上，但不回写文件
    refreshTree();
    repaintView();
    C.ui.notice('已从库内文件读回 ' + res.n + ' 项');
  }, 400);
}


/** 表情图标的显示方式：svg（<text> 片段，默认）/ badge（中性图标 + 角标）/ lucide（近义线条图标） */
/* 设置页面向用户展示中文文案，这里同时接受中文写法；认不出的值一律安全回退 svg */
const EMOJI_DISPLAY_ALIASES = {
  svg: ['svg', '直接显示', '直接显示表情', '显示为表情', '显示表情', '原样显示'],
  badge: ['badge', '角标', '徽标', '显示为角标', '显示为徽标', '显示成角标', '显示角标', '角标显示', '徽标显示'],
  lucide: ['lucide', '线条', '图标', '线条图标', '换成线条图标', '换为线条图标', '线条图标显示', '线框图标'],
};
function normEmojiDisplay(v) {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  for (const mode of ['badge', 'lucide', 'svg']) {
    if (EMOJI_DISPLAY_ALIASES[mode].indexOf(s) >= 0) return mode;
  }
  return 'svg';
}

async function loadSettings() {
  let s = {};
  try { s = (await C.settings.get()) || {}; } catch (e) { s = {}; }
  ui = {
    enabled: s.enabled !== false,
    defaultIcon: typeof s.defaultIcon === 'string' ? s.defaultIcon.trim() : '',
    badge: typeof s.badge === 'string' ? truncGraphemes(s.badge.trim(), 3) : '',
    showTooltip: s.showTooltip !== false,
    rulesEnabled: s.rulesEnabled !== false,
    emojiDisplay: normEmojiDisplay(s.emojiDisplay),
  };
}

/* ---------------- 装饰 ---------------- */

function entryPath(e) {
  if (!e) return '';
  if (typeof e.path === 'string' && e.path) return e.path;
  if (e.file && typeof e.file.path === 'string') return e.file.path;
  if (typeof e.filePath === 'string') return e.filePath;
  if (typeof e.name === 'string' && e.name) return e.name;
  return '';
}

function isDir(e) {
  const k = e && e.kind;
  if (k) return k === 'directory' || k === 'folder' || k === 'dir';
  if (typeof e.isFolder === 'boolean') return e.isFolder;
  if (typeof e.isDirectory === 'boolean') return e.isDirectory;
  return Array.isArray(e.children);
}

function baseOf(p) {
  const i = p.lastIndexOf('/');
  return i === -1 ? p : p.slice(i + 1);
}

function dirOf(p) {
  const i = p.lastIndexOf('/');
  return i === -1 ? '' : p.slice(0, i);
}

/* 全库统一的路径口径：正斜杠、无重复分隔符、无首尾斜杠 */
function normPath(p) {
  if (typeof p !== 'string' || !p) return '';
  let s = p.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  while (s.charAt(0) === '/') s = s.slice(1);
  while (s.length > 1 && s.charAt(s.length - 1) === '/') s = s.slice(0, -1);
  return s;
}

function reindex() {
  idxLower.clear();
  const keys = Object.keys(cfg.folders);
  for (let i = 0; i < keys.length; i++) idxLower.set(keys[i].toLowerCase(), keys[i]);
}

/* ---------------- 颜色工具 ---------------- */

/** 能否折成 #rrggbb（给取色器用）；主题变量、颜色名都折不了 */
function hexOf(v) {
  const s = String(v || '').trim();
  let m = /^#([0-9a-f]{3})$/i.exec(s);
  if (m) return '#' + m[1][0] + m[1][0] + m[1][1] + m[1][1] + m[1][2] + m[1][2];
  m = /^#([0-9a-f]{6})$/i.exec(s);
  if (m) return '#' + m[1].toLowerCase();
  return '';
}

/** 空串合法（= 跟随主题）。其余必须是浏览器认得的 CSS 颜色或主题变量 */
function isCssColor(v) {
  const s = String(v || '').trim();
  if (!s) return true;
  if (/^var\(\s*--[-\w]+\s*(,[\s\S]*)?\)$/.test(s)) return true;
  try {
    if (typeof CSS !== 'undefined' && CSS && typeof CSS.supports === 'function') {
      return CSS.supports('color', s);
    }
  } catch (e) { /* 落到下面的正则兜底 */ }
  return /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(s)
    || /^(rgb|rgba|hsl|hsla|color)\(/i.test(s)
    || /^[a-z]{3,24}$/i.test(s);
}

/** 真实 key：精确命中优先，其次大小写不敏感（Windows 下只改大小写的改名） */
function keyOf(p) {
  const k = normPath(p);
  if (!k) return '';
  if (cfg.folders[k]) return k;
  return idxLower.get(k.toLowerCase()) || '';
}

function getRec(p) {
  const k = keyOf(p);
  return k ? cfg.folders[k] : null;
}

function setRec(p, rec) {
  const k = keyOf(p) || normPath(p);
  if (!k) return '';
  cfg.folders[k] = rec;
  idxLower.set(k.toLowerCase(), k);
  return k;
}

function delRec(p) {
  const k = keyOf(p);
  if (!k) return false;
  delete cfg.folders[k];
  idxLower.delete(k.toLowerCase());
  return true;
}

function stemOf(name) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

function ruleMatches(r, text) {
  const p = r.p || '';
  if (!p) return false;
  if (r.type === 'startsWith') return text.indexOf(p) === 0;
  if (r.type === 'regex') {
    let re = regexCache.get(p);
    if (re === undefined) {
      try { re = new RegExp(p); } catch (err) { re = null; }
      regexCache.set(p, re);
    }
    return !!(re && re.test(text));
  }
  return text.indexOf(p) !== -1;
}

/** kind: 'folder' | 'file'。文件默认按去掉扩展名的 stem 匹配，同时保留 basename 口径 */
function ruleIconOf(name, kind) {
  if (!ui.rulesEnabled) return '';
  const isFile = kind === 'file';
  const stem = isFile ? stemOf(name) : name;
  for (let i = 0; i < cfg.rules.length; i++) {
    const r = cfg.rules[i];
    if (!r || !r.icon) continue;
    /* 关键词为空 = 还没填完，任何类型都不命中，避免新加的规则一把套住所有文件 */
    if (!r.p) continue;
    const scope = normScope(r.scope);
    if (isFile) { if (scope === 'folder') continue; }
    else if (scope === 'file') continue;
    if (ruleMatches(r, stem)) return r.icon;
    if (isFile && stem !== name && ruleMatches(r, name)) return r.icon;
  }
  return '';
}

/** 装饰中途发现换了库：本批行已经按旧表画过，补一次重绘（限流，避免与宿主刷新互相触发） */
function scheduleWsRepaint() {
  if (wsRepaint) return;
  wsRepaint = true;
  setTimeout(() => {
    wsRepaint = false;
    saveCfg();                  // 把切库结果落盘，避免重启后又回到上一个库
    refreshTree();
    if (activeContainer && activeContainer.isConnected) repaintView();
  }, 40);
}

function decorateRow(entry) {
  if (!ui.enabled) return null;
  if (!entry) return null;
  const path = normPath(entryPath(entry));
  if (!path) return null;
  const dir = isDir(entry);

  /* 宿主若在文件树行上给出 workspaceId，先归一到稳定库 id；没给则沿用当前库 */
  const wsRaw = entry.workspaceId || entry.vaultId
    || (entry.workspace && entry.workspace.id) || (entry.vault && entry.vault.id) || '';
  if (wsRaw) {
    wsDiag.entryWs = true;
    const knownWs = !!findVaultKey(wsRaw);
    const rk = resolveVaultKey(wsRaw);
    /* 既不在分区/别名里，也不在缓存的 workspace.list() 里：后台刷新列表再归位 */
    if (!knownWs && !workspaceItemFor(wsRaw)) refreshWorkspaceListSoon();
    /* 库内文件只属于当前库：认不出的 id 多半是别的库的行，不切走、不误用本库图标 */
    if (storeMode === 'vault' && rk === 'default' && currentWs !== 'default') return null;
    if (storeMode !== 'vault' && rk !== 'default' && byVault[rk] && wsRaw !== rk) {
      if (addAlias(byVault[rk], wsRaw)) saveCfg().catch(() => {});   // 路径别名登记下来，下次根目录变了也认得
    }
    if (rk !== currentWs && switchWs(wsRaw)) scheduleWsRepaint();
  } else if (wsDiag.entryWs === null) {
    wsDiag.entryWs = false;
  }

  const name = baseOf(path);
  const rec = getRec(path);
  /* 文件夹与文件共用同一张表；文件行只命中记录或文件/通用规则，不吃「文件夹默认图标」 */
  const icon = (rec && rec.icon) || ruleIconOf(name, dir ? 'folder' : 'file') || (dir ? ui.defaultIcon : '');
  if (!icon) return null;

  const ech = emojiCharOf(icon);
  let ownBadge = '';
  let mark = '';
  if (ech) {
    if (ui.emojiDisplay === 'badge') {
      /* 中性线条图标 + 角标位放表情：宿主不认 <text> 也能显示 */
      mark = markOf(dir ? 'folder' : 'file') || '';
      ownBadge = ech;
    } else if (ui.emojiDisplay === 'lucide') {
      /* 换成近义线条图标；表里没有映射就用通用图标 */
      const em = EMOJI[ech];
      const alt = (em && em.l) || EMOJI_GENERIC_LUCIDE;
      mark = markOf(alt) || markOf(dir ? 'folder' : 'file') || '';
    } else {
      mark = markOf(icon) || '';
    }
  } else {
    mark = markOf(icon) || '';
  }
  if (!mark) return null;

  const out = { icon: mark };
  /* 颜色只认当前这一项自身的记录，不继承任何全局值：留空即跟随主题 */
  const color = rec && rec.color;
  const badge = ownBadge || (rec && rec.badge) || ui.badge;
  if (color) out.color = color;
  if (badge) out.badge = badge;
  if (ui.showTooltip) out.tooltip = entry.name || name;
  return out;
}

function refreshTree() {
  try { if (decoHandle && decoHandle.refresh) decoHandle.refresh(); } catch (e) { /* noop */ }
}

/** 这一项当前的图标从哪来：手动 / 名称规则 / 全局默认 / 无 */
function sourceOf(path, kind) {
  const isFile = kind === 'file';
  const rec = getRec(path);
  if (rec && rec.icon) return { kind: 'manual', icon: rec.icon, text: '已单独设置，点其它图标即可覆盖' };
  const r = ruleIconOf(baseOf(path), isFile ? 'file' : 'folder');
  if (r) return { kind: 'rule', icon: r, text: '来自名称规则，选图标后改为单独设置' };
  if (!isFile && ui.defaultIcon) return { kind: 'default', icon: ui.defaultIcon, text: '来自全局默认，选图标后改为单独设置' };
  return { kind: 'none', icon: '', text: '未设置图标' };
}

/** 右键菜单 enabled 用：不切库也要判断目标库那行有没有记录（先归一稳定 id） */
function vaultHasRec(wsRaw, path) {
  const p = normPath(path);
  if (!p) return false;
  if (!wsRaw) return !!getRec(p);
  const k = resolveVaultKey(wsRaw);
  const part = byVault[k];
  if (!part || !part.folders) return false;
  if (part.folders[p]) return true;
  const lower = p.toLowerCase();
  const keys = Object.keys(part.folders);
  for (let i = 0; i < keys.length; i++) if (keys[i].toLowerCase() === lower) return true;
  return false;
}

/* ---------------- 目录改名迁移 ---------------- */

/**
 * 把挂在 oldDir 及其子目录下的配置整体搬到 newDir（文件和文件夹记录共用一张表）。
 * 也用于单个文件改名的精确迁移；目录级批量迁移只在确认 oldDir 已不存在时由 flushMoves 调用。
 */
function migrateDir(oldDir, newDir) {
  oldDir = normPath(oldDir);
  newDir = normPath(newDir);
  if (!oldDir || !newDir || oldDir === newDir) return false;
  let hit = false;
  const keys = Object.keys(cfg.folders);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    let mapped = null;
    if (k === oldDir) mapped = newDir;
    else if (k.indexOf(oldDir + '/') === 0) mapped = newDir + k.slice(oldDir.length);
    if (!mapped || mapped === k) continue;
    if (!cfg.folders[mapped]) cfg.folders[mapped] = cfg.folders[k];
    delete cfg.folders[k];
    hit = true;
  }
  if (hit) reindex();
  return hit;
}

/* 改名事件是"每个受影响文件一条"，先缓存目录对，攒完再验一次剩量 */
const pendingMoves = new Map();
let flushTimer = null;

function queueMove(oldDir, newDir) {
  if (!oldDir || !newDir || oldDir === newDir) return;
  if (!pendingMoves.has(oldDir)) pendingMoves.set(oldDir, newDir);
}

function scheduleFlush() {
  if (flushTimer) return;
  const later = C.timers && C.timers.setTimeout ? C.timers.setTimeout : setTimeout;
  flushTimer = later(flushMoves, 450);
}

async function flushMoves() {
  flushTimer = null;
  const pairs = Array.from(pendingMoves.entries());
  pendingMoves.clear();
  if (!pairs.length) return;

  let files = null;
  try { files = await C.vault.list(); } catch (e) { files = null; }
  if (!files) return;

  let hit = false;
  for (let i = 0; i < pairs.length; i++) {
    const oldDir = pairs[i][0];
    const newDir = pairs[i][1];
    let left = false;
    for (let j = 0; j < files.length; j++) {
      const p = files[j] && files[j].path;
      if (typeof p === 'string' && normPath(p).indexOf(oldDir + '/') === 0) { left = true; break; }
    }
    if (left) continue;                       // 旧目录还有文件 → 只是移走文件
    if (migrateDir(oldDir, newDir)) hit = true;
  }

  if (hit) {
    await saveCfg();
    refreshTree();
    repaintView();
  }
}

function onRename(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return;
  const oa = normPath(a);
  const ob = normPath(b);
  if (!oa || !ob) return;

  let hit = false;
  if (migrateDir(oa, ob)) hit = true;
  else if (migrateDir(ob, oa)) hit = true;

  queueMove(dirOf(oa), dirOf(ob));
  queueMove(dirOf(ob), dirOf(oa));

  if (hit) {
    saveCfg();
    refreshTree();
    repaintView();
  }
  scheduleFlush();
}

/* ---------------- 样式 ---------------- */

function injectStyle() {
  const css = `
.fi-root{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--text-color,var(--text-normal,#ddd));font-size:13px}
.fi-top{display:flex;gap:8px;align-items:center;padding:10px 14px;border-bottom:1px solid var(--background-modifier-border,#333);flex-wrap:wrap}
.fi-tab{padding:4px 12px;border-radius:6px;cursor:pointer;border:1px solid transparent;background:none;color:inherit;font:inherit;opacity:.7}
.fi-tab.on{opacity:1;background:var(--ui-hover,rgba(128,128,128,.15));border-color:var(--background-modifier-border,#333)}
.fi-pane{display:flex;flex-direction:column;min-height:0;flex:1}
.fi-pane-top{display:flex;gap:8px;align-items:center;padding:9px 12px 6px}
.fi-search{flex:1;min-width:0;padding:6px 10px;border-radius:6px;border:1px solid var(--background-modifier-border,#333);background:var(--ui-bg,transparent);color:inherit;font:inherit;outline:none}
.fi-search:focus{border-color:var(--primary-color,#60a5fa)}
.fi-body{flex:1;min-height:0;overflow:auto;padding:6px 12px 12px}
/* 视图页：左右留白与顶部 Tab 栏对齐（12px vs 14px 会让说明文字看着偏左） */
.fi-page{padding:12px 14px 16px}
.fi-target{display:flex;gap:8px;align-items:center;padding:0 12px 6px;flex-wrap:wrap}
.fi-target b{font-weight:600}
.fi-target code{padding:2px 6px;border-radius:4px;background:var(--ui-hover,rgba(128,128,128,.15));font-size:12px}
.fi-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(62px,1fr));gap:6px}
.fi-cell{display:flex;align-items:center;justify-content:center;height:62px;border-radius:6px;border:1px solid transparent;background:none;color:inherit;cursor:pointer;position:relative;padding:0}
.fi-cell:hover{background:var(--ui-hover,rgba(128,128,128,.15))}
.fi-cell.on{border-color:var(--primary-color,#60a5fa);background:var(--ui-hover,rgba(128,128,128,.15))}
.fi-cell .fi-name{position:absolute;bottom:4px;left:2px;right:2px;text-align:center;font-size:11px;line-height:1.15;opacity:.7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fi-empty{padding:22px 10px;text-align:center;opacity:.6;font-size:12px}
/* 最近使用：选择面板顶部一行，横向排开，不参与网格分批计数 */
.fi-recent{display:flex;align-items:center;gap:4px;padding:4px 12px 6px;overflow-x:auto;white-space:nowrap}
.fi-recent .fi-label{flex:none;margin-right:4px}
/* 图标 / 表情分区切换 + 表情真实字符 */
.fi-filter{display:flex;align-items:center;gap:6px;padding:0 12px 6px;flex-wrap:wrap}
.fi-fbtn{padding:3px 10px;border-radius:6px;border:1px solid var(--background-modifier-border,#333);background:none;color:inherit;font:inherit;font-size:12px;cursor:pointer;opacity:.7}
.fi-fbtn:hover{opacity:1;background:var(--ui-hover,rgba(128,128,128,.15))}
.fi-fbtn.on{opacity:1;border-color:var(--primary-color,#60a5fa);background:var(--ui-hover,rgba(128,128,128,.15))}
.fi-emoji{display:inline-flex;align-items:center;justify-content:center;line-height:1;font-style:normal;font-family:"Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif}
.fi-rcell{flex:none;display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border-radius:6px;border:1px solid transparent;background:none;color:inherit;cursor:pointer}
.fi-rcell:hover{border-color:var(--background-modifier-border,#333);background:var(--ui-hover,rgba(128,128,128,.15))}
.fi-rcell.on{border-color:var(--primary-color,#60a5fa);background:var(--ui-hover,rgba(128,128,128,.15))}
.fi-wide .fi-grid{grid-template-columns:repeat(auto-fill,minmax(90px,1fr));gap:10px}
.fi-wide .fi-cell{height:94px;border-radius:9px}
.fi-wide .fi-cell .fi-name{font-size:12px;bottom:8px;opacity:.74}
.fi-foot{display:flex;gap:6px;align-items:center;padding:8px 12px;border-top:1px solid var(--background-modifier-border,#333);flex-wrap:wrap}
.fi-btn{padding:4px 10px;border-radius:6px;border:1px solid var(--background-modifier-border,#333);background:none;color:inherit;font:inherit;font-size:12px;cursor:pointer}
.fi-btn:hover{background:var(--ui-hover,rgba(128,128,128,.15))}
.fi-btn.warn{color:#f87171;border-color:#7f1d1d}
.fi-in{width:84px;padding:4px 8px;border-radius:6px;border:1px solid var(--background-modifier-border,#333);background:var(--ui-bg,transparent);color:inherit;font:inherit;font-size:12px}
.fi-in.bad{border-color:#f87171}
.fi-sw{width:26px;height:24px;padding:0;border:1px solid var(--background-modifier-border,#333);border-radius:6px;background:none;cursor:pointer;flex:none}
.fi-sw::-webkit-color-swatch-wrapper{padding:2px}
.fi-sw::-webkit-color-swatch{border:0;border-radius:4px}
.fi-label{opacity:.6;font-size:11px}
/* 宿主的全局 CSS 不保证 border-box；不锁住的话 100% 宽的输入框会溢出栅格、压到下一列上 */
.fi-root,.fi-root *,.fi-pop,.fi-pop *{box-sizing:border-box}
/* 末列给删除按钮固定 52px：列头那格是空的，用 auto 会塌成 0，导致列头与数据行错位 */
.fi-row{display:grid;grid-template-columns:30px 84px 76px minmax(120px,420px) minmax(96px,132px) 52px;
  justify-content:start;column-gap:12px;align-items:center;padding:9px 0;
  border-bottom:1px solid var(--background-modifier-border,#2a2a2a)}
.fi-row>*{min-width:0}
.fi-row-head{border-bottom:1px solid var(--background-modifier-border,#333);font-size:11px;
  letter-spacing:.02em;opacity:.5;padding:0 0 7px}
/* 一行里所有控件同高，不再出现下拉比输入框高半头 */
.fi-row select,.fi-row .fi-in,.fi-row .fi-btn,.fi-iconbtn,.fi-namebtn{height:28px;font-size:12px}
.fi-row .fi-btn{padding:0 12px}
.fi-iconbtn{display:flex;align-items:center;justify-content:center;width:30px;padding:0;border-radius:6px;
  border:1px solid var(--background-modifier-border,#333);background:none;color:inherit;cursor:pointer}
.fi-iconbtn:hover{border-color:var(--primary-color,#60a5fa);background:var(--ui-hover,rgba(128,128,128,.15))}
.fi-namebtn{display:flex;align-items:center;gap:4px;padding:0 8px;border-radius:6px;
  border:1px solid var(--background-modifier-border,#333);background:none;color:inherit;font:inherit;
  font-size:12px;cursor:pointer;text-align:left;overflow:hidden}
.fi-namebtn span:first-child{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fi-namebtn .cv{flex:none;opacity:.45;font-size:10px}
.fi-namebtn:hover{border-color:var(--primary-color,#60a5fa);background:var(--ui-hover,rgba(128,128,128,.15))}
.fi-namebtn.empty{opacity:.85;border-style:dashed;color:var(--primary-color,#60a5fa)}
.fi-row select{padding:0 6px;border-radius:6px;border:1px solid var(--background-modifier-border,#333);
  background:var(--ui-bg,transparent);color:inherit;font:inherit;font-size:12px;cursor:pointer}
.fi-row .fi-in{padding:0 8px}
/* 说明文案：一句讲用途，一句讲规则；和工具条之间留出呼吸 */
.fi-lead{margin:2px 0 5px;font-size:13px;line-height:1.6}
.fi-note{margin:0 0 16px;font-size:12px;line-height:1.6;opacity:.55}
.fi-toolbar{display:flex;align-items:center;gap:10px;margin-bottom:14px}
.fi-toolbar .fi-count{margin:0}
.fi-hint{opacity:.55;font-size:12px;line-height:1.7;margin:6px 0 10px}
.fi-sub{margin:16px 0 4px;font-size:12px;font-weight:600;opacity:.8;letter-spacing:.02em}
.fi-sum{display:flex;align-items:baseline;gap:5px;padding:10px 12px;margin:2px 0 12px;border-radius:8px;background:var(--ui-hover,rgba(128,128,128,.12))}
.fi-sum-n{font-size:18px;font-weight:600;line-height:1}
.fi-sum .fi-label{margin-right:10px}
.fi-store{padding:10px 12px;margin-bottom:14px;border:1px solid var(--background-modifier-border,#333);border-radius:8px}
.fi-store-title{font-size:12px;font-weight:600;opacity:.8;margin-bottom:8px}
.fi-seg{display:inline-flex;padding:2px;gap:2px;border-radius:7px;background:var(--ui-hover,rgba(128,128,128,.12));margin-bottom:8px}
.fi-seg-b{padding:4px 12px;border:0;border-radius:5px;background:none;color:inherit;font:inherit;font-size:12px;cursor:pointer;opacity:.7}
.fi-seg-b:hover{opacity:1}
.fi-seg-b.on{opacity:1;background:var(--ui-bg,var(--background-primary,#2a2a2c));box-shadow:0 1px 2px rgba(0,0,0,.25)}
.fi-store-desc{font-size:12px;line-height:1.7;opacity:.62;margin-bottom:8px}
.fi-count{opacity:.55;font-size:11px;white-space:nowrap}
/* 当前图标来源提示 */
.fi-src{display:flex;align-items:center;gap:6px;padding:0 13px 6px;font-size:11px;opacity:.62}
.fi-src svg{flex:none}
.fi-src .fi-dot{width:6px;height:6px;border-radius:50%;flex:none;background:#8a8a8e}
.fi-src .fi-dot.manual{background:#60a5fa}
.fi-src .fi-dot.rule{background:#fbbf24}
.fi-src .fi-dot.default{background:#34d399}
.fi-cell.gone{opacity:.4}
.fi-cell.gone::after{content:'';position:absolute;inset:auto 4px 10px 4px;height:1px;background:currentColor;opacity:.5}
.fi-stale{display:flex;align-items:center;gap:8px;margin-top:12px;padding-top:10px;border-top:1px solid var(--background-modifier-border,#333);font-size:12px;opacity:.75}
/* 数据页 */
.fi-code{margin:8px 0;padding:10px 12px;border-radius:8px;border:1px solid var(--background-modifier-border,#333);
  background:var(--ui-hover,rgba(128,128,128,.08));font:11px/1.55 ui-monospace,Consolas,monospace;
  white-space:pre;overflow:auto;max-height:44vh}
.fi-code-input{width:100%;min-height:96px;padding:8px 10px;border-radius:8px;resize:vertical;
  border:1px solid var(--background-modifier-border,#333);background:var(--ui-bg,transparent);color:inherit;
  font:11px/1.55 ui-monospace,Consolas,monospace;outline:none;margin-bottom:8px}
.fi-code-input:focus{border-color:var(--primary-color,#60a5fa)}
.fi-actions{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px}

/* 浮层：右键后光标处弹出，不占工作区 */
.fi-pop{position:fixed;z-index:9999;width:472px;max-height:min(78vh,600px);display:flex;flex-direction:column;
  background:var(--ui-bg,var(--background-primary,#232326));color:var(--text-color,#ddd);
  border:1px solid var(--background-modifier-border,#3a3a3c);border-radius:10px;
  box-shadow:0 18px 48px rgba(0,0,0,.5);overflow:hidden;font-size:13px}
.fi-pop-head{display:flex;align-items:center;gap:8px;padding:9px 12px;border-bottom:1px solid var(--background-modifier-border,#3a3a3c)}
.fi-pop-head .nm{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fi-pop-head .sub{font-size:11px;opacity:.5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fi-pop-head .x{margin-left:auto;flex:none;border:0;background:none;color:inherit;cursor:pointer;
  font-size:16px;line-height:1;padding:3px 7px;border-radius:5px;opacity:.55}
.fi-pop-head .x:hover{opacity:1;background:var(--ui-hover,rgba(128,128,128,.15))}
/* 名称规则的挑选浮层：比文件夹浮层矮一档，尽量落在所点按钮下方，不盖住正在编辑的那一行 */
.fi-pop-pick{width:440px;max-height:min(56vh,440px)}
`;
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  C.lifecycle.onUnload(() => { try { style.remove(); } catch (e) { /* noop */ } });
}

/* ---------------- DOM 小工具 ---------------- */

function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/* ---------------- 失效配置巡检 ---------------- */

/**
 * 目录被删掉后，配置项会留成孤儿。这里只在总览里做一次只读核对：
 * exists() 说不存在才标记，且必须用户点「清理」才删，不自动动配置。
 */
async function scanStale(keys, grid, host) {
  if (!C.vault || typeof C.vault.exists !== 'function') return;
  const gone = [];
  for (let i = 0; i < keys.length; i++) {
    let ok = true;
    try { ok = await C.vault.exists(keys[i]); } catch (e) { ok = true; }
    if (ok === false) gone.push(keys[i]);
  }
  if (!gone.length) return;

  const set = new Set(gone);
  for (let i = 0; i < grid.children.length; i++) {
    const c = grid.children[i];
    if (set.has(c.title)) c.classList.add('gone');
  }
  const bar = h('div', 'fi-stale');
  bar.appendChild(h('span', null, gone.length + ' 项指向的文件或文件夹已不存在'));
  const b = h('button', 'fi-btn', '清理');
  b.title = gone.join('\n');
  b.addEventListener('click', async () => {
    for (let i = 0; i < gone.length; i++) delRec(gone[i]);
    await saveCfg();
    refreshTree();
    repaintView();
    C.ui.notice('已清理 ' + gone.length + ' 项失效配置');
  });
  bar.appendChild(b);
  host.appendChild(bar);
}

/* ---------------- 选择器面板（视图与浮层共用） ---------------- */

function mountIconPane(host, opts) {
  opts = opts || {};
  host.replaceChildren();
  /* 全屏视图空间更大，格子和字号再放大一档（浮层用小一号） */
  if (opts.compact) host.classList.remove("fi-wide");
  else host.classList.add("fi-wide");

  /* 纯选图标模式：给名称规则用。没有目标文件夹，选中即回调，不碰 folders 配置 */
  const pick = opts.pick || null;

  /* 搜索行 */
  const top = h('div', 'fi-pane-top');
  const input = h('input', 'fi-search');
  input.type = 'search';
  input.placeholder = '搜索图标：calendar / 日历 / 会议 / 😀';
  input.value = queryTxt;
  const count = h('span', 'fi-count');
  top.appendChild(input);
  top.appendChild(count);
  host.appendChild(top);

  /* 目标：视图里才显示路径，浮层标题已有 */
  if (!opts.compact && !pick && target.path) {
    const tg = h('div', 'fi-target');
    tg.appendChild(h('b', null, target.kind === 'file' ? '目标文件' : '目标文件夹'));
    tg.appendChild(h('code', null, target.path));
    host.appendChild(tg);
  }

  /* 当前图标是怎么来的：手动 / 规则 / 全局默认。切目录时靠这一行对齐认知 */
  const srcHost = h('div');
  host.appendChild(srcHost);
  let gridEl = null;

  function renderSrc() {
    srcHost.replaceChildren();
    if (pick || !target.path) return;
    const src = sourceOf(target.path, target.kind);
    const line = h('div', 'fi-src');
    line.appendChild(h('span', 'fi-dot ' + src.kind));
    if (src.icon) line.appendChild(svgEl(src.icon, 13));
    line.appendChild(h('span', null, src.text));
    srcHost.appendChild(line);
  }
  renderSrc();

  /* 最近使用：无搜索词时在面板顶部显示一行（独立于网格，不影响分批计数） */
  const recentHost = h('div', 'fi-recent');
  host.appendChild(recentHost);

  let selected = pick ? (pick.icon || '') : ((getRec(target.path) || {}).icon || '');

  /* 无目标 → 已配置总览 */
  if (!pick && !target.path) {
    const body0 = h('div', 'fi-body');
    host.appendChild(body0);
    const keys = Object.keys(cfg.folders).sort();
    count.textContent = keys.length + ' 个已设置';
    if (!keys.length) {
      body0.appendChild(h('div', 'fi-empty', '还没有配置任何图标。从文件树右键开始。'));
      return;
    }
    const g0 = h('div', 'fi-grid');
    keys.forEach((p) => {
      const rec = cfg.folders[p];
      const b = h('button', 'fi-cell');
      b.title = p;
      b.appendChild(svgEl(rec.icon, opts.compact ? 22 : 26));
      b.appendChild(h('span', 'fi-name', baseOf(p)));
      b.addEventListener('click', () => {
        target = { path: p, name: baseOf(p) };
        mountIconPane(host, opts);
      });
      g0.appendChild(b);
    });
    body0.appendChild(g0);
    scanStale(keys, g0, body0).catch(() => {});
    return;
  }

  /* 分区：默认是 Lucide 图标（保持原有分批）；「表情」无搜索词时也能翻到全部表情 */
  let emojiMode = isEmojiName(selected);
  const modeBar = h('div', 'fi-filter');
  const mkModeBtn = (emoji, label) => {
    const b = h('button', 'fi-fbtn' + ((!!emoji === emojiMode) ? ' on' : ''), label);
    b.dataset.mode = emoji ? 'emoji' : 'lucide';
    b.addEventListener('click', () => {
      if (emojiMode === emoji) return;
      emojiMode = emoji;
      syncModeBtns();
      renderGrid();
    });
    return b;
  };
  const btnLucide = mkModeBtn(false, '图标');
  const btnEmoji = mkModeBtn(true, '表情');
  modeBar.appendChild(btnLucide);
  modeBar.appendChild(btnEmoji);
  host.appendChild(modeBar);
  function syncModeBtns() {
    btnLucide.classList.toggle('on', !emojiMode);
    btnEmoji.classList.toggle('on', emojiMode);
  }

  const body = h('div', 'fi-body');
  host.appendChild(body);
  const foot = h('div', 'fi-foot');
  host.appendChild(foot);

  function syncSelected() {
    if (!gridEl) return;
    const cells = gridEl.children;
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      if (c.dataset.name === selected) c.classList.add('on');
      else c.classList.remove('on');
    }
  }

  function renderRecent() {
    recentHost.replaceChildren();
    if ((!pick && !target.path) || String(queryTxt || '').trim() || !recent.length) {
      recentHost.style.display = 'none';
      return;
    }
    const list = recent.filter(isIconName).slice(0, RECENT_MAX);
    if (!list.length) { recentHost.style.display = 'none'; return; }
    recentHost.style.display = '';
    recentHost.appendChild(h('span', 'fi-label', '最近使用'));
    for (let i = 0; i < list.length; i++) {
      const name = list[i];
      const b = h('button', 'fi-rcell' + (name === selected ? ' on' : ''));
      b.dataset.name = name;
      b.title = iconLabel(name);
      b.appendChild(svgEl(name, 18));
      b.addEventListener('click', () => applyIcon(name));
      recentHost.appendChild(b);
    }
  }

  function renderGrid() {
    /* 先摘掉上一份网格的滚动监听，搜索换结果或结果为空都不残留 */
    if (gridTeardown) { gridTeardown(); gridTeardown = null; }
    body.replaceChildren();
    renderRecent();
    const q = String(queryTxt || '').trim();
    let list;
    if (!q) {
      /* 无搜索词：默认只列 Lucide 图标；表情分区才列表情，保证原有首批数量不变 */
      list = emojiMode ? searchEmoji('') : NAMES;
    } else if (emojiMode) {
      list = searchEmoji(q);
    } else {
      /* 有搜索词：图标与表情一起搜，中文名 / 英文关键词 / emoji 字符都能命中 */
      list = searchIcons(q).concat(searchEmoji(q));
    }
    /* 无搜索词时把当前图标置顶，保证一打开就能看到现状 */
    if (!q && selected) {
      const i = list.indexOf(selected);
      if (i > 0) { list = list.slice(); list.splice(i, 1); list.unshift(selected); }
    }
    count.textContent = list.length + (emojiMode ? ' 个表情' : ' 个图标');
    if (!list.length) {
      gridEl = null;
      body.appendChild(h('div', 'fi-empty', '没有匹配的图标。可换英文名试试，例如 calendar。'));
      return;
    }
    gridEl = h('div', 'fi-grid');
    body.appendChild(gridEl);
    let shown = 0;
    const BATCH = opts.compact ? 120 : 180;
    const more = h('div', 'fi-empty', '');

    function batch() {
      const end = Math.min(shown + BATCH, list.length);
      const frag = document.createDocumentFragment();
      for (let i = shown; i < end; i++) {
        const name = list[i];
        const ech = emojiCharOf(name);
        const b = h('button', 'fi-cell' + (ech ? ' fi-ecell' : '') + (name === selected ? ' on' : ''));
        b.dataset.name = name;
        if (ech) {
          const em = EMOJI[ech];
          b.title = (em ? em.z + ' · ' + em.c : ech);
          const glyph = h('span', 'fi-emoji', ech);
          glyph.style.fontSize = (opts.compact ? 24 : 28) + 'px';
          b.appendChild(glyph);
          b.appendChild(h('span', 'fi-name', em ? em.z : ech));
        } else {
          b.title = name;
          b.appendChild(svgEl(name, opts.compact ? 22 : 26));
          b.appendChild(h('span', 'fi-name', name));
        }
        b.addEventListener('click', () => applyIcon(name));
        frag.appendChild(b);
      }
      gridEl.appendChild(frag);
      shown = end;
      more.textContent = shown < list.length ? '滚动加载更多…（' + shown + ' / ' + list.length + '）' : '';
    }

    batch();
    if (shown < list.length) body.appendChild(more);

    /* 滚动加载不能只听 .fi-body 的 scroll。
       全屏视图里宿主给容器的高度不确定，.fi-root 的 height:100% 会退化成 auto，
       整条 flex 链失去确定高度，真正的滚动条落到外层容器上——.fi-body 自己永远不会滚，
       监听它的 scroll 就永远不触发。这就是「全屏模式滚动加载不生效」的根因。
       改为在 document 捕获阶段听 scroll（任何元素滚动都会经过捕获链），
       再用几何判断是否接近网格底部：容器自身可滚就用容器下沿，否则退回视口下沿。 */
    const raf = typeof requestAnimationFrame === 'function'
      ? (fn) => requestAnimationFrame(fn)
      : (fn) => setTimeout(fn, 16);

    let pending = 0;
    function nearEdge() {
      if (!gridEl || !gridEl.isConnected) return false;
      const r = gridEl.getBoundingClientRect();
      const box = body.getBoundingClientRect();
      /* 几何不可用（jsdom / 未挂载）时按「未知」处理：一次只放一批 */
      if (!r.height && !box.height) return true;
      const vh = window.innerHeight || document.documentElement.clientHeight || 0;
      const bodyScrolls = body.scrollHeight > body.clientHeight + 4;
      const edge = bodyScrolls ? box.bottom : vh;
      return r.bottom <= edge + 320;
    }
    function onScroll() {
      if (shown >= list.length) return;
      if (pending) return;
      pending = raf(() => {
        pending = 0;
        if (shown >= list.length) return;
        if (nearEdge()) batch();
      });
    }

    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    more.addEventListener('click', () => { if (shown < list.length) batch(); });
    more.style.cursor = 'pointer';

    let io = null;
    if (typeof IntersectionObserver === 'function') {
      try {
        io = new IntersectionObserver((es) => {
          for (let i = 0; i < es.length; i++) if (es[i].isIntersecting) { onScroll(); break; }
        }, { rootMargin: '400px' });
        io.observe(more);
      } catch (e) { io = null; }
    }

    gridTeardown = () => {
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
      if (io) { try { io.disconnect(); } catch (e) { /* noop */ } }
      gridTeardown = null;
    };
    gridOwner = host;
  }

  async function applyIcon(name) {
    rememberRecent(name);
    if (pick) { renderRecent(); pick.onPick(name); return; }
    const prev = getRec(target.path) || {};
    const rec = { icon: name };
    if (prev.color) rec.color = prev.color;
    if (prev.badge) rec.badge = prev.badge;
    setRec(target.path, rec);
    selected = name;
    await saveCfg();
    refreshTree();
    syncSelected();
    renderRecent();
    renderSrc();
    renderFoot();
    C.ui.notice('已设置：' + (target.name || baseOf(target.path)) + ' → ' + iconLabel(name));
  }

  function renderFoot() {
    foot.replaceChildren();
    if (pick) {
      foot.appendChild(h('span', 'fi-label', '点一个图标即选中本行规则'));
      const cancel = h('button', 'fi-btn', '取消');
      cancel.addEventListener('click', () => { if (typeof pick.onCancel === 'function') pick.onCancel(); });
      foot.appendChild(cancel);
      return;
    }
    const rec = getRec(target.path);

    foot.appendChild(h('span', 'fi-label', '颜色'));
    const col = h('input', 'fi-in');
    col.placeholder = '留空=跟随主题';
    col.title = '只作用于当前这一项的图标。留空即完全跟随主题；也可填 var(--primary-color) 这类主题变量。';
    col.value = (rec && rec.color) || '';
    foot.appendChild(col);

    /* 取色器：只负责往文本框里写 hex，写完仍可手改成主题变量 */
    const sw = h('input', 'fi-sw');
    sw.type = 'color';
    sw.title = '点此取色（写入 #rrggbb）';
    sw.value = hexOf(col.value) || '#60a5fa';
    sw.addEventListener('input', () => {
      col.value = sw.value;
      col.classList.remove('bad');
    });
    col.addEventListener('input', () => {
      col.classList.remove('bad');
      const hx = hexOf(col.value);
      if (hx) sw.value = hx;
    });
    foot.appendChild(sw);

    foot.appendChild(h('span', 'fi-label', '角标'));
    const bdg = h('input', 'fi-in');
    bdg.style.width = '46px';
    bdg.placeholder = ui.badge ? '继承 ' + ui.badge : '无';
    /* 不锁死 3 个 UTF-16 单元，否则组合表情/ZWJ 序列会被输入框先截坏；提交时按字素簇截 */
    bdg.maxLength = 16;
    bdg.value = (rec && rec.badge) || '';
    foot.appendChild(bdg);

    async function commitStyle(verbose) {
      const cur = getRec(target.path);
      if (!cur) { C.ui.notice('请先选择一个图标'); return false; }
      const c = col.value.trim(), b = bdg.value.trim();
      if (c && !isCssColor(c)) {
        col.classList.add('bad');
        C.ui.notice('颜色写法无效：' + c + '（可用 #60a5fa / rosybrown / var(--primary-color)）', { kind: 'error' });
        return false;
      }
      col.classList.remove('bad');
      if (c) cur.color = c; else delete cur.color;
      if (b) cur.badge = truncGraphemes(b, 3); else delete cur.badge;
      await saveCfg();
      refreshTree();
      if (verbose) C.ui.notice('样式已保存');
      return true;
    }

    /* 输入框失焦 / 回车即生效，不必再找「保存样式」按钮 */
    col.addEventListener('change', () => { commitStyle(false).catch(() => {}); });
    bdg.addEventListener('change', () => { commitStyle(false).catch(() => {}); });
    bdg.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commitStyle(true).catch(() => {}); }
    });
    col.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commitStyle(true).catch(() => {}); }
    });

    const saveBtn = h('button', 'fi-btn', '保存样式');
    saveBtn.addEventListener('click', () => { commitStyle(true).catch(() => {}); });
    foot.appendChild(saveBtn);

    if (rec) {
      const clr = h('button', 'fi-btn warn', '清除');
      clr.title = '恢复默认图标';
      clr.addEventListener('click', async () => {
        delRec(target.path);
        selected = '';
        await saveCfg();
        refreshTree();
        syncSelected();
        renderSrc();
        renderFoot();
        C.ui.notice('已恢复默认图标');
      });
      foot.appendChild(clr);
    }

    if (opts.onOpenFull) {
      const full = h('button', 'fi-btn', '完整面板');
      full.title = '打开总览 / 名称规则 / 数据';
      full.addEventListener('click', opts.onOpenFull);
      foot.appendChild(full);
    }
  }

  input.addEventListener('input', C.timers.debounce(() => {
    queryTxt = input.value;
    renderGrid();
  }, 140));

  renderGrid();
  renderFoot();
  if (opts.autofocus) input.focus();
}

/* ---------------- 名称规则 ---------------- */

function paintRules(host) {
  host.replaceChildren();

  host.appendChild(h('p', 'fi-lead',
    '名字命中关键词的文件或文件夹，统一换成指定图标；新建的同类自动跟上。'));
  host.appendChild(h('p', 'fi-note',
    '自上而下取第一条命中；手动设过图标的优先。按文件名匹配时默认忽略扩展名，写全名（含扩展名）也能命中。规则只换图标，不改颜色。'));

  const bar = h('div', 'fi-toolbar');
  const addBtn = h('button', 'fi-btn', '+ 新增规则');
  addBtn.addEventListener('click', async () => {
    /* 新规则故意不预置图标：没选图标前这条规则不生效，避免「看起来没反应」 */
    cfg.rules.push({ id: 'r' + Date.now(), type: 'contains', p: '', icon: '', scope: 'folder' });
    await saveCfg();
    refreshTree();
    paintRules(host);
  });
  bar.appendChild(addBtn);
  if (cfg.rules.length) bar.appendChild(h('span', 'fi-count', cfg.rules.length + ' 条'));
  host.appendChild(bar);

  if (!cfg.rules.length) {
    host.appendChild(h('div', 'fi-empty',
      '还没有规则。例：包含「会议」→ calendar，包含「周报」→ inbox，开头是「2026-」→ calendar-days。'));
    return;
  }

  /* 列头：图标 / 适用对象 / 条件 / 关键词 / 套用图标；末列留给删除按钮占位，保证列宽与数据行一致 */
  const head = h('div', 'fi-row fi-row-head');
  head.appendChild(h('span', null, '图标'));
  head.appendChild(h('span', null, '适用对象'));
  head.appendChild(h('span', null, '判断方式'));
  head.appendChild(h('span', null, '名称里的关键词'));
  head.appendChild(h('span', null, '套用图标'));
  head.appendChild(h('span'));
  host.appendChild(head);

  const wrap = h('div');
  cfg.rules.forEach((r, idx) => {
    const row = h('div', 'fi-row');

    /* 选中图标：左侧预览本身就是按钮，点了就开挑选浮层 */
    const iconBtn = h('button', 'fi-iconbtn');
    iconBtn.title = '点此挑选图标';
    iconBtn.appendChild(svgEl(r.icon || 'circle-dashed', 16));
    row.appendChild(iconBtn);

    /* 作用范围：文件夹 / 文件 / 两者都适用 */
    const scope = h('select');
    [['folder', '文件夹'], ['file', '文件'], ['any', '两者']].forEach(([v, l]) => {
      const o = h('option', null, l);
      o.value = v;
      if (normScope(r.scope) === v) o.selected = true;
      scope.appendChild(o);
    });
    scope.addEventListener('change', async () => {
      r.scope = normScope(scope.value);
      await saveCfg(); refreshTree();
    });
    row.appendChild(scope);

    const type = h('select');
    [['contains', '包含'], ['startsWith', '开头是'], ['regex', '正则']].forEach(([v, l]) => {
      const o = h('option', null, l);
      o.value = v;
      if (r.type === v) o.selected = true;
      type.appendChild(o);
    });
    type.addEventListener('change', async () => {
      r.type = type.value;
      regexCache.clear();
      await saveCfg(); refreshTree();
    });
    row.appendChild(type);

    const pat = h('input', 'fi-in');
    pat.style.width = '100%';
    pat.placeholder = r.type === 'regex' ? '^\\d{4}-\\d{2}$' : '例如：会议';
    pat.value = r.p || '';
    pat.addEventListener('input', C.timers.debounce(async () => {
      r.p = pat.value;
      regexCache.clear();
      await saveCfg(); refreshTree();
    }, 250));
    row.appendChild(pat);

    /* 图标名不再是裸输入框：按钮显示当前名（表情显示真实字符），点开挑选 */
    const nameBtn = h('button', 'fi-namebtn' + (r.icon ? '' : ' empty'));
    nameBtn.title = '点此挑选图标';
    nameBtn.appendChild(h('span', null, iconLabel(r.icon) || '选择图标'));
    nameBtn.appendChild(h('span', 'cv', '⌄'));
    row.appendChild(nameBtn);

    const scopeWord = () => {
      const sc = normScope(r.scope);
      return sc === 'file' ? '文件' : (sc === 'any' ? '文件或文件夹' : '文件夹');
    };

    const openPicker = (anchorEl) => {
      openPickerAt(anchorEl, r.icon, async (name) => {
        r.icon = name;
        regexCache.clear();
        await saveCfg();
        refreshTree();
        paintRules(host);
        C.ui.notice('规则已改为：' + iconLabel(name) + (r.p ? '（命中「' + r.p + '」的' + scopeWord() + '）' : '（填上关键词后生效）'));
      });
    };
    iconBtn.addEventListener('click', () => openPicker(iconBtn));
    nameBtn.addEventListener('click', () => openPicker(nameBtn));

    const del = h('button', 'fi-btn warn', '删除');
    del.addEventListener('click', async () => {
      cfg.rules.splice(idx, 1);
      await saveCfg(); refreshTree(); paintRules(host);
    });
    row.appendChild(del);

    wrap.appendChild(row);
  });
  host.appendChild(wrap);
}

/* ---------------- 数据页：把存储内容摊开 ---------------- */

function snapshotJSON() {
  return JSON.stringify(snapshotOf(), null, 2);
}

/** 校验并清洗一份 { folders, rules }；图标名必须真实存在，无效条目跳过计数 */
function cleanPart(src, acc) {
  const folders = {};
  Object.keys(src || {}).forEach((k) => {
    const p = normPath(k);
    const r = src[k];
    if (!p || !r || typeof r !== 'object' || typeof r.icon !== 'string' || !isIconName(r.icon)) { acc.skip++; return; }
    const out = { icon: r.icon };
    if (typeof r.color === 'string' && r.color) out.color = r.color;
    if (typeof r.badge === 'string' && r.badge) {
      const tb = truncGraphemes(r.badge, 3);
      if (tb) out.badge = tb;
    }
    folders[p] = out;
    acc.n++;
  });
  return folders;
}

function cleanRules(list, fallback) {
  if (!Array.isArray(list)) return fallback;
  const out = [];
  for (let i = 0; i < list.length && out.length < 8; i++) {
    const r = normRule(list[i]);
    if (r) out.push(r);
  }
  return out;
}

/**
 * 导入：认识三种形状。
 *   v4 { byVault: { 稳定id: {folders, rules, aliases} }, last, recent } → 整份覆盖
 *   v3 { byWs: { 库: {folders, rules} }, last }                        → 整份覆盖并升级
 *   v2 { folders, rules }                                              → 只覆盖当前库
 * 图标名不存在的条目一律丢弃并计数，不写脏数据。
 */
function importCfg(text, only) {
  let data;
  try { data = JSON.parse(text); } catch (e) { return 'JSON 解析失败：' + (e && e.message ? e.message : e); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return '顶层必须是一个对象';

  const acc = { n: 0, skip: 0 };

  /* only：这份数据属于「当前库」，只覆盖当前库那一份，别动别的库 */
  if (only) {
    let one = data;
    if (isObj(data.byVault)) {
      const pick = (typeof data.vaultId === 'string' && data.byVault[data.vaultId]) ? data.vaultId
        : ((typeof data.last === 'string' && data.byVault[data.last]) ? data.last : Object.keys(data.byVault)[0]);
      one = pick ? data.byVault[pick] : {};
    } else if (isObj(data.byWs)) {
      one = (typeof data.last === 'string' && data.byWs[data.last]) || Object.values(data.byWs)[0] || {};
    }
    if (!isObj(one)) return '备份里没有可用的数据';
    cfg.folders = cleanPart(one.folders, acc);
    cfg.rules = cleanRules(one.rules, cfg.rules);
    if (Array.isArray(one.aliases)) setAliases(cfg, one.aliases);
    if (Array.isArray(data.recent)) recent = mergeRecent(data.recent, recent);
    reindex();
    regexCache.clear();
    return { n: acc.n, skip: acc.skip, rules: cfg.rules.length };
  }

  if (isObj(data.byVault)) {
    const ks = Object.keys(data.byVault);
    if (!ks.length) return '备份里没有任何库的数据';
    const next = {};
    for (let i = 0; i < ks.length; i++) {
      const p = data.byVault[ks[i]];
      if (!isObj(p)) continue;
      const k = wsKeyOf(ks[i]);
      const part = {
        folders: cleanPart(p.folders, acc),
        rules: cleanRules(p.rules, []),
        aliases: [],
      };
      setAliases(part, p.aliases);
      if (!next[k]) next[k] = part; else mergeParts(next[k], part);
    }
    if (!Object.keys(next).length) return '备份里没有任何库的数据';
    byVault = next;
    legacyPending = false;
    const lastHit = typeof data.last === 'string' ? findVaultKey(data.last) : '';
    activateWs(lastHit || Object.keys(next)[0]);
  } else if (isObj(data.byWs)) {
    const ks = Object.keys(data.byWs);
    if (!ks.length) return '备份里没有任何库的数据';
    const next = {};
    const keyMap = {};
    for (let i = 0; i < ks.length; i++) {
      const p = data.byWs[ks[i]];
      if (!isObj(p)) continue;
      let target = ks[i] === 'default' ? 'default' : (stableIdFromList(ks[i]) || newVaultId());
      target = wsKeyOf(target);
      keyMap[ks[i]] = target;
      const part = {
        folders: cleanPart(p.folders, acc),
        rules: cleanRules(p.rules, []),
        aliases: [],
      };
      if (ks[i] !== target) addAlias(part, ks[i]);
      if (!next[target]) next[target] = part; else mergeParts(next[target], part);
    }
    if (!Object.keys(next).length) return '备份里没有任何库的数据';
    byVault = next;
    legacyPending = false;
    const oldLast = typeof data.last === 'string' ? data.last : '';
    const lastKey = oldLast ? (keyMap[oldLast] || findVaultKey(oldLast)) : '';
    activateWs(lastKey || Object.keys(next)[0]);
  } else {
    if (!data.folders || typeof data.folders !== 'object' || Array.isArray(data.folders)) return '缺少 folders 字段';
    cfg.folders = cleanPart(data.folders, acc);
    cfg.rules = cleanRules(data.rules, cfg.rules);
  }

  if (Array.isArray(data.recent)) recent = parseRecent(data.recent);
  reindex();
  regexCache.clear();
  return { n: acc.n, skip: acc.skip, rules: cfg.rules.length };
}

function paintData(host) {
  host.replaceChildren();

  const nFolder = Object.keys(cfg.folders).length;
  const nRule = cfg.rules.length;

  host.appendChild(h('div', 'fi-hint',
    '这里就是你的全部图标设置：哪个文件或文件夹配哪个图标，以及按名称自动配的规则。'
    + '下面显示的是当前这个笔记库的配置，备份时会带上所有库。换电脑或重装插件之前，建议先导出一份。'));

  /* 概览 */
  const sum = h('div', 'fi-sum');
  sum.appendChild(h('span', 'fi-sum-n', String(nFolder)));
  sum.appendChild(h('span', 'fi-label', '个文件或文件夹'));
  sum.appendChild(h('span', 'fi-sum-n', String(nRule)));
  sum.appendChild(h('span', 'fi-label', '条名称规则'));
  host.appendChild(sum);

  /* 记忆范围：多库用户最关心「换个库会不会串」 */
  const wsCount = Object.keys(byVault).length;
  const wsBox = h('div', 'fi-store');
  wsBox.appendChild(h('div', 'fi-store-title', '记忆范围'));
  let wsDesc;
  if (storeMode === 'vault') {
    wsDesc = '每个笔记库的根目录各有一份配置，换库自动换一份，互不影响。';
  } else if (wsDiag.entryWs === true) {
    wsDesc = '按笔记库分开记，已记下 ' + wsCount + ' 个库，当前库已识别。';
  } else if (wsDiag.entryWs === false) {
    wsDesc = '当前客户端没告诉插件「这是哪个库」，多个库可能共用一份设置——'
      + '两边有同名文件夹时会串用图标。要彻底分开，请把存储位置改成「库内文件」。';
  } else {
    wsDesc = '还没在文件树上渲染过，暂时无法判断按库隔离是否生效。已记下 ' + wsCount + ' 个库。';
  }
  wsBox.appendChild(h('div', 'fi-store-desc', wsDesc));
  host.appendChild(wsBox);

  /* 存储位置 */
  const box = h('div', 'fi-store');
  box.appendChild(h('div', 'fi-store-title', '存储位置'));
  const seg = h('div', 'fi-seg');
  const mkSeg = (id, label) => {
    const b = h('button', 'fi-seg-b' + (storeMode === id ? ' on' : ''), label);
    b.addEventListener('click', async () => {
      if (storeMode === id) return;
      const ok = await setStoreMode(id);
      if (!ok) return;
      refreshTree();
      repaintView();
      C.ui.notice(id === 'vault' ? '已改为存在库内文件，会跟着笔记库一起同步' : '已改为存在插件私有存储');
    });
    return b;
  };
  seg.appendChild(mkSeg('plugin', '插件私有存储'));
  seg.appendChild(mkSeg('vault', '库内文件'));
  box.appendChild(seg);

  box.appendChild(h('div', 'fi-store-desc', storeMode === 'vault'
    ? '存在笔记库根目录的 ' + VAULT_FILE + '：跟着库一起同步，重装插件也还在，换设备能带走。'
    : '存在插件自己的数据里，只在这台电脑上。卸载插件会一并删除，换电脑带不走。'));

  host.appendChild(box);

  /* 原始数据 */
  host.appendChild(h('div', 'fi-sub', '原始数据'));
  host.appendChild(h('pre', 'fi-code', snapshotJSON()));

  const bar = h('div', 'fi-actions');
  const cp = h('button', 'fi-btn', '复制');
  cp.title = '复制成文本，粘到哪都能留一份';
  cp.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(snapshotJSON()); C.ui.notice('已复制到剪贴板'); }
    catch (e) { C.ui.notice('复制失败：可直接拖选上面的文本'); }
  });
  bar.appendChild(cp);

  const toVault = h('button', 'fi-btn', '存到库根目录');
  toVault.title = '写一份到 ' + VAULT_FILE + '，不改当前的存储位置';
  toVault.addEventListener('click', async () => {
    const ok = await writeVaultCfg(vaultSnapshot());
    if (ok) C.ui.notice('已保存到库根目录：' + VAULT_FILE);
  });
  bar.appendChild(toVault);

  const dl = h('button', 'fi-btn', '导出文件');
  dl.title = '导出成 .json 文件';
  dl.addEventListener('click', () => {
    try {
      const blob = new Blob([snapshotJSON()], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'folder-icons-' + new Date().toISOString().slice(0, 10) + '.json';
      a.click();
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* noop */ } }, 3000);
      C.ui.notice('已导出');
    } catch (e) {
      C.ui.notice('这个环境不让下载，改用「存到库根目录」或「复制」', { kind: 'error' });
    }
  });
  bar.appendChild(dl);

  const reload = h('button', 'fi-btn', '重新读取');
  reload.title = '丢弃界面上的改动，按已保存的数据重读';
  reload.addEventListener('click', async () => {
    await loadCfg();
    refreshTree();
    repaintView();
    C.ui.notice('已重新读取');
  });
  bar.appendChild(reload);
  host.appendChild(bar);

  /* 导入 */
  host.appendChild(h('div', 'fi-sub', '从备份恢复'));
  host.appendChild(h('div', 'fi-hint', '粘贴上面复制的内容，或直接读库根目录里的 ' + VAULT_FILE + '。恢复会覆盖当前全部设置。'));

  const ta = h('textarea', 'fi-code-input');
  ta.placeholder = '把备份的内容粘贴到这里，再点「恢复」';
  host.appendChild(ta);

  const act = h('div', 'fi-actions');
  const imp = h('button', 'fi-btn warn', '恢复');
  imp.addEventListener('click', async () => {
    if (!ta.value.trim()) { C.ui.notice('先粘贴备份内容', { kind: 'error' }); return; }
    const res = importCfg(ta.value);
    if (typeof res === 'string') { C.ui.notice(res, { kind: 'error' }); return; }
    await saveCfg();
    refreshTree();
    repaintView();
    C.ui.notice('已恢复 ' + res.n + ' 项' + (res.skip ? '，跳过 ' + res.skip + ' 项无效' : ''));
  });
  act.appendChild(imp);

  const fromFile = h('button', 'fi-btn', '读库根目录的文件');
  fromFile.addEventListener('click', async () => {
    const data = await readVaultCfg();
    if (!data) { C.ui.notice('库根目录里没有 ' + VAULT_FILE, { kind: 'error' }); return; }
    const res = importCfg(JSON.stringify(data), true);   // 库里的文件只属于这个库
    if (typeof res === 'string') { C.ui.notice(res, { kind: 'error' }); return; }
    await saveCfg();
    refreshTree();
    repaintView();
    C.ui.notice('已从 ' + VAULT_FILE + ' 恢复 ' + res.n + ' 项');
  });
  act.appendChild(fromFile);
  host.appendChild(act);
}


/* ---------------- 主区域视图（总览 / 规则 / 数据） ---------------- */

function repaintView() {
  if (!activeContainer || !activeContainer.isConnected) return;
  paintView(activeContainer);
}

function paintView(container) {
  container.replaceChildren();
  const root = h('div', 'fi-root');

  const top = h('div', 'fi-top');
  const mkTab = (id, label) => {
    const b = h('button', 'fi-tab' + (viewTab === id ? ' on' : ''), label);
    b.addEventListener('click', () => { viewTab = id; paintView(container); });
    return b;
  };
  top.appendChild(mkTab('icons', '总览'));
  top.appendChild(mkTab('rules', '名称规则'));
  top.appendChild(mkTab('data', '数据'));
  root.appendChild(top);

  if (viewTab === 'icons') {
    const pane = h('div', 'fi-pane');
    root.appendChild(pane);
    container.appendChild(root);
    mountIconPane(pane, { compact: false, autofocus: false });
  } else if (viewTab === 'data') {
    const body = h('div', 'fi-body fi-page');
    root.appendChild(body);
    container.appendChild(root);
    paintData(body);
  } else {
    const body = h('div', 'fi-body fi-page');
    root.appendChild(body);
    container.appendChild(root);
    paintRules(body);
  }
}

function openView(tab, path, name, kind) {
  closePopover();
  viewTab = tab || 'icons';
  target = { path: path || '', name: name || (path ? baseOf(path) : ''), kind: kind || '' };
  queryTxt = '';
  if (activeContainer && activeContainer.isConnected) {
    paintView(activeContainer);
    return;
  }
  try { C.views.open(VIEW_ID); } catch (e) { /* noop */ }
  if (activeContainer && activeContainer.isConnected) paintView(activeContainer);
}

/* ---------------- 浮层 ---------------- */

function closePopover() {
  for (let i = 0; i < popCleanup.length; i++) {
    try { popCleanup[i](); } catch (e) { /* noop */ }
  }
  popCleanup = [];
  /* 浮层里的网格被一起销毁，它挂在 document 上的滚动监听要跟着摘掉 */
  if (gridTeardown && gridOwner && popEl && popEl.contains(gridOwner)) gridTeardown();
  if (popEl) {
    try { popEl.remove(); } catch (e) { /* noop */ }
    popEl = null;
  }
  gridOwner = null;
}

function openPopover(path, name, kind) {
  if (!path) { openView('icons'); return; }
  closePopover();

  target = { path: path, name: name || baseOf(path), kind: kind || '' };
  queryTxt = '';

  const el = h('div', 'fi-pop');

  const head = h('div', 'fi-pop-head');
  const rec = getRec(path);
  head.appendChild(svgEl((rec && rec.icon) || (kind === 'file' ? 'file' : 'image'), 15));
  const titles = h('div');
  titles.style.minWidth = '0';
  titles.appendChild(h('div', 'nm', target.name));
  titles.appendChild(h('div', 'sub', target.path));
  head.appendChild(titles);

  const x = h('button', 'x', '×');
  x.title = '关闭（Esc）';
  x.addEventListener('click', closePopover);
  head.appendChild(x);
  el.appendChild(head);

  const pane = h('div', 'fi-pane');
  el.appendChild(pane);
  mountIconPane(pane, {
    compact: true,
    autofocus: true,
    onOpenFull: () => openView('icons', target.path, target.name, target.kind),
  });

  el.style.visibility = 'hidden';
  document.body.appendChild(el);
  popEl = el;

  /* 光标处定位，越界回夹 */
  const W = el.offsetWidth;
  const H = el.offsetHeight;
  let px = pointer.x;
  let py = pointer.y;
  if (!px && !py) {
    px = Math.round(window.innerWidth / 2 - W / 2);
    py = 140;
  }
  px = Math.max(10, Math.min(px, window.innerWidth - W - 10));
  py = Math.max(10, Math.min(py + 6, window.innerHeight - H - 10));
  el.style.left = px + 'px';
  el.style.top = py + 'px';
  el.style.visibility = '';

  /* 轻关闭：点外部、Esc */
  attachLightClose(el);
}

/** 点外部 / Esc 关闭浮层；同一时刻只允许一个浮层 */
function attachLightClose(el) {
  const onDown = (e) => { if (!el.contains(e.target)) closePopover(); };
  const onKey = (e) => { if (e.key === 'Escape') closePopover(); };
  const tid = setTimeout(() => {
    document.addEventListener('mousedown', onDown, true);
  }, 0);
  document.addEventListener('keydown', onKey, true);
  popCleanup.push(() => {
    clearTimeout(tid);
    document.removeEventListener('mousedown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
  });
}

/**
 * 名称规则用的图标挑选浮层：挂在按钮下方，选中即回调。
 * 复用 mountIconPane 的搜索 + 滚动续批，避免第二套网格逻辑。
 */
function openPickerAt(anchorEl, curIcon, onPick) {
  closePopover();
  /* 搜索词是全局的，换一处挑选必须重新清空，否则会带着上次的过滤结果 */
  queryTxt = '';
  const el = h('div', 'fi-pop fi-pop-pick');

  const head = h('div', 'fi-pop-head');
  const titles = h('div');
  titles.style.minWidth = '0';
  titles.appendChild(h('div', 'nm', '选择图标'));
  titles.appendChild(h('div', 'sub', '命中这条规则的文件或文件夹都用它'));
  head.appendChild(titles);
  const x = h('button', 'x', '×');
  x.title = '关闭（Esc）';
  x.addEventListener('click', closePopover);
  head.appendChild(x);
  el.appendChild(head);

  const pane = h('div', 'fi-pane');
  el.appendChild(pane);

  el.style.visibility = 'hidden';
  document.body.appendChild(el);
  popEl = el;

  mountIconPane(pane, {
    compact: true,
    autofocus: true,
    pick: {
      icon: curIcon || '',
      onPick: (name) => { closePopover(); onPick(name); },
      onCancel: closePopover,
    },
  });

  /* 贴着按钮定位：优先向下展开，下方明显不够再翻到上方，最后回夹进视口 */
  const W = el.offsetWidth || 440;
  const H = el.offsetHeight || 360;
  const r = anchorEl && anchorEl.getBoundingClientRect ? anchorEl.getBoundingClientRect() : null;
  const vw = window.innerWidth || 1200;
  const vh = window.innerHeight || 800;
  const gap = 6;
  const below = r ? vh - (r.bottom + gap) : vh - 140;
  const above = r ? r.top - gap : 0;
  let px = r ? r.left - 20 : Math.round(vw / 2 - W / 2);
  let py;
  if (!r) py = 140;
  else if (H <= below || below >= above) py = r.bottom + gap;
  else py = r.top - H - gap;
  px = Math.max(8, Math.min(px, vw - W - 8));
  py = Math.max(8, Math.min(py, vh - H - 8));
  el.style.left = px + 'px';
  el.style.top = py + 'px';
  el.style.visibility = '';

  attachLightClose(el);
}

/* ---------------- 入口 ---------------- */

module.exports = {
  async activate(context) {
    C = context;

    injectStyle();
    buildAliasIndex();
    await loadCfg();
    await loadSettings();

    /* 记住右键位置，供浮层定位（fileTreeMenu 的 run 不提供光标坐标） */
    const onCtxMenu = (e) => {
      if (typeof e.clientX === 'number') pointer = { x: e.clientX, y: e.clientY };
    };
    document.addEventListener('contextmenu', onCtxMenu, true);
    C.lifecycle.onUnload(() => {
      document.removeEventListener('contextmenu', onCtxMenu, true);
      closePopover();
    });

    decoHandle = C.ui.decorateFileTree({
      id: 'folder-icons',
      decorate: decorateRow,
    });

    /* 文件树右键：文件夹 */
    C.ui.fileTreeMenu({
      label: '设置文件夹图标…',
      icon: 'folder-cog',
      when: 'folder',
      run(t) {
        if (!t || !t.path) return;
        if (t.workspaceId) switchWs(t.workspaceId);
        openPopover(t.path, t.name, 'folder');
      },
    });

    C.ui.fileTreeMenu({
      label: '清除文件夹图标',
      icon: 'folder-x',
      when: 'folder',
      enabled: (t) => !!(t && t.path && vaultHasRec(t.workspaceId, t.path)),
      async run(t) {
        if (t && t.workspaceId) switchWs(t.workspaceId);
        delRec(t.path);
        await saveCfg();
        refreshTree();
        C.ui.notice('已恢复默认图标');
      },
    });

    /* 文件树右键：文件（与文件夹共用同一张路径表） */
    C.ui.fileTreeMenu({
      label: '设置文件图标…',
      icon: 'file-cog',
      when: 'file',
      run(t) {
        if (!t || !t.path) return;
        if (t.workspaceId) switchWs(t.workspaceId);
        openPopover(t.path, t.name, 'file');
      },
    });

    C.ui.fileTreeMenu({
      label: '清除文件图标',
      icon: 'file-x',
      when: 'file',
      enabled: (t) => !!(t && t.path && vaultHasRec(t.workspaceId, t.path)),
      async run(t) {
        if (t && t.workspaceId) switchWs(t.workspaceId);
        delRec(t.path);
        await saveCfg();
        refreshTree();
        C.ui.notice('已恢复默认图标');
      },
    });

    C.ui.fileTreeMenu({
      label: '文件夹图标总览',
      icon: 'folder-tree',
      when: 'any',
      run(t) {
        if (t && t.workspaceId) switchWs(t.workspaceId);
        openView('icons');
      },
    });

    /* 命令 */
    C.ui.command({
      id: 'open',
      name: '文件夹图标：打开总览',
      run() { openView('icons'); },
    });

    C.ui.command({
      id: 'pick-current',
      name: '文件夹图标：为当前文档所在文件夹设置',
      run() {
        const p = C.active.path();
        if (!p) { C.ui.notice('当前没有打开的文档'); return; }
        const d = dirOf(p);
        if (!d) { C.ui.notice('当前文档在库根目录，没有上级文件夹'); return; }
        openPopover(d, baseOf(d));
      },
    });

    C.ui.command({
      id: 'clear-all',
      name: '文件夹图标：清除全部自定义图标',
      async run() {
        const n = Object.keys(cfg.folders).length;
        if (!n) { C.ui.notice('没有可清除的图标'); return; }
        cfg.folders = {};
        reindex();
        await saveCfg();
        refreshTree();
        repaintView();
        C.ui.notice('已清除 ' + n + ' 个自定义图标');
      },
    });

    /* 主区域视图 */
    C.views.register({
      id: VIEW_ID,
      name: '文件夹图标',
      icon: 'folder-cog',
      render(container) {
        activeContainer = container;
        paintView(container);
        return () => { if (activeContainer === container) activeContainer = null; };
      },
    });

    /* 设置 */
    C.settings.defineSchema([
      { key: 'enabled', label: '在文件树显示自定义图标', type: 'boolean' },
      { key: 'defaultIcon', label: '文件夹默认图标（Lucide 名称；留空则不装饰未单独设置的文件夹）', type: 'text', placeholder: 'folder' },
      { key: 'badge', label: '统一角标（最多 3 字符，留空不显示）', type: 'text' },
      { key: 'emojiDisplay', label: '表情图标的显示方式（直接显示 / 显示为角标 / 换成线条图标，默认直接显示）', type: 'text', placeholder: '直接显示' },
      { key: 'showTooltip', label: '悬停时显示文件夹名', type: 'boolean' },
      { key: 'rulesEnabled', label: '按名称自动配图标（名称规则）', type: 'boolean' },
    ]);

    C.settings.onChange(async () => {
      await loadSettings();
      refreshTree();
      repaintView();
    });

    /* 状态栏 */
    C.ui.statusBar({
      id: 'configured-count',
      text: () => {
        const n = Object.keys(cfg.folders).length;
        return n ? n + ' 个项目已设图标' : '';
      },
      title: '文件夹图标 · 点击打开总览',
      onClick: () => openView('icons'),
    });

    /* 文件夹改名/移动 */
    C.vault.on('rename', onRename);

    /* 库内存储模式：别的设备同步过来 / 用户手改了库文件，自动读回 */
    try {
      C.vault.on('modify', onVaultFileTouched);
      C.vault.on('create', onVaultFileTouched);
      C.vault.on('delete', (p) => {
        if (storeMode !== 'vault' || normPath(p) !== VAULT_FILE) return;
        C.ui.notice('库内的 ' + VAULT_FILE + ' 被删除，图标设置仍在本机存储里；下次改动会重新写回', { kind: 'error' });
      });
    } catch (e) { /* 宿主不支持这些事件时静默降级 */ }
  },

  deactivate() {
    closePopover();
    decoHandle = null;
    activeContainer = null;
  },
};
