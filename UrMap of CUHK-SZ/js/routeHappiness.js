/* =========================================================================
 * routeHappiness.js —— 队友 v1.4「双人路线与等待安排」精确 DP 的浏览器版
 * -------------------------------------------------------------------------
 * 来源：or_solver_urmap2/route_happiness_solver.py（纯标准库精确动态规划）
 * 模型：route-happiness-model.md v1.4
 *
 *   H_i = ws_i · S_i/(T_i · s_i^max) + wc_i · C/T_i
 *   H   = H1 + H2
 *   其中 S_i = 沿途风景分，C = 两人严格同时同地（同节点等待 / 同向同边同行）时长
 *
 * 与原版的差别（只为浏览器可用）：
 *   1) 时间步 δ 由 0.2min 放宽到默认 1min（模型 A12 允许任意 δ；δ 越小越精确）
 *   2) 不做 Python 的 scipy/MILP；DP 本身就是精确算法，这里 1:1 移植
 *   3) Pareto 前沿：原版靠 α 多次扫描；本版在一次 DP 中记录「每个到达时刻
 *      的最优标签」，直接得到 (时间, 幸福度) 非支配前沿，快得多
 *
 * 对外接口
 *   RouteHappiness.solveAll(graph, o, d, t0, weights, opts) -> {
 *     ok, front:[{ok,timeMin,happiness,H,H1,H2,C,S1,S2,nodePath,edgeIds,points,tag,segments}],
 *     best, mode:'pareto', delta, reason?
 *   }
 *   o/d 可为节点 id；opts.solo=false 时启用双人（opts.o2/d2/t2/ws2/wc2）
 * ========================================================================= */
(function (global) {
  'use strict';

  var EPS = 1e-9;
  var NEG = -Infinity;
  var DEFAULT_DELTA = 1.0;     // 分钟；浏览器实测 1min 十余万状态，几十毫秒

  function num(v, d) { var n = Number(v); return isFinite(n) ? n : d; }

  /* ---------------------------------------------------------------------
   * 求解器实例：建状态 / 动作 / 转移 / 收益
   * ------------------------------------------------------------------- */
  function Engine(graph, inst) {
    this.graph = graph;
    this.inst = inst;
    this._buildStates();
    this._buildActivities();
    this._buildRewards();
  }

  Engine.prototype._buildStates = function () {
    var graph = this.graph, inst = this.inst, delta = inst.delta;
    var V = graph.nodes.length;
    var states = [], index = Object.create(null);

    for (var i = 0; i < V; i++) {
      index['P|' + graph.nodes[i].id] = states.length;
      states.push({ kind: 'P', node: graph.nodes[i].id });
    }

    // 每条无向边 → 两个有向动作；跨边中间态按 δ 细分
    this.edgeSteps = Object.create(null);
    this.directed = [];
    for (var ei = 0; ei < graph.edges.length; ei++) {
      var e = graph.edges[ei];
      var steps = Math.max(1, Math.round(num(e.time, 0) / delta));
      this.edgeSteps[e.id] = steps;
      this.directed.push({ id: e.id, u: e.u, v: e.v, n: steps });
      this.directed.push({ id: e.id, u: e.v, v: e.u, n: steps });
    }
    for (var di = 0; di < this.directed.length; di++) {
      var d = this.directed[di];
      for (var k = 1; k < d.n; k++) {
        index['E|' + d.id + '|' + d.u + '|' + d.v + '|' + k] = states.length;
        states.push({ kind: 'E', edge: d.id, u: d.u, v: d.v, k: k });
      }
    }
    this.inactive = states.length;
    index['X'] = states.length;
    states.push({ kind: 'X' });

    this.states = states;
    this.index = index;
    this.S = states.length;
    this.J = this.S * this.S;

    // 邻接：node id -> [{to, edgeId, n}]
    this.adj = Object.create(null);
    for (var ni = 0; ni < V; ni++) this.adj[graph.nodes[ni].id] = [];
    for (var ej = 0; ej < this.directed.length; ej++) {
      var q = this.directed[ej];
      this.adj[q.u].push({ to: q.v, edge: q.id, n: q.n });
    }

    this.dest = [
      index['P|' + inst.d1],
      index['P|' + inst.d2]
    ];
    this.start = index['P|' + inst.o1] * this.S + index['P|' + inst.o2];
  };

  Engine.prototype._buildActivities = function () {
    var acts = [], idx = Object.create(null);
    var graph = this.graph;

    for (var i = 0; i < graph.nodes.length; i++) {
      idx['W|' + graph.nodes[i].id] = acts.length;
      acts.push({ kind: 'W', node: graph.nodes[i].id });
    }
    for (var d = 0; d < this.directed.length; d++) {
      var q = this.directed[d];
      for (var k = 0; k < q.n; k++) {
        idx['G|' + q.id + '|' + q.u + '|' + q.v + '|' + k] = acts.length;
        acts.push({ kind: 'G', edge: q.id, u: q.u, v: q.v, k: k });
      }
    }
    idx['X'] = acts.length;
    acts.push({ kind: 'X' });
    this.acts = acts;
    this.aInactive = idx['X'];
    this.actIdx = idx;

    // 每个状态的可行动作 -> [nextState, actIndex]
    this.trans = new Array(this.S);
    for (var s = 0; s < this.S; s++) {
      var st = this.states[s], outs = [];
      if (st.kind === 'X') {
        outs.push([this.inactive, this.aInactive]);
      } else if (st.kind === 'P') {
        outs.push([this.indexP(st.node), idx['W|' + st.node]]);
        var ns = this.adj[st.node] || [];
        for (var a = 0; a < ns.length; a++) {
          var e = ns[a];
          var ai = idx['G|' + e.edge + '|' + st.node + '|' + e.to + '|0'];
          var target = e.n === 1
            ? this.indexP(e.to)
            : this.indexE(e.edge, st.node, e.to, 1);
          outs.push([target, ai]);
        }
      } else {
        var dd = this.directedByKey(st.edge, st.u, st.v);
        var ai2 = idx['G|' + st.edge + '|' + st.u + '|' + st.v + '|' + st.k];
        var target2 = st.k + 1 === dd.n ? this.indexP(st.v) : this.indexE(st.edge, st.u, st.v, st.k + 1);
        outs.push([target2, ai2]);
      }
      this.trans[s] = outs;
    }

    // 收益原始数据：每条活动的风景分
    var scenic = [0, 0];
    this.actScenic = [new Float64Array(acts.length), new Float64Array(acts.length)];
    var edgeById = Object.create(null);
    for (var z = 0; z < graph.edges.length; z++) edgeById[graph.edges[z].id] = graph.edges[z];
    for (var ai3 = 0; ai3 < acts.length; ai3++) {
      var ac = acts[ai3];
      scenic[0] = scenic[1] = 0;
      if (ac.kind === 'G') {
        var ed = edgeById[ac.edge];
        scenic[0] = num(ed.scenery, 0);
        scenic[1] = num(ed.comfort, 0); // 双权重口径下第二人用自己的偏好
      }
      this.actScenic[0][ai3] = scenic[0];
      this.actScenic[1][ai3] = scenic[1];
    }
    this.smax = [1, 1];
    for (var p = 0; p < 2; p++) {
      var mx = 0;
      for (var a2 = 0; a2 < acts.length; a2++) mx = Math.max(mx, this.actScenic[p][a2]);
      this.smax[p] = mx > 0 ? mx : 1;
    }
  };

  Engine.prototype.indexP = function (node) { return this.index['P|' + node]; };
  Engine.prototype.indexE = function (edge, u, v, k) { return this.index['E|' + edge + '|' + u + '|' + v + '|' + k]; };
  Engine.prototype.directedByKey = function (edge, u, v) {
    for (var i = 0; i < this.directed.length; i++) {
      var d = this.directed[i];
      if (d.id === edge && d.u === u && d.v === v) return d;
    }
    return null;
  };

  Engine.prototype._together = function (a, b) {
    if (a.kind === 'X' || b.kind === 'X') return false;
    if (a.kind === 'W' && b.kind === 'W') return a.node === b.node;
    if (a.kind === 'G' && b.kind === 'G') {
      return a.edge === b.edge && a.u === b.u && a.v === b.v && a.k === b.k;
    }
    return false;
  };

  Engine.prototype._buildRewards = function () {
    var inst = this.inst, A = this.acts.length;
    this.lam = [
      inst.ws1 / (inst.t1 * this.smax[0]),
      inst.ws2 / (inst.t2 * this.smax[1])
    ];
    this.mu = inst.wc1 / inst.t1 + inst.wc2 / inst.t2;
    var R = new Float64Array(A * A);
    var d = inst.delta;
    for (var i = 0; i < A; i++) {
      var a = this.acts[i];
      for (var j = 0; j < A; j++) {
        var b = this.acts[j], r = 0;
        if (a.kind === 'G') r += this.lam[0] * this.actScenic[0][i] * d;
        if (b.kind === 'G') r += this.lam[1] * this.actScenic[1][j] * d;
        if (this._together(a, b)) r += this.mu * d;
        R[i * A + j] = r;
      }
    }
    this.R = R;
    this.A = A;
  };

  Engine.prototype._actionsAt = function (s, t, Ni, destIdx) {
    if (s === this.inactive) return [[this.inactive, this.aInactive]];
    if (t < Ni) return this.trans[s];
    if (t === Ni) return s === destIdx ? [[this.inactive, this.aInactive]] : [];
    return [];
  };

  /** 单次 DP：返回 values / 前驱，供 Pareto 前沿一次抽取 */
  Engine.prototype.run = function () {
    var inst = this.inst, S = this.S, J = this.J, A = this.A;
    var N1 = Math.max(1, Math.round(inst.t1 / inst.delta));
    var N2 = Math.max(1, Math.round(inst.t2 / inst.delta));
    var N = Math.max(N1, N2);
    inst.N1 = N1; inst.N2 = N2; inst.N = N;

    var values = new Float64Array((N + 1) * J);
    values.fill(NEG);
    var prevState = new Int32Array((N + 1) * J);
    var prevA1 = new Int32Array((N + 1) * J);
    var prevA2 = new Int32Array((N + 1) * J);
    prevState.fill(-1); prevA1.fill(-1); prevA2.fill(-1);
    values[this.start] = 0;

    var R = this.R, d1 = this.dest[0], d2 = this.dest[1], inact = this.inactive;
    for (var t = 0; t < N; t++) {
      var base = t * J, nxt = (t + 1) * J;
      for (var j = 0; j < J; j++) {
        var val = values[base + j];
        if (val === NEG) continue;
        var s1 = (j / S) | 0, s2 = j % S;
        var a1s = this._actionsAt(s1, t, N1, d1);
        if (!a1s.length) continue;
        var a2s = this._actionsAt(s2, t, N2, d2);
        if (!a2s.length) continue;
        for (var x = 0; x < a1s.length; x++) {
          var ns1 = a1s[x][0], ac1 = a1s[x][1];
          var row = ac1 * A, s1base = ns1 * S;
          for (var y = 0; y < a2s.length; y++) {
            var ns2 = a2s[y][0], ac2 = a2s[y][1];
            var nj = s1base + ns2;
            var nv = val + R[row + ac2];
            if (nv > values[nxt + nj] + EPS) {
              values[nxt + nj] = nv;
              prevState[nxt + nj] = j;
              prevA1[nxt + nj] = ac1;
              prevA2[nxt + nj] = ac2;
            }
          }
        }
      }
    }
    return { values: values, prevState: prevState, prevA1: prevA1, prevA2: prevA2, N: N, N1: N1, N2: N2 };
  };

  /** 从 (t,j) 回溯逐步动作 */
  Engine.prototype.backtrack = function (run, t, j) {
    var acts = [], prev = run.prevState, a1 = run.prevA1, a2 = run.prevA2, J = this.J;
    var cur = j;
    for (var s = t; s > 0; s--) {
      var p = prev[s * J + cur];
      if (p < 0) return null;
      acts.push([a1[s * J + cur], a2[s * J + cur]]);
      cur = p;
    }
    acts.reverse();
    return acts;
  };

  /** 由逐步动作还原指标与路径 */
  Engine.prototype.reconstruct = function (acts, run) {
    var inst = this.inst, d = inst.delta;
    var S1 = 0, S2 = 0, C = 0;
    var path1 = [], path2 = [], edges1 = [], edgeDirs = [], edgeDirs2 = [];
    var segments = [];
    var cur = null;

    for (var t = 0; t < acts.length; t++) {
      var a = this.acts[acts[t][0]], b = this.acts[acts[t][1]];
      if (a.kind === 'G') {
        S1 += this.actScenic[0][acts[t][0]] * d;
        if (a.k === 0) {
          if (!path1.length || path1[path1.length - 1] !== a.u) path1.push(a.u);
          edges1.push(a.edge);
          edgeDirs.push({ edge: a.edge, from: a.u, to: a.v });
        }
        if (a.k + 1 === this.edgeSteps[a.edge] &&
            path1[path1.length - 1] !== a.v) path1.push(a.v);
      }
      if (b.kind === 'G') {
        S2 += this.actScenic[1][acts[t][1]] * d;
        if (b.k === 0) {
          if (!path2.length || path2[path2.length - 1] !== b.u) path2.push(b.u);
          edgeDirs2.push({ edge: b.edge, from: b.u, to: b.v });
        }
        if (b.k + 1 === this.edgeSteps[b.edge] && path2[path2.length - 1] !== b.v) path2.push(b.v);
      }
      var together = this._together(a, b);
      if (together) C += d;

      var kind = a.kind === 'G' ? 'move' : (a.kind === 'W' ? 'wait' : 'stop');
      var mkey = kind + '|' + (a.kind === 'G' ? a.edge + '|' + a.u + '|' + a.v : a.node || '') +
        '|' + together;
      if (!cur || cur.key !== mkey) {
        if (cur) segments.push({ kind: cur.kind, edge: cur.edge, from: cur.from, to: cur.to,
          t0: cur.t0, t1: t * d, shared: cur.shared });
        cur = { key: mkey, kind: kind, edge: a.kind === 'G' ? a.edge : null,
          from: a.kind === 'G' ? a.u : a.node, to: a.kind === 'G' ? a.v : a.node,
          t0: t * d, shared: together };
      }
    }
    if (cur) segments.push({ kind: cur.kind, edge: cur.edge, from: cur.from, to: cur.to,
      t0: cur.t0, t1: acts.length * d, shared: cur.shared });

    var H1 = this.lam[0] * S1 + inst.wc1 * C / inst.t1;
    var H2 = this.lam[1] * S2 + inst.wc2 * C / inst.t2;
    var H = H1 + H2;

    // 展示口径幸福度：scenery/comfort 加权平均（0~10）
    var tw = 0, th = 0;
    var ws = inst.ws1, wc = inst.wc1, denom = ws + wc;
    if (denom <= 0) { ws = 1; wc = 0; denom = 1; }
    var edgeById = Object.create(null);
    for (var i = 0; i < this.graph.edges.length; i++) edgeById[this.graph.edges[i].id] = this.graph.edges[i];
    for (var k = 0; k < acts.length; k++) {
      var a2 = this.acts[acts[k][0]];
      if (a2.kind !== 'G') continue;
      var e = edgeById[a2.edge];
      var w = num(e.time, 0);
      tw += w;
      th += w * (ws * num(e.scenery, 0) + wc * num(e.comfort, 0)) / denom;
    }
    var happiness = tw > EPS ? th / tw : 0;

    // 精修走线点（供渲染层直接画）
    var points = [];
    for (var q = 0; q < edgeDirs.length; q++) {
      var ed = edgeById[edgeDirs[q].edge];
      if (!ed || !ed.points) continue;
      var rev = ed.v === edgeDirs[q].from && ed.u === edgeDirs[q].to;
      var arr = rev ? ed.points.slice().reverse() : ed.points;
      for (var r = points.length ? 1 : 0; r < arr.length; r++) {
        points.push({ x: arr[r][0], y: arr[r][1] });
      }
    }

    var points2 = [];
    for (var q2 = 0; q2 < edgeDirs2.length; q2++) {
      var ed2 = edgeById[edgeDirs2[q2].edge];
      if (!ed2 || !ed2.points) continue;
      var rev2 = ed2.v === edgeDirs2[q2].from && ed2.u === edgeDirs2[q2].to;
      var arr2 = rev2 ? ed2.points.slice().reverse() : ed2.points;
      for (var r2 = points2.length ? 1 : 0; r2 < arr2.length; r2++) {
        points2.push({ x: arr2[r2][0], y: arr2[r2][1] });
      }
    }

    return {
      ok: true,
      timeMin: acts.length * d,
      happiness: happiness,
      H: H, H1: H1, H2: H2, C: C, S1: S1, S2: S2,
      nodePath: path1, edgeIds: edges1, points: points,
      segments: segments,
      person2Path: path2, points2: points2
    };
  };

  /* ---------------------------------------------------------------------
   * 前沿抽取：一次 DP 得到所有「到达时刻 → 该时刻最优路径」
   * ------------------------------------------------------------------- */
  Engine.prototype.frontier = function () {
    var run = this.run();
    var inst = this.inst, J = this.J, S = this.S, N = run.N;
    var d1 = this.dest[0], d2 = this.dest[1], inact = this.inactive;
    var N1 = run.N1, N2 = run.N2;
    var vals = run.values;
    var cand = [];

    for (var t = 1; t <= N; t++) {
      var bestJ = -1, bestV = NEG;
      var off = t * J;
      for (var j = 0; j < J; j++) {
        var v = vals[off + j];
        if (v === NEG) continue;
        var s1 = (j / S) | 0, s2 = j % S;
        var ok1 = (t <= N1) ? (s1 === d1) : (s1 === inact);
        var ok2 = (t <= N2) ? (s2 === d2) : (s2 === inact);
        if (ok1 && ok2 && v > bestV) { bestV = v; bestJ = j; }
      }
      if (bestJ < 0) continue;
      var acts = this.backtrack(run, t, bestJ);
      if (!acts) continue;
      var r = this.reconstruct(acts, run);
      r.timeMin = t * inst.delta;
      cand.push(r);
    }

    // 按 (time, happiness) 取非支配；同一时刻只留最优
    var byTime = Object.create(null);
    cand.forEach(function (r) {
      var k = r.timeMin.toFixed(3);
      if (!byTime[k] || r.happiness > byTime[k].happiness) byTime[k] = r;
    });
    var list = Object.keys(byTime).map(function (k) { return byTime[k]; })
      .sort(function (a, b) { return a.timeMin - b.timeMin; });

    var front = [];
    list.forEach(function (r) {
      var dominated = false;
      for (var i = 0; i < front.length; i++) {
        var q = front[i];
        if (q.timeMin <= r.timeMin + EPS && q.happiness >= r.happiness - EPS &&
            (q.timeMin < r.timeMin - EPS || q.happiness > r.happiness + EPS)) {
          dominated = true; break;
        }
      }
      if (!dominated) front.push(r);
    });

    // 打标签：最快 / 最幸福 / 均衡
    if (front.length) {
      front.sort(function (a, b) { return a.timeMin - b.timeMin; });
      front[0].tag = 'fastest';
      var hi = 0;
      front.forEach(function (r, i) { if (r.happiness > front[hi].happiness) hi = i; });
      if (hi > 0) front[hi].tag = 'happiest';
      var target = front[0].timeMin + (front[front.length - 1].timeMin - front[0].timeMin) * 0.5;
      var mid = 0, md = Infinity;
      front.forEach(function (r, i) {
        var d = Math.abs(r.timeMin - target) - r.happiness * 0.01;
        if (d < md) { md = d; mid = i; }
      });
      if (!front[mid].tag) front[mid].tag = 'balanced';
      front.forEach(function (r) { if (!r.tag) r.tag = 'pareto'; });
    }
    return front;
  };

  /* ---------------------------------------------------------------------
   * 对外：单人 / 双人统一入口
   * ------------------------------------------------------------------- */
  function solveAll(graph, o, d, t0, weights, opts) {
    opts = opts || {};
    var delta = num(opts.delta, DEFAULT_DELTA);
    if (delta <= 0) delta = DEFAULT_DELTA;
    var budget = Math.max(delta * 2, num(t0, 20));
    var ws = num(weights && weights.scenery, 0.5);
    var wc = num(weights && weights.comfort, 0.5);
    if (ws + wc <= 0) { ws = 1; wc = 0; }

    var inst = {
      o1: o, d1: d, t1: budget,
      ws1: ws, wc1: wc,
      o2: opts.o2 || o, d2: opts.d2 || o, t2: opts.t2 || delta,
      ws2: num(opts.ws2, 0), wc2: num(opts.wc2, 0),
      delta: delta
    };

    // 校验节点存在
    var ids = Object.create(null);
    (graph.nodes || []).forEach(function (n) { ids[n.id] = 1; });
    if (!ids[inst.o1] || !ids[inst.d1]) {
      return { ok: false, front: [], best: null, mode: 'pareto', reason: '起终点不在路网中' };
    }
    if (opts.duo && (!ids[inst.o2] || !ids[inst.d2])) {
      return { ok: false, front: [], best: null, mode: 'pareto', reason: '双人起终点不在路网中' };
    }

    try {
      var engine = new Engine(graph, inst);
      var front = engine.frontier();
      if (!front.length) {
        return { ok: false, front: [], best: null, mode: 'pareto', reason: '预算内无可行路线' };
      }
      front.forEach(function (r) { r.infeasible = r.timeMin > budget + EPS; });
      var feasible = front.filter(function (r) { return !r.infeasible; });
      var best = feasible.length ? feasible[0] : front[0];
      return { ok: true, front: front, best: best, mode: 'pareto', delta: delta,
        count: front.length, t0: budget };
    } catch (err) {
      return { ok: false, front: [], best: null, mode: 'pareto', reason: String(err && err.message || err) };
    }
  }

  global.RouteHappiness = {
    VERSION: '1.4-browser',
    solveAll: solveAll,
    Engine: Engine,
    DEFAULT_DELTA: DEFAULT_DELTA
  };

})(typeof window !== 'undefined' ? window : globalThis);

if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.RouteHappiness;
