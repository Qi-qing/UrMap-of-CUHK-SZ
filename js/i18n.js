/* =========================================================================
 * i18n.js —— 界面文案「中英双语全覆盖」
 * -------------------------------------------------------------------------
 * 目标：界面上任何用户看得见的文字（静态 HTML、JS 动态渲染、tooltip、
 *       placeholder、aria-label）都同时有中文与英文，零遗漏。
 *
 * 做法：不改动各业务模块的字符串，而是在 DOM 层统一补一个「小字译文」：
 *   · 中文文案 → 后面插 <span class="i18n-sub">English</span>
 *   · 英文文案 → 后面插 <span class="i18n-sub">中文</span>
 *   · 已经中英并排的（源码里手写好的）→ 原样跳过
 * 用 MutationObserver 监听 childList / characterData，动态渲染的卡片、
 * 状态条、确认条、编辑器列表同样会被覆盖。
 *
 * 自检：控制台执行 NavI18n.audit() 返回仍未双语的可见文案；
 *       NavI18n.refresh() 可手动重扫全页。
 * ========================================================================= */
(function (global) {
  'use strict';

  var doc = global.document;

  /* ---------------- 1. 词典 ---------------- */

  /* 精确短语：中文 → English */
  var ZH = {
    /* 导航卡 / 起终点 */
    '人1': 'Person 1', '人2': 'Person 2',
    '起': 'Start', '终': 'End', '起2': 'Start 2', '终2': 'End 2',
    '起点': 'Origin', '终点': 'Destination',
    '起点 · 点击选择': 'Origin · click to choose',
    '终点 · 点击选择': 'Destination · click to choose',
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
    '出发前调整幸福度各项权重与融洽值——规划时两人同走的那段路取融洽值':
      'Tune happiness weights & harmony before departure',
    '重置为等权重': 'Reset to equal weights',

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
    '幸福度': 'Happiness', '总 H': 'Total H', 'AI 解释': 'AI explanation',
    '共处': 'Together', '共走': 'Walking together', '限时': 'Time limit',
    '未命名方案': 'Unnamed route', '(未命名)': '(Unnamed)',

    /* 维度 / 类型 */
    '风景': 'Scenery', '舒适': 'Comfort', '融洽': 'Harmony',
    '学习': 'Study', '餐饮': 'Food', '运动': 'Sport',
    '住宿': 'Dorm', '生活': 'Life', '其他': 'Other',
    '名称': 'Name', '节点': 'Node', '删除': 'Delete',

    /* 开发编辑器 */
    '复制 JSON': 'Copy JSON', '下载': 'Download', '清空': 'Clear',
    '撤销上点': 'Undo vertex', '完成路径': 'Finish path', '放弃': 'Discard',
    '导出 OR 图': 'Export OR graph',
    '开发模式': 'Editor',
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
    '已选择': 'Selected', '找到': 'Found'
  };

  /* POI 名称来自数据，用数据自带的 nameEn 补英文（不手翻地名） */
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

  /* 带数字 / 拼接的复合文案：正则 → English（按顺序，特殊的放前面） */
  var RULES = [
    /* 选点确认条：✓ 人1起点已设为 / ✓ 人2终点已设为 …（<strong> 打断前的文本节点） */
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
    { re: /^共处 \d/, en: 'Together · reference H' }
  ];

  /* 纯英文的技术字段行 → 中文（开发编辑器里的 id/happiness/time 摘要） */
  var EN_RULES = [
    { re: /^r\d+ · happiness/, zh: '路线 · 幸福度 · 时间' }
  ];

  /* 独立纯英文文案 → 中文（多数英文副标题已有中文主标题，见 SKIP_TEXT_SEL） */
  var EN = {
    'min': '分钟', 'm': '米', 'english': '英文', 'name': '名称',
    'time': '时间', 'node': '节点', 'h': '幸福度',
    'study': '学习', 'food': '餐饮', 'sport': '运动',
    'dorm': '住宿', 'life': '生活', 'other': '其他',
    '≈75 m': '约 75 米', '≈150 m': '约 150 米', '≈300 m': '约 300 米'
  };

  /* 这些拉丁词只是单位 / 缩写 / 术语，出现它们不代表「已有英文译文」 */
  var TERMS = /^(min|m|h|h1|h2|poi|or|ai|json|dp|svg|css|id|http|https|pareto|graphnode|happiness|time|ws|wc|alpha|edit|url|px|em|t0|s1|s2|w|c|t|sigma|max)$/i;

  /* 文本节点父元素属于这些容器时跳过：它们本身已是「中文主 + 英文副」的排版 */
  var SKIP_TEXT_SEL = [
    'script', 'style', 'svg', 'noscript', 'template', '.i18n-sub',
    '.win__title', '.win__title-en', '.prefs-row__label', '.prefs-row__en',
    '.prefs-intro', '.prefs-intro__en', '.poi-capsule__en',
    '.picker__title', '.picker__title-en', '.picker-tab', '.picker-tab__en',
    '.picker__hint', '.picker__hint-en',
    '.picker-empty', '.search-empty', '.search-hint', '.pick-empty',
    '.search-item__en', '.pick-item__en'
  ].join(',');

  /* 数据类容器：POI 名、路径链、纯数值——是内容不是界面文案，不强行翻译 */
  var DATA_SEL = [
    '.poi-capsule__zh', '.search-item__name', '.pick-item__name',
    '.solo-card__path', '.routes-summary__od', '.nav-field__tag',
    '.picker-xy', '.picker-row__idx', '.prefs-row__val',
    '.solo-card__rank', '.nav-route__who', '.pick-item__dist',
    '.search-item__dist', '.route-card__nums strong'
  ].join(',');

  var ATTRS = ['title', 'aria-label', 'placeholder', 'alt'];

  /* ---------------- 2. 判定 ---------------- */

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

  /** 返回 {status:'bilingual'|'ok'|'skip'|'missing', en} */
  function resolve(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return { status: 'skip', en: '' };

    if (hasCJK(s)) {
      if (hasRealEnglish(s)) return { status: 'bilingual', en: '' };
      if (ZH[s]) return { status: 'ok', en: ZH[s] };
      var pm = poiNames();
      if (pm && Object.prototype.hasOwnProperty.call(pm, s)) {
        return pm[s] ? { status: 'ok', en: pm[s] } : { status: 'skip', en: '' };
      }
      for (var i = 0; i < RULES.length; i++) {
        if (RULES[i].re.test(s)) return { status: 'ok', en: RULES[i].en };
      }
      return { status: 'missing', en: '' };
    }

    if (isSymbolOnly(s)) return { status: 'skip', en: '' };
    var key = s.toLowerCase();
    if (EN[key]) return { status: 'ok', en: EN[key] };
    for (var k = 0; k < EN_RULES.length; k++) {
      if (EN_RULES[k].re.test(s)) return { status: 'ok', en: EN_RULES[k].zh };
    }
    return { status: 'missing', en: '' };
  }

  /* ---------------- 3. DOM 处理 ---------------- */

  function matches(el, sel) {
    return !!(el && el.nodeType === 1 && el.matches && el.matches(sel));
  }

  function applyAttrs(el) {
    if (!el || el.nodeType !== 1 || !el.getAttribute) return;
    ATTRS.forEach(function (attr) {
      var cur = el.getAttribute(attr);
      if (cur == null || cur === '') return;
      var storeKey = 'data-bi-o-' + attr;
      var orig = el.getAttribute(storeKey);
      if (orig === null) { orig = cur; el.setAttribute(storeKey, orig); }
      var r = resolve(orig);
      var target = r.status === 'ok' ? orig + ' ' + r.en : orig;
      if (el.getAttribute(attr) !== target) el.setAttribute(attr, target);
    });
  }

  function findSub(node) {
    var n = node.nextSibling;
    if (n && n.nodeType === 1 && n.classList && n.classList.contains('i18n-sub')) return n;
    return null;
  }

  function applyText(node) {
    if (!node || node.nodeType !== 3) return;
    var s = node.nodeValue.trim();
    if (!s) return;
    var p = node.parentElement;
    if (!p) return;
    if (matches(p, SKIP_TEXT_SEL)) return;

    var r = resolve(s);
    var sub = findSub(node);

    if (r.status !== 'ok') {
      if (sub) sub.parentNode.removeChild(sub);
      return;
    }
    if (sub && sub.getAttribute('data-bi') === s && sub.textContent === r.en) return;
    if (sub) sub.parentNode.removeChild(sub);

    var span = doc.createElement('span');
    span.className = 'i18n-sub';
    span.setAttribute('data-bi', s);
    span.textContent = r.en;
    if (node.nextSibling) p.insertBefore(span, node.nextSibling);
    else p.appendChild(span);
  }

  function scan(root) {
    if (!root) return;
    if (root.nodeType === 3) { applyText(root); return; }
    if (root.nodeType !== 1) return;

    applyAttrs(root);
    if (root.querySelectorAll) {
      var els = root.querySelectorAll('*');
      for (var i = 0; i < els.length; i++) applyAttrs(els[i]);
    }
    if (matches(root, SKIP_TEXT_SEL)) return;

    var tw = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */, null, false);
    var n;
    while ((n = tw.nextNode())) {
      if (n.parentElement && matches(n.parentElement, SKIP_TEXT_SEL)) continue;
      applyText(n);
    }
  }

  /* ---------------- 4. 自检 ---------------- */

  function isDataText(node, s) {
    var p = node.parentElement;
    if (p && matches(p, DATA_SEL)) return true;
    if (p && p.classList && p.classList.contains('nav-field__text') && !/点击选择/.test(s)) return true;
    if (/[→／]/.test(s) && !/(限时|方案|幸福|共处|路径|起点|终点|规划)/.test(s)) return true;
    return false;
  }

  function audit() {
    var out = [];
    if (!doc.body) return out;
    var tw = doc.createTreeWalker(doc.body, 4, null, false);
    var n;
    while ((n = tw.nextNode())) {
      var s = n.nodeValue.trim();
      if (!s) continue;
      if (matches(n.parentElement, SKIP_TEXT_SEL)) continue;
      var r = resolve(s);
      if (r.status === 'ok' || r.status === 'bilingual' || r.status === 'skip') continue;
      if (isDataText(n, s)) continue;
      if (r.status === 'missing' && !hasCJK(s) && isSymbolOnly(s)) continue;
      out.push({
        lang: hasCJK(s) ? 'zh-only' : 'en-only',
        text: s.slice(0, 90),
        where: (n.parentElement && (n.parentElement.getAttribute('class') || '')) || ''
      });
    }
    return out;
  }

  /* ---------------- 5. 安装 ---------------- */

  var mo = null;
  function install() {
    if (!doc.documentElement) return;
    scan(doc.body || doc.documentElement);
    if (mo) return;
    mo = new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var m = muts[i];
        if (m.type === 'characterData') { scan(m.target); continue; }
        if (!m.addedNodes) continue;
        for (var j = 0; j < m.addedNodes.length; j++) scan(m.addedNodes[j]);
      }
    });
    mo.observe(doc.documentElement, { childList: true, subtree: true, characterData: true });
  }

  global.NavI18n = {
    version: '1.0',
    refresh: function () { scan(doc.body); },
    audit: audit,
    resolve: resolve
  };

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', install);
    scan(doc.documentElement);
  } else {
    install();
  }
})(window);
