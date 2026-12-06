/* =========================================================================
 * paths.js —— 路径数据 / 全局权重 / 幸福度计算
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
 *   weights = { scenery, comfort }   // 两项权重 0~1，与真实求解器口径一致
 *
 * 计算规则（字段名与计算端变量一一对应）：
 *   幸福度指数（单条路，0~10）：
 *     H = (w_scenery·scenery + w_comfort·comfort) / (Σw)
 *   总幸福度（一条完整路线，0~10）：
 *     H_route = Σ(time_k · H_k) / Σ(time_k)              // 关于耗时的加权平均
 *   time 是约束项，不参与幸福度加权。
 *   双人「共处」由 routeHappiness.js 的求解器按共走边计算（mu 系数），
 *   不属于手工路径的权重维度，也不受个性化滑杆影响。
 *
 * 迁移：旧 schema（dims 5 维 0~5）自动换算：
 *   scenery ← dims.scenery×2、comfort ← dims.walkability×2。
 *   v0.8 的逐路 together 字段废弃，读入时直接丢弃。
 * ========================================================================= */
(function (global) {
  'use strict';

  /* ---------------- 常量 ---------------- */

  /** 幸福度两因子（与求解器 routeHappiness.solveAll 的 scenery/comfort 一致） */
  var DIMS = [
    { key: 'scenery', zh: '风景', en: 'Scenery', hint: '沿途风景质量（0~10）' },
    { key: 'comfort', zh: '舒适', en: 'Comfort', hint: '路面好走与舒适程度（0~10）' }
  ];

  var DIM_MAX = 10;                      // 风景/舒适评分上限
  var WEIGHTS_KEY = 'navapp.prefs.weights';

  /* ---------------- 状态 ---------------- */

  var all = [];                          // 全量路径
  var weights = defaultWeights();        // key -> 0~1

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
    } catch (e) { /* 隐私模式忽略 */ }
  }

  function saveWeights() {
    try {
      localStorage.setItem(WEIGHTS_KEY, JSON.stringify(weights));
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
   * 旧逐路 together 字段不属于路径数据，读入时丢弃。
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
   * 单条路的幸福度指数（0~10）：风景、舒适的加权平均。
   * 双人共走段由求解器 routeHappiness.js 单独计算，不进入手工路径的幸福度。
   * @param {Object} path
   * @param {Object} [w]  权重表，缺省当前全局权重
   */
  function happinessOf(path, w) {
    var use = w || weights;
    var sum = 0, wsum = 0;
    var vals = {
      scenery: num(path && path.scenery, 0),
      comfort: num(path && path.comfort, 0)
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

  /** 按当前权重重算全部路径的幸福度指数（个性化调整后调用） */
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

  /* ---------------- 权重（个性化） ---------------- */

  function getWeights() {
    var o = {};
    for (var i = 0; i < DIMS.length; i++) o[DIMS[i].key] = weights[DIMS[i].key];
    return o;
  }

  /**
   * 权重变化后广播一次，让已打开的结果视图即时重算。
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

  function resetWeights() {
    weights = defaultWeights();
    saveWeights();
    syncHappiness();
    notifyWeightsChanged('reset');
  }

  /* ---------------- 导出 ---------------- */
  global.NavPaths = {
    DIMS: DIMS,
    DIM_MAX: DIM_MAX,
    setData: setData,
    getAll: getAll,
    happinessOf: happinessOf,
    routeHappiness: routeHappiness,
    syncHappiness: syncHappiness,
    getWeights: getWeights,
    setWeight: setWeight,
    resetWeights: resetWeights,
    loadWeights: loadWeights
  };

})(window);
