#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
route_happiness_milp.py
=======================
时间扩展 MILP 求解器，使用 scipy.optimize.milp（内置 HiGHS）。

输入：model_instance.json
  - nodes: [{id, name, ...}]
  - edges: [{id, u, v, time(整数步), s1, s2, ...}]
  - O, D: 两人起点/终点 id
  - T: [T1, T2]（整数步）
  - alpha: [alpha1, alpha2]

输出：最优 H、两人时间线、共处区间、H 分解。

用法：
  python3 route_happiness_milp.py --instance urmap_extract/out/model_instance.json --dry-run
  python3 route_happiness_milp.py --self-test
  python3 route_happiness_milp.py --instance ... --time-limit 120 --mip-gap 0.02
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from typing import Dict, List, Tuple

import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp
from scipy.sparse import coo_matrix

INF = float("inf")


# ---------------------------------------------------------------------------
# 变量/约束构造器
# ---------------------------------------------------------------------------
class VarBuilder:
    def __init__(self) -> None:
        self.index: Dict[tuple, int] = {}
        self.c: List[float] = []
        self.lb: List[float] = []
        self.ub: List[float] = []
        self.integrality: List[int] = []

    def add(self, key: tuple, obj: float, lb: float, ub: float, is_int: bool) -> int:
        if key in self.index:
            return self.index[key]
        i = len(self.c)
        self.index[key] = i
        self.c.append(obj)
        self.lb.append(lb)
        self.ub.append(ub)
        self.integrality.append(1 if is_int else 0)
        return i


class ConsBuilder:
    def __init__(self) -> None:
        self.rows: List[int] = []
        self.cols: List[int] = []
        self.data: List[float] = []
        self.lb: List[float] = []
        self.ub: List[float] = []

    def add(self, terms: List[Tuple[int, float]], lb: float, ub: float) -> None:
        r = len(self.lb)
        for k, coef in terms:
            if abs(coef) > 1e-12:
                self.rows.append(r)
                self.cols.append(k)
                self.data.append(float(coef))
        self.lb.append(lb)
        self.ub.append(ub)


# ---------------------------------------------------------------------------
# 建模
# ---------------------------------------------------------------------------
def build_model(inst: dict) -> Tuple[VarBuilder, ConsBuilder, dict]:
    nodes = inst["nodes"]
    edges = inst["edges"]
    nids = [n["id"] for n in nodes]
    O, D = inst["O"], inst["D"]
    T = [int(t) for t in inst["T"]]
    if "w_s" in inst and "w_c" in inst:
        ws = [float(x) for x in inst["w_s"]]
        wc = [float(x) for x in inst["w_c"]]
    else:
        alpha = [float(a) for a in inst["alpha"]]
        ws = alpha
        wc = [1.0 - a for a in alpha]
    minT = min(T)

    adj: Dict[str, List[Tuple[str, int, dict]]] = {v: [] for v in nids}
    edge_by_pair: Dict[Tuple[str, str], dict] = {}
    for e in edges:
        u, v, n = e["u"], e["v"], int(e["time"])
        adj[u].append((v, n, e))
        adj[v].append((u, n, e))
        edge_by_pair[(min(u, v), max(u, v))] = e

    smax = [
        max((e["s1"] for e in edges), default=0.0),
        max((e["s2"] for e in edges), default=0.0),
    ]
    if smax[0] <= 0 or smax[1] <= 0:
        raise ValueError("smax 必须 > 0")
    lam = [ws[i] / (T[i] * smax[i]) for i in (0, 1)]
    mu = wc[0] / T[0] + wc[1] / T[1]

    vb = VarBuilder()
    # a: 等待
    for i in (0, 1):
        for v in nids:
            for t in range(T[i]):
                vb.add(("a", i, v, t), 0.0, 0.0, 1.0, True)
    # b: 通行
    for i in (0, 1):
        for e in edges:
            n = int(e["time"])
            if n > T[i]:
                continue
            s = e["s1"] if i == 0 else e["s2"]
            coef = -lam[i] * s * n          # 最小化 -H
            for u, v in ((e["u"], e["v"]), (e["v"], e["u"])):
                for t in range(T[i] - n + 1):
                    vb.add(("b", i, u, v, t), coef, 0.0, 1.0, True)
    # qx: 同节点等待
    for v in nids:
        for t in range(minT):
            vb.add(("qx", v, t), -mu, 0.0, 1.0, False)
    # qy: 同边同行
    for e in edges:
        n = int(e["time"])
        if n > minT:
            continue
        for u, v in ((e["u"], e["v"]), (e["v"], e["u"])):
            for t in range(minT - n + 1):
                vb.add(("qy", u, v, t), -mu * n, 0.0, 1.0, False)

    cb = ConsBuilder()
    for i in (0, 1):
        Ti = T[i]
        # t = 0
        for v in nids:
            terms = [(vb.index[("a", i, v, 0)], 1.0)]
            for u, n, _ in adj[v]:
                key = ("b", i, v, u, 0)
                if key in vb.index:
                    terms.append((vb.index[key], 1.0))
            rhs = 1.0 if v == O[i] else 0.0
            cb.add(terms, rhs, rhs)
        # 0 < t < Ti
        for t in range(1, Ti):
            for v in nids:
                terms = [(vb.index[("a", i, v, t - 1)], 1.0)]
                for u, n, _ in adj[v]:
                    tt = t - n
                    if 0 <= tt <= Ti - n:
                        key = ("b", i, u, v, tt)
                        if key in vb.index:
                            terms.append((vb.index[key], 1.0))
                terms.append((vb.index[("a", i, v, t)], -1.0))
                for u, n, _ in adj[v]:
                    if t <= Ti - n:
                        key = ("b", i, v, u, t)
                        if key in vb.index:
                            terms.append((vb.index[key], -1.0))
                cb.add(terms, 0.0, 0.0)
        # t = Ti：必须位于 D_i
        for v in nids:
            terms = [(vb.index[("a", i, v, Ti - 1)], 1.0)]
            for u, n, _ in adj[v]:
                tt = Ti - n
                if 0 <= tt <= Ti - n:
                    key = ("b", i, u, v, tt)
                    if key in vb.index:
                        terms.append((vb.index[key], 1.0))
            rhs = 1.0 if v == D[i] else 0.0
            cb.add(terms, rhs, rhs)

    # 共处线性化
    for t in range(minT):
        for v in nids:
            q = vb.index[("qx", v, t)]
            a0 = vb.index[("a", 0, v, t)]
            a1 = vb.index[("a", 1, v, t)]
            cb.add([(q, 1.0), (a0, -1.0)], -INF, 0.0)
            cb.add([(q, 1.0), (a1, -1.0)], -INF, 0.0)
            cb.add([(q, -1.0), (a0, 1.0), (a1, 1.0)], -INF, 1.0)
    for e in edges:
        n = int(e["time"])
        if n > minT:
            continue
        for u, v in ((e["u"], e["v"]), (e["v"], e["u"])):
            for t in range(minT - n + 1):
                q = vb.index[("qy", u, v, t)]
                b0 = vb.index[("b", 0, u, v, t)]
                b1 = vb.index[("b", 1, u, v, t)]
                cb.add([(q, 1.0), (b0, -1.0)], -INF, 0.0)
                cb.add([(q, 1.0), (b1, -1.0)], -INF, 0.0)
                cb.add([(q, -1.0), (b0, 1.0), (b1, 1.0)], -INF, 1.0)

    meta = {
        "n_vars": len(vb.c),
        "n_bin": int(sum(vb.integrality)),
        "n_cons": len(cb.lb),
        "n_nz": len(cb.data),
        "T": T,
        "minT": minT,
        "smax": smax,
        "lambda": lam,
        "mu": mu,
        "w_s": ws,
        "w_c": wc,
        "adj": adj,
        "edge_by_pair": edge_by_pair,
        "nids": nids,
        "time_step_min": float(inst.get("meta", {}).get("time_step_min", 1.0)),
        "id_to_name": {n["id"]: n.get("name", n["id"]) for n in nodes},
    }
    return vb, cb, meta


def solve_model(vb: VarBuilder, cb: ConsBuilder, meta: dict,
                time_limit: float, mip_gap: float):
    A = coo_matrix(
        (np.array(cb.data, dtype=float),
         (np.array(cb.rows, dtype=int), np.array(cb.cols, dtype=int))),
        shape=(len(cb.lb), len(vb.c)),
    ).tocsr()
    res = milp(
        c=np.array(vb.c, dtype=float),
        constraints=LinearConstraint(A, np.array(cb.lb, dtype=float), np.array(cb.ub, dtype=float)),
        integrality=np.array(vb.integrality, dtype=int),
        bounds=Bounds(np.array(vb.lb, dtype=float), np.array(vb.ub, dtype=float)),
        options={"time_limit": float(time_limit), "mip_rel_gap": float(mip_gap)},
    )
    return res, A


# ---------------------------------------------------------------------------
# 解的还原与校验
# ---------------------------------------------------------------------------
def reconstruct(vb: VarBuilder, meta: dict, inst: dict, x: np.ndarray):
    O, D, T = inst["O"], inst["D"], [int(t) for t in inst["T"]]
    adj = meta["adj"]
    edge_by_pair = meta["edge_by_pair"]
    val = lambda key: float(x[vb.index[key]]) if key in vb.index else 0.0

    timelines = []
    S = [0.0, 0.0]
    for i in (0, 1):
        v, t = O[i], 0
        segs = []
        while t < T[i]:
            if val(("a", i, v, t)) > 0.5:
                segs.append(("wait", t, t + 1, v, v))
                t += 1
                continue
            moved = False
            for u, n, e in adj[v]:
                if t + n <= T[i] and val(("b", i, v, u, t)) > 0.5:
                    segs.append(("move", t, t + n, v, u))
                    s = e["s1"] if i == 0 else e["s2"]
                    S[i] += s * n
                    t += n
                    v = u
                    moved = True
                    break
            if not moved:
                raise RuntimeError(f"人{i+1} 在 t={t}, v={v} 无法继续：解不完整")
        if v != D[i] or t != T[i]:
            raise RuntimeError(f"人{i+1} 末状态错误：v={v}, t={t}, 应为 {D[i]}@{T[i]}")
        timelines.append(segs)

    minT = meta["minT"]
    C = 0.0
    together = [False] * minT
    for v in meta["nids"]:
        for t in range(minT):
            if val(("qx", v, t)) > 0.5:
                C += 1.0
                together[t] = True
    for e in inst["edges"]:
        n = int(e["time"])
        if n > minT:
            continue
        for u, v in ((e["u"], e["v"]), (e["v"], e["u"])):
            for t in range(minT - n + 1):
                if val(("qy", u, v, t)) > 0.5:
                    C += n
                    for tt in range(t, t + n):
                        together[tt] = True

    ws, wc = meta["w_s"], meta["w_c"]
    lam, smax, T = meta["lambda"], meta["smax"], meta["T"]
    H1 = lam[0] * S[0] + wc[0] * C / T[0]
    H2 = lam[1] * S[1] + wc[1] * C / T[1]
    H = H1 + H2

    intervals = []
    t = 0
    while t < minT:
        if together[t]:
            t0 = t
            while t < minT and together[t]:
                t += 1
            intervals.append((t0, t))
        else:
            t += 1

    return {
        "timelines": timelines,
        "S": S,
        "C": C,
        "H": H,
        "H1": H1,
        "H2": H2,
        "together_intervals": intervals,
    }


def compress(seg: List[tuple]) -> List[tuple]:
    """合并相邻同类型、同节点的等待。"""
    out = []
    for s in seg:
        if out and s[0] == "wait" and out[-1][0] == "wait" and out[-1][3] == s[3]:
            p = out[-1]
            out[-1] = ("wait", p[1], s[2], p[3], p[4])
        else:
            out.append(s)
    return out


# ---------------------------------------------------------------------------
# 输出
# ---------------------------------------------------------------------------
def print_solution(inst: dict, meta: dict, sol: dict, res) -> None:
    T = meta["T"]
    ts = meta.get("time_step_min", 1.0)
    nm = lambda x: meta["id_to_name"].get(x, x)
    print("=" * 74)
    print("模型规模")
    print("=" * 74)
    print(f"变量 {meta['n_vars']}（0-1: {meta['n_bin']}，连续: {meta['n_vars']-meta['n_bin']}）")
    print(f"约束 {meta['n_cons']}，非零元 {meta['n_nz']}")
    print(f"T = {T} 步（{T[0]*ts:.1f}, {T[1]*ts:.1f} min），min(T) = {meta['minT']} 步")
    print(f"权重: ws={meta['w_s']}, wc={meta['w_c']}")
    print()
    print("=" * 74)
    print("求解结果")
    print("=" * 74)
    print(f"status: {res.status}  success: {res.success}")
    print(f"message: {res.message}")
    print(f"H* = {sol['H']:.6f}   H1* = {sol['H1']:.6f}   H2* = {sol['H2']:.6f}")
    print(f"S1* = {sol['S'][0]:g}   S2* = {sol['S'][1]:g}   "
          f"C* = {sol['C']:g} 步（{sol['C']*ts:.1f} min）")
    if getattr(res, "mip_gap", None) is not None:
        print(f"mip_gap = {res.mip_gap}")
    if getattr(res, "mip_dual_bound", None) is not None:
        print(f"dual_bound = {res.mip_dual_bound}")
    print()
    for i in (0, 1):
        print(f"人{i+1} 时间线（{inst['names']['O'][i]} → {inst['names']['D'][i]}）")
        print("-" * 74)
        for kind, t0, t1, u, v in compress(sol["timelines"][i]):
            if kind == "wait":
                print(f"  [{t0:>3},{t1:>3})  {t0*ts:6.1f}–{t1*ts:6.1f} min  停留 {nm(u)}")
            else:
                print(f"  [{t0:>3},{t1:>3})  {t0*ts:6.1f}–{t1*ts:6.1f} min  {nm(u)} → {nm(v)}")
        print()
    if sol["together_intervals"]:
        print("共处区间")
        print("-" * 74)
        for a, b in sol["together_intervals"]:
            print(f"  [{a:>3},{b:>3})  {a*ts:.1f}–{b*ts:.1f} min  共 {b-a} 步")
    else:
        print("共处区间：无")
    print("=" * 74)


# ---------------------------------------------------------------------------
# 自检：小实例 MILP vs DP
# ---------------------------------------------------------------------------
def self_test(time_limit: float, mip_gap: float) -> bool:
    small = {
        "nodes": [{"id": "A"}, {"id": "B"}, {"id": "C"}],
        "edges": [
            {"id": "e1", "u": "A", "v": "B", "time": 2, "s1": 1, "s2": 3},
            {"id": "e2", "u": "B", "v": "C", "time": 2, "s1": 2, "s2": 1},
        ],
        "O": ["A", "C"], "D": ["C", "A"], "T": [6, 6], "alpha": [0.5, 0.5],
        "names": {"O": ["A", "C"], "D": ["C", "A"]},
    }
    vb, cb, meta = build_model(small)
    res, _ = solve_model(vb, cb, meta, time_limit=time_limit, mip_gap=mip_gap)
    if not res.success or res.x is None:
        print("MILP 未成功：", res.message)
        return False
    sol = reconstruct(vb, meta, small, res.x)

    from route_happiness_solver import Instance as DPInstance, Solver as DPSolver
    dp_inst = DPInstance(
        nodes=["A", "B", "C"],
        edges=[("A", "B", 2.0), ("B", "C", 2.0)],
        O=("A", "C"), D=("C", "A"), T=(6.0, 6.0),
        s={(0, "A", "B"): 1.0, (0, "B", "C"): 2.0,
           (1, "A", "B"): 3.0, (1, "B", "C"): 1.0},
        alpha=(0.5, 0.5), delta=1.0,
    )
    dp = DPSolver(dp_inst).solve()

    print("=" * 74)
    print("自检：小实例 MILP vs DP")
    print("=" * 74)
    print(f"MILP: H* = {sol['H']:.9f}  (S1={sol['S'][0]:g}, S2={sol['S'][1]:g}, C={sol['C']:g})")
    print(f"DP  : H* = {dp.H:.9f}  (S1={dp.S[0]:g}, S2={dp.S[1]:g}, C={dp.C:g})")
    diff = abs(sol["H"] - dp.H)
    print(f"差值 = {diff:.3e}")
    ok = diff < 1e-6
    print("结果：", "PASS" if ok else "FAIL")
    print("=" * 74)
    return ok


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def main() -> None:
    ap = argparse.ArgumentParser(description="时间扩展 MILP（scipy/HiGHS）")
    ap.add_argument("--instance", default="urmap_extract/out/model_instance.json")
    ap.add_argument("--dry-run", action="store_true", help="只建模并打印规模，不求解")
    ap.add_argument("--self-test", action="store_true", help="小实例 MILP vs DP")
    ap.add_argument("--time-limit", type=float, default=60.0)
    ap.add_argument("--mip-gap", type=float, default=0.02)
    args = ap.parse_args()

    if args.self_test:
        ok = self_test(args.time_limit, args.mip_gap)
        sys.exit(0 if ok else 1)

    with open(args.instance, encoding="utf-8") as f:
        inst = json.load(f)

    t0 = time.time()
    vb, cb, meta = build_model(inst)
    t1 = time.time()
    print(f"建模耗时 {t1 - t0:.1f}s")
    print(f"变量 {meta['n_vars']}（0-1: {meta['n_bin']}，连续: {meta['n_vars']-meta['n_bin']}）")
    print(f"约束 {meta['n_cons']}，非零元 {meta['n_nz']}")
    print(f"T = {meta['T']}，min = {meta['minT']}")

    if args.dry_run:
        print("dry-run：不求解。")
        return

    t2 = time.time()
    res, _ = solve_model(vb, cb, meta, args.time_limit, args.mip_gap)
    t3 = time.time()
    print(f"求解耗时 {t3 - t2:.1f}s，status={res.status}，success={res.success}")
    print(f"message: {res.message}")
    if res.x is None:
        print("没有可行解（可能超时且未找到 incumbent）。")
        return
    sol = reconstruct(vb, meta, inst, res.x)
    print_solution(inst, meta, sol, res)


if __name__ == "__main__":
    main()
