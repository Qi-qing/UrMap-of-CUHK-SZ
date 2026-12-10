#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
prepare_instance.py
===================
把 UrMap 数据 + 可输入的 O/D/T/α 整理成模型实例。

时间标定：
  - units_per_min（默认 245.6）：由“道扬书院→祥波书院 491.2，约 2 分钟”标定
  - time_step_min（默认 0.2）：MILP 的时间步长（0.2 分钟 = 12 秒）
  - snap_tol（默认 50）：路径端点吸附到最近 POI 的容差
  - T_unit：'units'（坐标长度）或 'min'（分钟）
  - 输出的 time / T 都是整数“步”，MILP 可直接用

  - 校验 O/D 存在、在同一连通分量
  - 计算 O_i -> D_i 的最短距离，检查是否 <= T_i
  - 输出 model_instance.json

用法：
  python urmap_extract/prepare_instance.py --list
  python urmap_extract/prepare_instance.py
  python urmap_extract/prepare_instance.py --O1 行政楼 --D1 东门 --T1 30 --T2 30 --T-unit min
  python urmap_extract/prepare_instance.py --time-step-min 0.1
"""

from __future__ import annotations

import argparse
import heapq
import json
import math
import os
import sys
from typing import Dict, List, Tuple


def load_json(path: str, key: str | None = None):
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    return data[key] if key else data


def build_graph(paths: List[dict], pois: List[dict],
                units_per_min: float, units_per_step: float,
                snap_tol: float = 60.0):
    """Build the graph from path names and endpoints.

    - POIs (p1..p44) are the only selectable O/D nodes.
    - Intermediate nodes named in path names (p48..p62, 音乐学院站, ...) are
      junctions: kept in the graph, but not allowed as O/D.
    - Paths whose name is just their id are resolved by the nearest registered
      endpoint coordinate within snap_tol.
    """
    poi_id_by_name = {p["name"]: p["id"] for p in pois}
    coord_to_id: Dict[tuple, str] = {}
    id_to_name: Dict[str, str] = {}
    nodes: List[dict] = []

    for p in pois:
        nid = p["id"]
        coord_to_id[(p["x"], p["y"])] = nid
        id_to_name[nid] = p["name"]
        nodes.append({"id": nid, "name": p["name"], "x": p["x"], "y": p["y"], "kind": "poi"})

    def add_junction(token, pt):
        key = (pt["x"], pt["y"])
        if key in coord_to_id:
            return coord_to_id[key]
        nid = token
        if nid in id_to_name:
            nid = f"J{len(nodes) + 1}"
        coord_to_id[key] = nid
        id_to_name[nid] = token
        nodes.append({"id": nid, "name": token, "x": pt["x"], "y": pt["y"], "kind": "junction"})
        return nid

    def token_id(token, pt):
        if token in poi_id_by_name:
            return poi_id_by_name[token]
        return add_junction(token, pt)

    def nearest_registered(pt):
        best = min(coord_to_id.items(), key=lambda kv: math.dist((pt["x"], pt["y"]), kv[0]))
        d = math.dist((pt["x"], pt["y"]), best[0])
        return best[1] if d <= snap_tol else None

    # pass 1: register named endpoints so id-named paths can snap to them
    for p in paths:
        parts = [x.strip() for x in p["name"].split("→") if x.strip()]
        if len(parts) >= 2:
            token_id(parts[0], p["points"][0])
            token_id(parts[-1], p["points"][-1])

    # pass 2: edges
    edges: List[dict] = []
    adj: Dict[str, List[Tuple[str, int]]] = {n["id"]: [] for n in nodes}
    for p in paths:
        parts = [x.strip() for x in p["name"].split("→") if x.strip()]
        if len(parts) >= 2:
            u = token_id(parts[0], p["points"][0])
            v = token_id(parts[-1], p["points"][-1])
        else:
            u = nearest_registered(p["points"][0])
            v = nearest_registered(p["points"][-1])
            if u is None:
                u = add_junction(f"J{len(nodes) + 1}", p["points"][0])
            if v is None:
                v = add_junction(f"J{len(nodes) + 1}", p["points"][-1])
        length_units = sum(
            math.dist((p["points"][i]["x"], p["points"][i]["y"]),
                      (p["points"][i + 1]["x"], p["points"][i + 1]["y"]))
            for i in range(len(p["points"]) - 1)
        )
        time_steps = max(1, int(round(length_units / units_per_step)))
        time_min = length_units / units_per_min
        e = {
            "id": p["id"], "u": u, "v": v,
            "time": time_steps,
            "time_min": round(time_min, 4),
            "length_units": round(length_units, 4),
            "scenery": p["scenery"], "comfort": p["comfort"], "happiness": p["happiness"],
        }
        edges.append(e)
        adj.setdefault(u, []).append((v, time_steps))
        adj.setdefault(v, []).append((u, time_steps))
    for n in nodes:
        adj.setdefault(n["id"], [])
    name_to_id = {v: k for k, v in id_to_name.items()}
    return nodes, edges, adj, id_to_name, name_to_id


def dijkstra(adj: Dict[str, List[Tuple[str, int]]], src: str) -> Dict[str, float]:
    dist = {v: math.inf for v in adj}
    dist[src] = 0.0
    pq = [(0.0, src)]
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist[u] + 1e-9:
            continue
        for v, w in adj[u]:
            nd = d + w
            if nd < dist[v] - 1e-9:
                dist[v] = nd
                heapq.heappush(pq, (nd, v))
    return dist


def component(adj, src: str) -> set:
    seen, stack = {src}, [src]
    while stack:
        u = stack.pop()
        for v, _ in adj[u]:
            if v not in seen:
                seen.add(v)
                stack.append(v)
    return seen


def resolve(x: str, name_to_id: Dict[str, str], id_to_name: Dict[str, str]) -> str:
    if x in id_to_name:
        return x
    if x in name_to_id:
        return name_to_id[x]
    raise ValueError(f"未知节点 {x!r}；用 --list 查看所有 POI")


def main() -> None:
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description="准备模型实例（O/D/T 可输入）")
    ap.add_argument("--config", default=os.path.join(here, "model_config.json"))
    ap.add_argument("--O1"); ap.add_argument("--D1")
    ap.add_argument("--O2"); ap.add_argument("--D2")
    ap.add_argument("--T1", type=float); ap.add_argument("--T2", type=float)
    ap.add_argument("--T-unit", choices=["units", "min"])
    ap.add_argument("--alpha1", type=float); ap.add_argument("--alpha2", type=float)
    ap.add_argument("--ws1", type=float); ap.add_argument("--wc1", type=float)
    ap.add_argument("--ws2", type=float); ap.add_argument("--wc2", type=float)
    ap.add_argument("--scenery-mode", choices=["scenery", "comfort", "split"])
    ap.add_argument("--time-step-min", type=float)
    ap.add_argument("--snap-tol", type=float)
    ap.add_argument("--out", default=os.path.join(here, "out", "model_instance.json"))
    ap.add_argument("--list", action="store_true", help="列出所有 POI 后退出")
    args = ap.parse_args()

    cfg = load_json(args.config)
    for key in ("O1", "D1", "O2", "D2"):
        v = getattr(args, key)
        if v is not None:
            cfg[key] = v
    for key in ("T1", "T2", "alpha1", "alpha2"):
        v = getattr(args, key)
        if v is not None:
            cfg[key] = v
    if args.T_unit:
        cfg["T_unit"] = args.T_unit
    if args.scenery_mode:
        cfg["scenery_mode"] = args.scenery_mode
    if args.time_step_min is not None:
        cfg["time_step_min"] = args.time_step_min

    base = os.path.dirname(os.path.abspath(args.config))
    def rp(p: str) -> str:
        return p if os.path.isabs(p) else os.path.join(base, p)
    paths_path = rp(cfg["paths_file"])
    pois_path = rp(cfg["pois_file"])

    pois = load_json(pois_path, "pois")
    if args.list:
        print(f"{'id':>5}  {'name':<26} type")
        for p in pois:
            print(f"{p['id']:>5}  {p['name']:<26} {p.get('type','')}")
        return

    units_per_min = float(cfg.get("units_per_min", 245.6))
    time_step_min = float(cfg.get("time_step_min", 0.2))
    units_per_step = units_per_min * time_step_min
    snap_tol = float(cfg.get("snap_tol", 60.0))
    if args.snap_tol is not None:
        snap_tol = args.snap_tol

    paths = load_json(paths_path, "paths")
    nodes, edges, adj, id_to_name, name_to_id = build_graph(
        paths, pois, units_per_min, units_per_step, snap_tol
    )

    O = [resolve(cfg["O1"], name_to_id, id_to_name),
         resolve(cfg["O2"], name_to_id, id_to_name)]
    D = [resolve(cfg["D1"], name_to_id, id_to_name),
         resolve(cfg["D2"], name_to_id, id_to_name)]

    poi_ids = {n["id"] for n in nodes if n["kind"] == "poi"}
    for x in O + D:
        if x not in poi_ids:
            sys.exit(f"ERROR: {id_to_name.get(x, x)} 是中间节点，不能作为起点/终点；"
                     "请选 44 个 POI 之一")
    T_raw = [float(cfg["T1"]), float(cfg["T2"])]

    def get_w(i: int):
        ws = getattr(args, f"ws{i}")
        wc = getattr(args, f"wc{i}")
        al = getattr(args, f"alpha{i}")
        if ws is None:
            ws = cfg.get(f"ws{i}")
        if wc is None:
            wc = cfg.get(f"wc{i}")
        if al is None:
            al = cfg.get(f"alpha{i}")
        if ws is None and wc is None:
            if al is None:
                al = 0.5
            ws, wc = al, 1.0 - al
        elif ws is None:
            ws = 1.0 - wc
        elif wc is None:
            wc = 1.0 - ws
        ws, wc = float(ws), float(wc)
        if ws < 0 or wc < 0:
            sys.exit(f"ERROR: ws{i}/wc{i} 必须非负")
        return ws, wc

    ws1, wc1 = get_w(1)
    ws2, wc2 = get_w(2)
    ws, wc = [ws1, ws2], [wc1, wc2]

    mode = cfg.get("scenery_mode", "scenery")
    T_unit = cfg.get("T_unit", "units")

    if T_unit == "units":
        T_min = [t / units_per_min for t in T_raw]
    elif T_unit == "min":
        T_min = T_raw
    else:
        sys.exit("ERROR: T_unit 必须是 'units' 或 'min'")
    T_steps = [int(round(t / time_step_min)) for t in T_min]

    if any(t <= 0 for t in T_steps):
        sys.exit("ERROR: T1/T2 换算后必须为正")
    # ws/wc 已在 get_w 中校验非负

    # 连通分量
    comp_id: Dict[str, int] = {}
    cid = 0
    for n in nodes:
        if n["id"] in comp_id:
            continue
        cid += 1
        for x in component(adj, n["id"]):
            comp_id[x] = cid

    for i, (o, d) in enumerate(zip(O, D)):
        if comp_id[o] != comp_id[d]:
            sys.exit(f"ERROR: 人{i+1} 的 O/D 不在同一连通分量："
                     f"{id_to_name[o]} (comp {comp_id[o]}) vs {id_to_name[d]} (comp {comp_id[d]})")

    d1 = dijkstra(adj, O[0])
    d2 = dijkstra(adj, O[1])
    dD1 = dijkstra(adj, D[0])
    dists = {
        "O1D1": d1[D[0]], "O2D2": d2[D[1]],
        "O1O2": d1[O[1]], "D1D2": dD1[D[1]],
    }

    for i, key in enumerate(("O1D1", "O2D2")):
        if dists[key] > T_steps[i] + 1e-9:
            sys.exit(f"ERROR: 人{i+1} 最短距离 {dists[key]:.0f} 步 "
                     f"({dists[key]*time_step_min:.2f} min) > T{i+1} "
                     f"{T_steps[i]} 步 ({T_steps[i]*time_step_min:.2f} min)，不可行")

    print("=" * 72)
    print(f"标定: {units_per_min:.2f} 单位/分钟, 时间步长 {time_step_min:.2f} 分钟 "
          f"({units_per_step:.2f} 单位/步)")
    calib_from = cfg.get("calib_from", "道扬书院")
    calib_to = cfg.get("calib_to", "祥波书院")
    calib_target = float(cfg.get("calib_min", 2.0))
    try:
        cf = resolve(calib_from, name_to_id, id_to_name)
        ct = resolve(calib_to, name_to_id, id_to_name)
        dcal = dijkstra(adj, cf)[ct]
        print(f"标定检查: {calib_from}→{calib_to} = {dcal:.0f} 步 × {time_step_min:.2f} "
              f"= {dcal*time_step_min:.2f} 分钟 (目标 ~{calib_target:g})")
    except Exception:
        pass
    print(f"权重: ws=({ws[0]:g},{ws[1]:g}), wc=({wc[0]:g},{wc[1]:g})")
    print("-" * 72)
    for i in (0, 1):
        key = "O1D1" if i == 0 else "O2D2"
        d = dists[key]
        print(f"人{i+1}: O = {id_to_name[O[i]]} ({O[i]})   D = {id_to_name[D[i]]} ({D[i]})")
        print(f"      dist = {d:.0f} 步 ({d*time_step_min:.2f} min)   "
              f"T{i+1} = {T_steps[i]} 步 ({T_steps[i]*time_step_min:.2f} min)   "
              f"slack = {T_steps[i]-d:.0f} 步 ({(T_steps[i]-d)*time_step_min:.2f} min)")
    print(f"O1-O2 最短 = {dists['O1O2']:.0f} 步 ({dists['O1O2']*time_step_min:.2f} min)")
    print(f"D1-D2 最短 = {dists['D1D2']:.0f} 步 ({dists['D1D2']*time_step_min:.2f} min)")
    print(f"同一分量: 是 (component {comp_id[O[0]]})")
    print("=" * 72)

    edges_out = []
    for e in edges:
        if mode == "scenery":
            s1 = s2 = e["scenery"]
        elif mode == "comfort":
            s1 = s2 = e["comfort"]
        else:  # split
            s1, s2 = e["scenery"], e["comfort"]
        edges_out.append({
            "id": e["id"], "u": e["u"], "v": e["v"],
            "time": e["time"], "time_min": e["time_min"], "length_units": e["length_units"],
            "s1": s1, "s2": s2,
            "scenery": e["scenery"], "comfort": e["comfort"],
        })

    instance = {
        "meta": {
            "source_paths": paths_path,
            "source_pois": pois_path,
            "n_nodes": len(nodes),
            "n_edges": len(edges),
            "component": comp_id[O[0]],
            "units_per_min": units_per_min,
            "time_step_min": time_step_min,
            "units_per_step": units_per_step,
            "snap_tol": snap_tol,
            "T_unit": T_unit,
            "dist_steps": dists,
            "dist_min": {k: round(v * time_step_min, 4) for k, v in dists.items()},
            "feasible": True,
            "scenery_mode": mode,
        },
        "nodes": nodes,
        "edges": edges_out,
        "O": O,
        "D": D,
        "T": T_steps,
        "w_s": ws,
        "w_c": wc,
        "names": {
            "O": [id_to_name[O[0]], id_to_name[O[1]]],
            "D": [id_to_name[D[0]], id_to_name[D[1]]],
        },
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(instance, f, ensure_ascii=False, indent=2)
    print(f"wrote {os.path.abspath(args.out)}")


if __name__ == "__main__":
    main()
