# UrMap 双人路线幸福度

> 零基础用户请看 [使用说明书.md](使用说明书.md)；文件清单见 [文件说明.md](文件说明.md)。

## 快速开始

```bash
cd ~/Desktop/UrMap-route-happiness

python3 route_happiness_run.py \
  --O1 厚含书院 --D1 图书馆 --T1 30 --ws1 0.5 --wc1 0.5 \
  --O2 学勤书院 --D2 音乐学院 --T2 30 --ws2 0.5 --wc2 0.5
```

输入：

- `--O1/--D1/--T1/--ws1/--wc1`：人 1 的起点、终点、截止时间（分钟）、风景权重、共处权重；
- `--O2/--D2/--T2/--ws2/--wc2`：人 2 的同上；
- `--T-unit units`：如果 T 用坐标长度而不是分钟；
- `--dry-run`：只建模打印规模，不求解。

输出：$H^*,H_1^*,H_2^*$、两人的时间线、共处区间、$S_1,S_2,C$。

## 文件

| 文件 | 作用 |
|---|---|
| `route_happiness_run.py` | **单入口**：输入 O/D/T/权重 → 输出最优结果 |
| `route_happiness_milp.py` | MILP 求解器（scipy/HiGHS），可单独读 `model_instance.json` |
| `route_happiness_solver.py` | 小实例精确 DP，用于验证/对照 |
| `route-happiness-model.md` | 数学模型（含独立权重、终点约束、时间标定） |
| `scale_estimate.py` | 规模估算（MILP/DP） |
| `urmap_extract/` | 数据、配置、输出 |
| `urmap_extract/README_input.md` | 输入配置与时间标定说明 |
| `urmap_extract/model_config.json` | O/D/T/权重配置 |
| `urmap_extract/prepare_instance.py` | 校验 O/D/T，生成 `model_instance.json` |
| `urmap_extract/extract_urmap.py` | 从 `paths.json`/`pois.json` 抽数据 |
| `urmap_extract/paths_urmap2.json` | URMap2：81 条路径（含 r81 神仙湖） |
| `urmap_extract/out/` | CSV、JSON、报告 |

## 依赖

- Python 3
- `numpy`
- `scipy >= 1.9`（内置 HiGHS；`scipy.optimize.milp`）

不需要 PuLP/Gurobi。

## 数据与标定

- 44 个 POI、81 条路、63 个节点（44 POI + 19 中间节点），**单连通**；
- **只有 44 个 POI 可作为起点/终点**；中间节点只当路口；
- 时间标定：道扬书院 → 祥波书院 491.2 单位 ≈ 2 分钟，即 **245.6 坐标单位/分钟**；
- 时间步长：**0.2 分钟/步**（12 秒）；
- T 默认按分钟输入，脚本内部换算成整数步。

## 备注

- `happiness` 字段不进入目标；模型只用 `scenery`（或 `comfort`，由 `--scenery-mode` 决定）。
- 每人有两个独立权重：`ws`（风景）、`wc`（共处），不必相加为 1。
- 若 O/D 不同分量或最短距离 > T，脚本会直接报错，不会返回错误结果。
