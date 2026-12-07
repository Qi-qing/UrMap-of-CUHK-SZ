/* =========================================================================
 * i18n.js —— 界面语言「中 / EN」切换（v2.1）
 * -------------------------------------------------------------------------
 * 与 v1（并排小字）的区别：不再两种语言同时显示。
 *   · 中文模式：界面只显示中文
 *   · 英文模式：界面只显示英文
 * 右上角 #btn-lang 是圆形按钮，显示「点它会切到的语言」：
 *   中文模式 → EN，英文模式 → 中。选择写入 localStorage，刷新后保持。
 *
 * 做法：不改动任何业务模块的字符串，DOM 层统一处理——
 *   1. 每个文本节点 / 每个可译属性缓存 {zh, en} 两份值，以及原文 _biRaw；
 *   2. setLang() 遍历缓存，把 nodeValue / 属性换成当前语言的值；
 *   3. MutationObserver 监听新增节点和文本变更，动态渲染的卡片、状态条、
 *      确认条、编辑器列表自动跟进当前语言；
 *   4. 源码里本来就「中文 English」并排的文案，会拆成单语两份。
 *
 * 注意：缓存必须保存**业务写入的原文**（_biRaw），不能拿当前显示值重算，
 *       否则英文模式下刷新一次就会把英文当成原文，切回中文再也回不去。
 *
 * 自检：控制台 NavI18n.audit() 列出「英文模式仍显示中文」的漏网文案；
 *       NavI18n.refresh() 重扫全页；NavI18n.setLang('zh'|'en') 手动切换。
 * ========================================================================= */
(function (global) {
  'use strict';

  var doc = global.document;
  var STORE_KEY = 'navapp.lang';

  /* ---------------- 1. 词典 ---------------- */

  /* 精确短语：中文 → English */
  var ZH = {
    /* 导航卡 / 起终点 */
    '人1': 'P1', '人2': 'P2',
    '起': 'Start', '终': 'End', '起2': 'Start 2', '终2': 'End 2',
    '起点': 'Origin', '终点': 'Destination',
    '起点 · 点击选择': 'Choose origin',
    '终点 · 点击选择': 'Choose destination',
    '该位置': 'this slot',
    '· 请换一个地点': '· pick another place',
    '· 请继续选择其余起终点': '· choose the remaining endpoints',
    '已设为': 'set to',
    '已是': 'is already',

    /* 窗口 / 控件 */
    '个性化': 'Personalize', '搜索': 'Search', '附近地点': 'Nearby places',
    '方案对比': 'Routes', '检索半径': 'Radius', '检索范围': 'Search radius',
    '时间预算（分钟）': 'Time budget (min)', '规划模式': 'Planning mode',
    '正在检索': 'Searching…', '临近地点': 'Nearby places',
    '找最近的 POI': 'Find nearest POI',
    '给 index.html 加上 ?edit=1 打开标点模式，单击地图即可添加地点': 'Open ?edit=1 to drop points on the map',
    '全部地点': 'All places', '无偏好': 'No preference',
    '已选状态': 'Selection', '选择': 'Select', '定位': 'Locate',
    '（用于路径匹配）': '(for path matching)',
    '点击已绘路线选中编辑': 'Click a drawn path to edit',
    '先起后终': 'Origin first, then destination',
    '没反应': 'No response',
    '出发前调整风景与舒适的权重——双人规划中的共走段由求解器单独计算':
      'Tune scenery & comfort weights · shared segments solved separately',
    '重置为等权重': 'Reset to equal weights',
    '关闭': 'Close', '清空': 'Clear', '放大': 'Zoom in', '缩小': 'Zoom out',
    '切换主题': 'Toggle theme', '双人路线': 'Duo route',
    '路线方案': 'Routes', '回到路线': 'Fit route',
    '搜索地点': 'Search a place', '搜索结果': 'Results',
    '输入地点名称，中英文均可': 'Type a place name',
    '交换起终点': 'Swap', '交换第二人起终点': 'Swap person 2',
    '选择起点': 'Choose origin', '选择终点': 'Choose destination',
    '选择第二人起点': 'Choose person 2 origin',
    '选择第二人终点': 'Choose person 2 destination',
    '时间预算': 'Time budget', '单人': 'Solo', '双人': 'Duo',
    '规划': 'Route', '清除': 'Clear', '单人规划': 'Solo planning',
    '双人规划': 'Duo planning', '路线结果': 'Route results',
    '点击卡片切换主选方案': 'Click a card to switch',

    /* 求解提示 */
    '路网数据加载中，请稍候…': 'Loading road network…',
    '求解模块未加载': 'Solver not loaded',
    '无可行路径': 'No feasible path',
    '第二人起终点不在路网中': 'Person 2 endpoints are not in the network',
    '预算内无可行路线 · 试试调大限时': 'No route within budget · try a longer limit',
    '预算内无可行路线': 'No route within budget',
    '起终点不在路网中': 'Endpoints are not in the network',
    '双人起终点不在路网中': 'Duo endpoints are not in the network',
    '暂无路径': 'No paths yet',
    '选好起终点后点「规划」，即时求解。': 'Choose endpoints, then click Route to solve instantly.',
    '请先规划': 'Plan first',

    /* 方案卡片 */
    '最快会合': 'Fastest meetup', '最幸福': 'Happiest', '均衡': 'Balanced',
    '最快': 'Fastest', '唯一最优': 'Unique optimum',
    '幸福度': 'Happiness', '总 H': 'Total H',
    '共处': 'Together', '共走': 'Walking together', '限时': 'Time limit',
    '未命名方案': 'Unnamed route', '(未命名)': '(Unnamed)',

    /* 维度 / 类型 */
    '风景': 'Scenery', '舒适': 'Comfort',
    '学习': 'Study', '餐饮': 'Food', '运动': 'Sport',
    '住宿': 'Dorm', '生活': 'Life', '其他': 'Other',
    '名称': 'Name', '节点': 'Node', '删除': 'Delete',

    /* 开发编辑器 */
    '复制 JSON': 'Copy JSON', '下载': 'Download',
    '撤销上点': 'Undo vertex', '完成路径': 'Finish path', '放弃': 'Discard',
    '导出 OR 图': 'Export OR graph',
    '开发模式': 'Editor', '地点': 'Points', '路径': 'Paths',
    '草稿是空的': 'Draft is empty',
    '没有正在绘制的草稿': 'No draft in progress',
    '已放弃草稿': 'Draft discarded',
    '至少需要 2 个顶点才能完成路径': 'At least 2 vertices are needed',
    '尚未开始 · 单击地图落下第一个点': 'Not started · click the map to drop the first point',
    '已完成路径': 'Path completed', '已选中路径': 'Path selected',
    '已复制': 'Copied', '复制失败，请用「下载」': 'Copy failed · use Download',
    '已清空': 'Cleared', '已清空全部路径': 'All paths cleared',
    '二次编辑': 'Re-edit', '这里已经有点了': 'A point already exists here',
    '已落点': 'Point dropped', '已撤销上一顶点': 'Vertex removed',
    '单击地图': 'Click the map', '草稿顶点': 'Draft vertex',
    '还没有点 · 单击地图开始落点': 'No points yet · click the map to start',
    '还没有路径 · 切到本页签后单击地图加点': 'No paths yet · click the map to draw',
    '还没有地点数据': 'No places yet', '没有找到': 'No matches',
    '附近没有地点': 'No nearby places', '未选择地点': 'Nothing selected',
    '已选择': 'Selected', '找到': 'Found',
    '单击地图落点 · 坐标即 assets/map.jpg 原始像素':
      'Click to drop a point · coordinates are pixels of assets/map.jpg',
    '单击地图依序加点，橙色虚线为草稿；完成后填 time / 风景 / 舒适':
      'Click to add vertices · the orange dashed line is the draft · then fill in time / scenery / comfort',
    'Happiness 维度权重 Weights': 'Happiness dimension weights',
    'Happiness 维度权重': 'Happiness dimension weights',
    '风景 Scenery 权重': 'Scenery weight',
    '舒适 Comfort 权重': 'Comfort weight',
    '融洽 Harmony 权重': 'Harmony weight'
  };

  /* POI 名称取自数据的 nameEn（不手翻地名） */
  var poiCache = null;
  function poiNames() {
    if (poiCache) return poiCache;
    try {
      var ps = global.NavApp && global.NavApp.getPois && global.NavApp.getPois();
      if (ps && ps.length) {
        var m = {};
        for (var i = 0; i < ps.length; i++) {
          if (ps[i] && ps[i].name) m[ps[i].name] = ps[i].nameEn || '';
        }
        poiCache = m;
        return m;
      }
    } catch (e) { /* NavApp 尚未初始化 */ }
    return null;
  }

  /* 带数字 / 拼接的复合文案：正则 → English（特殊的放前面） */
  var RULES = [
    { re: /^✓ 人[12](起点|终点)[12]?已设为$/, en: 'Origin/destination set to' },
    { re: /^已 1 个顶点/, en: '1 vertex · add at least one more' },
    { re: /^已 \d+ 个顶点 · 继续单击加点/, en: 'keep clicking, or finish the path' },
    { re: /^已 \d+ 个顶点/, en: 'vertices placed' },
    { re: /^已完成路径/, en: 'Path completed · auto-named by snapped points' },
    { re: /^已选中路径/, en: 'Path selected · edit in the row below' },
    { re: /^已复制/, en: 'Copied to clipboard' },
    { re: /^清空全部/, en: 'Clear all — this cannot be undone' },
    { re: /^已清空/, en: 'Cleared' },
    { re: /^草稿顶点/, en: 'Draft vertex' },
    { re: /^已落点/, en: 'Point dropped' },
    { re: /^已撤销上一顶点/, en: 'Vertex removed' },
    { re: /^找到\s*\d+\s*处地点/, en: 'places found · sorted by distance' },
    { re: /^以选点为中心/, en: 'Centered on pick · radius' },
    { re: /^限时/, en: 'Time limit' },
    { re: /^Pareto 非支配解集/, en: 'Pareto non-dominated set · pick any' },
    { re: /^Pareto 方案/, en: 'Pareto option' },
    { re: /^方案 \d+/, en: 'Option' },
    { re: /^总幸福度/, en: 'Total happiness' },
    { re: /^共走/, en: 'Walking together' },
    { re: /^H1 /, en: 'Person 1 / Person 2 · together' },
    { re: /^· 共处/, en: '· Together' },
    { re: /^路网节点/, en: 'Graph node' },
    { re: /^选好起终点后点/, en: 'Choose endpoints, then click Route' },
    { re: /^给 index\.html/, en: 'Open ?edit=1 to drop points' },
    { re: /^与好友的关系/, en: 'Bond with your companion (0–10)' },
    { re: /^独行口径/, en: 'Solo happiness index' },
    { re: /^参考值：规划时/, en: 'Reference: H if both walk this edge' },
    { re: /^\d+ 条路径已按新权重重算幸福度/, en: 'paths recalculated with new weights' },
    { re: /^\d+ 条路径/, en: 'paths' },
    { re: /^\d+ 条路线/, en: 'routes' },
    { re: /^\d+ 个地点/, en: 'places' },
    { re: /^\d+ 条边 \//, en: 'edges /' },
    { re: /^\d+ 个连通节点/, en: 'connected nodes' },
    { re: /^\d+ 条提示/, en: 'warnings' },
    { re: /^条提示见/, en: 'warnings in meta.warnings' },
    { re: /^个地点，可直接/, en: 'places · edit and export' },
    { re: /^条路径，可直接/, en: 'paths · edit and export' },
    { re: /^\d+ 点 · \d+ 路/, en: 'points · paths' },
    { re: /^· 点击「规划/, en: '· click Route to see results' },
    { re: /^· 请继续/, en: '· choose the remaining endpoints' },
    { re: /^暂无路径/, en: 'No paths yet · draw with ?edit=1' },
    /* 带数字的复合文案：译文里要保留数字，用函数生成 */
    { re: /^全部地点 All places · \d+ 处$/,
      en: function (s) { return s.replace(/^全部地点 All places · (\d+) 处$/, 'All places · $1 found'); } },
    { re: /^\d+\s*点$/,
      en: function (s) { return s.replace(/^(\d+)\s*点$/, '$1 pts'); } },
    { re: /^找到\s*\d+\s*处地点/,
      en: function (s) { return s.replace(/^找到\s*(\d+)\s*处地点/, '$1 places found') + ' · sorted by distance'; } }
  ];

  /* 纯英文的技术字段行 → 中文 */
  var EN_RULES = [
    { re: /^r\d+ · happiness/, zh: '路线 · 幸福度 · 时间' }
  ];

  /* 独立纯英文文案 → 中文 */
  var EN = {
    'min': '分钟', 'm': '米', 'english': '英文', 'name': '名称',
    'time': '时间', 'node': '节点', 'h': '幸福度',
    'study': '学习', 'food': '餐饮', 'sport': '运动',
    'dorm': '住宿', 'life': '生活', 'other': '其他',
    '≈75 m': '约 75 米', '≈150 m': '约 150 米', '≈300 m': '约 300 米',
    'solo': '单人', 'duo': '双人', 'route': '规划', 'clear': '清除',
    'reset': '重置', 'select': '选择', 'close': '关闭',
    'origin': '起点', 'destination': '终点', 'search': '搜索',
    'routes': '路线方案', 'personalize': '个性化', 'editor': '开发模式',
    'points': '地点', 'paths': '路径', 'download': '下载',
    'discard': '放弃', 'radius': '检索半径', 'results': '搜索结果',
    'happiness': '幸福度', 'together': '共处', 'scenery': '风景',
    'comfort': '舒适', 'balanced': '均衡', 'fastest': '最快',
    'more details': '更多详情'
  };

  /* 这些拉丁词只是单位 / 缩写 / 术语，出现它们不代表「已有英文译文」 */
  var TERMS = /^(min|m|h|h1|h2|poi|or|ai|json|dp|svg|css|id|http|https|pareto|graphnode|happiness|time|ws|wc|alpha|edit|url|px|em|t0|s1|s2|w|c|t|sigma|max)$/i;

  /* 完全不处理的节点 */
  var NO_TEXT_SEL = 'script, style, svg, noscript, template, .i18n-sub';

  /* 英文副标题元素：中文模式隐藏、英文模式显示（文本由本层接管） */
  var SUB_EN_SEL = [
    '.win__title-en', '.prefs-intro__en', '.prefs-row__en',
    '.poi-capsule__en', '.search-item__en', '.pick-item__en',
    '.picker__title-en', '.picker-tab__en', '.picker__hint-en'
  ].join(',');

  /* 中文主标题 / 名称容器：旁边有英文副标题，英文模式让位给它 */
  var PAIR_ZH_SEL = [
    '.win__title', '.prefs-intro', '.prefs-row__label',
    '.poi-capsule__zh', '.search-item__name', '.pick-item__name',
    '.picker__title', '.picker-tab', '.picker__hint'
  ].join(',');

  /* 含地名的路径链 / OD：英文模式下把地名换成数据里的 nameEn */
  var NAME_DATA_SEL = '.solo-card__path, .routes-summary__od';

  /* 纯数值 / 坐标 / 距离：两种语言都原样 */
  var DATA_SEL = [
    '.picker-row__idx', '.prefs-row__val',
    '.solo-card__rank', '.pick-item__dist', '.search-item__dist',
    '.route-card__nums strong'
  ].join(',');

  var ATTRS = ['title', 'aria-label', 'placeholder', 'alt'];

  /* ---------------- 2. 判定与翻译 ---------------- */

  function hasCJK(s) { return /[\u4e00-\u9fff]/.test(s); }

  function hasRealEnglish(s) {
    var words = s.match(/[A-Za-z]{3,}/g) || [];
    for (var i = 0; i < words.length; i++) {
      if (!TERMS.test(words[i])) return true;
    }
    return false;
  }

  function isSymbolOnly(s) {
    return /^[\d\s#.≈→／·:：+\-—×✓%()（）\/\\|,，。…'"`*\[\]{}=<>@$~^&]+$/.test(s)
      || /^[A-Za-z]\s*[\d.]+([·/][\d.\sA-Za-z]*)?$/.test(s);
  }

  function lookupZh(s) {
    if (ZH[s]) return ZH[s];
    var pm = poiNames();
    if (pm && Object.prototype.hasOwnProperty.call(pm, s)) return pm[s] || null;
    for (var i = 0; i < RULES.length; i++) {
      if (RULES[i].re.test(s)) {
        return typeof RULES[i].en === 'function' ? RULES[i].en(s) : RULES[i].en;
      }
    }
    return null;
  }

  /* 把一段文本里出现的 POI 中文名换成数据自带的英文名（长名优先）。
     只换「前后不紧邻中文」的完整出现：否则 "音乐学院" 会把无译名的
     "音乐学院站" 切成半英半中的 "School of Music站"。没译名的保留原名。 */
  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function poiReplace(s) {
    // 「经 N 个中继点」是隐藏中继点导致同文字路线时的区分标注，同样需要英译
    s = s.replace(/（经\s*(\d+)\s*个中继点）/g, '(via $1 relay nodes)');
    var pm = poiNames();
    if (!pm) return s;
    var names = Object.keys(pm).sort(function (a, b) { return b.length - a.length; });
    var out = s;
    for (var i = 0; i < names.length; i++) {
      var name = names[i], en = pm[name];
      if (!en) continue;
      out = out.replace(new RegExp(escapeRe(name), 'g'), function (match, offset, str) {
        var before = offset > 0 ? str.charAt(offset - 1) : '';
        var after = str.charAt(offset + match.length) || '';
        if (/[\u4e00-\u9fff]/.test(before) || /[\u4e00-\u9fff]/.test(after)) return match;
        return en;
      });
    }
    return out;
  }

  /* 文本里是否含有「数据里没有英文名」的 POI 名：这类专有名词两种语言都保留原文，
     不算漏译（地图应用对无官方译名的路口/站点通常也保留原名）。 */
  function hasUntranslatedPoi(s) {
    var pm = poiNames();
    if (!pm) return false;
    var keys = Object.keys(pm);
    for (var i = 0; i < keys.length; i++) {
      if (!pm[keys[i]] && s.indexOf(keys[i]) >= 0) return true;
    }
    return false;
  }

  function lookupEn(s) {
    var key = s.toLowerCase();
    if (EN[key]) return EN[key];
    for (var k = 0; k < EN_RULES.length; k++) {
      if (EN_RULES[k].re.test(s)) return EN_RULES[k].zh;
    }
    return null;
  }

  /* 「中文 English」并排 → 拆成单语两份；拆不了返回 null */
  function splitPair(s) {
    /* 「教学楼A」这类以字母结尾的完整 POI 名不是双语并排，
       不能拆成「教学楼 / A」——否则英文模式导航栏只剩字母。
       有 nameEn 时交给 zhPair 用数据里的全名。 */
    var pm = poiNames();
    if (pm && Object.prototype.hasOwnProperty.call(pm, s) && pm[s]) return null;
    var last = -1;
    for (var i = s.length - 1; i >= 0; i--) {
      if (/[\u4e00-\u9fff]/.test(s.charAt(i))) { last = i; break; }
    }
    if (last < 0) return null;
    var m = /[A-Za-z]/.exec(s.slice(last + 1));
    if (!m) return null;
    var cut = last + 1 + m.index;
    var zh = s.slice(0, cut).trim().replace(/[\s·・/、,，]+$/, '');
    var en = s.slice(cut).trim();
    if (!zh || !en) return null;
    if (hasRealEnglish(zh)) return null;   /* 英文在前（如 Pareto 方案）不拆 */
    /* 尾部只是缩写术语（复制 JSON / 总 H / 导出 OR 图）时不拆，交给精确词典，
       否则中文模式会把 "JSON"/"H" 吃掉，变成 "复制"/"总"。 */
    if (/^[A-Za-z0-9]+$/.test(en) && TERMS.test(en)) return null;
    return { zh: zh, en: en };
  }

  function matches(el, sel) {
    return !!(el && el.nodeType === 1 && el.matches && el.matches(sel));
  }

  /* 中文主标题旁边是否有「内容非空」的英文副标题元素。
     不能只看元素存在：部分 POI 没有 nameEn，副标题是空 span；
     也不能只看 textContent：中文模式下副标题文本已被本层清空。
     优先读文本节点缓存的原文 _biRaw，尚未扫描到时退回 textContent。 */
  function hasPairedEn(p) {
    var e = null;
    if (p && p.querySelector) e = p.querySelector(SUB_EN_SEL);
    if (!e && p && p.parentElement && p.parentElement.querySelector) {
      e = p.parentElement.querySelector(SUB_EN_SEL);
    }
    if (!e) return false;
    var t = e.firstChild;
    if (t && t._biRaw !== undefined) return !!t._biRaw.trim();
    return !!(e.textContent && e.textContent.trim());
  }

  /** 中文文案 → 英文：精确词典 / 规则 / 地名替换；拿不到译文的专有名词标记 proper */
  function zhPair(s) {
    var en = lookupZh(s);
    if (!en) {
      var rep = poiReplace(s);
      if (rep !== s) en = rep;
    }
    if (!en) en = s;
    return { zh: s, en: en, proper: hasCJK(en) && hasUntranslatedPoi(s) };
  }

  /** 由「业务原文」计算 {zh, en}。node 只有 parentElement 被用到，属性也复用此函数。 */
  function translations(s, p) {
    if (matches(p, SUB_EN_SEL)) return { zh: '', en: s };
    if (matches(p, PAIR_ZH_SEL)) {
      return hasPairedEn(p) ? { zh: s, en: '' } : zhPair(s);
    }
    if (matches(p, NAME_DATA_SEL)) {
      var e = poiReplace(s);
      return { zh: s, en: e, proper: hasCJK(e) && hasUntranslatedPoi(s) };
    }
    if (matches(p, DATA_SEL)) return { zh: s, en: s };

    var pair = splitPair(s);
    if (pair) return pair;

    if (hasCJK(s)) return zhPair(s);
    if (isSymbolOnly(s)) return { zh: s, en: s };
    return { zh: lookupEn(s) || s, en: s };
  }

  /* ---------------- 3. 语言状态 ---------------- */

  var lang = 'zh';
  try {
    var saved = global.localStorage && global.localStorage.getItem(STORE_KEY);
    if (saved === 'en' || saved === 'zh') lang = saved;
  } catch (e) { /* file:// 下可能禁用存储 */ }

  var textNodes = [];
  var attrEls = [];
  var applying = false;

  function current(pair) { return lang === 'en' ? pair.en : pair.zh; }

  /* ---------------- 4. DOM 处理 ---------------- */

  function applyText(node) {
    if (!node || node.nodeType !== 3) return;
    var p = node.parentElement;
    if (!p || matches(p, NO_TEXT_SEL)) return;
    if (p.closest && p.closest('[data-i18n-keep]')) return;  /* 语言按钮本身 */

    var raw = node.nodeValue;
    var lead = (raw.match(/^\s*/) || [''])[0];
    var trail = (raw.match(/\s*$/) || [''])[0];
    var s = raw.trim();
    /* 当前语言下这个节点可能是空的（中文模式的英文副标题 / 英文模式的中文主标题）。
       仍要按 _biRaw 重建缓存并应用，否则 refresh() 之后切换语言它就永远是空。 */
    if (!s && node._biRaw === undefined) return;

    if (node._biRaw === undefined) {
      node._biRaw = s;
      node._biLead = lead;
      node._biTrail = trail;
    }
    if (!node._bi) {
      node._bi = translations(node._biRaw, p);
      textNodes.push(node);
    }
    var val = node._biLead + current(node._bi) + node._biTrail;
    if (node.nodeValue !== val) node.nodeValue = val;
  }

  function applyAttrs(el) {
    if (!el || el.nodeType !== 1 || !el.getAttribute) return;
    if (el.hasAttribute && el.hasAttribute('data-i18n-keep')) return;
    if (!el._biAttrs) { el._biAttrs = {}; attrEls.push(el); }
    ATTRS.forEach(function (attr) {
      var cur = el.getAttribute(attr);
      if (cur == null || cur === '') return;
      var storeKey = 'data-bi-o-' + attr;
      var orig = el.getAttribute(storeKey);
      if (orig === null) { orig = cur; el.setAttribute(storeKey, orig); }
      if (!el._biAttrs[attr]) el._biAttrs[attr] = translations(orig.trim(), el);
      var pair = el._biAttrs[attr];
      var lead = (orig.match(/^\s*/) || [''])[0];
      var trail = (orig.match(/\s*$/) || [''])[0];
      var val = lead + current(pair) + trail;
      if (el.getAttribute(attr) !== val) el.setAttribute(attr, val);
    });
  }

  function scan(root) {
    if (!root) return;
    if (root.nodeType === 3) { applyText(root); return; }
    if (root.nodeType !== 1) return;
    if (root.closest && root.closest('[data-i18n-keep]')) return;

    applyAttrs(root);
    if (root.querySelectorAll) {
      var els = root.querySelectorAll('*');
      for (var i = 0; i < els.length; i++) applyAttrs(els[i]);
    }
    if (matches(root, NO_TEXT_SEL)) return;

    var tw = doc.createTreeWalker(root, 4 /* SHOW_TEXT */, null, false);
    var n;
    while ((n = tw.nextNode())) applyText(n);
  }

  /* ---------------- 5. 自检 ---------------- */

  /** 列出英文模式仍会显示中文（或中文模式仍显示英文且无译文）的文案 */
  function audit() {
    var out = [];
    function push(langTag, s, where) {
      out.push({ lang: langTag, text: String(s).slice(0, 90), where: where || '' });
    }
    textNodes.forEach(function (n) {
      if (!n.isConnected || !n._bi) return;
      var c = n._bi;
      var where = (n.parentElement && (n.parentElement.getAttribute('class') || '')) || '';
      if (hasCJK(c.en) && !c.proper) push('en-mode-still-zh', c.en, where);
      if (c.zh === c.en && hasRealEnglish(c.zh) && !hasCJK(c.zh)) push('zh-mode-still-en', c.zh, where);
    });
    attrEls.forEach(function (el) {
      if (!el.isConnected || !el._biAttrs) return;
      Object.keys(el._biAttrs).forEach(function (a) {
        var c = el._biAttrs[a];
        if (hasCJK(c.en) && !c.proper) push('en-mode-still-zh', c.en, el.getAttribute('class') + '@' + a);
      });
    });
    return out;
  }

  /* ---------------- 6. 切换 / 安装 ---------------- */

  function syncButton() {
    var btn = doc.getElementById('btn-lang');
    if (!btn) return;
    /* 圆形按钮只显示「点它会切到的那一种语言」：中文模式 → EN，英文模式 → 中。
       按钮带 data-i18n-keep，不参与翻译；applying 防止观察器把标签当业务文案重算。 */
    var label = lang === 'en' ? '中' : 'EN';
    var hint = lang === 'en'
      ? '切换到中文 Switch to Chinese'
      : '切换到英文 Switch to English';
    applying = true;
    if (btn.textContent !== label) btn.textContent = label;
    btn.setAttribute('data-lang', lang);
    btn.setAttribute('aria-pressed', lang === 'en' ? 'true' : 'false');
    btn.setAttribute('title', hint);
    btn.setAttribute('aria-label', hint);
    applying = false;
  }

  function applyAll() {
    applying = true;
    textNodes = textNodes.filter(function (n) { return n.isConnected; });
    attrEls = attrEls.filter(function (el) { return el.isConnected; });
    textNodes.forEach(function (n) {
      if (!n._bi) return;
      var val = n._biLead + current(n._bi) + n._biTrail;
      if (n.nodeValue !== val) n.nodeValue = val;
    });
    attrEls.forEach(function (el) {
      if (!el._biAttrs) return;
      Object.keys(el._biAttrs).forEach(function (a) {
        var orig = el.getAttribute('data-bi-o-' + a);
        if (orig == null) return;
        var lead = (orig.match(/^\s*/) || [''])[0];
        var trail = (orig.match(/\s*$/) || [''])[0];
        var val = lead + current(el._biAttrs[a]) + trail;
        if (el.getAttribute(a) !== val) el.setAttribute(a, val);
      });
    });
    applying = false;
  }

  function setLang(next) {
    lang = (next === 'en') ? 'en' : 'zh';
    try { global.localStorage && global.localStorage.setItem(STORE_KEY, lang); } catch (e) {}
    if (doc.documentElement) {
      doc.documentElement.setAttribute('data-lang', lang);
      doc.documentElement.setAttribute('lang', lang === 'en' ? 'en' : 'zh-CN');
    }
    applyAll();
    syncButton();
    if (global.NavI18n) global.NavI18n.onChange && global.NavI18n.onChange(lang);
    return lang;
  }

  function toggle() { return setLang(lang === 'zh' ? 'en' : 'zh'); }

  /** 重算译文（POI 名 / 词典热更新后），保留业务原文 _biRaw，不会把译文当原文 */
  function refresh() {
    poiCache = null;
    textNodes.forEach(function (n) { delete n._bi; });
    attrEls.forEach(function (el) { delete el._biAttrs; });
    textNodes.length = 0;
    attrEls.length = 0;
    scan(doc.body || doc.documentElement);
  }

  var mo = null;
  function install() {
    if (!doc.documentElement) return;
    doc.documentElement.setAttribute('data-lang', lang);
    doc.documentElement.setAttribute('lang', lang === 'en' ? 'en' : 'zh-CN');

    var btn = doc.getElementById('btn-lang');
    if (btn && !btn._biBound) {
      btn._biBound = true;
      btn.addEventListener('click', toggle);
    }
    syncButton();
    scan(doc.body || doc.documentElement);

    if (mo) return;
    mo = new MutationObserver(function (muts) {
      if (applying) return;
      for (var i = 0; i < muts.length; i++) {
        var m = muts[i];
        if (m.type === 'characterData') {
          var n = m.target;
          if (n.nodeType !== 3 || !n._bi) { scan(n); continue; }
          var zhFull = n._biLead + n._bi.zh + n._biTrail;
          var enFull = n._biLead + n._bi.en + n._biTrail;
          if (n.nodeValue !== zhFull && n.nodeValue !== enFull) {
            /* 业务写入了新文案：更新原文并重算 */
            var raw = n.nodeValue;
            n._biRaw = raw.trim();
            n._biLead = (raw.match(/^\s*/) || [''])[0];
            n._biTrail = (raw.match(/\s*$/) || [''])[0];
            delete n._bi;
            applyText(n);
          }
          continue;
        }
        if (!m.addedNodes) continue;
        for (var j = 0; j < m.addedNodes.length; j++) scan(m.addedNodes[j]);
      }
    });
    mo.observe(doc.documentElement, { childList: true, subtree: true, characterData: true });

    /* NavApp 稍后才把 POI 数据挂上来，重算一次让地名也能拿到 nameEn */
    global.setTimeout(refresh, 150);
    global.setTimeout(refresh, 900);
    global.addEventListener && global.addEventListener('load', refresh);
  }

  global.NavI18n = {
    version: '2.1',
    lang: function () { return lang; },
    setLang: setLang,
    toggle: toggle,
    refresh: refresh,
    audit: audit,
    resolve: function (s) { return translations(String(s || '').trim(), null); },
    onChange: null
  };

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', install);
  } else {
    install();
  }
})(window);
