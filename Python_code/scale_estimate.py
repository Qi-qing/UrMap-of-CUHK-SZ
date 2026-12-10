#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
scale_estimate.py
=================
估算「双人路线幸福度」问题在不同算法下的规模，帮助判断 44 点实例该用哪条路。

三种方法：
  1. 时间扩展 MILP（精确）
  2. 全状态 DP（精确，但含边上位置，状态数 (S+1)^2）
  3. 节点对 DP（近似/启发式，状态数 |V|^2）

每人有独立时间预算 T1、T2：
  - MILP 的 0-1 变量按 (N1+N2) 计；
  - 联合时间层按 max(N1,N2) 计；
  - 共处变量只到 min(N1,N2)。

用法：
    python scale_estimate.py --nodes 44 --edges 70 --T1 120 --T2 90 --delta 1 --avg-tau 7
    python scale_estimate.py --nodes 44 --edges 70 --T 120
    python scale_estimate.py --sweep
"""

from __future__ import annotations

import argparse
from typing import Dict, List, Tuple


def human(n: float) -> str:
    if n >= 1e9:
        return f"{n/1e9:.2f}e9"
    if n >= 1e6:
        return f"{n/1e6:.2f}e6"
    if n >= 1e3:
        return f"{n/1e3:.1f}e3"
    return f"{n:.0f}"


def estimate(V: int, E: int, T1: float, T2: float,
             delta: float, avg_tau: float) -> Dict[str, float]:
    N1 = T1 / delta
    N2 = T2 / delta
    N = max(N1, N2)
    n_e = max(1.0, round(avg_tau / delta))

    # 时间扩展 MILP
    milp_bin = (N1 + N2) * (V + 2 * E)
    milp_cont = min(N1, N2) * (V + 2 * E)
    milp_cons = (N1 + N2) * V + 4 * min(N1, N2) * (V + 2 * E) + 2

    # 全状态 DP（含边上位置 + INACTIVE 状态）
    S = V + 2 * E * (n_e - 1)
    dp_states = (S + 1) ** 2 * 4 * (N + 1)

    # 节点对 DP（近似）
    np_states = V * V * 4 * (N + 1)

    return {
        "N1": N1,
        "N2": N2,
        "N": N,
        "n_e": n_e,
        "milp_bin": milp_bin,
        "milp_cont": milp_cont,
        "milp_cons": milp_cons,
        "S": S,
        "dp_states": dp_states,
        "np_states": np_states,
    }


def verdict_milp(n: float) -> str:
    if n < 50_000:
        return "🟢 轻松"
    if n < 150_000:
        return "🟡 可解（分钟级）"
    if n < 400_000:
        return "🟠 偏大（可能几十分钟）"
    return "🔴 很大（建议启发式/分解）"


def verdict_dp(n: float) -> str:
    if n < 10_000_000:
        return "🟢 可行"
    if n < 100_000_000:
        return "🟡 很慢"
    return "🔴 不可行"


def print_one(V: int, E: int, T1: float, T2: float,
              delta: float, avg_tau: float) -> None:
    r = estimate(V, E, T1, T2, delta, avg_tau)
    print("=" * 82)
    print(f"参数: |V|={V}, |E|={E}, T1={T1:g}, T2={T2:g}, δ={delta:g}, 平均 τ={avg_tau:g}")
    print(f"时间层 N1={r['N1']:g}, N2={r['N2']:g}, N=max={r['N']:g}, "
          f"平均每条边步数 n_e={r['n_e']:g}")
    print("-" * 82)
    print(f"时间扩展 MILP : 0-1 变量 {human(r['milp_bin']):>8} | "
          f"连续变量 {human(r['milp_cont']):>8} | 约束 ~{human(r['milp_cons']):>8} | "
          f"{verdict_milp(r['milp_bin'])}")
    print(f"全状态 DP     : 单人位置 S={r['S']:g} | 状态 {human(r['dp_states']):>8} | "
          f"{verdict_dp(r['dp_states'])}")
    print(f"节点对 DP     : 状态 {human(r['np_states']):>8} | "
          f"{verdict_dp(r['np_states'])}（⚠️ 非精确）")
    print("=" * 82)


def print_sweep(V: int, delta: float, avg_tau: float) -> None:
    pairs: List[Tuple[float, float]] = [
        (60, 60), (60, 90), (60, 120),
        (90, 90), (90, 120), (120, 120),
    ]
    print("=" * 104)
    print(f"扫描: |V|={V}, δ={delta:g}, 平均 τ={avg_tau:g}")
    print("=" * 104)
    header = (f"{'T1':>4} {'T2':>4} {'E':>4} {'N':>5} {'MILP 0-1':>10} "
              f"{'MILP 判定':<16} {'DP 状态':>10} {'DP 判定':<12}")
    print(header)
    print("-" * 104)
    for T1, T2 in pairs:
        for E in (44, 70, 100):
            r = estimate(V, E, T1, T2, delta, avg_tau)
            print(f"{T1:>4.0f} {T2:>4.0f} {E:>4} {r['N']:>5.0f} "
                  f"{human(r['milp_bin']):>10} {verdict_milp(r['milp_bin']):<16} "
                  f"{human(r['dp_states']):>10} {verdict_dp(r['dp_states']):<12}")
    print("=" * 104)
    print("说明：MILP 判定按 0-1 变量数；实际求解时间还取决于约束结构、剪枝和图稀疏性。")


def main() -> None:
    parser = argparse.ArgumentParser(description="估算 44 点实例的 MILP / DP 规模")
    parser.add_argument("--nodes", type=int, default=44)
    parser.add_argument("--edges", type=int, default=70)
    parser.add_argument("--T1", type=float, default=None)
    parser.add_argument("--T2", type=float, default=None)
    parser.add_argument("--T", type=float, default=None, help="令 T1=T2=T")
    parser.add_argument("--delta", type=float, default=1.0)
    parser.add_argument("--avg-tau", type=float, default=7.0)
    parser.add_argument("--sweep", action="store_true")
    args = parser.parse_args()

    T1 = args.T1 if args.T1 is not None else (args.T if args.T is not None else 120.0)
    T2 = args.T2 if args.T2 is not None else (args.T if args.T is not None else 120.0)

    if args.sweep:
        print_sweep(args.nodes, args.delta, args.avg_tau)
    else:
        print_one(args.nodes, args.edges, T1, T2, args.delta, args.avg_tau)


if __name__ == "__main__":
    main()
