/* =========================================================================
 * map.js —— 底图加载 / 缩放 / 平移 / 坐标换算
 * -------------------------------------------------------------------------
 * 坐标系约定（核心设计，全项目唯一真源）：
 *   1. 一切业务坐标（POI、路网节点、路线折线、临近查询、命中判定）
 *      都是 assets/map.jpg 的原始像素坐标，基于图片自然尺寸（naturalWidth/Height），
 *      与浏览器窗口尺寸无关。
 *   2. 加载时把地图"等比缩放至刚好铺满视口"（cover，较长边贴合视口、
 *      居中裁切另一边），因此最小缩放下页面无留白；
 *      背景色 #F5F4EF 仅在窗口宽高比变化的过程中可能瞬时可见。
 *   3. 缩放/平移只作用于 #map-stage 的 transform：
 *        transform = translate3d(tx, ty, 0) scale(baseScale * zoom)
 *      其中 baseScale = cover 比例，zoom ∈ [1, 4]（1 = 刚好铺满）。
 *   4. 换算公式（s = baseScale * zoom）：
   *        imageToScreen(x, y)  -> { x: tx + x * s,     y: ty + y * s }
   *        screenToImage(px, py)-> { x: (px - tx) / s, y: (py - ty) / s }
   *      screen 坐标以 .viewport 左上角为原点（不是 clientX/clientY）。
   *   5. 平移受 clampPan() 钳制：图片边缘永远不会被拖进视口内，
   *      因此任何缩放/拖拽/窗口变化后，页面始终被地图完整覆盖。
   * ========================================================================= */
(function (global) {
  'use strict';

  /* ---------------- 可调参数 ---------------- */
  var DEFAULTS = {
    zoomMin: 1,          // 最小缩放 = 刚好铺满视口（cover），再小就会出现留白
    zoomMax: 4,          // 最大缩放（相对铺满比例）
    easeMs: 200,         // 滚轮/按钮缩放缓动时长
    restoreRouteDelay: 140, // 缩放静止后恢复路线层的等待（ms）
    clickSlop: 5,        // 位移 < 5px 判定为单击（与拖拽区分）
    wheelSpeed: 0.0015,  // 滚轮灵敏度
    wheelStepMax: 1.28,  // 单次滚轮最大倍率，避免触控板一下跳太远
    fallbackW: 2048,     // 底图缺失时的占位尺寸（保证仍可交互调试）
    fallbackH: 1400
  };

  var cfg = {};

  /* ---------------- DOM ---------------- */
  var el = { viewport: null, stage: null, img: null, underlay: null };

  /* ---------------- 状态 ---------------- */
  var imgW = 0;              // 图片原始宽（图片像素）
  var imgH = 0;              // 图片原始高
  var base = 1;              // contain 比例：屏幕 px / 图片 px
  var cur = { zoom: 1, tx: 0, ty: 0 };  // 当前实际渲染值
  var dst = { zoom: 1, tx: 0, ty: 0 };  // 缓动目标值
  var rafId = 0;
  var underlayRatio = 1;   // 高清图尺寸 / 低清兜底图尺寸（约 7027/2560）
  var scalingTimer = 0;    // 缩放静止后恢复路线层的防抖计时器
  var easeFrom = null;
  var easeStart = 0;
  var lastEmittedScale = -1;
  var drag = null;
  var ready = false;
  var suppressBlank = false;  // 一次性"空白单击抑制"开关（小窗的窗外单击关窗用）
  var hooks = { onBlankClick: null, onContextMenu: null, onTransform: null };

  /* ---------------- 小工具 ---------------- */
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function now() { return (global.performance && performance.now) ? performance.now() : Date.now(); }
  function scaleOf(zoom) { return base * zoom; }

  /* 视口尺寸（不含滚动条） */
  function viewportSize() {
    return { w: el.viewport.clientWidth, h: el.viewport.clientHeight };
  }

  /* 把鼠标/指针事件换算为相对 .viewport 左上角的屏幕坐标 */
  function toViewportPoint(ev) {
    var r = el.viewport.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  }

  /* ---------------- 渲染 ---------------- */
  function applyTransform() {
    var s = scaleOf(cur.zoom);
    var tr = 'translate3d(' + cur.tx + 'px,' + cur.ty + 'px,0)';
    el.stage.style.transform = tr + ' scale(' + s + ')';
    // 低清兜底图与 stage 共用平移，缩放需额外乘尺寸比（2560px → 7027px），
    // 这样它与高清底图逐像素对齐；瓦片没画完时透出的画面位置完全一致。
    if (el.underlay) {
      el.underlay.style.transform = tr + ' scale(' + (s * underlayRatio) + ')';
    }

    // 缩放比例变化时才通知外部（POI 反向缩放用），避免拖拽时每帧重排
    if (Math.abs(s - lastEmittedScale) > 1e-6) {
      lastEmittedScale = s;
      // 路线层是 7027×4251 的 SVG，缩放时每帧改 stroke-width 会触发
      // 超大矢量层重栅格化、露出黑色瓦片。缩放期间整体隐藏路线层，
      // 静止后恢复（位置由 transform 保证，恢复时立即对齐）。
      if (el.stage) el.stage.classList.add('is-scaling');
      if (scalingTimer) global.clearTimeout(scalingTimer);
      scalingTimer = global.setTimeout(function () {
        scalingTimer = 0;
        if (el.stage) el.stage.classList.remove('is-scaling');
      }, cfg.restoreRouteDelay);
      if (typeof hooks.onTransform === 'function') hooks.onTransform(s, cur.zoom);
    }
  }

  /* ---------------- 缓动 ---------------- */
  function stopEase() {
    if (rafId) {
      global.cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function startEase() {
    // 目标与当前几乎一致时不做动画
    if (Math.abs(dst.zoom - cur.zoom) < 1e-5 &&
        Math.abs(dst.tx - cur.tx) < 0.05 &&
        Math.abs(dst.ty - cur.ty) < 0.05) {
      cur.zoom = dst.zoom; cur.tx = dst.tx; cur.ty = dst.ty;
      applyTransform();
      return;
    }

    easeFrom = { zoom: cur.zoom, tx: cur.tx, ty: cur.ty };
    easeStart = now();

    if (!rafId) rafId = global.requestAnimationFrame(stepEase);
  }

  function stepEase() {
    var t = clamp((now() - easeStart) / cfg.easeMs, 0, 1);
    var k = 1 - Math.pow(1 - t, 3);   // easeOutCubic

    cur.zoom = easeFrom.zoom + (dst.zoom - easeFrom.zoom) * k;
    cur.tx   = easeFrom.tx   + (dst.tx   - easeFrom.tx)   * k;
    cur.ty   = easeFrom.ty   + (dst.ty   - easeFrom.ty)   * k;

    if (t >= 1) {
      cur.zoom = dst.zoom; cur.tx = dst.tx; cur.ty = dst.ty;
      rafId = 0;
      applyTransform();
      return;
    }

    applyTransform();
    rafId = global.requestAnimationFrame(stepEase);
  }

  /* ---------------- 平移边界钳制 ---------------- */
  /**
   * 把平移量钳制在"图片始终覆盖整个视口"的范围内：
   * 因为 zoom >= 1（cover）时 imgW*s >= vw、imgH*s >= vh 恒成立，
   * 所以 tx ∈ [vw - imgW*s, 0]、ty ∈ [vh - imgH*s, 0] 总有解。
   * 效果：任何缩放/拖拽/定位后，页面都不会露出 #F5F4EF 留白。
   */
  function clampPan(z, tx, ty) {
    var vs = viewportSize();
    var s = scaleOf(z);
    var minX = vs.w - imgW * s;
    var minY = vs.h - imgH * s;
    if (minX > 0) tx = minX / 2;               // 理论到不了（防御性兜底：居中）
    else tx = clamp(tx, minX, 0);
    if (minY > 0) ty = minY / 2;
    else ty = clamp(ty, minY, 0);
    return { tx: tx, ty: ty };
  }

  /* ---------------- 缩放 ---------------- */
  /**
   * 以视口内某一点为锚点缩放（滚轮缩放的核心）。
   * 锚点在图片坐标系中的位置保持不动 —— 即"朝光标缩放"。
   * 注意：目标值基于 dst 计算，连续滚轮时可以自然累加，不会互相打断。
   */
  function zoomAt(px, py, nextZoom) {
    if (!ready) return;

    var nz = clamp(nextZoom, cfg.zoomMin, cfg.zoomMax);
    var sd = scaleOf(dst.zoom);

    // 锚点对应的图片坐标
    var ix = (px - dst.tx) / sd;
    var iy = (py - dst.ty) / sd;

    var ns = scaleOf(nz);
    dst.zoom = nz;
    var p = clampPan(nz, px - ix * ns, py - iy * ns);
    dst.tx = p.tx;
    dst.ty = p.ty;

    startEase();
  }

  /** 以视口中心为基准设置缩放倍数（+/− 按钮、外部 API 使用） */
  function setZoom(z) {
    var vs = viewportSize();
    zoomAt(vs.w / 2, vs.h / 2, z);
  }

  /** 相对倍数缩放（+/− 按钮） */
  function zoomBy(factor) {
    setZoom(dst.zoom * factor);
  }

  /**
   * 把某个图片坐标点移到视口中心并缩放到指定倍数。
   * 用于「右键选点 → 选择 Select」后的定位。
   */
  function focusOn(ix, iy, z) {
    if (!ready) return;
    var vs = viewportSize();
    var nz = clamp(typeof z === 'number' ? z : dst.zoom, cfg.zoomMin, cfg.zoomMax);
    var ns = scaleOf(nz);
    dst.zoom = nz;
    var p = clampPan(nz, vs.w / 2 - ix * ns, vs.h / 2 - iy * ns);
    dst.tx = p.tx;
    dst.ty = p.ty;
    startEase();
  }

  /**
   * 让一组图片坐标点完整可见（Fit route）。
   * 用 400ms 左右的缓动把视口中心平移到包围盒中心，并自动选缩放倍数。
   */
  function fitBounds(points, options) {
    if (!ready || !Array.isArray(points) || !points.length) return;
    var pad = (options && options.padding != null) ? options.padding : 96;
    var minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    points.forEach(function (p) {
      if (!p || !isFinite(p.x) || !isFinite(p.y)) return;
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    });
    if (!isFinite(minX)) return;
    var vs = viewportSize();
    var w = Math.max(1, maxX - minX), h = Math.max(1, maxY - minY);
    var zx = (vs.w - pad * 2) / (w * base);
    var zy = (vs.h - pad * 2) / (h * base);
    var nz = clamp(Math.min(zx, zy), cfg.zoomMin, cfg.zoomMax);
    var ns = scaleOf(nz);
    var cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    dst.zoom = nz;
    var p = clampPan(nz, vs.w / 2 - cx * ns, vs.h / 2 - cy * ns);
    dst.tx = p.tx;
    dst.ty = p.ty;
    startEase();
  }

  /* ---------------- 坐标换算（对外 API） ---------------- */
  /** 图片坐标 -> 视口屏幕坐标（基于当前实际渲染值，用于命中判定） */
  function imageToScreen(x, y) {
    var s = scaleOf(cur.zoom);
    return { x: cur.tx + x * s, y: cur.ty + y * s };
  }

  /** 视口屏幕坐标 -> 图片坐标 */
  function screenToImage(px, py) {
    var s = scaleOf(cur.zoom);
    return { x: (px - cur.tx) / s, y: (py - cur.ty) / s };
  }

  /* ---------------- 初始定位 ---------------- */
  /**
   * 重新计算铺满比例（cover）：
   *   base = max(vw/imgW, vh/imgH) —— 较长边贴合视口，另一边居中溢出裁切。
   * 这样 zoom = zoomMin = 1 时图片恰好填满整个页面，无 #F5F4EF 留白。
   */
  function recomputeBase() {
    var vs = viewportSize();
    if (!imgW || !imgH || !vs.w || !vs.h) return;
    base = Math.max(vs.w / imgW, vs.h / imgH);
  }

  /** 重置为"刚好铺满视口"（zoom = zoomMin，居中裁切） */
  function reset() {
    var vs = viewportSize();
    recomputeBase();
    var s = scaleOf(cfg.zoomMin);
    cur = { zoom: cfg.zoomMin, tx: (vs.w - imgW * s) / 2, ty: (vs.h - imgH * s) / 2 };
    dst = { zoom: cur.zoom, tx: cur.tx, ty: cur.ty };
    stopEase();
    applyTransform();
  }

  /* ---------------- 事件 ---------------- */
  function onPointerDown(ev) {
    if (!ready || ev.button !== 0) return;   // 只处理左键；右键交给 contextmenu
    drag = {
      id: ev.pointerId,
      sx: ev.clientX,
      sy: ev.clientY,
      ox: cur.tx,
      oy: cur.ty,
      moved: false,
      // 按下时的真实目标（viewport 随即 setPointerCapture，pointerup 的
      // target 会被重定向为 viewport 本身 —— 外部要判断"按在了哪个元素上"
      // 必须用这份按下时的快照，否则 POI 标记点击永远判定不出来）
      target: ev.target
    };
    el.viewport.classList.add('is-dragging');
    try { el.viewport.setPointerCapture(ev.pointerId); } catch (e) { /* 忽略 */ }
  }

  function onPointerMove(ev) {
    if (!drag || ev.pointerId !== drag.id) return;

    var dx = ev.clientX - drag.sx;
    var dy = ev.clientY - drag.sy;

    // 位移超过阈值才算拖拽，否则仍视为待判定的单击
    if (!drag.moved && Math.sqrt(dx * dx + dy * dy) >= cfg.clickSlop) {
      drag.moved = true;
    }
    if (!drag.moved) return;

    stopEase();                       // 拖拽打断正在进行的缓动
    var p = clampPan(dst.zoom, drag.ox + dx, drag.oy + dy);
    cur.tx = dst.tx = p.tx;
    cur.ty = dst.ty = p.ty;
    applyTransform();
  }

  function onPointerUp(ev) {
    if (!drag || ev.pointerId !== drag.id) return;

    var moved = drag.moved;
    var pressTarget = drag.target;   // 按下时的真实目标（见 onPointerDown 注释）
    drag = null;
    el.viewport.classList.remove('is-dragging');
    try { el.viewport.releasePointerCapture(ev.pointerId); } catch (e) { /* 忽略 */ }

    // 位移 < clickSlop 判定为单击，交给外部决定"点空白"的语义。
    // 例外：小窗"窗外单击关窗"会先（document 捕获阶段）调 suppressNextClick()
    // 抑制这一次单击 —— 不呼出菜单、不触发 POI 选择，但拖拽状态照常清理。
    if (!moved) {
      if (suppressBlank) {
        suppressBlank = false;
        return;
      }
      if (typeof hooks.onBlankClick === 'function') {
        hooks.onBlankClick(toViewportPoint(ev), ev, pressTarget);
      }
    }
  }

  /**
   * 一次性抑制"下一次空白单击"回调（windows.js 的窗外单击关窗使用）。
   * document 捕获阶段的 pointerup 先于本文件的 viewport 监听执行，
   * 因此该标记一定在 onPointerUp 读取之前被写入。
   */
  function suppressNextClick() {
    suppressBlank = true;
  }

  function onPointerCancel() {
    drag = null;
    el.viewport.classList.remove('is-dragging');
  }

  /* ---------------- 滚轮缩放 ---------------- */
  /** 把一次 wheel 事件的 delta 归一化为缩放倍率，并做单次限幅 */
  function wheelFactor(ev) {
    // 归一化不同 deltaMode 的量纲：0=像素 1=行 2=页
    var unit = ev.deltaMode === 1 ? 16 : (ev.deltaMode === 2 ? 400 : 1);
    var raw = -ev.deltaY * unit * cfg.wheelSpeed;
    var factor = Math.exp(clamp(raw, -0.25, 0.25));
    return clamp(factor, 1 / cfg.wheelStepMax, cfg.wheelStepMax);
  }

  /**
   * 以浏览器客户端坐标 (clientX, clientY) 为锚点缩放。
   * 供 viewport 与菜单上的滚轮事件共用，保证"菜单显隐不影响滚轮缩放"。
   */
  function zoomAtClient(clientX, clientY, factor) {
    if (!ready) return;
    var r = el.viewport.getBoundingClientRect();
    zoomAt(clientX - r.left, clientY - r.top, dst.zoom * factor);
  }

  /** 统一的滚轮处理（对外暴露，菜单区域可复用） */
  function handleWheel(ev) {
    if (!ready) return;
    ev.preventDefault();
    zoomAtClient(ev.clientX, ev.clientY, wheelFactor(ev));
  }

  function onWheel(ev) { handleWheel(ev); }

  function onContextMenu(ev) {
    if (!ready) return;
    ev.preventDefault();      // 阻止浏览器默认右键菜单
    if (typeof hooks.onContextMenu === 'function') {
      hooks.onContextMenu(toViewportPoint(ev), ev);
    }
  }

  /* 窗口尺寸变化：保持"视口中心对应的图片点"不变 */
  var resizeRaf = 0;
  function onResize() {
    if (!ready || resizeRaf) return;
    resizeRaf = global.requestAnimationFrame(function () {
      resizeRaf = 0;
      var vs = viewportSize();
      var center = screenToImage(vs.w / 2, vs.h / 2);
      recomputeBase();
      var ns = scaleOf(cur.zoom);
      var p = clampPan(cur.zoom, vs.w / 2 - center.x * ns, vs.h / 2 - center.y * ns);
      cur.tx = dst.tx = p.tx;
      cur.ty = dst.ty = p.ty;
      stopEase();
      applyTransform();
    });
  }

  function bindEvents() {
    el.viewport.addEventListener('pointerdown', onPointerDown);
    el.viewport.addEventListener('pointermove', onPointerMove);
    el.viewport.addEventListener('pointerup', onPointerUp);
    el.viewport.addEventListener('pointercancel', onPointerCancel);
    el.viewport.addEventListener('wheel', onWheel, { passive: false });
    el.viewport.addEventListener('contextmenu', onContextMenu);

    /* 兜底防线：即使 CSS 已设 user-select:none / pointer-events:none，
     * 某些浏览器在快速拖拽时仍会从 <img> / SVG 发起原生拖拽或文字选区，
     * 这里在事件层直接掐断（selectstart 仅在视口内拦截，不影响面板输入框）。 */
    el.viewport.addEventListener('dragstart', function (ev) { ev.preventDefault(); });
    el.viewport.addEventListener('selectstart', function (ev) {
      if (ev.target && ev.target.closest && !ev.target.closest('input, textarea')) {
        ev.preventDefault();
      }
    });

    global.addEventListener('resize', onResize);
  }

  /* ---------------- 底图加载 ---------------- */
  /** 等待底图就绪；缺失（如尚未放入 assets/map.jpg）时降级为占位尺寸 */
  function waitImage() {
    return new Promise(function (resolve) {
      var img = el.img;

      function resolveOk() {
        resolve({
          w: img.naturalWidth || cfg.fallbackW,
          h: img.naturalHeight || cfg.fallbackH,
          fallback: false
        });
      }

      function resolveFallback() {
        resolve({ w: cfg.fallbackW, h: cfg.fallbackH, fallback: true });
      }

      // 注意：图片加载失败时 complete 同样为 true，但 naturalWidth 为 0，
      // 且 error 事件早已触发。必须先判断 complete，否则 Promise 永远不 resolve。
      if (img.complete) {
        if (img.naturalWidth > 0) resolveOk();
        else resolveFallback();
        return;
      }

      img.addEventListener('load', resolveOk, { once: true });
      img.addEventListener('error', resolveFallback, { once: true });
    });
  }

  /* ---------------- 初始化 ---------------- */
  function init(options) {
    options = options || {};
    cfg = {};
    for (var k in DEFAULTS) if (DEFAULTS.hasOwnProperty(k)) cfg[k] = DEFAULTS[k];
    if (options.config) {
      for (var c in options.config) {
        if (options.config.hasOwnProperty(c)) cfg[c] = options.config[c];
      }
    }
    if (options.hooks) {
      for (var h in options.hooks) {
        if (options.hooks.hasOwnProperty(h)) hooks[h] = options.hooks[h];
      }
    }

    el.viewport = document.getElementById('viewport');
    el.stage = document.getElementById('map-stage');
    el.img = document.getElementById('map-image');
    el.underlay = document.getElementById('map-underlay');

    if (!el.viewport || !el.stage || !el.img) {
      return Promise.reject(new Error('[map] 缺少必需的 DOM 节点'));
    }
    // 提前解码低清兜底图，确保大图瓦片尚未就绪时它已经可绘制
    if (el.underlay && el.underlay.decode) {
      el.underlay.decode().catch(function () { /* 解码失败时按无兜底处理 */ });
    }

    return waitImage().then(function (size) {
      imgW = size.w;
      imgH = size.h;

      // 兜底图按自然尺寸换算比例；缺失时保持 1（不会对齐，但只是最坏情况降级）
      if (el.underlay && el.underlay.naturalWidth > 0) {
        underlayRatio = imgW / el.underlay.naturalWidth;
      }

      // stage 尺寸 = 图片原始像素尺寸，之后一切坐标换算都以它为准
      el.stage.style.width = imgW + 'px';
      el.stage.style.height = imgH + 'px';

      if (size.fallback) {
        el.stage.classList.add('is-fallback');
        console.info('[map] assets/map.jpg 尚未就绪，已使用 ' + imgW + '×' + imgH +
                     ' 占位尺寸（放入真实底图后本提示自动消失）。');
      }

      reset();
      bindEvents();
      ready = true;

      return { width: imgW, height: imgH, baseScale: base, fallback: !!size.fallback };
    });
  }

  /* ---------------- 只读查询 ---------------- */
  function getImageSize() { return { w: imgW, h: imgH }; }
  function getScale() { return scaleOf(cur.zoom); }
  function getBaseScale() { return base; }
  function getZoom() { return dst.zoom; }
  function isReady() { return ready; }

  /* ---------------- 导出 ---------------- */
  global.NavMap = {
    init: init,
    reset: reset,
    imageToScreen: imageToScreen,
    screenToImage: screenToImage,
    getZoom: getZoom,
    setZoom: setZoom,
    zoomBy: zoomBy,
    focusOn: focusOn,
    fitBounds: fitBounds,
    handleWheel: handleWheel,
    suppressNextClick: suppressNextClick,
    getScale: getScale,
    getBaseScale: getBaseScale,
    getImageSize: getImageSize,
    isReady: isReady,
    ZOOM_MIN: DEFAULTS.zoomMin,
    ZOOM_MAX: DEFAULTS.zoomMax,
    CLICK_SLOP: DEFAULTS.clickSlop
  };

})(window);
