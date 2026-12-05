/* =========================================================================
 * navRouteLayer.js —— 导航界面专用路线层（增量扩展 RouteLayer）
 * -------------------------------------------------------------------------
 * 与既有层互不干扰：
 *   #route-layer   paths.json 人工精修线
 *   #nav-layer     本模块：Pareto 多方案对比
 *
 * 职责：多方案分色、共走段高亮 + tooltip、A/B 端点徽标、
 *       主选描边生长、方向箭头、样式切换不重建 DOM。
 * 坐标：图片像素，viewBox 与 #map-stage 重合。
 * ====================================================================== */
(function (global) {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var RL = global.RouteLayer;
  if (!RL) return;

  var svg = null;
  var tip = null;
  var curScale = 1;
  var routes = [];              // 规范化后的方案数据
  var nodes = {};               // id -> {x,y,name}
  var selectedId = null;
  var strokeMarks = [];         // {el, px, dashed}
  var badgeMarks = [];          // {el, kind}
  var arrowMarks = [];          // {el, x, y, deg}
  var sharedMarks = [];         // {el}
  var SIMPLIFY_TOL = 1.5;       // Douglas-Peucker 容差（图片像素，可调）

  function el(tag, attrs) {
    var n = document.createElementNS(NS, tag);
    if (attrs) for (var k in attrs) if (attrs.hasOwnProperty(k)) n.setAttribute(k, attrs[k]);
    return n;
  }
  function dist(a, b) { return Math.hypot(b.x - a.x, b.y - a.y); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function reduced() {
    return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function num(v, fallback) {
    return (typeof v === 'number' && isFinite(v)) ? v : fallback;
  }

  /** 归一化点列：容错缺字段、非数字、少于 2 点 */
  function normPoints(src) {
    if (!Array.isArray(src)) return [];
    var out = [];
    for (var i = 0; i < src.length; i++) {
      var p = src[i];
      if (!p) continue;
      // 兼容两种坐标写法：[x,y] 与 {x,y}（算法端两种都出现过）
      var x = Array.isArray(p) ? num(p[0], NaN) : num(p.x, NaN);
      var y = Array.isArray(p) ? num(p[1], NaN) : num(p.y, NaN);
      if (!isFinite(x) || !isFinite(y)) continue;
      if (!out.length || dist(out[out.length - 1], { x: x, y: y }) > 0.5) out.push({ x: x, y: y });
    }
    return out;
  }

  /** Douglas-Peucker 简化（保留首尾） */
  function simplify(points, tol) {
    if (points.length < 3) return points;
    var t = tol > 0 ? tol : SIMPLIFY_TOL;
    var keep = new Array(points.length);
    keep[0] = keep[points.length - 1] = true;
    var stack = [[0, points.length - 1]];
    while (stack.length) {
      var seg = stack.pop(), a = seg[0], b = seg[1];
      var p1 = points[a], p2 = points[b];
      var dx = p2.x - p1.x, dy = p2.y - p1.y;
      var len = Math.hypot(dx, dy) || 1e-6;
      var far = -1, farD = 0;
      for (var i = a + 1; i < b; i++) {
        var p = points[i];
        var d = Math.abs((p.x - p1.x) * dy - (p.y - p1.y) * dx) / len;
        if (d > farD) { farD = d; far = i; }
      }
      if (far >= 0 && farD > t) {
        keep[far] = true;
        stack.push([a, far], [far, b]);
      }
    }
    return points.filter(function (_, i) { return keep[i]; });
  }

  function markStroke(node, px, dashed) {
    strokeMarks.push({ el: node, px: px, dashed: !!dashed });
    return node;
  }

  function ensureSvg() {
    if (svg) return svg;
    svg = document.getElementById('nav-layer');
    if (!svg) return null;
    // app.js 在 init 时会给出底图尺寸；这里兜底读 width/height
    var w = Number(svg.getAttribute('width')) || 7027;
    var h = Number(svg.getAttribute('height')) || 4963;
    svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    return svg;
  }

  function ensureTip() {
    if (tip) return tip;
    tip = document.createElement('div');
    tip.className = 'nav-tooltip';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
    return tip;
  }

  function hideTip() { if (tip) tip.classList.remove('is-show'); }

  function showTip(ev, minutes) {
    var t = ensureTip();
    var m = num(minutes, 0);
    t.textContent = '共走 ' + m + ' 分钟 · Together ' + m + ' min';
    t.style.left = (ev.clientX + 14) + 'px';
    t.style.top = (ev.clientY - 34) + 'px';
    t.classList.add('is-show');
  }

  /* ---------------- 渲染 ---------------- */

  /** 入口：渲染整套方案（只建一次 DOM） */
  function renderNav(payload, options) {
    clearNav();
    if (!ensureSvg()) return;
    var o = options || {};
    if (o.width) {
      svg.setAttribute('viewBox', '0 0 ' + o.width + ' ' + o.height);
      svg.setAttribute('width', o.width);
      svg.setAttribute('height', o.height);
    }
    nodes = {};
    (payload && payload.nodes || []).forEach(function (n) {
      if (n && n.id) nodes[n.id] = n;
    });

    var list = [];
    (payload && payload.routes || []).forEach(function (r, i) { list.push(normalize(r, false, i)); });
    (payload && payload.baselines || []).forEach(function (r) { list.push(normalize(r, true, 0)); });
    routes = list;

    routes.forEach(function (r, idx) { r.group = buildGroup(r, idx); });
    applyNavScale(curScale);
    setSelected(o.selectedId || (routes[0] && routes[0].id));
  }

  /** 逐条容错：任一字段缺失都能画（缺 personB 只画 A，shared 缺失不画高亮） */
  function normalize(raw, isBaseline, idx) {
    var r = raw || {};
    var a = r.personA || {};
    var b = r.personB || {};
    var slot = isBaseline ? 'baseline' : 'c' + ((idx % 3) + 1);
    return {
      id: r.id || ('route-' + Math.random().toString(36).slice(2, 8)),
      name: r.name || '未命名方案',
      explanation: typeof r.explanation === 'string' ? r.explanation : '',
      w: r.w || {},
      t0: num(r.t0, 18),
      aPts: simplify(normPoints(a.points)),
      bPts: simplify(normPoints(b.points)),
      aTime: num(a.timeMin, 0),
      bTime: num(b.timeMin, 0),
      aH: num(a.happiness, 0),
      bH: num(b.happiness, 0),
      shared: normPoints(r.shared),
      sharedTime: num(r.sharedTimeMin, 0),
      originNodeId: r.originNodeId || r.origin || '',
      destNodeId: r.destNodeId || r.dest || '',
      originName: r.originName || (nodes[r.originNodeId] || {}).name || '',
      destName: r.destName || (nodes[r.destNodeId] || {}).name || '',
      slot: slot,
      baseline: !!isBaseline
    };
  }

  function buildGroup(r, idx) {
    var g = el('g', {
      'class': 'nav-route nav-route--' + r.slot,
      'data-route-id': r.id
    });

    // 人 A / 人 B（B 与 A 完全相同则只画 A，避免叠色）
    [['a', r.aPts], ['b', r.bPts]].forEach(function (pair) {
      var pts = pair[1];
      if (!pts.length) return;
      if (pair[0] === 'b' && samePath(r.aPts, pts)) return;
      var d = RL.curveD(pts);
      if (!d) return;
      g.appendChild(markStroke(el('path', {
        d: d, 'class': 'nav-route__casing', fill: 'none', 'pointer-events': 'none'
      }), 7.5, r.baseline));
      g.appendChild(markStroke(el('path', {
        d: d, 'class': 'nav-route__main' + (pair[0] === 'b' ? ' nav-route__b' : ''),
        fill: 'none', 'pointer-events': 'stroke'
      }), r.baseline ? 4 : 5, r.baseline));
    });

    // 共走段：加粗发光 + 两端小圆点 + tooltip
    if (r.shared.length >= 2) {
      var sg = el('g', { 'class': 'nav-shared', 'data-shared-time': String(r.sharedTime) });
      var sd = RL.curveD(r.shared);
      if (sd) {
        sg.appendChild(markStroke(el('path', {
          d: sd, 'class': 'nav-shared__glow', fill: 'none', 'pointer-events': 'none'
        }), 13));
        sg.appendChild(markStroke(el('path', {
          d: sd, 'class': 'nav-shared__line', fill: 'none', 'pointer-events': 'stroke'
        }), 7));
        [r.shared[0], r.shared[r.shared.length - 1]].forEach(function (p) {
          var dot = el('circle', { cx: p.x, cy: p.y, 'class': 'nav-shared__dot', r: 4.5 });
          sg.appendChild(dot);
          sharedMarks.push({ el: dot });
        });
        sg.addEventListener('mouseenter', function (ev) { showTip(ev, r.sharedTime); });
        sg.addEventListener('mousemove', function (ev) { showTip(ev, r.sharedTime); });
        sg.addEventListener('mouseleave', hideTip);
        g.appendChild(sg);
      }
    }

    // A/B 端点徽标（两人端点不同才画）
    if (r.aPts.length && r.bPts.length && !samePath(r.aPts, r.bPts)) {
      [['start', 0], ['end', r.aPts.length - 1]].forEach(function (pair) {
        var ai = pair[1], bi = pair[0] === 'start' ? 0 : r.bPts.length - 1;
        var pa = r.aPts[ai], pb = r.bPts[bi];
        if (!pa || !pb || dist(pa, pb) < 6) return;
        badgeMarks.push({ el: makeBadge(g, pa, 'A', 'a'), x: pa.x, y: pa.y });
        badgeMarks.push({ el: makeBadge(g, pb, 'B', 'b'), x: pb.x, y: pb.y });
      });
    }

    g.addEventListener('click', function () {
      if (typeof global.NavFlow !== 'undefined') global.NavFlow.selectRoute(r.id);
    });
    svg.appendChild(g);
    return g;
  }

  function samePath(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (dist(a[i], b[i]) > 1) return false;
    return true;
  }

  function makeBadge(parent, p, letter, kind) {
    var g = el('g', { 'class': 'nav-badge nav-badge--' + kind });
    g.appendChild(el('circle', { cx: p.x, cy: p.y, r: 11, 'class': 'nav-badge__bg' }));
    var t = el('text', { x: p.x, y: p.y + 4, 'class': 'nav-badge__text', 'text-anchor': 'middle' });
    t.textContent = letter;
    g.appendChild(t);
    parent.appendChild(g);
    return g;
  }

  /* ---------------- 主选切换 ---------------- */

  function setSelected(id) {
    if (!svg) return;
    var target = null;
    routes.forEach(function (r) {
      var on = r.id === id;
      r.group.classList.toggle('is-selected', on);
      r.group.classList.toggle('is-dim', !on);
      if (on) target = r;
    });
    if (!target) return;
    selectedId = id;

    // 主选置顶（只移动节点，不重建）
    svg.appendChild(target.group);
    drawArrows(target);
    grow(target);
  }

  function grow(r) {
    var paths = r.group.querySelectorAll('.nav-route__main');
    if (!paths.length) return;
    var maxLen = 0;
    for (var i = 0; i < paths.length; i++) maxLen = Math.max(maxLen, paths[i].getTotalLength());
    var screenLen = maxLen * curScale;
    var dur = clamp(Math.round(screenLen * 1.4), 800, 1600);
    if (reduced()) {
      for (var j = 0; j < paths.length; j++) paths[j].style.strokeDasharray = 'none';
      return;
    }
    for (var k = 0; k < paths.length; k++) {
      var p = paths[k], L = p.getTotalLength();
      p.style.transition = 'none';
      p.style.strokeDasharray = L + ' ' + L;
      p.style.strokeDashoffset = String(L);
      void p.getBoundingClientRect();
      p.style.transition = 'stroke-dashoffset ' + dur + 'ms var(--ease-silk)';
      p.style.strokeDashoffset = '0';
      (function (node) {
        global.setTimeout(function () { node.style.strokeDasharray = 'none'; node.style.transition = ''; }, dur + 60);
      })(p);
    }
  }

  function drawArrows(r) {
    var old = r.group.querySelector('.nav-arrows');
    if (old) old.parentNode.removeChild(old);
    arrowMarks = arrowMarks.filter(function (m) { return m.live !== r.id; });
    var path = r.group.querySelector('.nav-route__main');
    if (!path) return;
    var L = path.getTotalLength();
    if (L < 60) return;
    var layer = el('g', { 'class': 'nav-arrows' });
    [0.28, 0.55, 0.8].forEach(function (f) {
      var p = path.getPointAtLength(L * f);
      var q = path.getPointAtLength(Math.min(L, L * f + 6));
      var deg = Math.atan2(q.y - p.y, q.x - p.x) * 180 / Math.PI;
      var arrow = el('path', { d: 'M-7 -5 L7 0 L-7 5 Z', 'class': 'nav-arrow' });
      layer.appendChild(arrow);
      arrowMarks.push({ el: arrow, x: p.x, y: p.y, deg: deg, live: r.id });
    });
    r.group.appendChild(layer);
  }

  function applyNavScale(scale) {
    var k = (scale && isFinite(scale) && scale > 0) ? scale : 1;
    curScale = k;
    strokeMarks.forEach(function (m) {
      m.el.setAttribute('stroke-width', (m.px / k).toFixed(2));
      if (m.dashed) m.el.setAttribute('stroke-dasharray', (7 / k).toFixed(2) + ' ' + (6 / k).toFixed(2));
    });
    arrowMarks.forEach(function (m) {
      m.el.setAttribute('transform', 'translate(' + m.x + ' ' + m.y + ') rotate(' + m.deg.toFixed(1) + ') scale(' + (1 / k).toFixed(4) + ')');
    });
    badgeMarks.forEach(function (m) {
      m.el.setAttribute('transform', 'translate(' + m.x + ' ' + m.y + ') scale(' + (1 / k).toFixed(4) + ') translate(' + (-m.x) + ' ' + (-m.y) + ')');
    });
    sharedMarks.forEach(function (m) { m.el.setAttribute('r', (4.5 / k).toFixed(2)); });
    if (global.NavFlow && typeof global.NavFlow.onScale === 'function') global.NavFlow.onScale(k);
  }

  function clearNav() {
    if (svg) while (svg.firstChild) svg.removeChild(svg.firstChild);
    strokeMarks = []; badgeMarks = []; arrowMarks = []; sharedMarks = [];
    routes = []; selectedId = null;
    hideTip();
  }

  /* ---------------- 扩展 RouteLayer，并接管 applyScale ---------------- */
  var prevApply = RL.applyScale;
  RL.applyScale = function (scale) {
    if (typeof prevApply === 'function') prevApply(scale);
    applyNavScale(scale);
  };
  RL.initNav = function (w, h) {
    ensureSvg();
    if (svg) {
      svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
      svg.setAttribute('width', w);
      svg.setAttribute('height', h);
    }
  };
  RL.renderNav = renderNav;
  RL.setNavSelected = setSelected;
  RL.clearNav = clearNav;
  RL.simplify = simplify;
  RL.NAV_SIMPLIFY_TOL = SIMPLIFY_TOL;

})(window);
