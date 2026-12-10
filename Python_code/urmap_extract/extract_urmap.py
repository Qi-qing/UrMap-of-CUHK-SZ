#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
extract_urmap.py
================
从 UrMap 的 paths.json / pois.json 抽取路网数据：
  - 节点：44 个 POI + 路径端点中不在 POI 里的路口节点（J1..Jk）
  - 边：每条 path 的 from/to、风景指数 scenery、舒适度 comfort、
        幸福度 happiness、原始 time、几何长度、估算通行时间

输出：
  nodes.csv                 节点表
  edges.csv                 有向边表（按 paths.json 原样）
  edges_bidirectional.csv   双向边表（每条边加一条反向）
  graph.json                机器可读的完整图
  report.md                 数据质量与连通性报告

用法：
  python extract_urmap.py \
    --paths "/Users/.../data/paths.json" \
    --pois  "/Users/.../data/pois.json" \
    --out   ./out \
    --scale 1.0 --speed 80.0
"""

from __future__ import annotations

import argparse
import csv
import json
import math
import os
from collections import Counter, defaultdict
from typing import Dict, List, Tuple


def load_list(path: str, key: str) -> List[dict]:
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    return data[key]


def polyline_length(points: List[dict]) -> float:
    return sum(
        math.dist((points[i]["x"], points[i]["y"]),
                  (points[i + 1]["x"], points[i + 1]["y"]))
        for i in range(len(points) - 1)
    )


def build(paths: List[dict], pois: List[dict], snap_tol: float = 50.0):
    def nearest_poi(pt):
        best = min(pois, key=lambda q: math.dist((pt["x"], pt["y"]), (q["x"], q["y"])))
        return best, math.dist((pt["x"], pt["y"]), (best["x"], best["y"]))

    def endpoint_node(pt):
        q, d = nearest_poi(pt)
        if d <= snap_tol:
            return q["id"]
        return (pt["x"], pt["y"])

    endpoint_nodes = []
    junction_coords = []
    for p in paths:
        a = endpoint_node(p["points"][0])
        b = endpoint_node(p["points"][-1])
        endpoint_nodes.append((a, b))
        for key in (a, b):
            if isinstance(key, tuple) and key not in junction_coords:
                junction_coords.append(key)

    # 节点表
    nodes: List[dict] = []
    key_to_node: Dict[object, str] = {}
    for p in pois:
        nid = p["id"]
        key_to_node[nid] = nid
        nodes.append({
            "node_id": nid, "name": p["name"], "name_en": p.get("nameEn", ""),
            "type": p.get("type", ""), "kind": "poi",
            "x": p["x"], "y": p["y"], "graph_node": p.get("graphNode", ""),
        })
    for i, c in enumerate(junction_coords, 1):
        nid = f"J{i}"
        key_to_node[c] = nid
        nodes.append({
            "node_id": nid, "name": f"路口{nid}", "name_en": "",
            "type": "junction", "kind": "junction",
            "x": c[0], "y": c[1], "graph_node": "",
        })

    # 有向边（按 paths 原样，端点吸附后）
    edges: List[dict] = []
    for (a, b), p in zip(endpoint_nodes, paths):
        edges.append({
            "edge_id": p["id"], "name": p["name"],
            "u": key_to_node[a], "v": key_to_node[b],
            "scenery": p["scenery"], "comfort": p["comfort"],
            "happiness": p["happiness"], "time_raw": p["time"],
            "length_units": round(polyline_length(p["points"]), 3),
            "direction": "forward",
        })

    # 节点度数（无向）
    deg = Counter()
    for e in edges:
        deg[e["u"]] += 1
        deg[e["v"]] += 1
    for n in nodes:
        n["degree"] = deg[n["node_id"]]

    # 无向连通分量
    adj = defaultdict(set)
    for e in edges:
        adj[e["u"]].add(e["v"])
        adj[e["v"]].add(e["u"])
    comp_id: Dict[str, int] = {}
    comps: List[List[str]] = []
    for n in nodes:
        nid = n["node_id"]
        if nid in comp_id:
            continue
        cid = len(comps) + 1
        comp, stack = [], [nid]
        comp_id[nid] = cid
        while stack:
            u = stack.pop()
            comp.append(u)
            for v in adj[u]:
                if v not in comp_id:
                    comp_id[v] = cid
                    stack.append(v)
        comps.append(sorted(comp))

    for n in nodes:
        n["component"] = comp_id[n["node_id"]]
    for e in edges:
        e["component"] = comp_id[e["u"]]

    # 按大小重编号：最大分量为 1
    order = sorted(range(len(comps)), key=lambda i: -len(comps[i]))
    remap = {old + 1: new + 1 for new, old in enumerate(order)}
    comps = [comps[i] for i in order]
    for n in nodes:
        n["component"] = remap[n["component"]]
    for e in edges:
        e["component"] = remap[e["component"]]

    # 双向边表
    bidir = list(edges)
    for e in edges:
        r = dict(e)
        r["edge_id"] = e["edge_id"] + "_rev"
        r["u"], r["v"] = e["v"], e["u"]
        r["direction"] = "reverse"
        bidir.append(r)

    meta = {
        "n_pois": len(pois),
        "n_paths": len(paths),
        "n_nodes": len(nodes),
        "n_junctions": len(junction_coords),
        "snap_tol": snap_tol,
        "junction_coords": junction_coords,
        "n_components": len(comps),
        "components": comps,
        "time_values": sorted({p["time"] for p in paths}),
        "scenery_values": sorted({p["scenery"] for p in paths}),
        "name_equals_id": [p["id"] for p in paths if p["name"] == p["id"]],
        "all_one_way": all((e["v"], e["u"]) not in {(x["u"], x["v"]) for x in edges} for e in edges),
    }
    return nodes, edges, bidir, meta


def enrich_edges(edges: List[dict], scale: float, speed: float) -> None:
    for e in edges:
        e["length_m"] = round(e["length_units"] * scale, 3)
        e["time_est"] = round(e["length_units"] * scale / speed, 4)


def find_bridge_candidates(nodes: List[dict], comps: List[List[str]]) -> List[dict]:
    """把每个非主分量接到主分量：找最近的跨分量节点对。"""
    id_to_node = {n["node_id"]: n for n in nodes}
    largest = max(range(len(comps)), key=lambda i: len(comps[i]))
    out = []
    for i in range(len(comps)):
        if i == largest:
            continue
        best = None
        for a in comps[largest]:
            for b in comps[i]:
                na, nb = id_to_node[a], id_to_node[b]
                d = math.dist((na["x"], na["y"]), (nb["x"], nb["y"]))
                if best is None or d < best[0]:
                    best = (d, a, b)
        if best:
            out.append({
                "bridge_id": f"b{len(out) + 1}",
                "u": best[1], "v": best[2],
                "u_name": id_to_node[best[1]]["name"],
                "v_name": id_to_node[best[2]]["name"],
                "length_units": round(best[0], 1),
                "scenery": "", "comfort": "",
                "note": "最近跨分量节点对；需确认是否为实际道路",
            })
    return out


def write_csv(path: str, rows: List[dict], fields: List[str]) -> None:
    with open(path, "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow(r)


def write_report(path: str, nodes: List[dict], edges: List[dict], meta: dict,
                 scale: float, speed: float) -> None:
    comps = meta["components"]
    comp_sizes = sorted(((i + 1, len(c)) for i, c in enumerate(comps)), key=lambda x: -x[1])
    isolated = [n["name"] for n in nodes if n["degree"] == 0]
    one_way = len({(e["u"], e["v"]) for e in edges})
    bidir_pairs = sum(1 for e in edges if (e["v"], e["u"]) in {(x["u"], x["v"]) for x in edges})
    lens = [e["length_units"] for e in edges]
    scen = [e["scenery"] for e in edges]
    times = [e["time_est"] for e in edges]

    lines = []
    lines.append("# UrMap 数据抽取报告\n")
    lines.append("## 1. 规模\n")
    lines.append(f"- POI：{meta['n_pois']}")
    lines.append(f"- 路径：{meta['n_paths']}")
    lines.append(f"- 节点：{meta['n_nodes']}（POI + {meta['n_junctions']} 个路口节点）")
    lines.append(f"- 连通分量：{meta['n_components']}\n")

    lines.append("## 2. 连通分量\n")
    lines.append("| 分量 | 节点数 | 节点 |")
    lines.append("|---|---|---|")
    id_to_name = {n["node_id"]: n["name"] for n in nodes}
    for cid, size in comp_sizes:
        members = "、".join(id_to_name[x] for x in comps[cid - 1])
        lines.append(f"| {cid} | {size} | {members} |")
    lines.append("")

    lines.append("## 3. 数据问题\n")
    lines.append(f"- **`time` 全为 0**：原始 `time` 取值 {meta['time_values']}；"
                 f"`time_est = length × scale / speed`，当前 scale={scale}、speed={speed}，"
                 f"即直接用几何长度作为时间（坐标单位）。")
    lines.append(f"- **{len(edges)} 条路全部单向**：{bidir_pairs} 条有反向配对；"
                 "如果校园道路是双向的，请用 `edges_bidirectional.csv`。")
    if meta["n_components"] == 1:
        lines.append("- **连通性**：1 个连通分量，所有 POI 连通。")
    else:
        lines.append(f"- **图不连通**：{meta['n_components']} 个分量；"
                     f"孤立点：{'、'.join(isolated) if isolated else '无'}。")
    lines.append(f"- **端点吸附**：{meta.get('snap_tol', 50):g} 单位内吸附到最近 POI；"
                 f"未吸附端点 {meta['n_junctions']} 个。")
    if meta["n_junctions"]:
        lines.append(f"- **路口节点**：{meta['n_junctions']} 个路径端点不在 POI 中，"
                     f"已命名为 J1..J{meta['n_junctions']}，坐标 {meta['junction_coords']}。")
    else:
        lines.append("- **路口节点**：无（所有端点吸附到 POI）。")
    n_bridge = len(meta["components"]) - 1
    if n_bridge > 0:
        lines.append(f"- **补边候选**：`bridges_candidate.csv`（{n_bridge} 条，"
                     "把非主分量接到主分量）；`scenery`/`comfort` 待填。")
    else:
        lines.append("- **补边候选**：无（全连通）。")
    lines.append(f"- **4 条路径 name 等于 id**：{meta['name_equals_id']}；"
                 "端点已用首尾坐标恢复，不影响图结构。")
    lines.append("- **`graphNode` 全为空**：该字段不可用，节点以 POI id 为准。")
    exceptions = [e["edge_id"] for e in edges
                  if abs(e["happiness"] - (e["scenery"] + e["comfort"]) / 3) > 0.15]
    lines.append("- **`happiness` 多数边是派生值**：约等于 `(scenery + comfort) / 3` 保留一位小数；"
                 f"不遵循该公式的边：{exceptions if exceptions else '无'}。\n")

    lines.append("## 4. 数值范围\n")
    lines.append(f"- 风景指数：{min(scen)}–{max(scen)}，总和 {sum(scen)}")
    lines.append(f"- 几何长度：{min(lens):.1f}–{max(lens):.1f} 单位，均值 {sum(lens)/len(lens):.1f}")
    lines.append(f"- 时间（坐标单位）：{min(times):.2f}–{max(times):.2f}，均值 {sum(times)/len(times):.2f}\n")

    lines.append("## 5. 需要确认\n")
    lines.append("1. 已按**双向**生成 `edges_bidirectional.csv`；若实际有单向路，请标注。")
    lines.append("2. $T_i$ 的单位是否与 $\\tau_e$ 一致？（当前 $\\tau_e$ 直接用坐标长度）")
    lines.append("3. 图中剩余的孤立点/分量是否需要补边？候选见 `bridges_candidate.csv`。")
    lines.append("4. $O_1,D_1,O_2,D_2$ 分别是哪四个 POI？$T_1,T_2$ 是多少？")
    lines.append("5. 两人的风景指数是否都用 `scenery`？"
                 "还是一个人用 `scenery`、另一个用 `comfort`？\n")

    with open(path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--paths", required=True)
    ap.add_argument("--pois", required=True)
    ap.add_argument("--out", default="out")
    ap.add_argument("--scale", type=float, default=1.0, help="米/坐标单位")
    ap.add_argument("--snap-tol", type=float, default=50.0,
                    help="端点吸附到最近 POI 的容差（坐标单位）")
    ap.add_argument("--speed", type=float, default=1.0, help="速度（坐标单位/时间单位）；1.0 表示直接用长度当时间")
    args = ap.parse_args()

    paths = load_list(args.paths, "paths")
    pois = load_list(args.pois, "pois")
    nodes, edges, bidir, meta = build(paths, pois, args.snap_tol)
    bridges = find_bridge_candidates(nodes, meta["components"])

    enrich_edges(edges, args.scale, args.speed)
    enrich_edges(bidir, args.scale, args.speed)

    os.makedirs(args.out, exist_ok=True)
    node_fields = ["node_id", "name", "name_en", "type", "kind", "x", "y",
                   "component", "degree", "graph_node"]
    edge_fields = ["edge_id", "name", "u", "v", "scenery", "comfort", "happiness",
                   "time_raw", "length_units", "length_m", "time_est",
                   "direction", "component"]

    write_csv(os.path.join(args.out, "nodes.csv"), nodes, node_fields)
    write_csv(os.path.join(args.out, "edges.csv"), edges, edge_fields)
    write_csv(os.path.join(args.out, "edges_bidirectional.csv"), bidir, edge_fields)
    write_csv(os.path.join(args.out, "bridges_candidate.csv"), bridges,
              ["bridge_id", "u", "u_name", "v", "v_name", "length_units",
               "scenery", "comfort", "note"])
    write_report(os.path.join(args.out, "report.md"), nodes, edges, meta,
                 args.scale, args.speed)

    with open(os.path.join(args.out, "graph.json"), "w", encoding="utf-8") as f:
        json.dump({"meta": meta, "nodes": nodes, "edges": edges}, f,
                  ensure_ascii=False, indent=2)

    print(f"nodes: {len(nodes)}  edges: {len(edges)}  bidirectional edges: {len(bidir)}")
    print(f"bridge candidates: {len(bridges)}")
    print(f"components: {meta['n_components']}")
    print(f"output: {os.path.abspath(args.out)}")


if __name__ == "__main__":
    main()
