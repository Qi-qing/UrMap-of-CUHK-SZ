/* 导航流程：高德式选点 → Pareto 简单路径枚举 → Pareto 前沿 → 精修线渲染 */
(function (global) {
  'use strict';

  var GRAPH_URL = 'data/graph.json';
  var PATHS_URL = 'data/paths.json';
  var MODES = { solo: 'solo', duo: 'duo' };
  var FIELDS = ['origin', 'dest', 'origin2', 'dest2'];
  var FIELD_LABEL = { origin: '人1起点', dest: '人1终点', origin2: '人2起点', dest2: '人2终点' };
  var DUO_O2 = '学勤书院', DUO_D2 = '音乐学院';

  var state = {
    active: false,
    mode: MODES.solo,
    graphData: null,
    origin: null, dest: null, origin2: null, dest2: null,
    fieldFocus: null,
    group: null, selectedId: null,
    soloResults: null, soloFront: [], soloSel: 0,
    pathsData: null, refinedByName: null,
    scale: 1,
    loadedGraph: false, loadedPaths: false
  };

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function num(v, d) { return (typeof v === 'number' && isFinite(v)) ? v : d; }
  function hiddenName(name) {
    if (global.Pois && global.Pois.isHiddenName) return global.Pois.isHiddenName(name);
    return /^p\d+$/i.test(String(name == null ? '' : name).trim());
  }
  function t0() {
    var el = $('nav-t0');
    var v = el ? parseInt(el.value, 10) : 60;
    return (isFinite(v) && v > 0) ? v : 60;
  }
  function setHint(msg) { var el = $('nav-status-hint'); if (el) el.textContent = msg || ''; }

  /* ---------------- 数据 ---------------- */
  function loadGraph() {
    if (state.loadedGraph) return;
    state.loadedGraph = true;
    fetch(GRAPH_URL, { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        state.graphData = d;
        if (state.mode === MODES.duo) initDuoDefaults();
        renderMarks();
        refreshStatus();
      })
      .catch(function (err) {
        setHint('路网数据加载失败');
        if (global.console) console.warn('[navFlow graph]', err);
      });
    loadPaths();
  }

  function loadPaths() {
    if (state.loadedPaths) return;
    state.loadedPaths = true;
    fetch(PATHS_URL, { cache: 'no-cache' })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) { indexPaths(d && d.paths || []); })
      .catch(function (err) {
        if (global.FALLBACK_DATA && global.FALLBACK_DATA.paths) indexPaths(global.FALLBACK_DATA.paths);
        else if (global.console) console.warn('[navFlow paths]', err);
      });
  }

  function indexPaths(list) {
    state.pathsData = list;
    var byName = {};
    list.forEach(function (p) {
      if (p && p.name && p.points && p.points.length >= 2) byName[p.name] = p.points;
    });
    state.refinedByName = byName;
  }

  /** 求解器只决定走哪些节点；几何逐段换成 data/paths.json 的人工精修线 */
  function refinedPoints(result) {
    var raw = (result && result.points) || [];
    var g = state.graphData;
    var byName = state.refinedByName;
    var toXY = function (p) {
      if (Array.isArray(p)) return { x: num(p[0], 0), y: num(p[1], 0) };
      return { x: num(p.x, 0), y: num(p.y, 0) };
    };
    var asRaw = function () { return raw.map(toXY); };
    if (!g || !result.nodePath || result.nodePath.length < 2) return asRaw();

    var id2name = {}, edge2points = {};
    (g.nodes || []).forEach(function (n) { id2name[n.id] = n.name; });
    var byPair = {};
    Object.keys(byName || {}).forEach(function (nm) {
      var parts = nm.split('→');
      if (parts.length === 2) byPair[parts[0] + '|' + parts[1]] = byName[nm];
    });
    (g.edges || []).forEach(function (e) {
      if (!Array.isArray(e.points)) return;
      edge2points[e.id] = e.points;
    });

    var np = result.nodePath, out = [];
    for (var i = 0; i < np.length - 1; i++) {
      var a = id2name[np[i]], b = id2name[np[i + 1]];
      var seg = null, rev = false;
      if (a && b) {
        seg = byPair[a + '|' + b];
        if (!seg) { seg = byPair[b + '|' + a]; rev = true; }
      }
      if (!seg) {
        (g.edges || []).forEach(function (e) {
          if (!seg && ((e.u === np[i] && e.v === np[i + 1]) || (e.v === np[i] && e.u === np[i + 1]))) {
            seg = edge2points[e.id];
            rev = (e.v === np[i] && e.u === np[i + 1]);
          }
        });
      }
      if (!seg) continue;
      var arr = seg.map(toXY);
      if (rev) arr = arr.slice().reverse();
      arr.forEach(function (p, j) {
        if (out.length && j === 0) {
          var last = out[out.length - 1];
          if (Math.abs(last.x - p.x) < 0.01 && Math.abs(last.y - p.y) < 0.01) return;
        }
        out.push(p);
      });
    }
    return out.length ? out : asRaw();
  }

  /* ---------------- 模式 / 选点 ---------------- */
  function isActive() { return state.active; }

  function setActive(on) {
    state.active = !!on;
    $('nav-status').classList.toggle('is-show', state.active);
    $('nav-status').setAttribute('aria-hidden', state.active ? 'false' : 'true');
    $('btn-routes').classList.toggle('is-on', state.active);
    if (state.active) loadGraph();
    else hideConfirm();
    refreshStatus();
  }

  function poiFromName(name) {
    var hit = null;
    (state.graphData && state.graphData.nodes || []).forEach(function (n) {
      if (n.name === name && !hiddenName(n.name)) hit = { id: n.id, name: n.name, x: n.x, y: n.y };
    });
    return hit;
  }

  function initDuoDefaults() {
    if (!state.origin2) state.origin2 = poiFromName(DUO_O2);
    if (!state.dest2) state.dest2 = poiFromName(DUO_D2);
  }

  function setMode(mode) {
    state.mode = (mode === MODES.duo) ? MODES.duo : MODES.solo;
    $('nav-status').classList.toggle('is-duo', state.mode === MODES.duo);
    $('btn-mode-solo').classList.toggle('is-active', state.mode === MODES.solo);
    $('btn-mode-duo').classList.toggle('is-active', state.mode === MODES.duo);
    if (state.mode === MODES.duo) initDuoDefaults();
    clearResult();
    renderMarks();
    refreshStatus();
    hideConfirm();
  }

  function setFieldFocus(field) {
    state.fieldFocus = FIELDS.indexOf(field) >= 0 ? field : null;
    FIELDS.forEach(function (f) {
      var el = $(f === 'origin2' ? 'nav-origin2-field' : f === 'dest2' ? 'nav-dest2-field' :
        f === 'origin' ? 'nav-origin-field' : 'nav-dest-field');
      if (el) el.classList.toggle('is-focus', state.fieldFocus === f);
    });
    refreshStatus();
  }

  function openField(field) {
    setActive(true);
    setFieldFocus(field);
    if (global.Windows) Windows.open('win-search');
  }

  function slots() {
    return state.mode === MODES.duo
      ? ['origin', 'dest', 'origin2', 'dest2']
      : ['origin', 'dest'];
  }
  function getSlot(f) {
    return f === 'origin' ? state.origin : f === 'dest' ? state.dest :
      f === 'origin2' ? state.origin2 : state.dest2;
  }
  function setSlot(f, poi) {
    if (f === 'origin') state.origin = poi;
    else if (f === 'dest') state.dest = poi;
    else if (f === 'origin2') state.origin2 = poi;
    else state.dest2 = poi;
  }
  function ready() {
    return slots().every(function (f) { return !!getSlot(f); });
  }
  function nextEmpty(after) {
    var list = slots(), i = list.indexOf(after);
    for (var k = 1; k <= list.length; k++) {
      var f = list[(i + k + list.length) % list.length];
      if (!getSlot(f)) return f;
    }
    return null;
  }

  function swapPair(a, b) {
    var t = getSlot(a); setSlot(a, getSlot(b)); setSlot(b, t);
  }

  function swapEnds() {
    swapPair('origin', 'dest');
    if (state.mode === MODES.duo) swapPair('origin2', 'dest2');
    state.fieldFocus = null;
    clearResult(); renderMarks(); refreshStatus(); hideConfirm();
    if (ready()) plan();
  }

  function pick(poi) {
    if (!poi || hiddenName(poi.name)) return;

    if (state.fieldFocus) {
      var field = state.fieldFocus;
      var used = slots().filter(function (f) { return f !== field && getSlot(f) && getSlot(f).id === poi.id; });
      if (used.length) { showConfirm('same', used[0]); return; }
      setSlot(field, poi);
      clearResult(); renderMarks();
      if (ready()) {
        setFieldFocus(null); hideConfirm(); setHint(''); plan();
      } else {
        var next = nextEmpty(field);
        setFieldFocus(next);
        showConfirm('set', field);
      }
      return;
    }

    // 右键选点：按人1起→终→人2起→终顺序填入
    var empty = slots().filter(function (f) { return !getSlot(f); });
    if (!empty.length) {
      slots().forEach(function (f) { setSlot(f, null); });
      empty = slots();
    }
    var target = empty[0];
    var dup = slots().filter(function (f) { return getSlot(f) && getSlot(f).id === poi.id; });
    if (dup.length) { showConfirm('same', dup[0]); return; }
    setSlot(target, poi);
    clearResult(); renderMarks(); refreshStatus();
    showConfirm('set', target);
  }

  function refreshStatus() {
    var map = {
      'origin': 'nav-origin-text', 'dest': 'nav-dest-text',
      'origin2': 'nav-origin2-text', 'dest2': 'nav-dest2-text'
    };
    FIELDS.forEach(function (f) {
      var el = $(map[f]);
      if (!el) return;
      var name = getSlot(f) ? getSlot(f).name : '';
      el.textContent = name || (f === 'origin' || f === 'origin2' ? '起点' : '终点') + ' · 点击选择';
      el.classList.toggle('is-placeholder', !name);
    });
    $('btn-nav-plan').disabled = !ready();
  }

  function showConfirm(kind, field) {
    var el = $('nav-confirm');
    if (!el) return;
    var poi = getSlot(field);
    var tone = kind === 'same' ? 'warn' : 'done';
    var html = kind === 'same'
      ? '<strong>' + esc(poi ? poi.name : '') + '</strong> 已是' + esc(FIELD_LABEL[field] || '该位置') + ' · 请换一个地点'
      : '✓ ' + esc(FIELD_LABEL[field] || '') + '已设为 <strong>' + esc(poi ? poi.name : '') + '</strong>' +
        (ready() ? ' · 点击「规划 Route」出结果' : ' · 请继续选择其余起终点');
    el.className = 'nav-confirm is-show nav-confirm--' + tone;
    el.innerHTML = html;
  }

  function hideConfirm() {
    var el = $('nav-confirm');
    if (el) { el.className = 'nav-confirm'; el.innerHTML = ''; }
  }

  function renderMarks() {
    var layer = $('nav-od-layer');
    if (!layer) return;
    layer.innerHTML = '';
    var items = [
      [state.origin, '起', 'origin'], [state.dest, '终', 'dest'],
      [state.origin2, '起2', 'origin2'], [state.dest2, '终2', 'dest2']
    ];
    items.forEach(function (item) {
      var poi = item[0];
      if (!poi || hiddenName(poi.name)) return;
      var badge = document.createElement('div');
      badge.className = 'nav-od nav-od--' + item[2];
      badge.dataset.x = poi.x; badge.dataset.y = poi.y;
      badge.innerHTML = '<span>' + item[1] + '</span><small>' + esc(poi.name) + '</small>';
      layer.appendChild(badge);
    });
    onScale(state.scale);
  }

  function onScale(k) {
    state.scale = k;
    var layer = $('nav-od-layer');
    if (!layer) return;
    Array.prototype.forEach.call(layer.children, function (b) {
      b.style.transform = 'translate(' + b.dataset.x + 'px,' + b.dataset.y + 'px) scale(' + (1 / k).toFixed(4) + ')';
    });
  }

  /* 缩放钩子：RouteLayer.applyScale 每次缩放都会回调这里，
     让起终点徽标按 1/scale 反向补偿、保持屏幕尺寸恒定。
     原先挂在已删除的 navRouteLayer.js 上，这里接管，避免 OD 徽标随放大而膨胀。 */
  (function hookApplyScale() {
    var RL = global.RouteLayer;
    if (!RL) return;
    var prev = RL.applyScale;
    RL.applyScale = function (scale) {
      if (typeof prev === 'function') prev(scale);
      onScale(scale);
    };
  })();

  /* ---------------- 规划 ---------------- */
  function plan() {
    if (!ready()) return;
    hideConfirm();
    return state.mode === MODES.duo ? planDuo() : planSolo();
  }

  function weights() {
    var w = (global.NavPaths && NavPaths.getWeights) ? NavPaths.getWeights() : { scenery: 0.5, comfort: 0.5 };
    return { scenery: num(w.scenery, 0.5), comfort: num(w.comfort, 0.5) };
  }

  function planSolo() {
    if (!state.graphData) { loadGraph(); setHint('路网数据加载中，请稍候…'); return; }
    if (!global.RouteHappiness) { setHint('求解模块未加载'); return; }
    var w = weights();
    var res = RouteHappiness.solveAll(state.graphData, state.origin.id, state.dest.id, t0(),
      { scenery: w.scenery, comfort: w.comfort });
    if (!res.ok) {
      setHint(res.reason || '无可行路径');
      state.soloResults = null; state.soloFront = [];
      if (global.RouteLayer) RouteLayer.clear();
      renderPanel();
      if (global.Windows) Windows.open('win-routes');
      return;
    }
    setHint('');
    state.soloResults = res; state.soloFront = res.front; state.soloSel = 0;
    var first = res.best || res.front[0];
    drawSolo(first); renderPanel();
    if (global.Windows) Windows.open('win-routes');
    fitSolo(first);
  }

  function drawSolo(result) {
    if (!result || !global.RouteLayer) return;
    RouteLayer.clear();
    var style = {
      fastest: { c: '#64748B', d: true }, happiest: { c: '#0F766E', d: false },
      balanced: { c: '#0284C7', d: false }, best: { c: '#0F766E', d: false }
    }[result.tag] || { c: '#9C27B0', d: false };
    RouteLayer.drawPolyline(refinedPoints(result), {
      color: style.c, width: 5, dashed: style.d, curve: false
    });
  }

  function fitSolo(result) {
    if (!result || !global.NavMap || !NavMap.fitBounds) return;
    var pts = refinedPoints(result).filter(function (p) { return isFinite(p.x) && isFinite(p.y); });
    if (pts.length) NavMap.fitBounds(pts, { padding: 110 });
  }

  function currentSolo() {
    if (!state.soloFront || !state.soloFront.length) return null;
    return state.soloFront[Math.max(0, Math.min(state.soloSel | 0, state.soloFront.length - 1))];
  }

  function selectSolo(index) {
    var i = parseInt(index, 10);
    if (!isFinite(i) || !state.soloFront || i < 0 || i >= state.soloFront.length) return;
    var r = state.soloFront[i];
    if (!r) return;
    state.soloSel = i;
    drawSolo(r); renderPanel(); fitSolo(r);
  }

  function planDuo() {
    if (!state.graphData) { loadGraph(); setHint('路网数据加载中，请稍候…'); return; }
    if (!global.RouteHappiness) { setHint('求解模块未加载'); return; }
    initDuoDefaults();
    if (!state.origin2 || !state.dest2) { setHint('第二人起终点不在路网中'); return; }
    var w = weights(), budget = t0();
    var res = RouteHappiness.solveAll(
      state.graphData, state.origin.id, state.dest.id, budget,
      { scenery: w.scenery, comfort: w.comfort },
      { duo: true, o2: state.origin2.id, d2: state.dest2.id, t2: budget,
        ws2: w.scenery, wc2: w.comfort }
    );
    if (!res.ok) {
      setHint(res.reason || '预算内无可行路线 · 试试调大限时');
      clearResult(); renderPanel();
      if (global.Windows) Windows.open('win-routes');
      return;
    }
    setHint('');
    var TAG = { fastest: '最快会合', happiest: '最幸福', balanced: '均衡' };
    var routes = res.front.map(function (r, i) {
      return {
        id: 'h' + i,
        name: TAG[r.tag] || ('Pareto 方案 ' + (i + 1)),
        // 卡片主时间 = 两人全部到达的会合时间（Pareto 目标），个人时间放详情里
        personA: { timeMin: num(r.timeMin, r.time1), happiness: r.happiness },
        personB: { timeMin: num(r.time2, r.timeMin), happiness: r.happiness },
        metrics: { H: r.H, H1: r.H1, H2: r.H2, Cmin: r.C },
        _live: r
      };
    });
    state.group = {
      meta: { t0: budget, o1: state.origin.name, d1: state.dest.name,
        o2: state.origin2.name, d2: state.dest2.name },
      routes: routes, baselines: []
    };
    state.selectedId = routes[0].id;
    drawDuoLive(routes[0]._live);
    renderPanel();
    if (global.Windows) Windows.open('win-routes');
    fitRoute();
  }

  function drawDuoLive(r) {
    if (!r || !global.RouteLayer) return;
    RouteLayer.clear();
    var p1 = refinedPoints({ nodePath: r.nodePath, points: r.points });
    var p2 = refinedPoints({ nodePath: r.person2Path, points: r.points2 });
    if (p1.length > 1) RouteLayer.drawPolyline(p1, { color: '#2563EB', width: 5, curve: false });
    if (p2.length > 1) RouteLayer.drawPolyline(p2, { color: '#E8890C', width: 5, curve: false });
    (r.segments || []).forEach(function (seg) {
      if (!seg.shared || seg.kind !== 'move') return;
      (state.graphData && state.graphData.edges || []).forEach(function (e) {
        if (e.id !== seg.edge || !Array.isArray(e.points)) return;
        var pts = e.points.map(function (q) {
          return Array.isArray(q) ? { x: q[0], y: q[1] } : { x: q.x, y: q.y };
        });
        if (seg.from === e.v && seg.to === e.u) pts = pts.slice().reverse();
        RouteLayer.drawPolyline(pts, { color: '#7C3AED', width: 3, dashed: true, curve: false });
      });
    });
  }

  function selectRoute(id) {
    state.selectedId = id;
    allRoutes().forEach(function (r) { if (r.id === id && r._live) drawDuoLive(r._live); });
    Array.prototype.forEach.call(document.querySelectorAll('.route-card'), function (el) {
      el.classList.toggle('is-selected', el.dataset.routeId === id);
    });
  }

  function fitRoute() {
    if (!state.group || !global.NavMap || !NavMap.fitBounds) return;
    var r = allRoutes().filter(function (x) { return x.id === state.selectedId; })[0];
    if (!r || !r._live) return;
    var pts = refinedPoints({ nodePath: r._live.nodePath, points: r._live.points })
      .concat(refinedPoints({ nodePath: r._live.person2Path, points: r._live.points2 }))
      .filter(function (p) { return isFinite(p.x) && isFinite(p.y); });
    if (pts.length) NavMap.fitBounds(pts, { padding: 110 });
  }

  function allRoutes() {
    return state.group ? (state.group.routes || []).concat(state.group.baselines || []) : [];
  }

  /* ---------------- 清除 / 结果面板 ---------------- */
  function clearResult() {
    state.group = null; state.selectedId = null;
    state.soloResults = null; state.soloFront = []; state.soloSel = 0;
    if (global.RouteLayer && RouteLayer.clear) RouteLayer.clear();
    var list = $('routes-list'); if (list) list.innerHTML = '';
    var sum = $('routes-summary'); if (sum) sum.textContent = '—';
    var solo = $('solo-results'); if (solo) { solo.innerHTML = ''; solo.hidden = true; }
    var duo = $('duo-results'); if (duo) duo.hidden = false;
    setHint('');
  }

  function clearAll() {
    slots().concat(['origin2', 'dest2']).forEach(function (f) { setSlot(f, null); });
    clearResult(); renderMarks(); refreshStatus(); hideConfirm();
    var layer = $('nav-od-layer'); if (layer) layer.innerHTML = '';
    if (global.Windows) Windows.close('win-routes');
  }

  function renderPanel() {
    var sum = $('routes-summary'), list = $('routes-list');
    if (!sum || !list) return;
    if (state.mode === MODES.solo) renderSoloPanel(sum);
    else renderDuoPanel(sum, list);
  }

  function pathLabel(nodePath) {
    if (!state.graphData || !Array.isArray(nodePath) || !nodePath.length) return '';
    var names = {};
    (state.graphData.nodes || []).forEach(function (n) { names[n.id] = n.name; });
    var vis = nodePath.map(function (id) { return names[id] || id; })
      .filter(function (nm) { return !hiddenName(nm); });
    // 兜底：连续同名折叠（求解器已做简单路径投影，这里防止任何残留的刷分环）
    var out = [];
    vis.forEach(function (nm) { if (!out.length || out[out.length - 1] !== nm) out.push(nm); });
    return out.join(' → ');
  }

  function hiddenNodeCount(nodePath) {
    if (!state.graphData || !Array.isArray(nodePath)) return 0;
    var names = {};
    (state.graphData.nodes || []).forEach(function (n) { names[n.id] = n.name; });
    return nodePath.filter(function (id) { return hiddenName(names[id] || id); }).length;
  }

  /** 双人卡「More Details」里的单人路线：隐藏中继点不显示，重复时标注数量 */
  function detailPath(nodePath) {
    if (!Array.isArray(nodePath) || !nodePath.length) return '—';
    var label = pathLabel(nodePath);
    var n = hiddenNodeCount(nodePath);
    return label + (n ? '（经 ' + n + ' 个中继点）' : '');
  }

  /** 两人实际共走的边，按节点名列出（双向只保留一条） */
  function sharedLabel(segments) {
    if (!state.graphData || !Array.isArray(segments)) return '';
    var names = {};
    (state.graphData.nodes || []).forEach(function (n) { names[n.id] = n.name; });
    var seen = {}, out = [];
    segments.forEach(function (s) {
      if (!s || !s.shared || s.kind !== 'move') return;
      var a = names[s.from] || s.from, b = names[s.to] || s.to;
      if (hiddenName(a) || hiddenName(b)) return;   // 隐藏中继点不进详情
      var k = a + '|' + b;
      if (seen[k]) return;
      seen[k] = 1;
      out.push(a + ' → ' + b);
    });
    return out.join(' · ');
  }

  function renderSoloPanel(sum) {
    var box = $('solo-results'), duo = $('duo-results');
    if (!box) return;
    duo.hidden = true; box.hidden = false;
    sum.innerHTML = '<span class="routes-summary__od">' +
      esc(state.origin ? state.origin.name : '') + ' <em>→</em> ' +
      esc(state.dest ? state.dest.name : '') + '</span>' +
      '<span class="routes-summary__t0">限时 ' + t0() + ' min</span>';
    if (!state.soloResults) {
      box.innerHTML = '<p class="solo-empty">选好起终点后点「规划」，即时求解。</p>';
      return;
    }
    var front = state.soloFront || [];
    if (!front.length) {
      box.innerHTML = '<article class="solo-card is-infeasible"><p class="solo-card__reason">' +
        esc(state.soloResults.reason || '无可行路径') + '</p></article>';
      return;
    }
    var LABEL = { fastest: '最快', happiest: '最幸福', balanced: '均衡', best: '唯一最优' };
    // 隐藏中继点会让不同走法显示成同一条路径；仅当可见标签仍重复时补中继数，便于区分。
    var labelCount = Object.create(null);
    front.forEach(function (r) {
      var k = pathLabel(r.nodePath);
      labelCount[k] = (labelCount[k] || 0) + 1;
    });
    box.innerHTML = '<p class="solo-pareto-note">Pareto 非支配解集 · ' + front.length +
      ' 条（时间更短 ↔ 幸福更高，互不支配，任选其一）</p>' +
      front.map(function (r, i) {
        var tag = LABEL[r.tag] || '';
        var ratio = Math.min(100, Math.round(r.timeMin / t0() * 100));
        var label = pathLabel(r.nodePath);
        if (labelCount[label] > 1) label += '（经 ' + hiddenNodeCount(r.nodePath) + ' 个中继点）';
        return '<article class="solo-card ' + (r.tag ? 'solo-card--' + r.tag : 'solo-card--happy') +
          (i === state.soloSel ? ' is-selected' : '') + '" data-solo-index="' + i + '">' +
          '<header><h3><span class="solo-card__rank">#' + (i + 1) + '</span> ' + esc(tag || ('方案 ' + (i + 1))) +
          '</h3>' + (tag ? '<span class="solo-card__tag">' + esc(tag) + '</span>' : '') + '</header>' +
          '<div class="route-card__nums"><div><strong>' + r.timeMin.toFixed(1) + '</strong><span>min</span></div>' +
          '<div><strong>' + r.happiness.toFixed(1) + '</strong><span>幸福度</span></div></div>' +
          '<div class="route-card__bar"><i style="width:' + ratio + '%"></i></div>' +
          '<div class="solo-card__path">' + esc(label) + '</div></article>';
      }).join('');
  }

  function renderDuoPanel(sum, list) {
    var box = $('solo-results'), duo = $('duo-results');
    if (box) box.hidden = true;
    if (duo) duo.hidden = false;
    var m = state.group && state.group.meta;
    var od = m ? esc(m.o1) + ' <em>→</em> ' + esc(m.d1) + ' ／ ' + esc(m.o2) + ' <em>→</em> ' + esc(m.d2)
      : (state.origin && state.origin2
        ? esc(state.origin.name) + ' <em>→</em> ' + esc(state.dest.name) + ' ／ ' +
          esc(state.origin2.name) + ' <em>→</em> ' + esc(state.dest2.name) : '—');
    if (!state.group) {
      sum.innerHTML = '<span class="routes-summary__od">' + od + '</span><span class="routes-summary__t0">请先规划</span>';
      list.innerHTML = '';
      return;
    }
    var t = num(m.t0, 60);
    sum.innerHTML = '<span class="routes-summary__od">' + od + '</span>' +
      '<span class="routes-summary__t0">限时 ' + t + ' min</span>';
    var items = allRoutes();
    list.innerHTML = items.map(function (r, idx) {
      var a = r.personA || {}, b = r.personB || {};
      var live = r._live || {};
      var time = num(a.timeMin, 0), h = num(live.H, 0);
      var shared = sharedLabel(live.segments);
      var p1 = detailPath(live.nodePath), p2 = detailPath(live.person2Path);
      return '<article class="route-card' + (r.id === state.selectedId ? ' is-selected' : '') +
        '" data-route-id="' + esc(r.id) + '">' +
        '<header class="route-card__head"><span class="route-card__dot route-card__dot--c' +
        ((idx % 3) + 1) + '"></span><h3>' + esc(r.name || r.id) + '</h3></header>' +
        '<div class="route-card__nums"><div><strong>' + time.toFixed(2) + '</strong><span>min</span></div>' +
        '<div><strong>' + h.toFixed(3) + '</strong><span>总 H</span></div></div>' +
        '<div class="route-card__bar"><i style="width:' + Math.min(100, Math.round(time / t * 100)) + '%"></i></div>' +
        '<div class="route-card__bar route-card__bar--h"><i style="width:' + Math.min(100, Math.round(h / 2 * 100)) + '%"></i></div>' +
        '<span class="route-card__who">H1 ' + num(live.H1, 0).toFixed(3) +
        ' · H2 ' + num(live.H2, 0).toFixed(3) +
        ' · 共处 ' + num(live.C, 0).toFixed(1) + ' min</span>' +
        '<details class="route-card__ai"><summary>More Details</summary>' +
        '<div class="route-card__detail">' +
        '<div class="route-card__detail-row"><b>人1</b><span>' +
          num(live.time1, time).toFixed(2) + ' min · ' + esc(p1) + '</span></div>' +
        '<div class="route-card__detail-row"><b>人2</b><span>' +
          num(live.time2, time).toFixed(2) + ' min · ' + esc(p2) + '</span></div>' +
        (shared ? '<div class="route-card__detail-row"><b>共走</b><span>' +
          esc(shared) + '</span></div>' : '') +
        '</div></details></article>';
    }).join('');
  }

  /* ---------------- 事件 ---------------- */
  var replanTimer = null;
  function onWeightsChange() {
    if (!ready() || (!state.soloResults && !state.group)) return;
    if (replanTimer) clearTimeout(replanTimer);
    replanTimer = setTimeout(function () { replanTimer = null; plan(); }, 180);
  }

  function bind() {
    window.addEventListener('navapp:weightschange', onWeightsChange);

    [['nav-origin-field', 'origin'], ['nav-dest-field', 'dest'],
     ['nav-origin2-field', 'origin2'], ['nav-dest2-field', 'dest2']].forEach(function (pair) {
      var el = $(pair[0]);
      if (el) el.addEventListener('click', function () { openField(pair[1]); });
    });

    [['btn-nav-swap', 'one'], ['btn-nav-swap2', 'two']].forEach(function (pair) {
      var el = $(pair[0]);
      if (el) el.addEventListener('click', function () {
        if (pair[1] === 'one') swapPair('origin', 'dest');
        else swapPair('origin2', 'dest2');
        state.fieldFocus = null;
        clearResult(); renderMarks(); refreshStatus(); hideConfirm();
        if (ready()) plan();
      });
    });

    var routesBtn = $('btn-routes');
    if (routesBtn) routesBtn.addEventListener('click', function () {
      setActive(!state.active);
      if (state.active && global.Windows) Windows.open('win-routes');
    });
    var planBtn = $('btn-nav-plan');
    if (planBtn) planBtn.addEventListener('click', plan);
    var clear = $('btn-nav-clear');
    if (clear) clear.addEventListener('click', clearAll);

    var soloBtn = $('btn-mode-solo');
    if (soloBtn) soloBtn.addEventListener('click', function () { setMode(MODES.solo); });
    var duoBtn = $('btn-mode-duo');
    if (duoBtn) duoBtn.addEventListener('click', function () { setMode(MODES.duo); });
    var t0input = $('nav-t0');
    if (t0input) t0input.addEventListener('change', clearResult);

    var list = $('routes-list');
    if (list) list.addEventListener('click', function (ev) {
      var card = ev.target.closest ? ev.target.closest('.route-card') : null;
      if (card) selectRoute(card.dataset.routeId);
    });
    var solo = $('solo-results');
    if (solo) solo.addEventListener('click', function (ev) {
      var card = ev.target.closest ? ev.target.closest('.solo-card') : null;
      if (card && card.dataset.soloIndex !== undefined) selectSolo(card.dataset.soloIndex);
    });
  }

  function init() {
    bind();
    loadGraph();
    setActive(true);
    refreshStatus();
  }

  global.NavFlow = {
    init: init, isActive: isActive, setActive: setActive, setMode: setMode,
    setFieldFocus: setFieldFocus, openField: openField, swapEnds: swapEnds,
    pick: pick, plan: plan, fitRoute: fitRoute, clear: clearAll,
    selectRoute: selectRoute, onScale: onScale, state: state
  };
})(window);
