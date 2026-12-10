# 起点/终点输入说明

## 0. 时间标定

- 参考点：**道扬书院 → 祥波书院 491.2，约 2 分钟**
- 换算：$491.2 / 2 = 245.6$ 坐标单位/分钟
- 时间步长：**0.2 分钟 = 12 秒 = 49.12 坐标单位**
- 因此 `model_instance.json` 里的 `time`、`T` 都是**整数步**；
  - 1 步 = 0.2 分钟
  - 150 步 = 30 分钟

标定检查：

| 边 | 长度 | 步数 | 分钟 |
|---|---|---|---|
| 道扬→祥波 | 491.2 | 10 | 2.00 |

## 1. 改配置文件

`urmap_extract/model_config.json`：

```json
{
  "paths_file": "paths_urmap2.json",
  "pois_file": "pois_urmap2.json",
  "units_per_min": 245.6,
  "time_step_min": 0.2,
  "snap_tol": 60,
  "T_unit": "min",

  "O1": "厚含书院",
  "D1": "图书馆",
  "O2": "学勤书院",
  "D2": "音乐学院",

  "T1": 30,
  "T2": 30,

  "ws1": 0.5, "wc1": 0.5,
  "ws2": 0.5, "wc2": 0.5,
  "scenery_mode": "scenery"
}
```

- **O/D**：POI 中文名或 `p` 编号；**只有 44 个 POI 可选**，中间节点（p48–p62 等）不能作为起点/终点。
- **ws_i / wc_i**：人 $i$ 的**风景权重 / 共处权重**，两人各自独立，不必相加为 1；
  - 若 `ws_i + wc_i = 1`，就等价于原来的 $\alpha_i$（`ws_i=α_i`, `wc_i=1-α_i`）；
  - 若只给 `alpha_i`，会自动转成 `ws_i=α_i`, `wc_i=1-α_i`。
- **happiness**：不进入目标，忽略；模型只用 `scenery`（或 `comfort`，由 `scenery_mode` 决定）。
- **T_unit**：
  - `"min"`（默认）：T 用分钟，30 → 150 步；
  - `"units"`：T 用坐标长度，按 245.6 单位/分钟换算；
- **snap_tol**：无名字路径的端点匹配容差，默认 60。
- **time_step_min**：0.2（默认）或 0.1（更细，N 翻倍）；
- **scenery_mode**：`scenery` / `comfort` / `split`。

## 2. 命令行覆盖

```bash
# 换起点/终点/时间（分钟）
python urmap_extract/prepare_instance.py \
  --O1 行政楼 --D1 东门 \
  --O2 学勤书院 --D2 音乐学院 \
  --T1 30 --T2 30 --T-unit min

# 更细的时间步长（0.1 分钟）
python urmap_extract/prepare_instance.py --time-step-min 0.1 --T1 30 --T2 30 --T-unit min

# 只换权重
python urmap_extract/prepare_instance.py --alpha1 0.9 --alpha2 0.2

# 两人用不同风景属性
python urmap_extract/prepare_instance.py --scenery-mode split
```

## 3. 查有哪些 POI

```bash
python urmap_extract/prepare_instance.py --list
```

## 4. 脚本会校验什么

1. O/D 是否在 44 个 POI 中；
2. O_i 与 D_i 是否在同一连通分量；
3. `dist(O_i, D_i) <= T_i`（统一换算成步），否则报错并给出实际距离；
4. 输出 `out/model_instance.json`：
   - `nodes`：63 个节点（44 POI + 19 中间节点）；
   - `edges`：81 条无向边，`time` 是整数步、`time_min` 是分钟、`length_units` 是原始长度；
   - `O`、`D`、`T`（步）、`w_s/w_c`；
   - `meta.dist_steps`、`meta.dist_min`；
   - `meta.units_per_min`、`meta.time_step_min`、`meta.units_per_step`。

## 5. 当前默认示例

| | O | D | 最短距离 | T | slack |
|---|---|---|---|---|---|
| 人 1 | 厚含书院 (p1) | 图书馆 (p20) | 100 步（20.0 min） | 150 步（30 min） | 50 步（10.0 min） |
| 人 2 | 学勤书院 (p5) | 音乐学院 (p10) | 70 步（14.0 min） | 150 步（30 min） | 80 步（16.0 min） |

- `O1-O2` 最短 19 步（3.8 min）；
- `D1-D2` 最短 49 步（9.8 min）；
- 两人在同一分量。

## 6. 规模

- 默认 0.2 分钟/步：$N=150$，63 节点、81 边 → 0-1 变量约 $2\times150\times(63+162)=67{,}500$（实际 64,740）；
- 若 `--time-step-min 0.1`：$N=300$，约 135,000 个 0-1 变量，更细但更大；
- 这个规模 HiGHS 可以处理；全状态 DP 仍然不可行。

## 7. 下一步

`model_instance.json` 就是 MILP 的输入。换 O/D 只需要重跑一次 `prepare_instance.py`，不用改求解器代码。

---

## 8. 单入口（推荐）

如果不想分两步，直接用 `route_happiness_run.py`：

```bash
python3 route_happiness_run.py \
  --O1 厚含书院 --D1 图书馆 --T1 30 --ws1 0.5 --wc1 0.5 \
  --O2 学勤书院 --D2 音乐学院 --T2 30 --ws2 0.5 --wc2 0.5
```

参数：

- `--O1/--D1/--T1/--ws1/--wc1`：人 1 的起点、终点、截止时间、风景权重、共处权重；
- `--O2/--D2/--T2/--ws2/--wc2`：人 2 的同上；
- `--T-unit min|units`：T 的单位，默认 `min`（分钟）；
- `--time-step-min`：时间步长，默认 0.2 分钟；
- `--scenery-mode scenery|comfort|split`；
- `--dry-run`：只建模打印规模，不求解；
- `--time-limit` / `--mip-gap`：求解时限与 gap。

输出：

- $H^*$、$H_1^*$、$H_2^*$；
- 两人的时间线（走哪条边、在哪等、等多久）；
- 共处区间；
- $S_1,S_2,C$；
- 同时写出 `model_instance.json`，便于复现。
