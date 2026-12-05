/* =========================================================================
 * app.js —— 入口：全局状态 / 主题切换 / 事件装配 / window.NavApp
 * -------------------------------------------------------------------------
 * 依赖（按 index.html 的加载顺序）：
 *   NavMap(map.js) / Menu(menu.js) / Windows(windows.js) /
 *   Pois(pois.js) / RouteLayer(routeLayer.js)
 *
 * 全局状态放在 state 里，并通过 NavApp.state 暴露，方便调试与后续扩展。
 * ========================================================================= */
(function (global) {
  'use strict';

  /* =======================================================================
   * 1. 兜底数据（已拆到 js/fallback-data.js）
   * -----------------------------------------------------------------------
   * 由 index.html 在 app.js 之前加载；file:// 下 fetch 被拦时兜底。
   * 数据源：data/pois.json / data/paths.json（经 scripts/sync_fallback.js 生成）
   * ==================================================================== */
  var FALLBACK_POIS = (global.FALLBACK_DATA && global.FALLBACK_DATA.pois) || { pois: [] };
  var FALLBACK_PATHS = (global.FALLBACK_DATA && global.FALLBACK_DATA.paths) || { paths: [] };
  /* 选点后定位到该 POI 时使用的缩放倍数（1 = 刚好铺满视口 cover） */
  var SELECT_ZOOM = 2;

  /* =======================================================================
   * 2. 全局状态
   * ==================================================================== */
  var state = {
    pois: [],            // 全量 POI
    paths: [],           // 全量路径（data/paths.json）
    nearby: [],          // 本次选点的临近 POI（按距离升序，最多 8 条）
    selectedPoiId: null, // 当前选中的 POI id（对应 graphNode 留给路径计算）
    pickOrigin: null,    // 本次右击的图片坐标（仅用于就近查询，不参与路径计算）
    pickRadius: null,    // 右键检索半径（图片像素；初始化时取 Pois.NEARBY_RADIUS）
    searchQuery: '',     // 搜索小窗当前关键词
    searchHits: [],      // 搜索命中（含空关键词时的全量）
    zoom: 1,             // 当前缩放倍数
    theme: 'light',      // 当前主题（'light' | 'dark'）
    dataSource: 'unknown'
  };

  /* =======================================================================
   * 3. 小工具
   * ==================================================================== */
  function $(id) { return document.getElementById(id); }

  /** 转义，避免 POI 名称中的特殊字符破坏 HTML 结构 */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /* =======================================================================
   * 4. 主题 Theme（v0.2.1 新增）
   * -----------------------------------------------------------------------
   * 规则：
   *   - 首次访问跟随系统 prefers-color-scheme
   *   - 点击右上角日/月按钮在 light/dark 间切换并写入 localStorage，刷新记住
   *   - 存储过偏好后不再跟随系统变化（用户说了算）
   *   - NavApp.setTheme('light'|'dark') / getTheme() 可编程调用
   * ==================================================================== */
  var THEME_KEY = 'navapp.theme';
  var themeMedia = null;      // prefers-color-scheme 的 matchMedia 对象

  function storedTheme() {
    try {
      var v = global.localStorage.getItem(THEME_KEY);
      return (v === 'light' || v === 'dark') ? v : null;
    } catch (e) {
      return null;   // 隐私模式等读不到 localStorage 时视为"无偏好"
    }
  }

  function applyTheme(theme, persist) {
    if (theme !== 'light' && theme !== 'dark') return;
    document.documentElement.setAttribute('data-theme', theme);
    state.theme = theme;
    if (persist) {
      try { global.localStorage.setItem(THEME_KEY, theme); } catch (e) { /* 忽略 */ }
    }
    // 路线颜色随主题 --primary 插值，切主题后重绘一次
    // （boot 首帧时 paths 尚未加载，state.paths.length 为 0，自然跳过）
    if (state.paths.length) renderPaths();
  }

  function setTheme(theme) {
    applyTheme(theme, true);
  }

  function getTheme() {
    return state.theme;
  }

  function toggleTheme() {
    setTheme(state.theme === 'dark' ? 'light' : 'dark');
  }

  function initTheme() {
    // 1) localStorage 里的显式偏好优先
    var saved = storedTheme();

    // 2) 否则跟随系统
    if (saved) {
      applyTheme(saved, false);
    } else {
      themeMedia = global.matchMedia
        ? global.matchMedia('(prefers-color-scheme: dark)')
        : null;
      applyTheme(themeMedia && themeMedia.matches ? 'dark' : 'light', false);

      // 未存储偏好期间，系统切换实时跟随（一旦用户点过按钮即不再跟随）
      if (themeMedia && themeMedia.addEventListener) {
        themeMedia.addEventListener('change', function (e) {
          if (!storedTheme()) applyTheme(e.matches ? 'dark' : 'light', false);
        });
      }
    }
  }

  /* =======================================================================
   * 5. 数据加载：优先 fetch，失败则用内嵌 fallback
   * ==================================================================== */
  function loadPois() {
    return fetch('data/pois.json', { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (json) {
        state.dataSource = 'fetch';
        var n = Pois.setData(json && json.pois ? json.pois : []);
        state.pois = Pois.getAll();
        console.info('[pois] 已从 data/pois.json 加载 ' + n + ' 个地点。' +
          (n === 0 ? '（当前为空，用 ?edit=1 打开标点模式批量落点）' : ''));
        return n;
      })
      .catch(function (err) {
        state.dataSource = 'fallback';
        var n = Pois.setData(FALLBACK_POIS.pois);
        state.pois = Pois.getAll();
        console.info(
          '%c[pois] fetch 失败（' + err.message + '），已启用内嵌 fallback 数据（' + n + ' 个地点）。\n' +
          '原因通常是 file:// 协议的安全限制，属预期行为；部署到 GitHub Pages 后会优先读取 data/pois.json。' +
          (n === 0 ? '\n注意：内嵌数据当前也为空，选点小窗会一直显示"附近没有地点"。' : ''),
          'color:#B45309'
        );
        return n;
      });
  }

  /* =======================================================================
   * 5b. 路线数据加载与渲染（v0.5 新增）
   * ==================================================================== */
  function loadPaths() {
    return fetch('data/paths.json', { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (json) {
        var n = NavPaths.setData(json && json.paths ? json.paths : []);
        state.paths = NavPaths.getAll();
        console.info('[paths] 已从 data/paths.json 加载 ' + n + ' 条路线。' +
          (n === 0 ? '（当前为空，?edit=1 的「路径」页签可绘制后导出）' : ''));
        return n;
      })
      .catch(function (err) {
        var n = NavPaths.setData(FALLBACK_PATHS.paths);
        state.paths = NavPaths.getAll();
        console.info(
          '%c[paths] fetch 失败（' + err.message + '），已启用内嵌 fallback 路线（' + n + ' 条）。' +
          'file:// 协议下属预期行为。',
          'color:#B45309'
        );
        return n;
      });
  }

  /**
   * 渲染路线层：常态不渲染正式路线（v0.8 规则）——普通模式地图上只有 POI
   * 与求解结果；paths 属于编辑数据，只在 ?edit=1 标点模式由 picker 接管绘制。
   * 这里仅清空让位，避免路网底图常态铺满、干扰求解结果辨识。
   */
  function renderPaths() {
    if (global.NavPicker && global.NavPicker.isActive && global.NavPicker.isActive()) return;
    RouteLayer.clear();
  }

  /* =======================================================================
   * 6c. 个性化小窗 Personalize：幸福度权重 + 全局融洽
   * -----------------------------------------------------------------------
   * 三项权重（风景/舒适/共处，0~1）+ 融洽（与好友的关系，0~10，
   * 多人路线规划时用：两人都走的那段路，共处分取融洽值）。
   * 拖动即重算全部路径的幸福度指数；编辑模式下路线颜色随之更新。
   * ==================================================================== */
  function renderPrefs() {
    var list = $('prefs-list');
    if (!list) return;

    var w = NavPaths.getWeights();
    var html = '';
    NavPaths.DIMS.forEach(function (d) {
      html +=
        '<div class="prefs-row">' +
          '<span class="prefs-row__label" title="' + esc(d.hint) + '">' +
            esc(d.zh) + '<span class="prefs-row__en">' + esc(d.en) + '</span>' +
          '</span>' +
          '<input class="prefs-row__slider" type="range" min="0" max="1" step="0.05"' +
            ' value="' + w[d.key] + '" data-wkey="' + d.key + '"' +
            ' aria-label="' + esc(d.zh) + ' ' + esc(d.en) + ' 权重">' +
          '<span class="prefs-row__val" data-wval="' + d.key + '">' +
            Number(w[d.key]).toFixed(2) +
          '</span>' +
        '</div>';
    });
    /* 融洽：全局属性（0~10），多人路线规划的自定义值 */
    html +=
      '<div class="prefs-row prefs-row--harmony">' +
        '<span class="prefs-row__label" title="与好友的关系（0~10）。规划时两人都走的那条路，共处分取该值；否则为 0">' +
          '融洽<span class="prefs-row__en">Harmony</span></span>' +
        '<input class="prefs-row__slider" type="range" min="0" max="10" step="0.5"' +
          ' value="' + NavPaths.getHarmony() + '" data-akey="harmony"' +
          ' aria-label="融洽 Harmony 与好友的关系">' +
        '<span class="prefs-row__val" data-aval="harmony">' +
          Number(NavPaths.getHarmony()).toFixed(1) +
        '</span>' +
      '</div>';
    list.innerHTML = html;
    updatePrefsSummary();
  }

  function updatePrefsSummary() {
    var el = $('prefs-summary');
    if (!el) return;
    el.textContent = state.paths.length
      ? state.paths.length + ' 条路径已按新权重重算幸福度'
      : '暂无路径 · ?edit=1 可绘制';
  }

  function onPrefsInput(ev) {
    var input = ev.target;
    if (!input || !input.getAttribute) return;

    /* 融洽滑杆（0~10，多人路线规划用） */
    var akey = input.getAttribute('data-akey');
    if (akey === 'harmony') {
      NavPaths.setHarmony(Number(input.value));
      state.paths = NavPaths.getAll();
      var aEl = document.querySelector('.prefs-row__val[data-aval="harmony"]');
      if (aEl) aEl.textContent = Number(input.value).toFixed(1);
      renderPaths();
      updatePrefsSummary();
      return;
    }

    /* 权重滑杆（0~1） */
    var key = input.getAttribute('data-wkey');
    if (!key) return;

    NavPaths.setWeight(key, Number(input.value));
    state.paths = NavPaths.getAll();

    var valEl = document.querySelector('.prefs-row__val[data-wval="' + key + '"]');
    if (valEl) valEl.textContent = Number(input.value).toFixed(2);

    renderPaths();
    updatePrefsSummary();
  }

  function resetPrefs() {
    NavPaths.resetWeights();
    state.paths = NavPaths.getAll();
    renderPrefs();
    renderPaths();
  }

  /* =======================================================================
   * 6. 临近地点小窗 Pick（右键检索周围位置）
   * ==================================================================== */
  /** 更新小窗顶部"已选状态"；未选中且有检索中心时显示检索概要 */
  function setPickStatus(poi) {
    var el = $('pick-status');
    if (!el) return;

    if (!poi) {
      el.classList.remove('is-selected');

      if (state.pickOrigin) {
        var meters = Math.round(state.pickRadius * Pois.METERS_PER_PX);
        el.innerHTML =
          '以选点为中心 · 检索半径 ≈ ' + meters + ' m' +
          '<span class="pick-status__node">' +
            (state.nearby.length
              ? '找到 ' + state.nearby.length + ' 处地点 · 按距离升序'
              : '附近没有地点 No nearby places') +
          '</span>';
        return;
      }

      el.textContent = '未选择地点 Nothing selected';
      return;
    }

    el.classList.add('is-selected');
    el.innerHTML =
      '已选择 Selected：<strong>' + esc(poi.name) +
      (poi.nameEn ? ' ' + esc(poi.nameEn) : '') + '</strong>' +
      '<span class="pick-status__node">路网节点 graphNode: ' +
      esc(poi.graphNode || '—') + '（用于路径匹配）</span>';
  }

  /** 高亮列表中对应的行 */
  function markActiveRow(id) {
    var rows = document.querySelectorAll('#pick-list .pick-item');
    for (var i = 0; i < rows.length; i++) {
      rows[i].classList.toggle('is-active', rows[i].getAttribute('data-poi-row') === id);
    }
  }

  /** 渲染临近列表（最多 8 条，含估算距离米数） */
  function renderPickList(hits) {
    var listEl = $('pick-list');
    if (!listEl) return;

    if (!hits || !hits.length) {
      listEl.innerHTML = '<p class="pick-empty">附近没有地点 No nearby places</p>';
      return;
    }

    var html = '';
    hits.forEach(function (p) {
      html +=
        '<div class="pick-item" data-poi-row="' + esc(p.id) + '">' +
          '<div class="pick-item__info">' +
            '<span class="pick-item__name">' + esc(p.name) + '</span>' +
            '<span class="pick-item__en">' + esc(p.nameEn) + '</span>' +
            '<span class="pick-item__type">' + esc(Pois.typeLabel(p.type)) + '</span>' +
          '</div>' +
          '<span class="pick-item__dist">≈ ' + Math.round(p.meters) + ' m</span>' +
          '<button class="btn-select" type="button" data-poi-id="' + esc(p.id) + '">' +
            '选择 Select' +
          '</button>' +
        '</div>';
    });
    listEl.innerHTML = html;
  }

  /* ---- 检索半径雷达圈（画在 #map-stage 里，图片坐标系） ---- */
  var pickRing = null;   // { el, dot, radius }

  /**
   * 在右击点画一圈"检索范围"雷达圈：
   *   - 几何（left/top/width/height）用图片像素，随地图缩放同步放大缩小，
   *     半径语义始终准确；
   *   - 边框粗细 / 中心点尺寸按 1/scale 反向补偿，屏幕上恒定；
   *   - ::after 的 sonar 扩散动画表达"正在检索"。
   */
  function renderPickRing(origin, radius) {
    removePickRing();

    var stage = document.getElementById('map-stage');
    if (!stage) return;

    var ring = document.createElement('div');
    ring.className = 'pick-ring';
    ring.setAttribute('aria-hidden', 'true');
    ring.style.left = (origin.x - radius) + 'px';
    ring.style.top = (origin.y - radius) + 'px';
    ring.style.width = (radius * 2) + 'px';
    ring.style.height = (radius * 2) + 'px';

    var dot = document.createElement('span');
    dot.className = 'pick-ring__dot';
    ring.appendChild(dot);

    stage.appendChild(ring);
    pickRing = { el: ring, dot: dot, radius: radius };
    syncPickRingScale(NavMap.getScale());
  }

  /** 地图变换回调驱动：线宽/中心点反向补偿，屏幕观感恒定 */
  function syncPickRingScale(s) {
    if (!pickRing) return;
    var k = (s && isFinite(s) && s > 0) ? s : 1;
    pickRing.el.style.setProperty('--ring-bw', (1.5 / k) + 'px');
    pickRing.dot.style.transform = 'translate(-50%, -50%) scale(' + (1 / k) + ')';
  }

  function removePickRing() {
    if (pickRing && pickRing.el.parentNode) {
      pickRing.el.parentNode.removeChild(pickRing.el);
    }
    pickRing = null;
  }

  /** 以当前 pickOrigin + pickRadius 执行一次临近检索（列表/标记/雷达圈/状态行全联动） */
  function runPickQuery() {
    var origin = state.pickOrigin;
    if (!origin) return;

    var hits = Pois.nearby(origin.x, origin.y, state.pickRadius);
    state.nearby = hits;

    // 常态不渲染：仅本次临近结果参与渲染
    Pois.setSelectedSilently(null);
    Pois.render(hits);

    renderPickList(hits);
    renderPickRing(origin, state.pickRadius);
    setPickStatus(null);
  }

  /**
   * 右键选点主流程（任何时刻可用，包括小窗打开时）：
   *   右击屏幕坐标 → 图片坐标 → 半径内临近 POI（按距离升序，最多 8 条）
   *   → 渲染毛玻璃胶囊标记 + 检索雷达圈 → 打开"临近地点"底部小窗
   *   → 若已有其他小窗打开，先关闭它再打开本小窗（Windows.open 内部互斥）
   * 注意：右击点本身只用于"找最近的 POI"，绝不参与路径计算；
   *       真正的路径计算入口是 POI 的 graphNode。
   */
  function openPickAt(screenPoint) {
    var origin = NavMap.screenToImage(screenPoint.x, screenPoint.y);

    state.pickOrigin = origin;
    state.selectedPoiId = null;

    // 先开窗再渲染：互斥关闭其他小窗时会清掉那扇窗的临时标记，
    // 若顺序颠倒，刚渲染的检索结果会被这次清理连带抹掉。
    Windows.open('win-pick');
    runPickQuery();
  }

  /** 选择一个 POI：高亮 + 顶部状态 + 地图定位（不涉及任何坐标运算逻辑） */
  function choosePoi(id) {
    var poi = Pois.select(id);
    if (!poi) return;

    // 导航流程开启时，选择地点只记起点/终点，不做地图定位、不参与路径计算
    // （与静态版 nav/js/app.js 行为对齐；缺这段会导致激活导航后选点"没反应"）
    if (global.NavFlow && NavFlow.isActive()) {
      NavFlow.pick(poi);
      return;
    }

    state.selectedPoiId = poi.id;
    setPickStatus(poi);
    markActiveRow(poi.id);

    // 把画面中心移到该 POI，并缩放至指定倍数
    NavMap.focusOn(poi.x, poi.y, SELECT_ZOOM);
  }

  /* =======================================================================
   * 6b. 地点搜索小窗 Search
   * ==================================================================== */
  var SEARCH_DEBOUNCE_MS = 120;   // 输入防抖
  var searchTimer = 0;
  var searchActive = -1;          // 键盘导航的活动行（-1 = 无）

  /** 关键词片段高亮：中英文字段都命中则各自包 <mark> */
  function highlightLabel(text, kw) {
    var s = esc(text);
    var k = esc(String(kw == null ? '' : kw).trim());
    if (!k) return s;

    var idx = s.toLowerCase().indexOf(k.toLowerCase());
    if (idx < 0) return s;
    return s.slice(0, idx) +
      '<mark class="search-hit">' + s.slice(idx, idx + k.length) + '</mark>' +
      s.slice(idx + k.length);
  }

  /** 渲染搜索结果列表（空关键词 = 全部地点；含空态提示） */
  function renderSearchList(hits, kw) {
    var listEl = $('search-list');
    if (!listEl) return;

    if (!state.pois.length) {
      listEl.innerHTML =
        '<p class="search-empty">还没有地点数据 No places yet' +
        '<span>给 index.html 加上 ?edit=1 打开标点模式，单击地图即可添加地点</span></p>';
      return;
    }

    if (!hits || !hits.length) {
      listEl.innerHTML =
        '<p class="search-empty">没有找到 No matches' +
        '<span>“' + esc(String(kw).trim()) + '”</span></p>';
      return;
    }

    var html = kw.trim()
      ? ''
      : '<p class="search-hint">全部地点 All places · ' + hits.length + ' 处</p>';

    hits.forEach(function (p) {
      html +=
        '<div class="search-item" role="option" aria-selected="false" data-poi-row="' + esc(p.id) + '">' +
          '<div class="search-item__info">' +
            '<span class="search-item__name">' + highlightLabel(p.name, kw) + '</span>' +
            (p.nameEn ? '<span class="search-item__en">' + highlightLabel(p.nameEn, kw) + '</span>' : '') +
            '<span class="search-item__type">' + esc(Pois.typeLabel(p.type)) + '</span>' +
          '</div>' +
          '<button class="btn-select" type="button" data-poi-id="' + esc(p.id) + '">' +
            '定位 Locate' +
          '</button>' +
        '</div>';
    });
    listEl.innerHTML = html;
  }

  /** 高亮/滚动到键盘导航的活动行 */
  function markSearchActive(idx) {
    searchActive = idx;
    var rows = document.querySelectorAll('#search-list .search-item');
    for (var i = 0; i < rows.length; i++) {
      var on = (i === idx);
      rows[i].classList.toggle('is-active', on);
      rows[i].setAttribute('aria-selected', on ? 'true' : 'false');
    }
    if (idx >= 0 && rows[idx] && rows[idx].scrollIntoView) {
      rows[idx].scrollIntoView({ block: 'nearest' });
    }
  }

  /** 执行一次搜索：列表 + 地图标记（搜索期间按需渲染命中点）+ 清空按钮显隐 */
  function runSearch(kw) {
    state.searchQuery = kw;
    state.searchHits = Pois.search(kw);

    renderSearchList(state.searchHits, kw);
    markSearchActive(state.searchHits.length ? 0 : -1);

    Pois.setSelectedSilently(null);
    Pois.render(state.searchHits);

    var clearBtn = $('search-clear');
    if (clearBtn) clearBtn.hidden = !String(kw).trim();
  }

  /** 搜索结果选中：高亮行 + 地图定位（与 pick 的 choosePoi 行为对齐） */
  function chooseSearchPoi(id) {
    var poi = Pois.select(id);
    if (!poi) return;

    // 导航流程开启时，搜索结果选点同样只记起点/终点
    if (global.NavFlow && NavFlow.isActive()) {
      NavFlow.pick(poi);
      return;
    }

    state.selectedPoiId = poi.id;

    var rows = document.querySelectorAll('#search-list .search-item');
    for (var i = 0; i < rows.length; i++) {
      var on = rows[i].getAttribute('data-poi-row') === poi.id;
      rows[i].classList.toggle('is-active', on);
      rows[i].setAttribute('aria-selected', on ? 'true' : 'false');
      if (on) searchActive = i;
    }

    NavMap.focusOn(poi.x, poi.y, SELECT_ZOOM);
  }

  /* =======================================================================
   * 7. 事件装配
   * ==================================================================== */

  /**
   * 地图空白处单击：
   *   - 按下目标命中 POI 标记 → 选中该 POI（无论是否有小窗打开；windows.js
   *     已把 POI 标记上的点击排除在"窗外单击关窗"之外）。注意必须用
   *     pressTarget（按下瞬间的目标快照）：viewport 会 setPointerCapture，
   *     pointerup 的 ev.target 已被重定向为 viewport，查不到 .poi-marker。
   *     搜索窗开着时走 chooseSearchPoi 同步高亮结果行，否则走 choosePoi
   *     同步临近列表；无窗打开时 choosePoi 仅做标记选中 + 定位。
   *   - 标点模式激活 → 落点
   *   - 否则 → 切换菜单显隐
   */
  function onBlankClick(screenPoint, ev, pressTarget) {
    var targetEl = pressTarget || (ev && ev.target);
    var marker = (targetEl && targetEl.closest)
      ? targetEl.closest('.poi-marker')
      : null;

    if (marker) {
      var poiId = marker.getAttribute('data-id');
      if (Windows.currentId() === 'win-search') chooseSearchPoi(poiId);
      else choosePoi(poiId);
      return;
    }

    // 开发期「标点模式」（js/picker.js，仅 ?edit=1 时激活）接管空白单击
    // v0.6：带上 pressTarget —— 路径页签下按下目标命中路线描边时，
    // picker 识别为"点击已绘路线选中编辑"，而非加草稿顶点
    if (global.NavPicker && global.NavPicker.isActive && global.NavPicker.isActive()) {
      global.NavPicker.handleClick(screenPoint, pressTarget);
      return;
    }

    Menu.toggle();
  }

  /** 地图变换回调：同步 POI 反向缩放 / 路线线宽 + 雷达圈补偿 + 全局 zoom 状态 */
  function onTransform(screenScale, zoom) {
    Pois.applyScale(screenScale);
    RouteLayer.applyScale(screenScale);
    syncPickRingScale(screenScale);
    // 标点模式的临时标记同样需要反向缩放，保持屏幕尺寸恒定
    if (global.NavPicker && global.NavPicker.onScale) {
      global.NavPicker.onScale(screenScale);
    }
    state.zoom = zoom;
  }

  function bindGlobalEvents() {
    /* --- 单键：Esc ---
       有小窗 → 只关窗（菜单本来就已隐藏，不呼出）；
       无小窗 → 收菜单 */
    document.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Escape' && ev.key !== 'Esc') return;
      if (Windows.isAnyOpen()) { Windows.closeAll(); return; }
      Menu.hide();
    });

    /* --- 临近列表：选择 Select（事件委托） --- */
    var listEl = $('pick-list');
    if (listEl) {
      listEl.addEventListener('click', function (ev) {
        var btn = ev.target.closest ? ev.target.closest('.btn-select') : null;
        if (!btn) return;
        choosePoi(btn.getAttribute('data-poi-id'));
      });
    }

    /* --- 临近小窗：检索半径三档切换 --- */
    var radiiEl = $('pick-radii');
    if (radiiEl) {
      radiiEl.addEventListener('click', function (ev) {
        var btn = ev.target.closest ? ev.target.closest('[data-r]') : null;
        if (!btn) return;
        var r = Number(btn.getAttribute('data-r'));
        if (!isFinite(r) || r <= 0) return;

        state.pickRadius = r;

        var btns = radiiEl.querySelectorAll('[data-r]');
        for (var i = 0; i < btns.length; i++) {
          btns[i].classList.toggle('is-on', Number(btns[i].getAttribute('data-r')) === r);
        }

        // 已有检索中心时立即按新半径重查（列表/标记/雷达圈联动）
        if (state.pickOrigin) runPickQuery();
      });
    }

    /* --- 搜索小窗：输入（防抖）/ 键盘导航 / 清空 --- */
    var searchField = $('search-field-input');
    if (searchField) {
      searchField.addEventListener('input', function () {
        global.clearTimeout(searchTimer);
        searchTimer = global.setTimeout(function () {
          runSearch(searchField.value);
        }, SEARCH_DEBOUNCE_MS);
      });

      searchField.addEventListener('keydown', function (ev) {
        var hits = state.searchHits;

        if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
          if (!hits.length) return;
          ev.preventDefault();
          var delta = (ev.key === 'ArrowDown') ? 1 : -1;
          var next = searchActive + delta;
          if (next < 0) next = hits.length - 1;            // 环绕
          if (next >= hits.length) next = 0;
          markSearchActive(next);
          return;
        }

        if (ev.key === 'Enter') {
          if (!hits.length) return;
          ev.preventDefault();
          var idx = (searchActive >= 0 && searchActive < hits.length) ? searchActive : 0;
          chooseSearchPoi(hits[idx].id);
        }
      });
    }

    var searchClear = $('search-clear');
    if (searchClear) {
      searchClear.addEventListener('click', function () {
        if (searchField) {
          searchField.value = '';
          searchField.focus();
        }
        runSearch('');
      });
    }

    /* --- 搜索结果：点击行或"定位"按钮 --- */
    var searchListEl = $('search-list');
    if (searchListEl) {
      searchListEl.addEventListener('click', function (ev) {
        if (!ev.target.closest) return;

        var btn = ev.target.closest('.btn-select');
        if (btn) {
          chooseSearchPoi(btn.getAttribute('data-poi-id'));
          return;
        }

        var row = ev.target.closest('.search-item');
        if (row) chooseSearchPoi(row.getAttribute('data-poi-row'));
      });
    }

    /* --- 菜单：个性化 / 主题切换 / 搜索 --- */
    var btnPersonalize = $('btn-personalize');
    if (btnPersonalize) {
      btnPersonalize.addEventListener('click', function () {
        Windows.toggle('win-personalize');
      });
    }

    /* --- 个性化小窗：权重滑杆（事件委托）+ 重置 --- */
    var prefsList = $('prefs-list');
    if (prefsList) {
      prefsList.addEventListener('input', onPrefsInput);
      renderPrefs();          // 初始渲染一次（开窗时也会刷新）
    }
    var prefsReset = $('prefs-reset');
    if (prefsReset) {
      prefsReset.addEventListener('click', resetPrefs);
    }

    var btnTheme = $('btn-theme');
    if (btnTheme) {
      btnTheme.addEventListener('click', function () {
        toggleTheme();
        Menu.resetTimer();
      });
    }

    var searchbar = $('searchbar');
    var openSearch = function () { Windows.open('win-search'); };
    if (searchbar) {
      searchbar.addEventListener('click', openSearch);
      searchbar.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          openSearch();
        }
      });
    }

    /* --- 菜单：+/− 缩放（以视口中心为基准） --- */
    var btnIn = $('btn-zoom-in');
    var btnOut = $('btn-zoom-out');
    if (btnIn) {
      btnIn.addEventListener('click', function () {
        NavMap.zoomBy(1.25);
        Menu.resetTimer();
      });
    }
    if (btnOut) {
      btnOut.addEventListener('click', function () {
        NavMap.zoomBy(1 / 1.25);
        Menu.resetTimer();
      });
    }

    /* --- 计时重置：鼠标在菜单或任一小窗上移动/点击 --- */
    var menuEl = document.getElementById('menu');
    var resetZones = [menuEl];
    Windows.IDS.forEach(function (id) {
      var node = document.getElementById(id);
      if (node) resetZones.push(node);
    });

    resetZones.forEach(function (node) {
      if (!node) return;
      node.addEventListener('pointermove', function () { Menu.resetTimer(); }, { passive: true });
      node.addEventListener('pointerdown', function () { Menu.resetTimer(); }, { passive: true });
      node.addEventListener('wheel', function () { Menu.resetTimer(); }, { passive: true });
    });

    /* 光标正好落在菜单控件上时，滚轮事件不会到达 viewport，
       这里转交给地图处理，保证"滚轮缩放不受菜单显隐影响"始终成立 */
    if (menuEl) {
      menuEl.addEventListener('wheel', function (ev) {
        NavMap.handleWheel(ev);
      }, { passive: false });
    }
  }

  /** 小窗开合联动：菜单常显，这里只同步搜索/临近窗口内容。 */
  function onWindowsChange(anyOpen, changedId, isOpen) {
    if (changedId === 'win-search') {
      if (isOpen) {
        // 渲染当前关键词的结果（首次打开即全部地点），地图同步画命中点
        runSearch(state.searchQuery);
        // 等入场动画走完再聚焦，避免聚焦时机打断视效
        var input = $('search-field-input');
        if (input) {
          global.setTimeout(function () {
            try { input.focus(); } catch (e) { /* 忽略 */ }
          }, 140);
        }
      } else {
        Pois.clear();
        state.searchHits = [];
        searchActive = -1;
        // 搜索窗被关掉（含点字段框后未选点就关闭）→ 退出高德式字段聚焦，
        // 下次右键地图选点回到"先起后终"的交替逻辑
        if (global.NavFlow && NavFlow.setFieldFocus) NavFlow.setFieldFocus(null);
      }
    }

    // 临近小窗关闭 → 清空临时标记、检索状态与雷达圈
    if (changedId === 'win-pick' && !isOpen) {
      Pois.clear();
      state.nearby = [];
      state.pickOrigin = null;
      removePickRing();
    }

    // 个性化小窗打开时重渲染滑杆（权重可能在别处被重置/修改）
    if (changedId === 'win-personalize' && isOpen) renderPrefs();
  }

  /* =======================================================================
   * 8. window.NavApp —— 对外唯一入口
   * ==================================================================== */
  global.NavApp = {
    version: '0.12',

    /* ---- 必需接口 ---- */
    /** 图片坐标 → 屏幕坐标（相对 .viewport 左上角） */
    imageToScreen: function (x, y) { return NavMap.imageToScreen(x, y); },
    /** 屏幕坐标 → 图片坐标 */
    screenToImage: function (px, py) { return NavMap.screenToImage(px, py); },
    /** 当前缩放倍数（1 = 刚好铺满视口 cover） */
    getZoom: function () { return NavMap.getZoom(); },
    /** 设置缩放倍数（以视口中心为基准），范围 1~4（1 = 铺满页面） */
    setZoom: function (z) { return NavMap.setZoom(z); },
    /**
     * 加载并渲染路线
     * 期望数据格式：
     *   { nodes: [{id, x, y}],
     *     routes: [{name, timeMin, happiness, points: [{x,y}...]}] }
     * v0.2：传入合法数据则画第一条路线；不传/空数据则图层为空（页面上不显示任何路线）
     */
    loadRoutes: function (routeData) { return RouteLayer.load(routeData); },
    /** 切换主题（'light' | 'dark'），写入 localStorage */
    setTheme: setTheme,
    /** 当前主题（'light' | 'dark'） */
    getTheme: getTheme,

    /* ---- 扩展接口（可选，便于调试/后续开发） ---- */
    state: state,
    zoomBy: function (f) { return NavMap.zoomBy(f); },
    focusOn: function (x, y, z) { return NavMap.focusOn(x, y, z); },
    resetView: function () { return NavMap.reset(); },
    openWindow: function (id) { return Windows.open(id); },
    closeWindow: function (id) { return Windows.close(id); },
    showMenu: function () { return Menu.show(); },
    hideMenu: function () { return Menu.hide(); },
    getPois: function () { return Pois.getAll(); },
    /** 按关键词搜索地点（空关键词 = 全量），返回 POI 副本数组 */
    searchPlaces: function (keyword) { return Pois.search(keyword); },
    /** 以图片坐标为中心查询临近 POI（右键检索的程序化入口） */
    nearbyPlaces: function (x, y, radius) { return Pois.nearby(x, y, radius); },

    /* ---- 路线 / happiness（v0.5 新增） ---- */
    /** 全量路径（含 name / time / happiness / dims / points，键名与计算端变量一致） */
    getPaths: function () { return NavPaths.getAll(); },
    /** 当前 happiness 各维度权重（0~1） */
    getWeights: function () { return NavPaths.getWeights(); },
    /** 临时改一个维度的权重并重算所有路径 happiness */
    setWeight: function (key, val) {
      NavPaths.setWeight(key, val);
      state.paths = NavPaths.getAll();
      renderPaths();
      renderPrefs();
    },
    /** happiness 维度字典（供外部渲染 UI 用） */
    happinessDims: function () { return NavPaths.DIMS.slice(); }
  };

  /* =======================================================================
   * 9. 启动
   * ==================================================================== */
  function boot() {
    // 主题最先初始化（避免首帧浅色闪一下）
    initTheme();

    // 先初始化各模块（Pois 必须先于 NavMap，因为 NavMap 初始化时会回调缩放）
    Pois.init();
    state.pickRadius = Pois.NEARBY_RADIUS;   // 右键检索半径默认档（300 图片像素）
    Menu.init();
    Windows.init({ onChange: onWindowsChange });

    bindGlobalEvents();

    NavMap.init({
      hooks: {
        onBlankClick: onBlankClick,
        onContextMenu: openPickAt,
        onTransform: onTransform
      }
    }).then(function (info) {
      // 路线层与地图同坐标系初始化（默认不绘制任何路线，等算法端数据接入）
      RouteLayer.init(info.width, info.height);
      RouteLayer.applyScale(NavMap.getScale());

      Pois.applyScale(NavMap.getScale());
      state.zoom = NavMap.getZoom();

      if (global.NavFlow) NavFlow.init(info.width, info.height);

      return loadPois();
    }).then(function () {
      // 权重先于路径数据（setData 内会按当前权重算 happiness）
      NavPaths.loadWeights();
      return loadPaths();
    }).then(function () {
      // 标点模式尚未启动（等 navapp:ready 才启动），这里直接渲染正式路线；
      // 进入标点模式后由 picker 接管整层（含草稿）
      renderPaths();

      // 标记就绪 + 广播事件：js/picker.js（标点模式）靠它决定何时启动
      global.NavApp.ready = true;
      global.dispatchEvent(new CustomEvent('navapp:ready', {
        detail: {
          poiCount: state.pois.length,
          pathCount: state.paths.length,
          dataSource: state.dataSource
        }
      }));

      console.info(
        '%c[NavApp] v0.12 就绪 / ready —— 纯浏览器精确 DP 求解，单人/双人 Pareto 前沿；' +
        '路线严格按 data/paths.json 人工精修线绘制；' +
        '单击空白呼出菜单，搜索框查地点，右键检索周围位置',
        'color:#2E7D32;font-weight:600'
      );
      if (state.pois.length === 0) {
        console.info(
          '%c[NavApp] 当前没有地点数据。给 index.html 加上 ?edit=1（如 index.html?edit=1）' +
          '即可进入「标点模式」：单击地图落点 → 导出 pois.json。',
          'color:#2E7D32'
        );
      }

    }).catch(function (err) {
      console.error('[NavApp] 初始化失败：', err);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  /* =======================================================================
   * 10. 自检清单 Self-check
   * -----------------------------------------------------------------------
   * □ 双击 index.html 可运行：
   *     file:// 下 fetch 受限 → 已内嵌 FALLBACK_POIS 兜底，并在控制台提示；
   *     线上（GitHub Pages）仍优先 fetch data/pois.json。
   * □ 地点搜索：菜单搜索框 → 搜索小窗；空关键词 = 全部地点，输入即过滤
   *     （中/英文包含匹配，前缀优先、短名优先）；↑↓ 键盘环绕导航、Enter 定位；
   *     命中片段 <mark> 高亮；命中点同步画到地图；关窗清标记。
   * □ 右键检索：右击 → 雷达圈（线宽随缩放反向补偿）+ 临近列表；
   *     三档半径（150/300/600 图片像素）切换即时重查，状态行显示命中数；
   *     关窗清雷达圈与标记；与其他小窗互斥且互不清场。
   * □ 小窗打开时地图全交互：滚轮以光标缩放、拖拽平移（松手不误关窗）、
   *     右键正常呼出临近小窗并互斥替换当前窗；缩放后 POI 胶囊仍精确对位。
   * □ 窗外单击（<5px）关窗：这一次点击不呼出菜单、不触发 POI 选择
   *     （windows.js 在 document 捕获阶段调 NavMap.suppressNextClick()）；
   *     之后单击空白处菜单正常呼出；Esc / × 关窗同样不呼出菜单。
   * □ POI 标记点击：hover 后左键单击 = 选中（不关窗）。判定用 map.js 在
   *     pointerdown 时记录的 pressTarget —— viewport 捕获指针后 pointerup
   *     的 target 会被重定向为 viewport；windows.js 也把标记上的按下排除
   *     在"窗外单击关窗"之外。
   * □ 标记三态：常态灰白半透明小点（0.95 / 0.85）→ hover 绿底白边放大 +
   *     胶囊浮现 → 选中额外光环且胶囊常显。
   * □ 路线（v0.5）：data/paths.json 的 paths 逐条绘制（白衬边 + 按 happiness
   *     插值上色 + 端点圆点），<title> 显示 名称·happiness·time；
   *     pointer-events 只在描边，不挡地图交互；切主题会自动重绘颜色。
   * □ 个性化（v0.5）：5 个 happiness 维度权重滑杆 0~1，拖动即按
   *     H = Σ(w·dim)/(5Σw) 重算所有路线并重绘，权重存 localStorage；
   *     time 是约束项，不参与权重调整。
   * □ 开发面板（v0.5，?edit=1）：地点 / 路径双页签；路径页签单击加点 →
   *     撤销/完成/放弃 → 行内填 name/time/维度分（happiness 实时算）→
   *     导出 paths.json（字段名 = 计算端变量名，可直接代入）。
   * □ 路径放置（v0.6，?edit=1 路径页签）：光标靠近已落地点（28 屏幕像素）
   *     自动吸附 —— 呼吸圈 + 名称标签提示，落点即 POI 精确坐标（OR 图化的
   *     端点节点化铺垫）；草稿末点到光标有橡皮筋细虚线预览；点击已绘路线
   *     = 选中（加粗提亮 + 列表行高亮滚动），直接改维度分；Backspace 撤销
   *     上一顶点；首末点都吸附时完成路径自动命名 "A→B"。
   * □ 四个小窗互斥、单开单关，绝不叠窗（Windows.open 内部先关旧窗）。
   * □ 手柄线三手势：单击全屏↔恢复 / 法向拖动调大小（松手吸附整十）/
   *     快扫换边（450ms 弹性）；两种主题下手柄线都清晰可见；
   *     换边后手柄线自动跟随新的内侧边缘。
   * □ 深色模式：首次跟随系统 prefers-color-scheme、点击日/月切换并写入
   *     localStorage、刷新记住；底图加 brightness(.85) 不过曝；
   *     NavApp.setTheme / getTheme 可编程调用。
   * □ 菜单 4 秒收回且悬停重置；开窗即隐菜单、关窗后不自动恢复；
   *     拖拽与单击正确区分（<5px 为单击）。
   * □ 缩放铺满：zoom=1 即 cover 铺满视口，clampPan 保证任何操作后不露留白。
   * ==================================================================== */

})(window);
