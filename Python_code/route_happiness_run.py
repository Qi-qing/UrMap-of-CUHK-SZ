#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
route_happiness_run.py
======================
单入口：输入两人的起点、终点、截止时间、风景权重、共处权重，直接输出最优结果。

输入（命令行）：
  --O1/--D1/--T1/--ws1/--wc1   人 1 的起点、终点、截止时间、风景权重、共处权重
  --O2/--D2/--T2/--ws2/--wc2   人 2 的同上
  --T-unit min|units           T 的单位（默认 min，分钟）
  --time-step-min 0.2          时间步长（分钟）
  --scenery-mode scenery|comfort|split
  --time-limit / --mip-gap     求解时限与 gap

输出：
  - 最优 H、H1、H2
  - 两人的时间线（走哪条边、在哪等、等多久）
  - 共处区间
  - S1、S2、C
  - 同时写出 model_instance.json 便于复现

示例：
  python3 route_happiness_run.py \
    --O1 厚含书院 --D1 图书馆 --T1 30 --ws1 0.5 --wc1 0.5 \
    --O2 学勤书院 --D2 音乐学院 --T2 30 --ws2 0.5 --wc2 0.5
"""

from __future__ import annotations

import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "urmap_extract"))

from prepare_instance import build_graph, component, dijkstra, resolve  # noqa: E402
from route_happiness_milp import (  # noqa: E402
    build_model,
    print_solution,
    reconstruct,
    solve_model,
)


def main() -> None:
    ap = argparse.ArgumentParser(description="双人路线幸福度：单入口求解")
    ap.add_argument("--O1", required=True, help="人1 起点（POI 名称或 p 编号）")
    ap.add_argument("--D1", required=True, help="人1 终点")
    ap.add_argument("--T1", type=float, required=True, help="人1 截止时间")
    ap.add_argument("--ws1", type=float, default=0.5, help="人1 风景权重")
    ap.add_argument("--wc1", type=float, default=0.5, help="人1 共处权重")

    ap.add_argument("--O2", required=True, help="人2 起点")
    ap.add_argument("--D2", required=True, help="人2 终点")
    ap.add_argument("--T2", type=float, required=True, help="人2 截止时间")
    ap.add_argument("--ws2", type=float, default=0.5, help="人2 风景权重")
    ap.add_argument("--wc2", type=float, default=0.5, help="人2 共处权重")

    ap.add_argument("--T-unit", choices=["min", "units"], default="min",
                    help="T 的单位：min=分钟，units=坐标长度")
    ap.add_argument("--time-step-min", type=float, default=0.2, help="时间步长（分钟）")
    ap.add_argument("--units-per-min", type=float, default=245.6,
                    help="时间标定：坐标单位/分钟（URMap2：道扬→祥波 491.2 ≈ 2 分钟）")
    ap.add_argument("--snap-tol", type=float, default=60.0,
                    help="无名字路径的端点匹配容差（坐标单位）")
    ap.add_argument("--scenery-mode", choices=["scenery", "comfort", "split"],
                    default="scenery", help="风景指数取哪个字段")
    ap.add_argument("--paths", default=os.path.join(HERE, "urmap_extract", "paths_urmap2.json"))
    ap.add_argument("--pois", default=os.path.join(HERE, "urmap_extract", "pois_urmap2.json"))
    ap.add_argument("--time-limit", type=float, default=60.0)
    ap.add_argument("--mip-gap", type=float, default=0.02)
    ap.add_argument("--dry-run", action="store_true", help="只建模打印规模，不求解")
    ap.add_argument("--out", default=os.path.join(HERE, "urmap_extract", "out", "model_instance.json"))
    args = ap.parse_args()

    for name in ("ws1", "wc1", "ws2", "wc2"):
        if getattr(args, name) < 0:
            sys.exit(f"ERROR: --{name} 必须非负")
    if args.time_step_min <= 0 or args.units_per_min <= 0:
        sys.exit("ERROR: 时间步长/标定必须为正")

    paths = json.load(open(args.paths, encoding="utf-8"))["paths"]
    pois = json.load(open(args.pois, encoding="utf-8"))["pois"]

    units_per_step = args.units_per_min * args.time_step_min
    nodes, edges, adj, id_to_name, name_to_id = build_graph(
        paths, pois, args.units_per_min, units_per_step, args.snap_tol
    )

    O = [resolve(args.O1, name_to_id, id_to_name),
         resolve(args.O2, name_to_id, id_to_name)]
    D = [resolve(args.D1, name_to_id, id_to_name),
         resolve(args.D2, name_to_id, id_to_name)]

    poi_ids = {n["id"] for n in nodes if n["kind"] == "poi"}
    for x in O + D:
        if x not in poi_ids:
            sys.exit(f"ERROR: {id_to_name.get(x, x)} 是中间节点，不能作为起点/终点；"
                     "请选 44 个 POI 之一")
    T_raw = [args.T1, args.T2]
    T_min = T_raw if args.T_unit == "min" else [t / args.units_per_min for t in T_raw]
    T_steps = [int(round(t / args.time_step_min)) for t in T_min]
    ws = [args.ws1, args.ws2]
    wc = [args.wc1, args.wc2]

    if any(t <= 0 for t in T_steps):
        sys.exit("ERROR: T 换算后必须为正")

    comp_id = {}
    cid = 0
    for n in nodes:
        if n["id"] in comp_id:
            continue
        cid += 1
        for x in component(adj, n["id"]):
            comp_id[x] = cid
    for i in (0, 1):
        if comp_id[O[i]] != comp_id[D[i]]:
            sys.exit(f"ERROR: 人{i+1} 的 O/D 不在同一连通分量："
                     f"{id_to_name[O[i]]} vs {id_to_name[D[i]]}")

    d1 = dijkstra(adj, O[0])
    d2 = dijkstra(adj, O[1])
    dist = [d1[D[0]], d2[D[1]]]
    for i in (0, 1):
        if dist[i] > T_steps[i]:
            sys.exit(f"ERROR: 人{i+1} 最短距离 {dist[i]:.0f} 步 "
                     f"({dist[i]*args.time_step_min:.2f} min) > T{i+1} "
                     f"{T_steps[i]} 步 ({T_steps[i]*args.time_step_min:.2f} min)")

    print("=" * 74)
    print("输入")
    print("=" * 74)
    for i in (0, 1):
        print(f"人{i+1}: O={id_to_name[O[i]]} ({O[i]})  D={id_to_name[D[i]]} ({D[i]})  "
              f"T={T_steps[i]} 步 ({T_steps[i]*args.time_step_min:.1f} min)  "
              f"ws={ws[i]:g}  wc={wc[i]:g}")
    print(f"标定: {args.units_per_min:.2f} 单位/分钟，步长 {args.time_step_min:.2f} min")
    print(f"O1-D1 最短 {dist[0]} 步，O2-D2 最短 {dist[1]} 步")
    print("=" * 74)

    edges_out = []
    for e in edges:
        if args.scenery_mode == "scenery":
            s1 = s2 = e["scenery"]
        elif args.scenery_mode == "comfort":
            s1 = s2 = e["comfort"]
        else:
            s1, s2 = e["scenery"], e["comfort"]
        edges_out.append({
            "id": e["id"], "u": e["u"], "v": e["v"],
            "time": e["time"], "time_min": e["time_min"], "length_units": e["length_units"],
            "s1": s1, "s2": s2,
        })

    inst = {
        "meta": {
            "time_step_min": args.time_step_min,
            "units_per_min": args.units_per_min,
            "snap_tol": args.snap_tol,
            "scenery_mode": args.scenery_mode,
            "n_nodes": len(nodes),
            "n_edges": len(edges),
        },
        "nodes": nodes,
        "edges": edges_out,
        "O": O, "D": D, "T": T_steps,
        "w_s": ws, "w_c": wc,
        "names": {
            "O": [id_to_name[O[0]], id_to_name[O[1]]],
            "D": [id_to_name[D[0]], id_to_name[D[1]]],
        },
    }

    vb, cb, meta = build_model(inst)
    print(f"模型: 变量 {meta['n_vars']}（0-1: {meta['n_bin']}），"
          f"约束 {meta['n_cons']}，非零元 {meta['n_nz']}")
    if args.dry_run:
        return

    res, _ = solve_model(vb, cb, meta, args.time_limit, args.mip_gap)
    if res.x is None:
        sys.exit(f"没有可行解：{res.message}")
    sol = reconstruct(vb, meta, inst, res.x)
    print_solution(inst, meta, sol, res)

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(inst, f, ensure_ascii=False, indent=2)
    print(f"实例已写入 {os.path.abspath(args.out)}")


if __name__ == "__main__":
    main()
