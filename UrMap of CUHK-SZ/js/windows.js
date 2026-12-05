/* =========================================================================
 * windows.js —— 小窗系统（v0.2.1 核心交互）
 * -------------------------------------------------------------------------
 * 职责：
 *   1. 四个小窗的互斥开关（任意时刻最多一个小窗；打开新窗时旧窗动画关闭）
 *   2. 窗外单击关窗（无遮罩，事件判定实现，地图保持完全可交互）
 *   3. 边缘手柄线三种手势（单击全屏 / 法向拖动调大小 / 快速扫动换停靠边）
 *   4. 头部 × 关闭（全屏 / 调大小 / 换边全由手柄线承担，头部不放其他图标）
 *
 * 小窗清单（与 index.html 一一对应）：
 *   win-personalize 侧小窗   默认停靠右侧，默认宽 360px，可拖调 280–520px
 *   win-routes      侧小窗   同上
 *   win-search      底部小窗 默认停靠下方，默认高 300px，可拖调 200px–60vh
 *   win-pick        底部小窗 同上
 *
 * 窗外单击关窗（无遮罩方案）：
 *   a. 在 document 上以捕获方式监听 pointerdown：若当前有窗打开且按下目标
 *      不在窗内，记录起点位置（只处理左键）
 *   b. 对应 pointerup（document 捕获，先于 viewport 的监听执行）：若位移 <5px
 *      → 判定为"窗外单击" → 动画关闭小窗，并通知 map.js 抑制这一次
 *      空白单击（不呼出菜单、不触发 POI 选择）。
 *      注：这里不用 stopPropagation() 掐断 pointerup —— 那会让 map.js 的
 *      pointerup 监听不执行、拖拽状态残留（鼠标 pointerId 恒为 1，后续
 *      一次普通 mousemove 就会误触发平移）。改用 map.js 暴露的
 *      suppressNextClick() 一次性开关，效果等价且无副作用。
 *   c. 若位移 ≥5px → 是地图拖拽平移，正常移动地图，绝不关窗
 *   d. 滚轮事件全程不拦截（滚轮缩放照常）
 *
 * 手柄线手势判定（同一套逻辑）：
 *   按下时记录起点与时间；释放时：
 *     历时 <220ms 且法向速度 >0.5px/ms      → flick（换停靠边，弹性过渡）
 *     否则有位移（≥5px）                      → 拖拽调整大小（松手吸附整十）
 *     否则                                    → 单击（全屏 ↔ 恢复）
 *
 * 全屏态下的手柄拖动（独立分支，见 deflateTo）：
 *   全屏时手柄不再"调大"，而是把窗口**收回去**：
 *   向内拖 → 1:1 跟手，尺寸沿 全屏 → 小窗上限(临界) 收缩；松手时
 *     拖过一半行程（或一次快速内扫）→ 落定在小窗上限（spring 回稳 + 收势脉冲）
 *     否则                          → 弹回全屏（420ms 几何 + 内容模糊 + Q 弹）
 * ========================================================================= */
(function (global) {
  'use strict';

  /* =======================================================================
   * 手势与尺寸阈值（全部集中在此，便于调整）
   * ==================================================================== */
  var CLICK_SLOP_PX = 5;      // 位移 < 5px 判定为单击（窗外关窗 / 手柄单击）
  var FLICK_MS = 220;         // flick 判定：按下到释放的最大历时
  var FLICK_V = 0.5;          // flick 判定：法向速度阈值（px/ms）
  var SNAP_STEP = 10;         // 拖动调大小松手后的吸附步长（整十）
  var SIDE_MIN_W = 280;       // 侧小窗最小宽（px）
  var SIDE_MAX_W = 520;       // 侧小窗最大宽（px）
  var SIDE_DEF_W = 360;       // 侧小窗默认宽（px）
  var BOTTOM_MIN_H = 200;     // 底部小窗最小高（px）
  var BOTTOM_MAX_VH = 0.6;    // 底部小窗最大高（占视口高度比例）
  var BOTTOM_DEF_H = 300;     // 底部小窗默认高（px）
  var EDGE = 12;              // 小窗与视口边缘间距（px）

  /* 纯视觉时序（与 css/style.css 的 --ms-* 令牌一一对应，改一处请同步改另一处） */
  var MORPH_MS = 420;         // 全屏 ↔ 恢复的几何过渡
  var PRESS_MS = 180;         // 手柄按下压扁一次
  var JELLY_MS = 320;         // 换边落定后的果冻脉冲（动画 300ms + 余量）
  var DOCK_MS = 500;          // 换边过渡收尾（CSS --ms-dock 450ms + 余量）
  var DEFORM_MAX_OFF = 6;     // 拖拽时手柄相对窗口的最大位移（px，沿外法向）
  var DEFORM_FULL_PX = 120;   // 法向位移达到该值时形变到最大
  var POP_MAX = 0.012;        // Q 弹幅度上限（全屏态）
  var POP_ROOM = 8;           // 全屏态过冲允许吃掉的边距（px，安全边距 12px 至少留 4px）
  var RUBBER_A = 52;          // 拖过尺寸上限后的阻尼渐近量（px）：最多还能"拉"出这么多
  var RUBBER_FULL = 32;       // 视觉过伸达到该值 → 越过临界，直接突破成全屏（≈多拖 83px）
  var SNAP_MS = 340;          // 松手回弹：尺寸 spring 过渡 + 一次收势脉冲
  var DEFLATE_COMMIT = 0.5;   // 全屏态向内拖：拖过"全屏→上限"总行程的比例 → 松手落到上限，否则弹回全屏

  /* =======================================================================
   * 小窗注册表（id → 配置）
   * ==================================================================== */
  var IDS = ['win-personalize', 'win-routes', 'win-search', 'win-pick'];

  var registry = {};          // id -> { el, handle, open, full, dock, size, kind }
  var onChange = null;        // (anyOpen, changedId, isOpen) => void
  var currentId = null;       // 当前打开的小窗 id（互斥）
  var pending = null;         // 窗外单击判定状态

  /* ---------------- 小工具 ---------------- */
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function now() { return (global.performance && performance.now) ? performance.now() : Date.now(); }

  function current() {
    return currentId ? registry[currentId] : null;
  }

  function notify(changedId, isOpen) {
    if (typeof onChange === 'function') onChange(!!currentId, changedId, isOpen);
  }

  /* =======================================================================
   * 尺寸读写（CSS 自定义属性 --win-w / --win-h）
   * ==================================================================== */
  function applySize(w, size) {
    w.size = size;
    if (w.kind === 'side') w.el.style.setProperty('--win-w', size + 'px');
    else w.el.style.setProperty('--win-h', size + 'px');
  }

  /** 视口相关的尺寸上下限（底部小窗上限 = 60vh） */
  function sizeRange(w) {
    if (w.kind === 'side') return { min: SIDE_MIN_W, max: SIDE_MAX_W };
    return { min: BOTTOM_MIN_H, max: Math.max(BOTTOM_MIN_H + 1, global.innerHeight * BOTTOM_MAX_VH) };
  }

  function clampSize(w, size) {
    var r = sizeRange(w);
    return clamp(size, r.min, r.max);
  }

  /** 全屏态面板沿法向的实际尺寸（侧窗取宽、底窗取高），用于"从全屏收回"的起点 */
  function fullLength(w) {
    var r = w.el.getBoundingClientRect();
    return w.kind === 'side' ? r.width : r.height;
  }

  /**
   * 全屏态向内拖动：1:1 跟手地把"全屏尺寸 → 小窗上限（临界）"收回来。
   *   · 首次越过单击阈值时才摘掉 is-full（同一帧写入当前尺寸，视觉不跳）
   *   · 只响应向内方向，向外拖不放大；拖满行程即停在临界，不会缩得更小
   *   · 手柄始终贴着指针走（和调大小一致），松手由 finish 决定去哪
   */
  function deflateTo(w, g, dn) {
    if (!g.leftFull) {
      g.leftFull = true;
      w.el.classList.remove('is-full');
      w.full = false;
      applySize(w, g.fullSize);      // 与全屏尺寸相同，摘类不产生跳变
    }
    var maxLen = sizeRange(w).max;
    g.travel = Math.max(1, g.fullSize - maxLen);
    g.progress = clamp(Math.max(0, -dn) / g.travel, 0, 1);
    applySize(w, g.fullSize - g.travel * g.progress);
  }

  /** 松手后吸附到最近的整十（再夹回上下限） */
  function snapSize(w) {
    var snapped = Math.round(w.size / SNAP_STEP) * SNAP_STEP;
    applySize(w, clampSize(w, snapped));
  }

  /**
   * 阻尼拉伸：拖过尺寸上限后的视觉过伸量。
   * 渐近曲线 A·x/(A+x) —— 拖得越远越"沉"，无论手多快都不会超过 A，
   * 所以窗口绝不会因为一甩就飞出视口，只能被"拉长"一点点。
   *   x = 20 → 14px    x = 40 → 23px    x = 83 → 32px（临界）
   */
  function rubberDepth(over) {
    return RUBBER_A * over / (RUBBER_A + over);
  }

  /* =======================================================================
   * 手柄线手势
   * ==================================================================== */

  /**
   * 手柄法向位移 → 尺寸增量。
   * 右侧窗（手柄在左边缘）：向左拖（dx<0）增大宽度 → 增量 = -dx
   * 左侧窗（手柄在右边缘）：向右拖（dx>0）增大宽度 → 增量 = +dx
   * 底部窗（手柄在上边缘）：向上拖（dy<0）增大高度 → 增量 = -dy
   * 顶部窗（手柄在下边缘）：向下拖（dy>0）增大高度 → 增量 = +dy
   */
  function normalDelta(dock, dx, dy) {
    if (dock === 'right') return -dx;
    if (dock === 'left') return dx;
    if (dock === 'bottom') return -dy;
    return dy;   // top
  }

  /* =======================================================================
   * 几何动画的视觉状态层（只挂/摘 class 与 CSS 变量，不改任何交互逻辑）
   * -----------------------------------------------------------------------
   *   is-morph       全屏↔恢复的几何过渡（420ms，覆写 .win 的 transition）
   *   is-motion-blur 内容层 .win__body 运动模糊（进出时长由 CSS 分别控制）
   *   is-pop         面板本体 Q 弹拉伸脉冲（1 → 1+--pop → 1）
   *   is-press       手柄按下压扁一次
   *   is-jelly       换边落定后的果冻脉冲
   *   is-snap        拖动松手后的弹性回稳（尺寸 spring + 收势脉冲）
   *   is-taut        拖过尺寸上限、正在被阻尼拉伸（手柄提亮）
   * ==================================================================== */

  /** 全屏 ↔ 恢复：几何弹性过渡 + 内容运动模糊 + Q 弹脉冲 */
  function morph(w) {
    // Q 弹的原点在窗口贴靠的那一侧（CSS 按 data-dock 定），放大几乎全朝对侧推。
    // 所以幅度按"对侧可用空间"精算：过冲 ≤ POP_ROOM，12px 安全边距不会被打穿。
    if (w.full) {
      var L = Math.max(global.innerWidth, global.innerHeight) - EDGE * 2;
      w.el.style.setProperty('--pop', Math.min(POP_MAX, POP_ROOM / L).toFixed(4));
    } else {
      w.el.style.removeProperty('--pop');   // 交回 CSS：恢复态四周留白足，用 2%
    }

    w.el.classList.remove('is-snap', 'is-taut');   // 松手回稳的收尾脉冲让位给 Q 弹
    global.clearTimeout(w._snapT);

    w.el.classList.add('is-morph', 'is-motion-blur', 'is-pop');
    global.clearTimeout(w._morphT);
    w._morphT = global.setTimeout(function () {
      // 到点统一摘除：模糊从这里开始 260ms 渐变清晰（时长交给 CSS）
      w.el.classList.remove('is-morph', 'is-motion-blur', 'is-pop');
    }, MORPH_MS);
  }

  /** 手柄按下：压扁一次（重排一次以便连点也能重新触发动画） */
  function press(w) {
    var h = w.handle;
    if (!h) return;
    h.classList.remove('is-press');
    void h.offsetWidth;
    h.classList.add('is-press');
    global.clearTimeout(w._pressT);
    w._pressT = global.setTimeout(function () {
      h.classList.remove('is-press');
    }, PRESS_MS);
  }

  /** 换边落定：手柄线在新位置做一次果冻脉冲 */
  function jelly(w) {
    var h = w.handle;
    if (!h) return;
    h.classList.remove('is-jelly');
    void h.offsetWidth;
    h.classList.add('is-jelly');
    global.clearTimeout(w._jellyT);
    w._jellyT = global.setTimeout(function () {
      h.classList.remove('is-jelly');
    }, JELLY_MS);
  }

  /**
   * 拖拽中的手柄跟随：不做倾斜形变，只让手柄相对窗口做细微位移（最大 ±6px）。
   * 手柄是"被拽着走"的，所以位移沿外法向（手指推拉的方向），松手 240ms 弹回。
   */
  function deform(w, dx, dy) {
    var h = w.handle;
    if (!h) return;
    var dn = normalDelta(w.dock, dx, dy);                  // 外法向位移（>0 = 向外拉）
    var k = clamp(Math.abs(dn) / DEFORM_FULL_PX, 0, 1);     // 0..1 线宽增粗强度

    h.style.setProperty('--h-thick', (1 + 0.15 * k).toFixed(3));

    // 贴右 / 贴底的窗，外法向在屏幕坐标里是负方向，符号要翻过来
    var sign = (w.dock === 'right' || w.dock === 'bottom') ? -1 : 1;
    var off = clamp(dn * 0.5, -DEFORM_MAX_OFF, DEFORM_MAX_OFF);
    h.style.setProperty('--h-off', (off * sign).toFixed(1) + 'px');
  }

  /** 松手：清掉形变变量 → CSS 用 240ms spring 弹回原状 */
  function resetDeform(w) {
    var h = w.handle;
    if (!h) return;
    h.style.removeProperty('--h-thick');
    h.style.removeProperty('--h-off');
  }

  /** flick：换停靠边（侧窗 右↔左 / 底部窗 下↔上），带 450ms 弹性过渡 */
  function flipDock(w) {
    w.dock = (w.dock === 'right') ? 'left'
           : (w.dock === 'left') ? 'right'
           : (w.dock === 'bottom') ? 'top' : 'bottom';
    w.el.setAttribute('data-dock', w.dock);

    // .is-docking 期间用弹性 450ms 过渡（CSS 覆写）；
    // 同时挂内容模糊，落定后再摘 + 手柄果冻脉冲，作为"到达"反馈
    w.el.classList.add('is-docking', 'is-motion-blur');
    global.clearTimeout(w._dockT);
    w._dockT = global.setTimeout(function () {
      w.el.classList.remove('is-docking', 'is-motion-blur');
      jelly(w);
    }, DOCK_MS);
  }

  /** 单击：全屏 ↔ 恢复（全屏 = 铺满视口四周留 12px；恢复 = 回到当前尺寸/停靠） */
  function toggleFull(w) {
    if (w.full) {
      w.el.classList.remove('is-full');
      w.full = false;
    } else {
      w.el.classList.add('is-full');
      w.full = true;
    }
    morph(w);   // 几何过渡 + 内容模糊 + Q 弹，纯视觉
  }

  /** 绑定一个小窗的手柄手势（pointer 系列事件 + 指针捕获） */
  function bindHandle(w) {
    var h = w.handle;
    var g = null;   // 手势状态

    h.addEventListener('pointerdown', function (ev) {
      if (ev.button !== 0) return;
      // 手柄按下不外传（不触地图拖拽、不进窗外单击判定）
      ev.stopPropagation();
      ev.preventDefault();

      g = {
        id: ev.pointerId,
        x: ev.clientX,
        y: ev.clientY,
        t: now(),
        dock: w.dock,      // 记录按下时的停靠方向（法向以此为准）
        size: w.size,
        moved: false,
        // 全屏态按下：本次手势是"往回收"，不是调尺寸（见 deflateTo）
        deflate: w.full,
        fullSize: w.full ? fullLength(w) : 0,
        leftFull: false,
        progress: 0
      };
      w.overshoot = 0;           // 本次手势的阻尼过伸量（0 = 没越过上限）
      w.el.classList.add('is-resizing');
      press(w);                 // 视觉：按下压扁一次
      try { h.setPointerCapture(ev.pointerId); } catch (e) { /* 忽略 */ }
    });

    h.addEventListener('pointermove', function (ev) {
      if (!g || ev.pointerId !== g.id) return;
      var dn = normalDelta(g.dock, ev.clientX - g.x, ev.clientY - g.y);

      // 位移超过单击阈值才开始调整，避免手抖误改尺寸
      if (!g.moved && Math.abs(dn) < CLICK_SLOP_PX) return;
      g.moved = true;

      // 视觉：拖动全程内容保持模糊 + 手柄线位移跟手
      w.el.classList.add('is-motion-blur');
      deform(w, ev.clientX - g.x, ev.clientY - g.y);

      // 全屏态：往里拖是"把窗口收回去"，走独立分支，不参与调大小/突破
      if (g.deflate) { deflateTo(w, g, dn); return; }

      var raw = g.size + dn;
      var r = sizeRange(w);

      // 越过上限：不做硬钳制，改成"越拖越沉"的阻尼拉伸；
      // 拉过临界就直接突破成全屏（burstFull 终结本次手势）
      if (raw > r.max) {
        var vis = rubberDepth(raw - r.max);
        if (vis >= RUBBER_FULL) { burstFull(ev); return; }
        w.overshoot = vis;
        applySize(w, r.max + vis);
        w.el.classList.toggle('is-taut', vis > RUBBER_FULL * 0.6);
        return;
      }

      w.overshoot = 0;
      w.el.classList.remove('is-taut');
      applySize(w, Math.max(r.min, raw));   // 跟手、无过渡（.is-resizing 已关）
    });

    /**
     * 阻尼拉过临界：本次手势立刻结束，直接突破成全屏。
     * 尺寸先落回上限再切全屏 —— 同一帧完成，读起来是"橡皮筋绷到极限后弹开"。
     */
    function burstFull(ev) {
      g = null;
      w.overshoot = 0;
      w.el.classList.remove('is-resizing', 'is-motion-blur', 'is-taut');
      resetDeform(w);
      try { h.releasePointerCapture(ev.pointerId); } catch (e) { /* 忽略 */ }

      applySize(w, sizeRange(w).max);
      if (!w.full) {
        w.el.classList.add('is-full');
        w.full = true;
      }
      morph(w);   // 几何 420ms + 内容模糊 + Q 弹
    }

    function finish(ev) {
      if (!g || (ev && ev.pointerId !== g.id)) return;
      var dt = now() - g.t;
      var dn = normalDelta(g.dock, ev.clientX - g.x, ev.clientY - g.y);
      var moved = g.moved;
      var size0 = g.size;          // 按下时的尺寸（flick / 弹回全屏时要还原）
      var deflate = g.deflate;
      var leftFull = g.leftFull;
      var progress = g.progress;
      var fullSize0 = g.fullSize;
      g = null;

      w.el.classList.remove('is-resizing');
      try { h.releasePointerCapture(ev.pointerId); } catch (e) { /* 忽略 */ }

      // 0) 全屏态收回
      if (deflate) {
        w.overshoot = 0;
        w.el.classList.remove('is-taut');
        resetDeform(w);

        if (!leftFull) {           // 只是抖了一下 → 仍按单击处理（全屏 ↔ 恢复）
          w.el.classList.remove('is-motion-blur');
          toggleFull(w);
          return;
        }
        // 落定条件：拖过一半行程，或者是一次快速向内扫动（小幅度也能收）
        var inwardV = -dn / Math.max(1, dt);
        var quickFlick = dt < FLICK_MS && inwardV > FLICK_V;
        if (progress >= DEFLATE_COMMIT || quickFlick) {
          // 够远 → 落到小窗上限（临界），spring 回稳 + 收势脉冲
          w.el.classList.remove('is-snap');
          void w.el.offsetWidth;
          w.el.classList.add('is-snap');
          global.clearTimeout(w._snapT);
          w._snapT = global.setTimeout(function () {
            w.el.classList.remove('is-snap');
          }, SNAP_MS);
          applySize(w, sizeRange(w).max);
          w.el.classList.remove('is-motion-blur');
          return;
        }
        // 不够远 → 弹回全屏（几何 420ms + 模糊 + Q 弹），尺寸记忆还原
        applySize(w, size0 || fullSize0);
        w.full = true;
        w.el.classList.add('is-full');
        morph(w);
        return;
      }

      // 1) 快速扫动（flick）：历时短且法向速度够大 → 换停靠边
      //    注意：换边是"移动"，不是"调整大小"，先把 flick 过程中
      //    被 pointermove 顺势改掉的尺寸还原回按下时的值。
      if (dt < FLICK_MS && Math.abs(dn / dt) > FLICK_V) {
        applySize(w, size0);
        w.overshoot = 0;
        w.el.classList.remove('is-taut');
        resetDeform(w);            // 位移交给换边过渡，别和跟手偏移打架
        flipDock(w);               // 内部负责模糊收尾 + 果冻脉冲
        return;
      }
      // 2) 拖拽调整大小：松手带弹性回弹（尺寸 spring 允许轻微过冲 + 一次收势脉冲）
      if (moved) {
        var over = w.overshoot || 0;
        w.overshoot = 0;
        w.el.classList.remove('is-taut');
        // 重排一次让收势脉冲可以连续触发（此时尺寸还没改，不会闪）
        w.el.classList.remove('is-snap');
        void w.el.offsetWidth;
        w.el.classList.add('is-snap');
        global.clearTimeout(w._snapT);
        w._snapT = global.setTimeout(function () {
          w.el.classList.remove('is-snap');
        }, SNAP_MS);

        if (over > 0) {
          applySize(w, sizeRange(w).max);   // 被阻尼拉过头 → 弹回上限
        } else {
          snapSize(w);                      // 普通拖动 → 吸附到最近整十
        }

        w.el.classList.remove('is-motion-blur');
        resetDeform(w);            // 240ms spring 弹回原状
        return;
      }
      // 3) 单击：全屏 ↔ 恢复（几何过渡 + 模糊 + Q 弹在 morph 里）
      toggleFull(w);
    }

    h.addEventListener('pointerup', finish);
    h.addEventListener('pointercancel', function (ev) {
      if (!g || ev.pointerId !== g.id) return;
      var deflate = g.deflate, leftFull = g.leftFull, size0 = g.size;
      g = null;
      w.overshoot = 0;
      w.el.classList.remove('is-resizing', 'is-motion-blur', 'is-taut');
      resetDeform(w);
      if (deflate && leftFull) {
        // 收回中途被打断 → 直接回全屏，别停留在半截尺寸
        applySize(w, size0);
        w.full = true;
        w.el.classList.add('is-full');
        morph(w);
        return;
      }
      applySize(w, clampSize(w, w.size));   // 取消时立刻收回阻尼过伸
    });
  }

  /* =======================================================================
   * 窗外单击关窗（无遮罩；见文件头注释的判定方案）
   * ==================================================================== */
  function onDocPointerDown(ev) {
    var w = current();
    if (!w || ev.button !== 0) { pending = null; return; }
    // 按下目标在窗内（含手柄/头部/内容）→ 不进入关窗判定
    if (w.el.contains(ev.target)) { pending = null; return; }
    // 按下目标在 POI 标记上（hover 出现的圆点/胶囊）→ 属于"选中地点"，
    // 不算窗外单击：不关窗、不抑制地图侧的单击语义（由 app.js 选中该 POI）
    if (ev.target.closest && ev.target.closest('.poi-marker')) { pending = null; return; }
    pending = { id: ev.pointerId, x: ev.clientX, y: ev.clientY };
  }

  function onDocPointerUp(ev) {
    if (!pending || ev.pointerId !== pending.id) return;
    var dx = ev.clientX - pending.x;
    var dy = ev.clientY - pending.y;
    pending = null;

    // 位移 ≥5px：是地图拖拽平移，正常放行，绝不关窗
    if (Math.sqrt(dx * dx + dy * dy) >= CLICK_SLOP_PX) return;

    // 位移 <5px：窗外单击 → 动画关闭当前小窗
    close(currentId);

    // 抑制这一次点击在地图侧的空白单击语义（不呼菜单、不选 POI）。
    // document 捕获阶段先于 viewport 的监听执行，因此 flag 一定来得及生效。
    if (global.NavMap && typeof global.NavMap.suppressNextClick === 'function') {
      global.NavMap.suppressNextClick();
    }
  }

  /* =======================================================================
   * 开关（互斥）
   * ==================================================================== */
  function open(id) {
    var w = registry[id];
    if (!w || w.open) return;

    // 互斥：关闭当前打开的其他小窗（动画关闭）
    if (currentId && currentId !== id && registry[currentId]) {
      close(currentId);
    }

    w.open = true;
    currentId = id;
    w.el.classList.add('is-open');
    w.el.setAttribute('aria-hidden', 'false');
    notify(id, true);
  }

  function close(id) {
    var w = registry[id];
    if (!w || !w.open) return;

    w.open = false;
    if (currentId === id) currentId = null;

    // 关闭时顺带退出全屏，下次打开回到正常尺寸
    if (w.full) {
      w.el.classList.remove('is-full');
      w.full = false;
    }

    // 关窗时清掉所有几何动画状态，避免下次打开从"半模糊/半形变"开始
    global.clearTimeout(w._morphT);
    global.clearTimeout(w._dockT);
    global.clearTimeout(w._pressT);
    global.clearTimeout(w._jellyT);
    w.el.classList.remove('is-open', 'is-morph', 'is-motion-blur', 'is-pop', 'is-docking',
                         'is-snap', 'is-taut');
    w.el.style.removeProperty('--pop');   // 全屏时写入的 Q 弹幅度，别留给下次打开
    w.overshoot = 0;
    global.clearTimeout(w._snapT);
    resetDeform(w);
    if (w.handle) w.handle.classList.remove('is-press', 'is-jelly');

    w.el.setAttribute('aria-hidden', 'true');
    notify(id, false);
  }

  function toggle(id) {
    var w = registry[id];
    if (!w) return;
    if (w.open) close(id);
    else open(id);
  }

  function closeAll() {
    IDS.forEach(function (id) {
      if (registry[id] && registry[id].open) close(id);
    });
  }

  /* =======================================================================
   * Esc 关窗（不呼出菜单——菜单在开窗时已经隐藏，这里保持隐藏）
   * ==================================================================== */
  function onKeydown(ev) {
    if (ev.key !== 'Escape' && ev.key !== 'Esc') return;
    if (currentId) close(currentId);
  }

  /* =======================================================================
   * 初始化
   * ==================================================================== */
  function init(options) {
    options = options || {};
    onChange = options.onChange || null;

    IDS.forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;

      var kind = el.classList.contains('win--side') ? 'side' : 'bottom';
      var w = {
        el: el,
        handle: el.querySelector('[data-win-handle]'),
        open: false,
        full: false,
        dock: el.getAttribute('data-dock') || (kind === 'side' ? 'right' : 'bottom'),
        size: kind === 'side' ? SIDE_DEF_W : BOTTOM_DEF_H,
        kind: kind
      };
      registry[id] = w;

      el.classList.remove('is-open', 'is-full', 'is-resizing', 'is-docking',
                          'is-morph', 'is-motion-blur', 'is-pop');
      el.setAttribute('aria-hidden', 'true');
      applySize(w, w.size);   // 写入 --win-w / --win-h，CSS 据此定尺寸

      // 头部关闭 ×（事件委托）
      el.addEventListener('click', function (ev) {
        var btn = ev.target.closest ? ev.target.closest('[data-win-close]') : null;
        if (btn) close(id);
      });

      // 手柄手势
      if (w.handle) bindHandle(w);
    });

    // 窗外单击判定（document 捕获，先于 viewport 的监听执行）
    document.addEventListener('pointerdown', onDocPointerDown, true);
    document.addEventListener('pointerup', onDocPointerUp, true);

    // Esc 关窗
    document.addEventListener('keydown', onKeydown);

    // 视口尺寸变化：底部小窗上限（60vh）随之变化，重新夹紧当前尺寸
    global.addEventListener('resize', function () {
      IDS.forEach(function (id) {
        var w = registry[id];
        if (w && w.open && !w.full) applySize(w, clampSize(w, w.size));
      });
    });
  }

  /* ---------------- 查询 ---------------- */
  function isOpen(id) { return !!(registry[id] && registry[id].open); }
  function isAnyOpen() { return !!currentId; }
  function getDock(id) { return registry[id] ? registry[id].dock : null; }
  function isFull(id) { return !!(registry[id] && registry[id].full); }
  function getSize(id) { return registry[id] ? registry[id].size : null; }

  /* ---------------- 导出 ---------------- */
  global.Windows = {
    init: init,
    open: open,
    close: close,
    toggle: toggle,
    closeAll: closeAll,
    isOpen: isOpen,
    isAnyOpen: isAnyOpen,
    currentId: function () { return currentId; },
    getDock: getDock,
    isFull: isFull,
    getSize: getSize,
    IDS: IDS.slice(),

    /* 阈值常量（便于测试与调整） */
    CLICK_SLOP_PX: CLICK_SLOP_PX,
    FLICK_MS: FLICK_MS,
    FLICK_V: FLICK_V,
    SNAP_STEP: SNAP_STEP,
    SIDE_MIN_W: SIDE_MIN_W,
    SIDE_MAX_W: SIDE_MAX_W,
    SIDE_DEF_W: SIDE_DEF_W,
    BOTTOM_MIN_H: BOTTOM_MIN_H,
    BOTTOM_MAX_VH: BOTTOM_MAX_VH,
    BOTTOM_DEF_H: BOTTOM_DEF_H,

    /* 纯视觉时序（与 CSS --ms-* 对齐） */
    MORPH_MS: MORPH_MS,
    PRESS_MS: PRESS_MS,
    JELLY_MS: JELLY_MS,
    DOCK_MS: DOCK_MS
  };

})(window);
