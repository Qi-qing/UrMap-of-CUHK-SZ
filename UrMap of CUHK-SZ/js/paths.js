/* =========================================================================
 * paths.js —— 路径数据 / 全局权重与融洽 / 幸福度计算（v0.8 模型）
 * -------------------------------------------------------------------------
 * 数据格式（data/paths.json）：
 * {
 *   "paths": [
 *     {
 *       "id": "r1",
 *       "name": "厚含书院→思廷书院",
 *       "time": 4.5,            // 固定属性：耗时（分钟），约束项 t（Σt ≤ t0）
 *       "scenery": 8,           // 固定属性：风景 0~10
 *       "comfort": 7,           // 固定属性：舒适 0~10
 *       "happiness": 7.5,       // 派生：幸福度指数（随权重实时重算）
 *       "points": [ { "x": 3247, "y": 2852 }, ... ]   // 图片像素折线顶点
 *     }
 *   ]
 * }
 *
 * 全局量（个性化菜单，localStorage 持久化）：
 *   weights = { scenery, comfort, together }   // 三项权重 0~1
 *   harmony = 融洽值 0~10                        // 与好友的关系，多人路线规划用
 *
 * 计算规则（字段名与计算端变量一一对应）：
 *   共处不是路径的存储属性 —— 规划路线时两人都走该边才判定为共处：
 *     togetherVal = (两人都走这条边) ? harmony : 0
 *   幸福度指数（单条路，0~10）：
 *     H = (w_scenery·scenery + w_comfort·comfort + w_together·togetherVal) / (Σw)
 *   总幸福度（一条完整路线，0~10）：
 *     H_route = Σ(time_k · H_k) / Σ(time_k)              // 关于耗时的加权平均
 *   time 是约束项，不参与幸福度加权。
 *
 * 迁移：旧 schema（dims 5 维 0~5）自动换算：
 *   scenery ← dims.scenery×2、comfort ← dims.walkability×2。
 *   v0.8 的逐路 together 字段废弃（判定移到规划时），读入时直接丢弃。
 * ========================================================================= */
(function (global) {
  'use strict';

  /* ---------------- 常量 ---------------- */

  /** 幸福度三因子（仅 happiness 相关；time 是约束项不在此列） */
  var DIMS = [
    { key: 'scenery', zh: '风景', en: 'Scenery', hint: '沿途风景质量（0~10）' },
    { key: 'comfort', zh: '舒适', en: 'Comfort', hint: '路面好走与舒适程度（0~10）' },
    { key: 'together', zh: '共处', en: 'Together', hint: '规划时两人都走该边才生效，取全局融洽值；否则为 0' }
  ];

  var DIM_MAX = 10;                      // 风景/舒适评分上限
  var HARMONY_MAX = 10;                  // 融洽值上限
  var WEIGHTS_KEY = 'navapp.prefs.weights';
  var HARMONY_KEY = 'navapp.prefs.harmony';
  var HARMONY_DEFAULT = 6;

  /* ---------------- 状态 ---------------- */

  var all = [];                          // 全量路径
  var weights = defaultWeights();        // key -> 0~1
  var harmony = HARMONY_DEFAULT;         // 0~10

  function defaultWeights() {
    var o = {};
    for (var i = 0; i < DIMS.length; i++) o[DIMS[i].key] = 1;
    return o;
  }

  function loadWeights() {
    try {
      var raw = localStorage.getItem(WEIGHTS_KEY);
      var o = raw ? JSON.parse(raw) : null;
      if (o && typeof o === 'object') {
        for (var i = 0; i < DIMS.length; i++) {
          var k = DIMS[i].key;
          var v = Number(o[k]);
          if (isFinite(v) && v >= 0 && v <= 1) weights[k] = v;
        }
      }
      var h = Number(localStorage.getItem(HARMONY_KEY));
      if (isFinite(h) && h >= 0 && h <= HARMONY_MAX) harmony = h;
    } catch (e) { /* 隐私模式忽略 */ }
  }

  function saveWeights() {
    try {
      localStorage.setItem(WEIGHTS_KEY, JSON.stringify(weights));
      localStorage.setItem(HARMONY_KEY, String(harmony));
    } catch (e) { /* 隐私模式忽略 */ }
  }

  /* ---------------- 数据 ---------------- */

  function setData(list) {
    all = (Array.isArray(list) ? list : []).filter(function (p) {
      return p && Array.isArray(p.points) && p.points.length >= 2;
    }).map(normalize);
    syncHappiness();
    return all.length;
  }

  function num(v, dflt) {
    var n = Number(v);
    return isFinite(n) ? n : dflt;
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  /**
   * 单条路径归一化（含旧 dims → 新字段迁移）。
   * 旧 5 维 0~5：scenery ← dims.scenery×2，comfort ← dims.walkability×2。
   * v0.8 的逐路 together 字段废弃：共处是规划时「两人都走该边」的判定，
   * 不属于路径数据，读入时丢弃。
   */
  function normalize(p) {
    var legacy = p.dims || {};

    var scenery = num(p.scenery, num(legacy.scenery, 5) * 2);
    var comfort = num(p.comfort, num(legacy.walkability, 5) * 2);

    var t = num(p.time, 0);
    return {
      id: String(p.id == null || p.id === '' ? ('r' + (all.length + 1)) : p.id),
      name: String(p.name || ''),
      time: t > 0 ? t : 0,                          // 分钟，约束变量 t
      scenery: clamp(Math.round(scenery * 10) / 10, 0, DIM_MAX),
      comfort: clamp(Math.round(comfort * 10) / 10, 0, DIM_MAX),
      happiness: num(p.happiness, 0),                // 由 syncHappiness 覆盖
      points: (p.points || []).map(function (pt) {
        return { x: Math.round(num(pt.x, 0)), y: Math.round(num(pt.y, 0)) };
      }).filter(function (pt) { return isFinite(pt.x) && isFinite(pt.y); })
    };
  }

  function getAll() { return all.slice(); }

  /* ---------------- 幸福度计算 ---------------- */

  /**
   * 单条路的幸福度指数（0~10）：风景、舒适、共处的加权平均。
   * 共处不是路径属性，而是规划时「两人都走这条边」的判定结果：
   *   together = true（该边被两人共同经过）→ 共处分取全局融洽 harmony；否则 0。
   * @param {Object} path
   * @param {Object} [w]         权重表，缺省当前全局权重
   * @param {number} [h]         融洽值，缺省当前全局值
   * @param {boolean} [together] 规划判定：这条边两人都走（共处）吗？缺省 false（独行/单人规划）
   */
  function happinessOf(path, w, h, together) {
    var use = w || weights;
    var harmonyVal = (h == null) ? harmony : num(h, 0);   // num(null)=0 会吞掉默认值，先判空
    var togetherVal = together ? harmonyVal : 0;

    var sum = 0, wsum = 0;
    var vals = {
      scenery: num(path && path.scenery, 0),
      comfort: num(path && path.comfort, 0),
      together: togetherVal
    };
    for (var k in vals) {
      if (!vals.hasOwnProperty(k)) continue;
      var wk = num(use[k], 0);
      if (wk < 0) wk = 0;
      sum += wk * vals[k];
      wsum += wk;
    }
    if (wsum <= 0) return 0;               // 全部权重归零：无从比较
    return sum / wsum;
  }

  /** 按当前权重重算全部路径的幸福度指数（独行口径：共处为 0；个性化调整后调用） */
  function syncHappiness() {
    for (var i = 0; i < all.length; i++) {
      all[i].happiness = Math.round(happinessOf(all[i]) * 100) / 100;
    }
  }

  /**
   * 总幸福度（0~10）：一条路线（多条路）的幸福度关于耗时的加权平均。
   * @param {Array} list  路径数组（各自带 happiness 与 time）
   */
  function routeHappiness(list) {
    if (!Array.isArray(list) || !list.length) return 0;
    var numSum = 0, tSum = 0;
    for (var i = 0; i < list.length; i++) {
      var t = num(list[i] && list[i].time, 0);
      var h = num(list[i] && list[i].happiness, 0);
      numSum += t * h;
      tSum += t;
    }
    if (tSum <= 0) {                        // 没填时间：退化为简单平均
      var s = 0;
      for (var j = 0; j < list.length; j++) s += num(list[j] && list[j].happiness, 0);
      return s / list.length;
    }
    return numSum / tSum;
  }

  /* ---------------- 权重 / 融洽（个性化） ---------------- */

  function getWeights() {
    var o = {};
    for (var i = 0; i < DIMS.length; i++) o[DIMS[i].key] = weights[DIMS[i].key];
    return o;
  }

  /**
   * 权重/融洽变化后广播一次，让已打开的结果视图即时重算。
   * 滑块拖动会连续触发，这里只发事件、不做重算，具体节流交给监听方。
   */
  function notifyWeightsChanged(reason) {
    try {
      var ev = document.createEvent('Event');
      ev.initEvent('navapp:weightschange', false, false);
      ev.detail = { reason: reason || 'change' };
      window.dispatchEvent(ev);
    } catch (e) { /* 老浏览器忽略 */ }
  }

  function setWeight(key, val) {
    var v = Number(val);
    if (!isFinite(v)) return;
    weights[key] = Math.max(0, Math.min(1, v));
    saveWeights();
    syncHappiness();
    notifyWeightsChanged('weight');
  }

  function getHarmony() { return harmony; }

  function setHarmony(val) {
    var v = Number(val);
    if (!isFinite(v)) return;
    harmony = clamp(Math.round(v * 100) / 100, 0, HARMONY_MAX);
    saveWeights();
    syncHappiness();
    notifyWeightsChanged('harmony');
  }

  function resetWeights() {
    weights = defaultWeights();
    harmony = HARMONY_DEFAULT;
    saveWeights();
    syncHappiness();
    notifyWeightsChanged('reset');
  }

  /* ---------------- 导出 ---------------- */
  global.NavPaths = {
    DIMS: DIMS,
    DIM_MAX: DIM_MAX,
    HARMONY_MAX: HARMONY_MAX,
    setData: setData,
    getAll: getAll,
    happinessOf: happinessOf,
    routeHappiness: routeHappiness,
    syncHappiness: syncHappiness,
    getWeights: getWeights,
    setWeight: setWeight,
    getHarmony: getHarmony,
    setHarmony: setHarmony,
    resetWeights: resetWeights,
    loadWeights: loadWeights
  };

})(window);
