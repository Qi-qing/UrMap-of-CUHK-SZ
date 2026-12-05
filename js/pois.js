/* =========================================================================
 * pois.js —— POI 加载 / 渲染 / 临近查询 / 右键选点辅助
 * -------------------------------------------------------------------------
 * 数据格式（data/pois.json）：
 * {
 *   "pois": [
 *     { "id": "library", "name": "图书馆", "nameEn": "Library",
 *       "type": "study", "x": 1240, "y": 860, "graphNode": "N13" }
 *   ]
 * }
 *   x / y      —— assets/map.jpg 的原始像素坐标（图片坐标）
 *   graphNode  —— 路网节点编号，仅用于将来路径计算，v0.1 不参与任何逻辑
 *
 * 渲染规则（v0.2.1：仍按需渲染，样式升级为毛玻璃胶囊）：
 *   - 常态不渲染（POI 数量大后可改为常显，此处保持 v0.1 的按需策略）
 *   - 仅当"搜索结果包含"或"地图选点（右键）包含"时渲染
 *   - 标记 = 圆点（钉在图片坐标上）+ 右侧毛玻璃胶囊（中英名称）
 *   - 标记按当前 zoom 反向缩放（transform: scale(1/scale)），
 *     因此标记尺寸与文字字号在屏幕上保持恒定
 *
 * 选点流程（重要约束）：
 *   右击坐标 → 临近 POI → POI 的 graphNode
 *   右击坐标本身禁止参与任何路径计算，只能用于"找最近的 POI"。
 * ========================================================================= */
(function (global) {
  'use strict';

  /* ---------------- 可调常量 ---------------- */

  /**
   * 临近判定半径，单位 = 图片像素（不是屏幕像素）。
   * 注意：该系数需按真实地图校准 —— 它取决于底图的"像素 → 实际米数"比例。
   *
   * 校准依据：当前底图 assets/map.jpg 为 7027×4251，
   *   - 120 图片像素仅占图宽 1.7%，zoom=1 时约 20 屏幕像素，几乎必须"点准"才命中；
   *   - 300 图片像素占图宽 4.3%，zoom=1 时约 50 屏幕像素，
   *     相当于在整张图缩略状态下一栋楼的点击容差，比较顺手。
   * 若换成不同分辨率的底图，请按 "图宽 × 0.04" 重新估算。
   */
  var NEARBY_RADIUS = 300;

  /**
   * 临近列表最多返回条数（按距离升序截取前 N 条）。
   */
  var NEARBY_MAX = 8;

  /**
   * 搜索结果最多返回条数（按匹配度排序后截取前 N 条）。
   */
  var SEARCH_MAX = 30;

  /** 纯 p+数字命名的中继点：只在路网里参与求解，不参与选点与展示 */
  var HIDDEN_NAME_RE = /^p\d+$/i;
  function isHiddenName(name) {
    return HIDDEN_NAME_RE.test(String(name == null ? '' : name).trim());
  }

  /**
   * 图片像素 → 实际米数 的换算系数（估算距离用）。
   * ⚠ 该系数需按真实地图校准：它取决于底图覆盖的实际范围。
   *   当前底图 7027×4251，若校园实际宽约 3500m，则 1 px ≈ 0.5 m —— 即本默认值。
   *   校准方法：在地图上取两个已知距离的地点（如两栋楼间距 300m），
   *   数出它们的图片像素差 d，则 METERS_PER_PX = 300 / d。
   */
  var METERS_PER_PX = 0.5;

  /** 类型字典：type -> 中英名称（列表里展示用） */
  var TYPES = {
    study: { zh: '学习', en: 'Study' },
    food: { zh: '餐饮', en: 'Food' },
    sport: { zh: '运动', en: 'Sport' },
    dorm: { zh: '住宿', en: 'Dorm' },
    life: { zh: '生活', en: 'Life' },
    other: { zh: '其他', en: 'Other' }
  };

  /* ---------------- 状态 ---------------- */
  var all = [];             // 全量 POI
  var layer = null;         // #poi-layer
  var scale = 1;            // 当前屏幕比例（baseScale * zoom）
  var selectedId = null;
  var rendered = [];        // 当前已渲染的 POI 数组（渲染顺序 = DOM 顺序）

  /* ---------------- 初始化 ---------------- */
  function init() {
    layer = document.getElementById('poi-layer');
    if (!layer) console.warn('[pois] 未找到 #poi-layer 节点');
  }

  /* ---------------- 数据 ---------------- */
  function setData(list) {
    all = Array.isArray(list)
      ? list.filter(function (p) { return isValidPoi(p) && !isHiddenName(p && p.name); })
      : [];
    // 坐标统一转为数字，避免 JSON 里写成字符串
    all = all.map(function (p) {
      return {
        id: String(p.id),
        name: String(p.name || p.id),
        nameEn: String(p.nameEn || ''),
        type: String(p.type || 'other'),
        x: Number(p.x),
        y: Number(p.y),
        graphNode: p.graphNode == null ? '' : String(p.graphNode)
      };
    });
    return all.length;
  }

  function isValidPoi(p) {
    return p && p.id != null && isFinite(Number(p.x)) && isFinite(Number(p.y));
  }

  function getAll() { return all.slice(); }

  function getById(id) {
    for (var i = 0; i < all.length; i++) {
      if (all[i].id === id) return all[i];
    }
    return null;
  }

  function typeLabel(type) {
    var t = TYPES[type] || TYPES.other;
    return t.zh + ' ' + t.en;
  }

  /* ---------------- 临近查询 ---------------- */
  /**
   * 以图片坐标 (x, y) 为圆心查询临近 POI。
   * @param {number} x 图片坐标 x
   * @param {number} y 图片坐标 y
   * @param {number} [radius] 半径，单位图片像素，默认 NEARBY_RADIUS
   * @returns {Array} 按距离升序、最多 NEARBY_MAX 条；
   *                  元素为 POI 副本并附加 distance（图片像素）与 meters（估算米数）
   */
  function nearby(x, y, radius) {
    var r = typeof radius === 'number' ? radius : NEARBY_RADIUS;
    var out = [];

    for (var i = 0; i < all.length; i++) {
      var p = all[i];
      var dx = p.x - x;
      var dy = p.y - y;
      var d = Math.sqrt(dx * dx + dy * dy);
      if (d <= r) {
        var copy = {};
        for (var k in p) if (p.hasOwnProperty(k)) copy[k] = p[k];
        copy.distance = d;
        copy.meters = d * METERS_PER_PX;   // 估算距离（米），系数需按真实地图校准
        out.push(copy);
      }
    }

    out.sort(function (a, b) { return a.distance - b.distance; });
    if (out.length > NEARBY_MAX) out.length = NEARBY_MAX;   // 最多 8 条
    return out;
  }

  /* ---------------- 名称搜索 ---------------- */
  /**
   * 按关键词搜索地点（中文 name / 英文 nameEn，大小写不敏感的包含匹配）。
   * 排序规则（越靠前越优先）：
   *   0. 中文名以前缀命中   1. 中文名包含命中
   *   2. 英文名前缀命中     3. 英文名包含命中
   *   同级再按"名称更短"优先（短名通常更精确）。
   * @param {string} keyword 关键词；空字符串/去空白后为空 → 返回全量（id 顺序）
   * @returns {Array} POI 副本数组，最多 SEARCH_MAX 条
   */
  function search(keyword) {
    var kw = String(keyword == null ? '' : keyword).trim().toLowerCase();
    if (!kw) return all.slice();

    var scored = [];
    for (var i = 0; i < all.length; i++) {
      var p = all[i];
      var name = String(p.name || '').toLowerCase();
      var en = String(p.nameEn || '').toLowerCase();
      var score = -1;

      if (name.indexOf(kw) === 0) score = 0;
      else if (name.indexOf(kw) > -1) score = 1;
      else if (en.indexOf(kw) === 0) score = 2;
      else if (en.indexOf(kw) > -1) score = 3;
      else continue;

      scored.push({ poi: p, score: score, len: name.length || 1 });
    }

    scored.sort(function (a, b) {
      if (a.score !== b.score) return a.score - b.score;
      return a.len - b.len;
    });

    var out = [];
    for (var j = 0; j < scored.length && j < SEARCH_MAX; j++) {
      var copy = {};
      var src = scored[j].poi;
      for (var k in src) if (src.hasOwnProperty(k)) copy[k] = src[k];
      out.push(copy);
    }
    return out;
  }

  /* ---------------- 渲染 ---------------- */
  /**
   * 标记节点：圆点（锚在图片坐标）+ 右侧胶囊（中英名称）。
   * 常态 = 灰白半透明小圆点，胶囊隐藏；
   * hover / 选中（is-selected）时圆点变绿底白边 Q 弹放大、胶囊浮现（见 css 第 5 节）。
   */
  function buildMarker(p) {
    var node = document.createElement('div');
    node.className = 'poi-marker';
    node.setAttribute('data-id', p.id);
    node.setAttribute('role', 'button');
    node.setAttribute('tabindex', '0');
    node.setAttribute('aria-label', p.name + ' ' + p.nameEn);

    // 关键：left/top 使用"图片像素"坐标，因为 marker 位于被缩放的 stage 内
    node.style.left = p.x + 'px';
    node.style.top = p.y + 'px';

    if (p.id === selectedId) node.classList.add('is-selected');

    // 圆点：钉在图片坐标点正上
    var dot = document.createElement('span');
    dot.className = 'poi-marker__dot';

    // 毛玻璃胶囊：圆点右侧，中文名 + 英文名
    var capsule = document.createElement('span');
    capsule.className = 'poi-marker__capsule';
    capsule.innerHTML =
      '<span class="poi-capsule__zh">' + escText(p.name) + '</span>' +
      (p.nameEn ? '<span class="poi-capsule__en">' + escText(p.nameEn) + '</span>' : '');

    node.appendChild(dot);
    node.appendChild(capsule);
    return node;
  }

  /** 文本转义（防 POI 名称里的特殊字符破坏结构） */
  function escText(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /**
   * 渲染给定 POI 列表（搜索结果 / 地图选点结果）。
   * 会清空上一次渲染的内容 —— 常态不渲染。
   */
  function render(list) {
    if (!layer) return;
    layer.innerHTML = '';
    rendered = Array.isArray(list) ? list.slice() : [];

    var frag = document.createDocumentFragment();
    rendered.forEach(function (p) {
      frag.appendChild(buildMarker(p));
    });
    layer.appendChild(frag);

    applyScale(scale);   // 立即套用当前缩放，避免"先大后小"的跳变
  }

  /** 清空标点（面板关闭、重新选点时调用） */
  function clear() {
    if (layer) layer.innerHTML = '';
    rendered = [];
    selectedId = null;
  }

  /**
   * 由 map.js 的地图变换回调驱动：标记按 1/scale 反向缩放，
   * 从而在屏幕上保持恒定尺寸（标签字号同理）。
   */
  function applyScale(s) {
    scale = (s && isFinite(s) && s > 0) ? s : 1;
    if (!layer) return;
    var k = 1 / scale;
    var nodes = layer.children;
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].style.transform = 'scale(' + k + ')';
    }
  }

  /* ---------------- 选中 ---------------- */
  /** 内部工具：id 归一化为字符串，避免数字/字符串混用导致比对失败 */
  function normalizeId(id) { return id == null ? null : String(id); }

  /** 选中某个 POI：高亮标记 + 浮现标签（不负责面板 UI） */
  function select(id) {
    var key = normalizeId(id);
    var poi = getById(key);
    if (!poi) return null;

    selectedId = key;

    if (layer) {
      var nodes = layer.children;
      for (var i = 0; i < nodes.length; i++) {
        var isHit = nodes[i].getAttribute('data-id') === key;
        nodes[i].classList.toggle('is-selected', isHit);
      }
    }
    return poi;
  }

  function getSelectedId() { return selectedId; }
  function getRendered() { return rendered.slice(); }

  /** 只改内部选中态、不动 DOM（用于新一次选点时先复位） */
  function setSelectedSilently(id) { selectedId = normalizeId(id); }

  /* ---------------- 导出 ---------------- */
  global.Pois = {
    init: init,
    setData: setData,
    getAll: getAll,
    getById: getById,
    getRendered: getRendered,
    nearby: nearby,
    search: search,
    render: render,
    clear: clear,
    applyScale: applyScale,
    select: select,
    getSelectedId: getSelectedId,
    setSelectedSilently: setSelectedSilently,
    isHiddenName: isHiddenName,
    typeLabel: typeLabel,
    NEARBY_RADIUS: NEARBY_RADIUS,
    NEARBY_MAX: NEARBY_MAX,
    SEARCH_MAX: SEARCH_MAX,
    METERS_PER_PX: METERS_PER_PX,
    TYPES: TYPES
  };

})(window);
