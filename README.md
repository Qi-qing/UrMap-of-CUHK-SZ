# UrMap 校园导航 · 本地即时求解版

纯 HTML + CSS + 原生 JS，零后端、零第三方库，双击或静态服务器都能跑。
界面中 / EN 一键切换（右上角胶囊按钮，js/i18n.js 按 localStorage 记忆语言，
动态渲染的卡片/提示同样跟随；中文模式只显示中文，英文模式只显示英文）。

两种规划模式统一使用队友 v1.4 精确 DP 的浏览器版（js/routeHappiness.js）：
- 单人 Solo：任意两个 POI 即时求解，输出 (时间, 幸福度) Pareto 非支配前沿。
- 双人 Duo：时间扩展 DP（等待 + 共处 + 各自独立权重），路线卡有两组起终点，
  人2 预填学勤书院 → 音乐学院，可随时改选。

路网来自 data/graph.json（队友 245.6 单位/分钟标定，45 POI / 81 边），
画线几何严格取 data/paths.json 的人工精修线（不做自动补弯）。

## 本地预览
```bash
python -m http.server 8000
# 或 VSCode Live Server
```

## 使用
- 顶部高德式路线卡：点起点框 / 终点框搜索选点，选完自动规划；也可右键地图选点。
- 时间预算默认 60 min（队友标定后常见路线 25–55 min）。
- 结果窗内点卡片切换 Pareto 方案；「Fit route」入视野；「Clear」清场。
