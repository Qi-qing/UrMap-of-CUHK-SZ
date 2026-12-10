#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
route_happiness_solver.py
=========================
双人路线幸福度最大化 —— 时间扩展精确动态规划（纯标准库，无外部依赖）

模型定义见同目录 route-happiness-model.md。本脚本实现该文档第 4 节的
离散时间模型（δ 为时间单位），并用动态规划在联合状态空间上精确求解：

    联合状态 = (人1位置, 人2位置)
    位置     = 节点 P(v)、边上 E(u,v,k)（k 为已走步数），或 INACTIVE
    到点约束 = 人 i 在 T_i 时刻必须位于 D_i

每人有各自的时间预算 T_i：人 i 在 [0, T_i] 内活动，T_i 之后退出（INACTIVE），
另一人可继续单独活动到自己的 T_j。共处只在 [0, min(T1,T2)] 内产生。

幸福度：
    H_i = α_i · S_i/(T_i · s_i^max) + (1-α_i) · C/T_i
    H   = H_1 + H_2

用法：
    python route_happiness_solver.py                     # 默认 3 节点 line 例子，T=(60,60)
    python route_happiness_solver.py --example cycle     # 4 节点环例子
    python route_happiness_solver.py --T1 40 --T2 60     # 各自不同的时间预算
    python route_happiness_solver.py --alpha1 0.9 --alpha2 0.9
    python route_happiness_solver.py --sweep             # α 扫描
"""

from __future__ import annotations

import argparse
import heapq
import math
from dataclasses import dataclass, replace
from typing import Dict, List, Optional, Tuple

NEG_INF = float("-inf")
EPS = 1e-9


# ---------------------------------------------------------------------------
# 实例定义
# ---------------------------------------------------------------------------
@dataclass
class Instance:
    nodes: List[str]
    edges: List[Tuple[str, str, float]]          # 无向边 (u, v, tau)
    O: Tuple[str, str]                            # (O1, O2)
    D: Tuple[str, str]                            # (D1, D2)
    T: Tuple[float, float]                        # (T1, T2)
    s: Dict[Tuple[int, str, str], float]          # (i, u, v) -> 风景指数
    alpha: Tuple[float, float] = (0.5, 0.5)
    w_s: Optional[Tuple[float, float]] = None
    w_c: Optional[Tuple[float, float]] = None
    delta: float = 1.0

    def __post_init__(self) -> None:
        self.nodes = list(self.nodes)
        self.edges = [(u, v, float(tau)) for u, v, tau in self.edges]
        self.O = (self.O[0], self.O[1])
        self.D = (self.D[0], self.D[1])
        self.T = (float(self.T[0]), float(self.T[1]))
        self.delta = float(self.delta)
        self.alpha = (float(self.alpha[0]), float(self.alpha[1]))
        if self.w_s is None or self.w_c is None:
            self.w_s = (float(self.alpha[0]), float(self.alpha[1]))
            self.w_c = (1.0 - float(self.alpha[0]), 1.0 - float(self.alpha[1]))
        else:
            self.w_s = (float(self.w_s[0]), float(self.w_s[1]))
            self.w_c = (float(self.w_c[0]), float(self.w_c[1]))

        norm: Dict[Tuple[int, str, str], float] = {}
        for (i, u, v), val in self.s.items():
            key = (i, u, v) if u <= v else (i, v, u)
            if key in norm and abs(norm[key] - float(val)) > EPS:
                raise ValueError(f"风景指数冲突: {(i, u, v)} 与反向边给出不同值")
            norm[key] = float(val)
        self.s = norm

        for i in (0, 1):
            for u, v, _ in self.edges:
                key = (i, u, v) if u <= v else (i, v, u)
                self.s.setdefault(key, 0.0)

    def edge_key(self, u: str, v: str) -> Tuple[str, str]:
        return (u, v) if u <= v else (v, u)

    def scenic(self, i: int, u: str, v: str) -> float:
        return self.s[(i, *self.edge_key(u, v))]


# ---------------------------------------------------------------------------
# 结果
# ---------------------------------------------------------------------------
@dataclass
class Result:
    H: float
    H1: float
    H2: float
    S: Tuple[float, float]
    C: float
    lam: Tuple[float, float]
    mu: float
    smax: Tuple[float, float]
    keys: List[int]
    actions: List[Tuple[int, int]]
    T: Tuple[float, float]
    N1: int
    N2: int
    N: int
    segments: List[dict]
    together_intervals: List[Tuple[float, float]]
    breakdown: Dict[tuple, float]


# ---------------------------------------------------------------------------
# 求解器
# ---------------------------------------------------------------------------
class Solver:
    def __init__(self, inst: Instance):
        self.inst = inst
        self._validate()
        self._build_states()
        self._build_transitions()
        self._build_activities()
        self.build_rewards()

    # -- 校验 ---------------------------------------------------------------
    def _validate(self) -> None:
        inst = self.inst
        for v in (*inst.O, *inst.D):
            if v not in inst.nodes:
                raise ValueError(f"未知节点: {v!r}")
        if inst.delta <= 0:
            raise ValueError("delta 必须为正")

        for i in (0, 1):
            if inst.T[i] <= 0:
                raise ValueError(f"T{i+1} 必须为正")
            if abs(inst.T[i] / inst.delta - round(inst.T[i] / inst.delta)) > EPS:
                raise ValueError(f"T{i+1}={inst.T[i]} 不是 delta={inst.delta} 的整数倍")

        seen = set()
        for u, v, tau in inst.edges:
            if u == v:
                raise ValueError("不支持自环")
            if tau <= 0:
                raise ValueError("通行时间必须为正")
            if abs(tau / inst.delta - round(tau / inst.delta)) > EPS:
                raise ValueError(f"tau={tau} 不是 delta={inst.delta} 的整数倍")
            key = inst.edge_key(u, v)
            if key in seen:
                raise ValueError(f"重复边: {key}")
            seen.add(key)

        for i in (0, 1):
            vals = [inst.scenic(i, u, v) for u, v, _ in inst.edges]
            if any(val < -EPS for val in vals):
                raise ValueError(f"人{i+1}: 风景指数必须非负")
            if max(vals) <= EPS:
                raise ValueError(f"人{i+1}: 至少一条边的风景指数需为正（s_max>0）")

        for i in (0, 1):
            dist = self._dijkstra(inst.O[i])
            if not math.isfinite(dist.get(inst.D[i], math.inf)) or dist[inst.D[i]] > inst.T[i] + EPS:
                raise ValueError(
                    f"人{i+1}: 在 T{i+1}={inst.T[i]} 内无法从 {inst.O[i]} 到达 {inst.D[i]}"
                )

    def _dijkstra(self, src: str) -> Dict[str, float]:
        adj: Dict[str, List[Tuple[str, float]]] = {v: [] for v in self.inst.nodes}
        for u, v, tau in self.inst.edges:
            adj[u].append((v, tau))
            adj[v].append((u, tau))
        dist = {v: math.inf for v in self.inst.nodes}
        dist[src] = 0.0
        pq = [(0.0, src)]
        while pq:
            d, u = heapq.heappop(pq)
            if d > dist[u] + EPS:
                continue
            for v, w in adj[u]:
                nd = d + w
                if nd < dist[v] - EPS:
                    dist[v] = nd
                    heapq.heappush(pq, (nd, v))
        return dist

    # -- 状态空间 -----------------------------------------------------------
    def _build_states(self) -> None:
        inst = self.inst
        self.n_e: Dict[Tuple[str, str], int] = {}
        for u, v, tau in inst.edges:
            self.n_e[inst.edge_key(u, v)] = int(round(tau / inst.delta))

        self.adj: Dict[str, List[Tuple[str, int]]] = {v: [] for v in inst.nodes}
        for u, v, _ in inst.edges:
            n = self.n_e[inst.edge_key(u, v)]
            self.adj[u].append((v, n))
            self.adj[v].append((u, n))

        states: List[tuple] = []
        index: Dict[tuple, int] = {}
        for v in inst.nodes:
            index[("P", v)] = len(states)
            states.append(("P", v))
        for u, v, _ in inst.edges:
            n = self.n_e[inst.edge_key(u, v)]
            for a, b in ((u, v), (v, u)):
                for k in range(1, n):
                    index[("E", a, b, k)] = len(states)
                    states.append(("E", a, b, k))

        # 退出状态（超过自己的 T_i 后）
        index[("INACTIVE",)] = len(states)
        states.append(("INACTIVE",))
        self.inactive_idx = index[("INACTIVE",)]

        self.states = states
        self.index = index
        self.S = len(states)
        self.dest_idx = (
            index[("P", inst.D[0])],
            index[("P", inst.D[1])],
        )

    # -- 转移 ---------------------------------------------------------------
    def _build_transitions(self) -> None:
        inst = self.inst
        trans: List[List[Tuple[int, tuple]]] = []
        for state in self.states:
            outs: List[Tuple[int, tuple]] = []
            if state[0] == "INACTIVE":
                pass
            elif state[0] == "P":
                v = state[1]
                outs.append((self.index[("P", v)], ("wait", v)))
                for u, n in self.adj[v]:
                    act = ("edge", v, u, 0)
                    if n == 1:
                        outs.append((self.index[("P", u)], act))
                    else:
                        outs.append((self.index[("E", v, u, 1)], act))
            else:
                _, u, v, k = state
                n = self.n_e[inst.edge_key(u, v)]
                act = ("edge", u, v, k)
                if k + 1 == n:
                    outs.append((self.index[("P", v)], act))
                else:
                    outs.append((self.index[("E", u, v, k + 1)], act))
            trans.append(outs)
        self.trans = trans

    def _build_activities(self) -> None:
        acts: List[tuple] = []
        idx: Dict[tuple, int] = {}
        for v in self.inst.nodes:
            idx[("wait", v)] = len(acts)
            acts.append(("wait", v))
        for u, v, _ in self.inst.edges:
            n = self.n_e[self.inst.edge_key(u, v)]
            for a, b in ((u, v), (v, u)):
                for k in range(n):
                    idx[("edge", a, b, k)] = len(acts)
                    acts.append(("edge", a, b, k))
        idx[("inactive",)] = len(acts)
        acts.append(("inactive",))
        self.acts = acts
        self.act_idx = idx
        self.a_inactive = idx[("inactive",)]
        self.trans_act: List[List[Tuple[int, int]]] = [
            [(ns, idx[act]) for ns, act in outs] for outs in self.trans
        ]

    # -- 收益矩阵 -----------------------------------------------------------
    def build_rewards(self) -> None:
        inst = self.inst
        ws, wc = inst.w_s, inst.w_c
        T1, T2 = inst.T
        smax = tuple(max(inst.scenic(i, u, v) for u, v, _ in inst.edges) for i in (0, 1))
        lam = (ws[0] / (T1 * smax[0]), ws[1] / (T2 * smax[1]))
        mu = wc[0] / T1 + wc[1] / T2
        self.lam, self.mu, self.smax = lam, mu, smax  # type: ignore[assignment]

        d = inst.delta
        n_act = len(self.acts)
        R = [[0.0] * n_act for _ in range(n_act)]
        for i, act1 in enumerate(self.acts):
            for j, act2 in enumerate(self.acts):
                R[i][j] = self._reward(act1, act2, lam, mu, d)
        self.R = R

    def _reward(self, act1: tuple, act2: tuple,
                lam: Tuple[float, float], mu: float, d: float) -> float:
        if act1[0] == "inactive" or act2[0] == "inactive":
            r = 0.0
            if act1[0] == "edge":
                r += lam[0] * self.inst.scenic(0, act1[1], act1[2]) * d
            if act2[0] == "edge":
                r += lam[1] * self.inst.scenic(1, act2[1], act2[2]) * d
            return r
        if act1[0] == "wait" and act2[0] == "wait" and act1[1] == act2[1]:
            return mu * d
        if act1[0] == "edge" and act2[0] == "edge" and act1[1:] == act2[1:]:
            u, v = act1[1], act1[2]
            return (mu + lam[0] * self.inst.scenic(0, u, v)
                    + lam[1] * self.inst.scenic(1, u, v)) * d
        r = 0.0
        if act1[0] == "edge":
            r += lam[0] * self.inst.scenic(0, act1[1], act1[2]) * d
        if act2[0] == "edge":
            r += lam[1] * self.inst.scenic(1, act2[1], act2[2]) * d
        return r

    # -- 编码 ---------------------------------------------------------------
    def _encode(self, s1: int, s2: int) -> int:
        return s1 * self.S + s2

    def _decode(self, j: int) -> Tuple[int, int]:
        return j // self.S, j % self.S

    # -- 按时间取动作 -------------------------------------------------------
    def _actions_at(self, s: int, t: int, N_i: int, dest_i: int) -> List[Tuple[int, int]]:
        """人 i 在时刻 t 从状态 s 可执行的动作。

        到点约束：t = N_i 时必须位于 D_i；否则该路径作废。
        """
        if s == self.inactive_idx:
            return [(self.inactive_idx, self.a_inactive)]
        if t < N_i:
            return self.trans_act[s]
        if t == N_i:
            if s != dest_i:
                return []
            return [(self.inactive_idx, self.a_inactive)]
        return []

    # -- 求解 ---------------------------------------------------------------
    def solve(self, alpha: Optional[Tuple[float, float]] = None) -> Result:
        if alpha is not None:
            self.inst.alpha = (float(alpha[0]), float(alpha[1]))
        self.build_rewards()

        inst = self.inst
        T1, T2 = inst.T
        N1 = int(round(T1 / inst.delta))
        N2 = int(round(T2 / inst.delta))
        N = max(N1, N2)

        S = self.S
        J = S * S
        values: List[List[float]] = [[NEG_INF] * J for _ in range(N + 1)]

        start = self._encode(
            self.index[("P", inst.O[0])],
            self.index[("P", inst.O[1])],
        )
        values[0][start] = 0.0

        R = self.R
        d1, d2 = self.dest_idx

        for t in range(N):
            cur = values[t]
            nxt = values[t + 1]
            for j, val in enumerate(cur):
                if val == NEG_INF:
                    continue
                s1, s2 = self._decode(j)
                acts1 = self._actions_at(s1, t, N1, d1)
                if not acts1:
                    continue
                acts2 = self._actions_at(s2, t, N2, d2)
                if not acts2:
                    continue
                for ns1, a1 in acts1:
                    base = ns1 * S
                    row = R[a1]
                    for ns2, a2 in acts2:
                        nj = base + ns2
                        nv = val + row[a2]
                        if nv > nxt[nj]:
                            nxt[nj] = nv

        # 最优末状态：到点时刻必须位于自己的终点
        inactive = self.inactive_idx
        best_j, best_val = -1, NEG_INF
        for j, val in enumerate(values[N]):
            if val == NEG_INF:
                continue
            s1, s2 = self._decode(j)
            ok1 = (s1 == d1) if N1 == N else (s1 == inactive)
            ok2 = (s2 == d2) if N2 == N else (s2 == inactive)
            if ok1 and ok2 and val > best_val:
                best_val, best_j = val, j
        if best_j < 0:
            raise RuntimeError("未找到可行方案（到点时刻不在终点）")

        # 回溯
        keys = [0] * (N + 1)
        actions: List[Optional[Tuple[int, int]]] = [None] * N
        keys[N] = best_j
        for t in range(N, 0, -1):
            j = keys[t]
            target = values[t][j]
            found = False
            for pj, pv in enumerate(values[t - 1]):
                if pv == NEG_INF:
                    continue
                ps1, ps2 = self._decode(pj)
                acts1 = self._actions_at(ps1, t - 1, N1, d1)
                if not acts1:
                    continue
                acts2 = self._actions_at(ps2, t - 1, N2, d2)
                if not acts2:
                    continue
                for ns1, a1 in acts1:
                    for ns2, a2 in acts2:
                        nj = ns1 * S + ns2
                        if nj != j:
                            continue
                        if abs(pv + R[a1][a2] - target) < 1e-7:
                            keys[t - 1] = pj
                            actions[t - 1] = (a1, a2)
                            found = True
                            break
                    if found:
                        break
                if found:
                    break
            if not found:
                raise RuntimeError(f"回溯失败: t={t}")

        # 还原
        S_sum = [0.0, 0.0]
        C = 0.0
        segments: List[dict] = []
        together_intervals: List[Tuple[float, float]] = []
        breakdown: Dict[tuple, float] = {}

        def add_breakdown(key: tuple, amount: float) -> None:
            breakdown[key] = breakdown.get(key, 0.0) + amount

        def mode_key(act1: tuple, act2: tuple) -> tuple:
            if self._together(act1, act2):
                if act1[0] == "wait":
                    return ("TW", act1[1])
                return ("TE", act1[1], act1[2])
            return ("A", self._kind(act1), self._kind(act2))

        cur_mode = None
        seg_start = 0
        for t in range(N):
            a1, a2 = actions[t]  # type: ignore[misc]
            act1, act2 = self.acts[a1], self.acts[a2]

            if act1[0] == "edge":
                S_sum[0] += inst.scenic(0, act1[1], act1[2]) * inst.delta
            if act2[0] == "edge":
                S_sum[1] += inst.scenic(1, act2[1], act2[2]) * inst.delta
            together = self._together(act1, act2)
            if together:
                C += inst.delta

            if together:
                if act1[0] == "wait":
                    add_breakdown(("一起等待", act1[1]), inst.delta)
                else:
                    add_breakdown(("一起同行", act1[1], act1[2]), inst.delta)
            else:
                for i, act in ((0, act1), (1, act2)):
                    if act[0] == "inactive":
                        add_breakdown((f"人{i+1}已结束",), inst.delta)
                    elif act[0] == "wait":
                        add_breakdown((f"人{i+1}单独等待", act[1]), inst.delta)
                    else:
                        add_breakdown((f"人{i+1}单独走", act[1], act[2]), inst.delta)

            mk = mode_key(act1, act2)
            if mk != cur_mode:
                if cur_mode is not None and seg_start < t:
                    segments.append(self._make_segment(seg_start, t, actions, inst.delta))
                cur_mode = mk
                seg_start = t
        if cur_mode is not None and seg_start < N:
            segments.append(self._make_segment(seg_start, N, actions, inst.delta))

        # 共处区间（只在两人都活跃时）
        t = 0
        while t < N:
            a1, a2 = actions[t]  # type: ignore[misc]
            if self._together(self.acts[a1], self.acts[a2]):
                t0 = t
                while t < N:
                    b1, b2 = actions[t]  # type: ignore[misc]
                    if not self._together(self.acts[b1], self.acts[b2]):
                        break
                    t += 1
                together_intervals.append((t0 * inst.delta, t * inst.delta))
            else:
                t += 1

        lam = self.lam
        mu = self.mu
        H1 = lam[0] * S_sum[0] + inst.w_c[0] * C / T1
        H2 = lam[1] * S_sum[1] + inst.w_c[1] * C / T2
        H = H1 + H2

        if abs(H - best_val) > 1e-6:
            raise RuntimeError(f"数值校验失败: H={H}, DP={best_val}")

        return Result(
            H=H, H1=H1, H2=H2, S=(S_sum[0], S_sum[1]), C=C,
            lam=lam, mu=mu, smax=self.smax,
            keys=keys, actions=[a for a in actions if a is not None],
            T=inst.T, N1=N1, N2=N2, N=N,
            segments=segments,
            together_intervals=together_intervals, breakdown=breakdown,
        )

    # -- 辅助 ---------------------------------------------------------------
    @staticmethod
    def _together(act1: tuple, act2: tuple) -> bool:
        if act1[0] == "inactive" or act2[0] == "inactive":
            return False
        if act1[0] == "wait" and act2[0] == "wait":
            return act1[1] == act2[1]
        if act1[0] == "edge" and act2[0] == "edge":
            return act1[1:] == act2[1:]
        return False

    @staticmethod
    def _kind(act: tuple) -> tuple:
        if act[0] == "inactive":
            return ("inactive",)
        if act[0] == "wait":
            return ("wait", act[1])
        return ("edge", act[1], act[2])

    def _make_segment(self, t0: int, t1: int,
                      actions: List[Optional[Tuple[int, int]]],
                      delta: float) -> dict:
        a1, a2 = actions[t0]  # type: ignore[misc]
        act1, act2 = self.acts[a1], self.acts[a2]
        together = self._together(act1, act2)
        if together:
            if act1[0] == "wait":
                desc = f"一起停留 {act1[1]}"
            else:
                desc = f"同行 {act1[1]}→{act1[2]}"
        else:
            desc = f"人1 {self._describe(act1)} | 人2 {self._describe(act2)}"
        return {
            "t0": t0 * delta,
            "t1": t1 * delta,
            "together": together,
            "desc": desc,
            "p1": self._describe(act1),
            "p2": self._describe(act2),
        }

    @staticmethod
    def _describe(act: tuple) -> str:
        if act[0] == "inactive":
            return "已结束"
        if act[0] == "wait":
            return f"停留 {act[1]}"
        return f"{act[1]}→{act[2]}"


# ---------------------------------------------------------------------------
# 示例实例
# ---------------------------------------------------------------------------
def line_instance(alpha: Tuple[float, float] = (0.5, 0.5),
                  T: Tuple[float, float] = (60.0, 60.0)) -> Instance:
    """3 节点直线 A-B-C：O1=A,D1=C; O2=C,D2=A。"""
    return Instance(
        nodes=["A", "B", "C"],
        edges=[("A", "B", 10.0), ("B", "C", 10.0)],
        O=("A", "C"),
        D=("C", "A"),
        T=T,
        s={
            (0, "A", "B"): 1.0, (0, "B", "C"): 2.0,
            (1, "A", "B"): 3.0, (1, "B", "C"): 1.0,
        },
        alpha=alpha,
        delta=1.0,
    )


def cycle_instance(alpha: Tuple[float, float] = (0.5, 0.5),
                   T: Tuple[float, float] = (30.0, 30.0)) -> Instance:
    """4 节点环 A-B-C-D-A：O1=A,D1=C; O2=C,D2=A。"""
    return Instance(
        nodes=["A", "B", "C", "D"],
        edges=[("A", "B", 5.0), ("B", "C", 5.0), ("C", "D", 5.0), ("D", "A", 5.0)],
        O=("A", "C"),
        D=("C", "A"),
        T=T,
        s={
            (0, "A", "B"): 1.0, (0, "B", "C"): 2.0,
            (0, "C", "D"): 1.0, (0, "D", "A"): 2.0,
            (1, "A", "B"): 2.0, (1, "B", "C"): 1.0,
            (1, "C", "D"): 2.0, (1, "D", "A"): 1.0,
        },
        alpha=alpha,
        delta=1.0,
    )


EXAMPLES = {"line": line_instance, "cycle": cycle_instance}


# ---------------------------------------------------------------------------
# 输出
# ---------------------------------------------------------------------------
def print_report(solver: Solver, res: Result) -> None:
    inst = solver.inst
    print("=" * 72)
    print("实例")
    print("=" * 72)
    print(f"节点: {inst.nodes}")
    print(f"边  : {[(u, v, tau) for u, v, tau in inst.edges]}")
    print(f"O   : {inst.O}   D: {inst.D}")
    print(f"T   : ({inst.T[0]:g}, {inst.T[1]:g})   δ={inst.delta}   "
          f"N1={res.N1}, N2={res.N2}, N=max={res.N}")
    print(f"权重: ws={inst.w_s}, wc={inst.w_c}  (α={inst.alpha})")
    print(f"s_max: ({res.smax[0]:g}, {res.smax[1]:g})")
    print(f"λ   : ({res.lam[0]:.8f}, {res.lam[1]:.8f})   μ={res.mu:.8f}")
    print()
    print("=" * 72)
    print("最优解")
    print("=" * 72)
    print(f"H*  = {res.H:.6f}   (上界 2)")
    print(f"H1* = {res.H1:.6f}   H2* = {res.H2:.6f}")
    print(f"风景: S1*={res.S[0]:g}, S2*={res.S[1]:g}   共处: C*={res.C:g} 分钟")
    print(f"到点: 人1 在 t={res.T[0]:g} 位于 {inst.D[0]}; "
          f"人2 在 t={res.T[1]:g} 位于 {inst.D[1]}")
    print()
    print("时间线")
    print("-" * 72)
    print(f"{'时段':<14}{'人1':<18}{'人2':<18}{'关系'}")
    for seg in res.segments:
        t0, t1 = seg["t0"], seg["t1"]
        span = f"[{t0:g},{t1:g})"
        rel = "同行" if seg["together"] else "分开"
        print(f"{span:<14}{seg['p1']:<18}{seg['p2']:<18}{rel}")
    print()
    if res.together_intervals:
        print("共处区间")
        print("-" * 72)
        for a, b in res.together_intervals:
            print(f"  [{a:g}, {b:g})   共 {b - a:g} 分钟")
    else:
        print("共处区间: 无（两人全程未同处）")
    print()
    print("模式耗时")
    print("-" * 72)
    for key, mins in sorted(res.breakdown.items(), key=lambda kv: -kv[1]):
        if key[0] == "一起等待":
            label = f"一起等待 @ {key[1]}"
        elif key[0] == "一起同行":
            label = f"一起同行 {key[1]}→{key[2]}"
        elif key[0] in ("人1已结束", "人2已结束"):
            label = key[0]
        elif key[0].startswith("人"):
            label = f"{key[0]} {key[1]}" + (f"→{key[2]}" if len(key) > 2 else "")
        else:
            label = str(key)
        print(f"  {label:<28}{mins:g} 分钟")
    print("=" * 72)


def print_sweep(factory, alphas: List[Tuple[float, float]],
                T: Optional[Tuple[float, float]] = None) -> None:
    print("=" * 84)
    print("α 扫描：风景权重 vs 共处权重")
    print("=" * 84)
    print(f"{'α':<14}{'T':<14}{'H*':<10}{'C*':<10}{'S1*':<10}{'S2*':<10}{'策略'}")
    for alpha in alphas:
        inst = factory(alpha=alpha)
        if T is not None:
            inst = replace(inst, T=T)
        solver = Solver(inst)
        res = solver.solve()
        window = min(inst.T)
        if res.C <= EPS:
            strategy = "无会合，各自刷风景"
        elif res.C >= 0.9 * window:
            strategy = "全程同行"
        elif res.C >= 0.5 * window:
            strategy = "会合后以同行为主"
        else:
            strategy = "短暂会合，各自为主"
        print(f"{str(alpha):<14}{str(inst.T):<14}{res.H:<10.4f}{res.C:<10.1f}"
              f"{res.S[0]:<10.1f}{res.S[1]:<10.1f}{strategy}")
    print("=" * 84)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def main() -> None:
    parser = argparse.ArgumentParser(description="双人路线幸福度最大化（时间扩展 DP）")
    parser.add_argument("--example", choices=sorted(EXAMPLES), default="line")
    parser.add_argument("--alpha1", type=float, default=0.5)
    parser.add_argument("--alpha2", type=float, default=0.5)
    parser.add_argument("--T1", type=float, default=None, help="人1的时间预算")
    parser.add_argument("--T2", type=float, default=None, help="人2的时间预算")
    parser.add_argument("--sweep", action="store_true", help="跑 α 扫描")
    args = parser.parse_args()

    factory = EXAMPLES[args.example]

    if args.sweep:
        alphas = [(0.1, 0.1), (0.3, 0.3), (0.5, 0.5), (0.7, 0.7), (0.9, 0.9)]
        probe = factory()
        T = None
        if args.T1 is not None or args.T2 is not None:
            T = (args.T1 if args.T1 is not None else probe.T[0],
                 args.T2 if args.T2 is not None else probe.T[1])
        print_sweep(factory, alphas, T)
        return

    inst = factory(alpha=(args.alpha1, args.alpha2))
    if args.T1 is not None or args.T2 is not None:
        T = (args.T1 if args.T1 is not None else inst.T[0],
             args.T2 if args.T2 is not None else inst.T[1])
        inst = replace(inst, T=T)

    solver = Solver(inst)
    res = solver.solve()
    print_report(solver, res)


if __name__ == "__main__":
    main()
