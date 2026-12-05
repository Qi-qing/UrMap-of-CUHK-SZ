/* =========================================================================
 * routeLayer.js —— 路线叠加层
 * -------------------------------------------------------------------------
 * 本阶段（v0.1）为空实现：
 *   - 页面默认不绘制任何路线；只提供渲染容器与对外接口
 *   - 真正的路线绘制接口 loadRoutes(routeData) 已预留，算法就位后直接接数据即可
 *   - drawExample() 保留为开发调试用（控制台手动调用 RouteLayer.drawExample()），
 *     不会被主程序自动调用
 *
 * 坐标：与 POI 一致，全部使用 assets/map.jpg 的原始像素坐标。
 *      SVG 使用 viewBox="0 0 图片宽 图片高"，尺寸与 stage 完全重合，
 *      因此路线会随地图一起缩放/平移，无需额外换算。
 *
 * 线宽处理（重要）：
 *      由于 SVG 位于被 CSS transform 缩放的 stage 内，
 *      vector-effect:non-scaling-stroke 对"祖先 CSS 变换"不起作用，
 *      线宽会被一起缩放（7027px 宽的底图上会细到看不见）。
 *      因此这里在 applyScale(scale) 里把"屏幕像素线宽"除以 scale 换算成
 *      图片单位写回 SVG，实现"随缩放保持屏幕上粗细恒定"。
 *
 * ===================== 算法端预期数据格式（重要） =====================
 * loadRoutes(routeData) 期望收到：
 *
 *   {
 *     nodes: [
 *       { id: "N13", x: 1240, y: 860 },
 *       { id: "N07", x: 1520, y: 720 }
 *     ],
 *     routes: [
 *       {
 *         name: "路线 A Route A",
 *         timeMin: 8.5,          // 预计耗时（分钟）
 *         happiness: 0.87,       // 舒适度/愉悦度评分，0~1
 *         points: [              // 折线顶点，按行进顺序排列，图片像素坐标
 *           { x: 1240, y: 860 },
 *           { x: 1300, y: 900 },
 *           { x: 1520, y: 720 }
 *         ]
 *       }
 *     ]
 *   }
 *
 * 约定：
 *   - nodes 为路网节点全集；routes 为若干条候选路线
 *   - points 的每个点应能对应到 nodes 中的节点（或节点间的插值点）
 *   - 本文件不做任何路径计算，只负责"把点画出来"
 * ======================================================================
 * ========================================================================= */
(function (global) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';

  var el = { svg: null };
  var imgW = 0;
  var imgH = 0;
  var curScale = 1;      // 当前 屏幕px / 图片px
  var marks = [];        // 记录所有需要按 scale 换算尺寸的图元

  /* 示例折线：用归一化比例定义，再按底图实际尺寸换算成图片坐标。
     ⚠ 仅调试用（RouteLayer.drawExample() 手动触发），主流程不再自动绘制。 */
  var EXAMPLE_RATIO = [
    [0.16, 0.20],
    [0.26, 0.30],
    [0.36, 0.44],
    [0.48, 0.40],
    [0.60, 0.50],
    [0.72, 0.62],
    [0.84, 0.74]
  ];

  function svgEl(tag, attrs) {
    var node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (var k in attrs) {
        if (attrs.hasOwnProperty(k)) node.setAttribute(k, attrs[k]);
      }
    }
    return node;
  }

  /** 登记一个图元：type = 'stroke'（线宽）| 'r'（半径），px = 期望的屏幕像素尺寸 */
  function record(node, type, px, dashed) {
    marks.push({ el: node, type: type, px: px, dashed: !!dashed });
    return node;
  }

  /**
   * 初始化
   * @param {number} width  底图原始宽（图片像素）
   * @param {number} height 底图原始高（图片像素）
   */
  function init(width, height) {
    el.svg = document.getElementById('route-layer');
    imgW = width || 0;
    imgH = height || 0;

    if (!el.svg) {
      console.warn('[routeLayer] 未找到 #route-layer 节点');
      return;
    }

    // SVG 视口与 stage 完全重合：1 SVG 单位 = 1 图片像素
    el.svg.setAttribute('viewBox', '0 0 ' + imgW + ' ' + imgH);
    el.svg.setAttribute('width', imgW);
    el.svg.setAttribute('height', imgH);
    el.svg.style.width = imgW + 'px';
    el.svg.style.height = imgH + 'px';
  }

  /** 清空图层 */
  function clear() {
    marks = [];
    if (!el.svg) return;
    while (el.svg.firstChild) el.svg.removeChild(el.svg.firstChild);
  }

  /**
   * 由地图变换驱动：把"屏幕像素尺寸"换算成图片单位。
   * scale = baseScale * zoom（屏幕 px / 图片 px）
   */
  function applyScale(scale) {
    curScale = (scale && isFinite(scale) && scale > 0) ? scale : 1;
    var k = curScale;

    for (var i = 0; i < marks.length; i++) {
      var m = marks[i];
      var v = (m.px / k).toFixed(2);
      if (m.type === 'r') {
        m.el.setAttribute('r', v);
      } else {
        m.el.setAttribute('stroke-width', v);
        if (m.dashed) m.el.setAttribute('stroke-dasharray', (10 / k).toFixed(2) + ' ' + (8 / k).toFixed(2));
      }
    }
  }

  /* =======================================================================
   * 曲线生成（v0.10 样条 / v0.11 自己补弯）
   * ---------------------------------------------------------------------
   * 画出来的是「曲线」而不是折线：顶点是控制点，曲线**穿过每一个顶点**
   * （插值样条，不是逼近的 B 样条），因此编辑器里点在哪、线就过哪。
   *
   * 采用向心 Catmull-Rom（centripetal, α = 0.5）转三次贝塞尔的经典做法：
   *   · 曲线穿过全部顶点，缓弯处切线连续（C¹），视觉上顺滑；
   *   · α = 0.5 抑制均匀参数化在弯道处的「过冲 / 打圈」；
   *   · 首末顶点用镜像虚拟点求切线，端点处不会突然甩出去；
   *   · 转角超过 70° 先做一小段切角（fillet）再平滑：拐角变成圆角，
   *     也不会像原始 Catmull-Rom 那样在直角处鼓到道路外面。
   *
   * 顶点只给出"走向"，不给"弧度"：照着点连，长段就是一条笔直的尺子线，
   * 放大后和手绘底图完全不搭。所以 v0.11 起由渲染层**自己补弯**：每段中点
   * 插一个横向偏移的虚拟控制点（bendStraight），样条穿过它就鼓成一段浅弧。
   * 两个点的路也一样有弧度，不再是直线。虚拟点只活在渲染里，不写回 points。
   *
   * 只有显式 curve:false（或 CURVE.enabled = false）才退化为折线。
   * ==================================================================== */

  var CURVE = {
    alpha: 0.5,          // 0.5 = 向心参数化；0 = 均匀（易过冲），1 = 弦长
    enabled: true,
    sharpCos: 0.342,     // cos(70°)：转角小于 70° 走样条；更急的先切角
    maxHandle: 0.42,     // 控制柄上限 = 段长 × 0.42（抑制鼓包）
    fillet: 0.10,        // 切角长度 = 相邻较短边 × 0.10
    bow: 0.07,           // 每段的拱高 = 段长 × 0.07（渲染层自己补的弯）
    bowMax: 28,          // 拱高上限（图片像素）：长段也不会甩出去
    bowMin: 55           // 段长不足 55px 不拱，免得短线抖成波浪
  };

  function dist2d(a, b) {
    var dx = b.x - a.x, dy = b.y - a.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  /** 顶点 p 处的转向余弦：1 = 直行，0 = 直角，-1 = 掉头 */
  function turnCos(prev, p, next) {
    var ix = p.x - prev.x, iy = p.y - prev.y;
    var ox = next.x - p.x, oy = next.y - p.y;
    var il = Math.sqrt(ix * ix + iy * iy) || 1e-6;
    var ol = Math.sqrt(ox * ox + oy * oy) || 1e-6;
    return (ix * ox + iy * oy) / (il * ol);
  }

  /**
   * 转向余弦 → 控制柄权重 0~1。
   * 直行给满（弧度充分），转角超过阈值后平滑衰减到 0（拐角跟着变尖），
   * 过渡区用 smoothstep 而不是线性，避免曲率在阈值处突变。
   */
  function smoothStep(cosTurn) {
    var t = (cosTurn - CURVE.sharpCos) / (1 - CURVE.sharpCos);
    if (!(t > 0)) return 0;
    if (t >= 1) return 1;
    return t * t * (3 - 2 * t);
  }

  /** 去掉连续重复点（同一点连点会让切线长度归零，产生尖刺） */
  function dedupe(points) {
    var out = [];
    for (var i = 0; i < points.length; i++) {
      var p = points[i];
      if (!p || !isFinite(p.x) || !isFinite(p.y)) continue;
      if (!out.length || dist2d(out[out.length - 1], p) > 0.5) {
        out.push({ x: Number(p.x), y: Number(p.y) });
      }
    }
    return out;
  }

  /**
   * 控制点是否落在 a→b 这条直线上（垂距 ≤ tol 图片像素）。
   * 用来判断"这一段其实是直线"，从而输出 L 而不是退化的 C。
   */
  function onLine(a, b, x, y, tol) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var len = Math.sqrt(dx * dx + dy * dy) || 1e-6;
    var cross = Math.abs((x - a.x) * dy - (y - a.y) * dx) / len;
    return cross <= (tol || 0.05);
  }

  function fnum(v) {
    return (Math.round(v * 100) / 100);
  }

  /** 折线 d（显式 curve:false 或 CURVE.enabled=false 时的降级路径） */
  function polylineD(points) {
    return points.map(function (p, i) {
      return (i === 0 ? 'M' : 'L') + fnum(p.x) + ' ' + fnum(p.y);
    }).join(' ');
  }

  /**
   * 急弯切角：把转角 > 70° 的顶点替换成两边各退 r 的两个点。
   * 样本点因此在拐角内侧"抹"掉一小块，样条再过的时候就变成圆角，
   * 而不是贴着原顶点鼓出去（Catmull-Rom 在直角处的固有过冲）。
   * r 取相邻较短边的 10%，最多吃掉一小段，不改变道路走向。
   */
  function filletSharp(pts) {
    if (pts.length < 3) return pts;
    var out = [pts[0]];
    for (var i = 1; i < pts.length - 1; i++) {
      var prev = pts[i - 1], p = pts[i], next = pts[i + 1];
      if (turnCos(prev, p, next) >= CURVE.sharpCos) { out.push(p); continue; }

      var lp = dist2d(p, prev), ln = dist2d(p, next);
      var r = Math.min(lp, ln) * CURVE.fillet;
      if (!(r > 0.5)) { out.push(p); continue; }

      out.push({ x: p.x + (prev.x - p.x) * (r / lp), y: p.y + (prev.y - p.y) * (r / lp) });
      out.push({ x: p.x + (next.x - p.x) * (r / ln), y: p.y + (next.y - p.y) * (r / ln) });
    }
    out.push(pts[pts.length - 1]);
    return out;
  }

  /**
   * 直段「自己补弯」：给每段插一个横向偏移的虚拟中点，让尺子线变成手绘弧。
   * ---------------------------------------------------------------------
   * 为什么要补：顶点只说明"从哪走到哪"，不说明"怎么弯"。两个点直接连就是
   * 一条尺子画的直线，放大后跟手绘底图完全不搭。这里由渲染层自己把弯画
   * 出来：段中点沿法向偏移 sag = min(段长 × CURVE.bow, CURVE.bowMax)，
   * 插进点列后样条穿过它，直段就鼓成一段浅弧。
   *
   * 三条闸门，避免把好线画坏：
   *   · 段够长才拱：短段（bowMin 以下）拱了像抖动；
   *   · 拱高按段长取比例并封顶：长段不会甩成大弧，短段也不会看不出来；
   *   · 方向取"远离路径重心"的一侧：环线整体往外鼓成手绘圈，不会往里瘪；
   *     重心几乎压在段中线上（一条直路）时退回左法向，保证整条线同侧，
   *     不会一段一翻面摆成波浪。
   *
   * 虚拟点只活在渲染里，不写回 points —— 数据、契约、求解端全都不受影响。
   *
   * @param {Array<{x:number,y:number}>} pts 去重后的顶点列
   * @returns {Array<{x:number,y:number}>} 新的点列（必要时含虚拟中点）
   */
  function bendStraight(pts) {
    if (!(CURVE.bow > 0) || !pts || pts.length < 2) return pts;

    // 路径重心：用来判断"哪边算外侧"，让环线往外鼓而不是往里瘪
    var cx = 0, cy = 0;
    for (var k = 0; k < pts.length; k++) { cx += pts[k].x; cy += pts[k].y; }
    cx /= pts.length; cy /= pts.length;

    var out = [];
    for (var i = 0; i < pts.length - 1; i++) {
      var a = pts[i], b = pts[i + 1];
      out.push(a);

      var len = dist2d(a, b);
      if (len < CURVE.bowMin) continue;

      var sag = Math.min(len * CURVE.bow, CURVE.bowMax);
      if (!(sag > 0.5)) continue;

      // 左法向（屏幕坐标 y 向下：(dy, -dx) 指向前进方向的左手侧）
      var nx = (b.y - a.y) / len;
      var ny = (a.x - b.x) / len;
      // 重心明显在这一侧的对面 → 翻向"外侧"；重心几乎压在中线上（直路）
      // 时保持左法向，避免每段各自翻面摆成波浪
      var mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      var off = (mx - cx) * nx + (my - cy) * ny;
      if (off < -Math.max(4, len * 0.08)) { nx = -nx; ny = -ny; }

      out.push({ x: mx + nx * sag, y: my + ny * sag });
    }
    out.push(pts[pts.length - 1]);
    return out;
  }

  /**
   * 顶点序列 → 平滑曲线的 SVG path d。
   * @param {Array<{x:number,y:number}>} points 控制点（曲线穿过它们）
   * @param {Object} [opts] { alpha, curve:false, startAt:1 }
   *        startAt=1：第 0 个点只用来定切线、不作为起点（橡皮筋预览要从
   *        上一个已确认顶点切入时才顺，否则会盖住已画好的那段）
   * @returns {string} d 属性（空串表示点不够）
   */
  function curveD(points, opts) {
    var o = opts || {};
    var pts = dedupe(points || []);
    if (pts.length < 2) return '';
    if (o.curve === false || CURVE.enabled === false) {
      return polylineD(o.startAt === 1 ? pts.slice(1) : pts);
    }
    // 橡皮筋是"临时预览"：跟着指针走，不补弯也不切角（保留原索引）
    if (o.startAt !== 1) {
      pts = bendStraight(pts);   // 自己补弯：长直段鼓成浅弧
      pts = filletSharp(pts);    // 急弯切角：拐角变圆角，不外扩
    }

    var alpha = (o.alpha != null && isFinite(o.alpha)) ? o.alpha : CURVE.alpha;
    var start = (o.startAt === 1 && pts.length >= 3) ? 1 : 0;
    var d = 'M' + fnum(pts[start].x) + ' ' + fnum(pts[start].y);

    for (var i = start; i < pts.length - 1; i++) {
      var p1 = pts[i];
      var p2 = pts[i + 1];
      // 首/末段用镜像虚拟点，端点切线自然，不会甩尾
      var p0 = i > 0 ? pts[i - 1] : { x: 2 * p1.x - p2.x, y: 2 * p1.y - p2.y };
      var p3 = (i + 2 < pts.length) ? pts[i + 2] : { x: 2 * p2.x - p1.x, y: 2 * p2.y - p1.y };

      // 向心节点参数：t_{i+1} = t_i + |P_i P_{i+1}|^alpha
      var t0 = 0;
      var t1 = t0 + Math.pow(Math.max(dist2d(p0, p1), 1e-4), alpha);
      var t2 = t1 + Math.pow(Math.max(dist2d(p1, p2), 1e-4), alpha);
      var t3 = t2 + Math.pow(Math.max(dist2d(p2, p3), 1e-4), alpha);

      var segLen = dist2d(p1, p2) || 1e-4;
      var dt = (t2 - t1) / 3;

      /* ---- 入柄 c1：邻点混合切线，长度按转角连续衰减 ----
         直行（cos≈1）给足弧度；转得越急柄越短（切角后的圆角段约 45°，
         权重 0.5 左右，正好是"圆润但不甩出去"的量）。 */
      var a1 = turnCos(p0, p1, p2);
      var w1 = smoothStep(a1);
      var c1x = p1.x, c1y = p1.y;
      if (w1 > 0.001) {
        var m1x = (p2.x - p0.x) / (t2 - t0);
        var m1y = (p2.y - p0.y) / (t2 - t0);
        var m1len = Math.sqrt(m1x * m1x + m1y * m1y) || 1e-6;
        var c1len = Math.min(dt * m1len, segLen * CURVE.maxHandle) * w1;
        c1x = p1.x + (m1x / m1len) * c1len;
        c1y = p1.y + (m1y / m1len) * c1len;
      }

      /* ---- 出柄 c2：对称处理（沿 p2→p1 方向回退） ---- */
      var a2 = turnCos(p3, p2, p1);
      var w2 = smoothStep(a2);
      var c2x = p2.x, c2y = p2.y;
      if (w2 > 0.001) {
        var m2x = (p3.x - p1.x) / (t3 - t1);
        var m2y = (p3.y - p1.y) / (t3 - t1);
        var m2len = Math.sqrt(m2x * m2x + m2y * m2y) || 1e-6;
        var c2len = Math.min(dt * m2len, segLen * CURVE.maxHandle) * w2;
        c2x = p2.x - (m2x / m2len) * c2len;
        c2y = p2.y - (m2y / m2len) * c2len;
      }

      // 两个控制柄都落在这一段的直线上 = 这段本来就是直的（共线点 /
      // 掉头被抑制）：输出 L，不留退化的三次贝塞尔
      if (onLine(p1, p2, c1x, c1y) && onLine(p1, p2, c2x, c2y)) {
        d += ' L' + fnum(p2.x) + ' ' + fnum(p2.y);
      } else {
        d += ' C' + fnum(c1x) + ' ' + fnum(c1y) +
             ' ' + fnum(c2x) + ' ' + fnum(c2y) +
             ' ' + fnum(p2.x) + ' ' + fnum(p2.y);
      }
    }
    return d;
  }

  /**
   * 画一条路线（曲线；长直段自动补弯，显式 curve:false 才画折线）
   * @param {Array<{x:number,y:number}>} points 图片坐标控制点列
   * @param {Object} [style] { color, width, dashed, curve }
   */
  function drawPolyline(points, style) {
    if (!el.svg || !points || points.length < 2) return null;

    var s = style || {};
    var color = s.color || '#2E7D32';
    var width = s.width || 5;       // 屏幕像素（不是图片像素）
    var dashed = !!s.dashed;

    var d = curveD(points, { curve: s.curve });
    if (!d) return null;

    // 1) 外发光：颜色淡淡的宽描边，让路线在复杂底图上"透出来"
    el.svg.appendChild(record(svgEl('path', {
      d: d,
      fill: 'none',
      stroke: color,
      'stroke-opacity': '0.16',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'pointer-events': 'none'
    }), 'stroke', width + 8));

    // 2) 衬底（casing）：白色描边，隔开底图花色，路线无论压在哪都读得清
    el.svg.appendChild(record(svgEl('path', {
      d: d,
      fill: 'none',
      stroke: 'rgba(255, 255, 255, 0.92)',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
      'pointer-events': 'none'
    }), 'stroke', width + 3.5, dashed));

    // 3) 主线（class 供 CSS 挂 hover；指针命中只在描边上，见 .route-line）
    var main = record(svgEl('path', {
      d: d,
      class: 'route-line' + (s.draft ? ' route-line--draft' : ''),
      fill: 'none',
      stroke: color,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round'
    }), 'stroke', width, dashed);
    el.svg.appendChild(main);

    // 4) 起终点圆点（白底 + 色描边，压在任何底图上都清晰）
    [points[0], points[points.length - 1]].forEach(function (p, i) {
      var dot = svgEl('circle', {
        cx: p.x,
        cy: p.y,
        r: 6,
        fill: i === 0 ? '#FFFFFF' : color,
        stroke: color,
        'stroke-width': 2,
        'pointer-events': 'none'
      });
      el.svg.appendChild(dot);
      record(dot, 'r', 4.5);
      record(dot, 'stroke', 2);
    });

    // 立即按当前缩放套用尺寸，避免"先粗后细"的跳变
    applyScale(curScale);

    return main;
  }

  /* ---------------- 批量渲染（正式路线） ---------------- */

  /** 读取主题 --primary（hex 或 rgb() 均可），失败回退到固定绿 */
  function themePrimary() {
    var fallback = [46, 125, 50];
    try {
      var v = getComputedStyle(document.documentElement).getPropertyValue('--primary').trim();
      var m = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
      if (m) {
        var hex = m[1].length === 3
          ? m[1].replace(/./g, function (c) { return c + c; })
          : m[1];
        return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
      }
      var r = v.match(/^rgba?\(([^)]+)\)/);
      if (r) {
        var parts = r[1].split(',').map(Number);
        if (parts.length >= 3) return [parts[0], parts[1], parts[2]];
      }
    } catch (e) { /* 忽略 */ }
    return fallback;
  }

  /** 幸福度（0~10）→ 描边色：灰绿（低）→ 主题绿（高），连续插值 */
  function colorForHappiness(h) {
    var hi = themePrimary();
    var lo = [116, 132, 122];       // 低分：偏灰的深绿（比底图的翠绿更沉，压得住）
    var t = Math.max(0, Math.min(1, (isFinite(h) ? h : 0) / 10));   // v0.8：0~10 归一化
    var r = Math.round(lo[0] + (hi[0] - lo[0]) * t);
    var g = Math.round(lo[1] + (hi[1] - lo[1]) * t);
    var b = Math.round(lo[2] + (hi[2] - lo[2]) * t);
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  /**
   * 批量画正式路线（data/paths.json 的 paths 数组）。
   * 每条按 happiness 插值上色，并挂 <title>（原生悬停提示）：
   * 名称 · happiness H · time t min（字段名与计算端变量一致）。
   * v0.6：条目可带 id（写到主线的 data-path-id，供开发面板点击选中）与
   * selected（加粗 + 满不透明 + route-line--selected 类）。
   * @param {Array} list [{ id, name, happiness, time, points, selected }]
   */
  function drawPaths(list) {
    clear();
    if (!el.svg || !Array.isArray(list)) return;

    list.forEach(function (p) {
      if (!p || !p.points || p.points.length < 2) return;
      var main = drawPolyline(p.points, {
        color: colorForHappiness(p.happiness),
        width: p.selected ? 6.5 : 5
      });
      if (!main) return;

      if (p.id != null && p.id !== '') {
        main.setAttribute('data-path-id', String(p.id));
      }
      if (p.selected) {
        main.setAttribute('class',
          (main.getAttribute('class') || '') + ' route-line--selected');
      }

      var label =
        (p.name || p.id || '(未命名)') +
        ' · happiness ' + (p.happiness != null ? p.happiness : '—') +
        ' · time ' + (p.time != null && p.time > 0 ? p.time + ' min' : '—');
      var title = svgEl('title');
      title.textContent = label;
      main.appendChild(title);
    });
  }

  /** 画示例折线（仅调试用，主流程不调用） */
  function drawExample() {
    if (!imgW || !imgH) return;
    var pts = EXAMPLE_RATIO.map(function (r) {
      return { x: Math.round(r[0] * imgW), y: Math.round(r[1] * imgH) };
    });
    drawPolyline(pts, { color: '#2E7D32', width: 5, dashed: false });
    console.info('[routeLayer] 已绘制示例折线（调试占位）；正式路线由 loadRoutes(routeData) 驱动。');
  }

  /**
   * ===== 对外接口：加载路线 =====
   * 传入合法数据则渲染 routes[0]；传入 null / 空数据则清空图层（默认状态 = 什么都不画）。
   * 数据格式见文件头注释。
   */
  function load(routeData) {
    clear();

    var route = routeData && routeData.routes && routeData.routes[0];
    var pts = route && route.points;

    if (pts && pts.length >= 2) {
      drawPolyline(pts, { color: '#2E7D32', width: 5 });
      console.info('[routeLayer] 已渲染路线：' +
                   (route.name || '(未命名)') +
                   '，耗时 ' + (route.timeMin != null ? route.timeMin + ' min' : '—') +
                   '，愉悦度 ' + (route.happiness != null ? route.happiness : '—') +
                   '，顶点数 ' + pts.length);
      return;
    }

    // 无数据：保持图层为空，等待算法端接入
    if (routeData != null) {
      console.info('[routeLayer] 未收到合法路线数据，图层保持为空。');
    }
  }

  global.RouteLayer = {
    init: init,
    load: load,
    loadPaths: drawPaths,
    drawPaths: drawPaths,
    clear: clear,
    applyScale: applyScale,
    drawPolyline: drawPolyline,
    drawExample: drawExample,
    /* v0.10 曲线：控制点 → path d（其它图层复用，保证全站线型一致） */
    curveD: curveD,
    /* v0.11 自己补弯：导出便于单测/调参，正常渲染由 curveD 内部调用 */
    bendStraight: bendStraight,
    polylineD: polylineD,
    CURVE: CURVE
  };

})(window);
