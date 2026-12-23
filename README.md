# PRISM RUSH · 棱镜狂潮

**2D 俯视角音乐弹幕射击游戏** —— Vite + Three.js 渲染与玩法 · Rust 曲库服务与音频分析 · CPUI 原生「音乐中枢」桌面界面。

自选歌曲、上传并管理自己的曲库、键鼠与手柄全面支持、四幕场景与多阶段 Boss 战、HDR/Bloom 霓虹光效，全部打包进一个双击即用的 Windows 桌面成品 `prism-rush.exe`。

![主菜单](docs/shots/menu.png)

---

## 目录

- [特性总览](#特性总览)
- [快速开始](#快速开始)
- [操作说明](#操作说明)
- [曲库与音频格式](#曲库与音频格式)
- [场景、首领与玩法](#场景首领与玩法)
- [界面截图](#界面截图)
- [架构与目录结构](#架构与目录结构)
- [HTTP API](#http-api)
- [环境变量](#环境变量)
- [构建、开发与发布](#构建开发与发布)
- [自动化测试与素材脚本](#自动化测试与素材脚本)
- [已知限制](#已知限制)

---

## 特性总览

| 模块 | 说明 |
| --- | --- |
| 🎵 自选歌曲 | 内置 4 首原创电子演示曲（`scripts/gen-music.mjs` 纯 JS 合成）＋ 任意导入自己的音乐；歌曲 BPM 驱动节拍脉冲、场景呼吸、光柱与部分弹幕节奏 |
| 📚 曲库管理 | **CPUI 音乐中枢**（Rust 原生窗口）与**游戏内曲库弹窗**双向管理：导入（多选 / 拖拽）、扫描文件夹（含按路径扫描）、搜索、筛选（全部 / 收藏 / 内置 / 用户）、试听、收藏、重命名、删除、BPM ±2 微调、落盘管理 |
| 🎧 多音频格式 | MP3 · WAV · FLAC · OGG · M4A · AAC · OPUS · WEBM · WMA · AIFF · MP4（Rust 端 `symphonia` + `lofty` 解析时长、标签、BPM 与 160 段波形） |
| ⌨️🖱️🎮 全面输入 | 键鼠：WASD/方向键移动、鼠标瞄准、左键/J 射击、Space/Shift 无敌冲刺、Q/E/1-2-3/滚轮切换三武器、F/右键超载、Esc/P 暂停；手柄：左摇杆/十字键、右摇杆瞄准、RT/A 射击、LT/B 冲刺、LB/RB 切武器、X/Y 超载、START/Back 暂停、菜单内十字键导航 + A 确认 + B 返回、震动反馈（可关闭） |
| 👑 Boss 战 | 四幕四位首领，每位三阶段（66% / 33% 血量切换），弹幕升级、阶段击破掉落治疗与能量；登场清屏、死亡慢动作、转场演出；支持「巡演 TOUR」（4 幕连战）与「直击首领 BOSS RUSH」；**Boss 为 3D 实体建模**（金属/晶体受光网格 + 自发光件 + 内部点光 + 倾斜陀螺环，见下文） |
| 🌈 绚丽画面 | Three.js WebGL + 后处理（UnrealBloom 泛光 + 曝光光强通道）HDR 辉光、粒子爆裂、拖尾、星云/网格/极光背景、全息棱镜主菜单；四个主题场景各配专属配色与弹幕 |
| 💡 光强度调节 | 设置面板 40–160 滑条（100 为默认，暂停菜单也可一键打开）：实时联动整帧曝光增益、UnrealBloom 泛光强度/阈值与首领内部点光，设置持久化 |
| ⚔️ 敌人血量 | 杂兵与精英血量相对初版**整体减半**（Boss 血量保持不变），节奏更爽快 |
| 🎚️ 三档难度 | 休闲 / 标准 / 狂潮，影响弹速、弹幕密度、受伤与得分倍率 |
| 📦 桌面成品 | 单 exe（编译期内嵌 `dist/` 前端与内置曲目，无外部依赖）；「音乐中枢」点击「开始巡演 / 直击首领」后，**在同一个 CPUI 窗口内**用内嵌 WebView2 视图直接载入并自动开局（不另开窗口） |
| 🌐 纯网页降级 | 没有 Rust 后端时（直接部署 `dist/` 或加 `?web=1`）自动降级为 Web 模式：曲库改用 IndexedDB 存储 |

---

## 快速开始

### 方式 A：运行成品（Windows）

1. 构建产物位于项目根目录：`prism-rush.exe` 与双击启动器 `PRISM RUSH.bat`（`npm run build` 生成，见[构建](#构建开发与发布)）。
2. 双击 `prism-rush.exe`（或 `PRISM RUSH.bat`）→ 打开 **PRISM RUSH · 音乐中枢**（CPUI 原生窗口），同时本地曲库服务监听 `127.0.0.1:47820`。
3. 在右侧卡片选择曲目、场景（星环 / 熔金 / 霓虹 / 翡翠）、难度（休闲 / 标准 / 狂潮），点击 **开始巡演** 或 **直击首领** → 游戏画面直接在**同一「音乐中枢」窗口内**载入并自动开局（全程只有一个窗口）。
4. 游戏中按 `F10`、或点击主菜单 / 暂停 / 结算页的 **返回音乐中枢** 按钮 → 隐藏游戏视图，回到音乐中枢界面，可继续选曲再出发；标题栏的 `×` 关闭窗口 → 整个进程与本地服务一并退出（即使正在游玩也会先关掉内嵌视图再退出）。

> 用户曲库数据位于程序目录下的 `data/`：`data/library/`（导入的音频副本）、`data/library.json`（索引与元数据）、`data/webview2/`（内嵌游戏视图的 WebView2 用户数据目录）、`data/browser-profile/`（仅在回退到外部浏览器窗口时使用）。

### 方式 B：从源码运行 / 开发

环境要求：

- **Node.js** ≥ 20（实测 v22.23）
- **Rust** ≥ 1.89（edition 2024，实测 rustc 1.93 / `x86_64-pc-windows-msvc`）
- **WebView2 Runtime**：Windows 11 自带，Windows 10 通常随 Edge 安装（内嵌游戏视图使用；缺失时自动回退到外部浏览器窗口）
- **浏览器（回退用）**：Microsoft Edge 或 Google Chrome（回退到独立 `--app` 窗口时由 CPUI 自动查找安装路径，也可用 `PRISM_BROWSER` 指定 exe）

```powershell
npm install            # 安装前端依赖（three、vite、playwright-core）
npm run build          # 构建前端 dist/ + release 原生壳，输出根目录 prism-rush.exe 与 PRISM RUSH.bat
npm start              # 启动成品（找不到 release exe 时自动回退到 npm run dev）
```

开发迭代：

```powershell
npm run dev            # 前端 vite build → cargo debug 构建 → 以 PRISM_STATIC_DIR=dist 启动 CPUI 音乐中枢
npm run dev -- --watch # 前端改用 vite build --watch 持续增量构建（保存即生效，刷新游戏窗口即可）
npm run dev:web        # 纯前端 Vite 开发服务器（http://127.0.0.1:5173，/api 代理到 127.0.0.1:47820）
```

> `PRISM_STATIC_DIR=dist` 让 Rust 端实时从磁盘读取前端产物：改前端代码后只需重新 `vite build`，不必重编译 Rust。需要同时提供 API 时，另开终端运行 `prism-rush.exe --serve`（仅启动本地服务，无界面）。

### 方式 C：纯网页（无 Rust 后端）

把 `dist/` 部署到任意静态服务器（或直接打开 `dist/index.html`）即可游玩：曲库退化为 Web 模式（内置 4 首 + IndexedDB 中导入的曲目），批量导入与文件夹扫描请使用桌面版。URL 加 `?web=1` 可强制 Web 模式。

---

## 操作说明

### 键盘 & 鼠标

| 输入 | 动作 |
| --- | --- |
| `W A S D` / `↑ ↓ ← →` | 移动 |
| 鼠标移动 | 瞄准 |
| 鼠标左键 / `J` | 持续射击（可长按） |
| `Space` / `Shift` | 无敌冲刺（0.17s 无敌，1.05s 冷却） |
| `Q` / `E` / `1` `2` `3` / 鼠标滚轮 | 切换武器 |
| `F` / 鼠标右键 | 超载爆发（能量满时） |
| `Esc` / `P` | 暂停 / 继续 |
| 菜单：方向键 / `Enter` / `Space` / `Esc` | 移动焦点 / 确认 / 确认 / 返回 |

### 手柄（Xbox / DualSense / Switch Pro，standard 映射）

| 输入 | 动作 |
| --- | --- |
| 左摇杆 / 十字键 | 移动（菜单中为焦点导航） |
| 右摇杆 | 瞄准（无输入时自动锁定最近目标） |
| `RT` / `A` | 持续射击 |
| `LT` / `B` | 无敌冲刺 |
| `LB` / `RB` | 切换武器 |
| `Y` / `X` | 超载爆发 |
| `START` / `Back` | 暂停 / 继续 |
| 菜单 | 十字键或左摇杆移动焦点 · `A` 确认 · `B` 返回 |
| 震动 | 受击、Boss 阶段切换、超载等事件触发（设置面板可关闭「手柄震动」） |

主菜单右下角显示手柄连接状态（`#gp-chip`，连接后显示手柄名称）；游戏内右上角同步显示。键盘/手柄可在菜单中混合使用。

---

## 曲库与音频格式

### 两个管理入口

- **CPUI 音乐中枢**（桌面版主窗口，Rust 原生渲染）：
  - 左列：搜索框、筛选（全部 / 收藏 / 内置 / 用户）、**导入音频**（系统文件对话框，可多选）、**扫描文件夹**、按路径扫描（粘贴或输入文件夹路径）、刷新；曲目行显示序号、标题、内置/我的徽标、艺术家·专辑、116px 波形、BPM、时长、格式徽标、★ 收藏、选用、✎ 重命名、🗑 删除；脚注汇总数量与支持的格式。
  - 右列：**当前曲目**卡（标题、波形、BPM −2/+2 微调、时长、格式/大小、来源、推荐场景、收藏/重命名/删除）＋ **出击设置**卡（场景、难度、开始巡演、直击首领）＋ **运行状态**卡（进度条、状态与日志：导入/扫描/启动记录）。
  - 底部：键鼠/手柄提示、曲库统计。
  - 关键交互：`选用` 设为当前曲目；`开始巡演` / `直击首领` 在**同一窗口内**以所选曲目、场景、难度载入内嵌 WebView2 游戏视图（`autostart=1` 自动开局，全程只有「音乐中枢」一个窗口）；重命名/删除为行内确认，不弹系统对话框。内嵌视图不可用（API 报告缺失 / 初始化失败）时自动回退到外部浏览器 `--app` 窗口，并弹出提示。
- **游戏内曲库弹窗**（主菜单「曲库管理」或右侧「更换曲目」）：列表 + 详情 + 波形画布，可导入本地文件（可多选，也支持把音频文件拖进窗口）、扫描文件夹、试听/停止、收藏、重命名、删除、选用并开局。

### 支持的格式

| 扩展名 | 入库 | Rust 解码分析（BPM/波形） | 浏览器播放 |
| --- | --- | --- | --- |
| `mp3` | ✅ | ✅ symphonia（mp3） | ✅ |
| `wav` | ✅ | ✅ symphonia（pcm） | ✅ |
| `flac` | ✅ | ✅ symphonia（flac） | ✅ |
| `ogg` / `oga` | ✅ | ✅ symphonia（vorbis / ogg） | ✅ |
| `m4a` / `aac` / `mp4` | ✅ | ✅ symphonia（aac / isomp4 / alac） | ✅ |
| `opus` / `webm` / `weba` | ✅ | 尽力（容器识别失败时回退） | ✅（Chromium 内核） |
| `wma` / `aif` / `aiff` | ✅ 入库并展示 | 失败时回退 120 BPM + 平直波形 | 取决于浏览器解码器，可能无法播放 |

- **元数据**：`lofty` 读取标题 / 艺术家 / 专辑 / 时长；缺失时用文件名与默认值补齐。
- **BPM**：`symphonia` 解码为单声道采样 → 能量通量起始包络 → 自相关周期估计（含 128 BPM 先验与 85–180 BPM 折叠），结果限定在 50–220 并保留 1 位小数；分析失败回退 120 BPM，可在 CPUI 详情卡用 `−2 / +2` 手动微调（`PATCH /api/songs/{id}` 的 `bpm` 字段）。
- **波形**：160 段 RMS 包络（`wave`），在 CPUI 列表/详情卡与游戏内曲库中绘制。
- **拖拽导入**：游戏窗口内把音频文件拖到页面上即可入队导入（桌面模式写入 `data/library/`；Web 模式存入 IndexedDB）。
- **去重**：按规范化源路径 / 文件哈希跳过已入库的曲目；扫描文件夹递归最多 6 层子目录、跳过隐藏文件。
- **内置曲目**只读：可在当前会话收藏/选用，但不可重命名、删除或改 BPM（UI 会给出提示）。

---

## 场景、首领与玩法

### 四个场景

| 幕 | 场景 | 场景主题 | 首领 | 首领称号 | 内置推荐曲 |
| --- | --- | --- | --- | --- | --- |
| 第 1 幕 | **星环回廊** `astral` | 深空观测站 · 失重环形回廊 | **星环守望者** ASTRAL SENTINEL | 千目星环 · 轨道裁决者 | 星环漫游 · 124 BPM · 0:47 |
| 第 2 幕 | **熔金熔炉** `solar` | 恒星铸炉 · 永昼熔金裂谷 | **日冕巨像** SOLAR COLOSSUS | 熔金之心 · 恒星铸炉 | 熔金脉冲 · 132 BPM · 0:44 |
| 第 3 幕 | **霓虹矩阵** `neon` | 赛博核心 · 永夜霓虹网格 | **霓虹九头蛇** NEON HYDRA | 矩阵病毒 · 九首协议 | 霓虹疾走 · 140 BPM · 0:41 |
| 第 4 幕 | **翡翠幻境** `emerald` | 原初花园 · 翡翠水晶圣所 | **棱镜圣母** PRISM EMPRESS | 万花之母 · 原初色谱 | 翡翠绽放 · 128 BPM · 0:45 |

每个场景有独立配色（背景星云/网格/极光、弹幕子弹色、光柱、Boss 形态与弹幕主题）。在 CPUI 或主菜单底部选择场景卡片即可作为巡演起点或直击目标。

### 模式与难度

- **巡演 TOUR**：从所选场景开始（或按所选曲目推荐场景），连续穿越四个场景并击败四位首领；场景间有转场演出。
- **直击首领 BOSS RUSH**：跳过杂兵，直接挑战所选场景的多阶段首领。
- **难度**：

| 难度 | 说明 |
| --- | --- |
| 休闲 `casual` | 弹速 −18% · 受伤 −35% · 得分 ×0.8 |
| 标准 `normal` | 原汁原味的节拍弹幕 |
| 狂潮 `hard` | 弹速 +16% · 弹幕更密 · 得分 ×1.5 |

### 核心机制

- **三武器**：`脉冲连发` 稳定输出 · `棱镜散射` 近距离爆发 · `光锥穿透` 贯穿 3 个目标、对 Boss 特攻（HUD 右下角显示当前武器与切换键位）。
- **超载 OVERDRIVE**：能量充满后启动 6.2 秒 —— 射速 ×1.8、伤害 ×1.35、得分 ×1.5，彩虹弹道 + 护盾增强。
- **无敌冲刺**：0.17s 无敌 + 1.05s 冷却，用于穿越弹幕缝隙。
- **擦弹 GRAZE**：子弹贴近机身而不命中时得分并积累超载槽。
- **连击**：3.6 秒内连续击破叠加倍率（最高 ×1.75，超载时再 ×1.5）。
- **Boss 三阶段**：血量 66% / 33% 切换阶段，弹幕升级；击破阶段掉落治疗并回复能量；首领登场时清屏，击破后慢动作演出并进入转场 / 结算（结算界面含得分、最高连击、击破数、擦弹、命中率、通关进度、用时、难度与评级）。
- **Boss 实体建模（3D）**：四位首领不再是 2D 霓虹贴片，而是由 Three.js 实体网格构成，正交俯视镜头下通过俯仰/微摆、前后遮挡与光影读出立体体积：
  - **星环守望者**：深蓝金属球体巨眼（镶边眼球 + 可转动虹膜 / 竖瞳，视线追随玩家）+ 三层不同倾角的陀螺星环（外环镀铬 + 三枚八面体星钻、中环发光弧、内环金环）。
  - **日冕巨像**：七棱胸甲青铜巨人（熔金之心搏动 + 多面体头 + 发光目镜 + 日冕尖冠 + 肩甲 + 巨拳）+ 背后旋转日冕尖刺环 + 倾斜日冕金环 + 三枚熔核碎片。
  - **霓虹九头蛇**：六棱柱核心（发光六边形面 + 铬合金芯）+ 六条管状几何蛇颈（背脊发光条，各自独立摆动）+ 四棱锥蛇首（铬下颚、头冠、双眼）+ 倾斜光栅环与镀铬环。
  - **棱镜圣母**：八面体棱晶核心 + 两圈各 8 片四棱锥晶瓣（前后倾角不同）+ 背后萼叶 + 花蕊 + 倾斜光环与三枚轨道棱晶。
  - 材质：`MeshStandardMaterial` 受光照的金属 / 晶体（场景主光 + 随场景变色的轮廓光与补光）＋ HDR 自发光件（随节拍呼吸）＋ 首领内部 `PointLight`（随节拍脉动）；默认开启深度测试呈现真实前后遮挡，主体网格使用切面着色（`flatShading`）强化棱角与体积感。
- **光强度调节**：设置弹窗（主菜单「设置」或暂停菜单「设置 · 光强度」）第三行滑条 `光强度 LIGHT INTENSITY`，范围 40–160、步进 5，默认 100：
  - 整帧曝光增益（后处理 `ShaderPass`：40% → ×0.77、100% → ×1.0、160% → ×1.23，超 1 时带柔和高光压缩避免死白）；
  - UnrealBloom 泛光强度 `基础强度 × gain`、阈值随光强升高而降低（160% 时 0.45，40% 时 0.71），并随「画质 / 泛光」档位（极致 0.92 / 均衡 0.74 / 流畅 0.45）联动；
  - 自动持久化到 `localStorage`（`prism-rush-settings.light`）；暂停面板新增「设置 · 光强度」按钮，暂停中也能实时拖动预览。
- **敌人血量减半**：`ENEMY_TYPES` 七种杂兵 / 精英血量整体减半（`drifter` 24→12 · `orbiter` 44→22 · `weaver` 28→14 · `splitter` 62→31 · `mite` 11→5.5 · `charger` 34→17 · `elite` 135→67.5，最终按难度与幕次倍率四舍五入）；**Boss 血量保持原值**。

### URL 参数（游戏窗口 / 调试）

| 参数 | 说明 |
| --- | --- |
| `?desktop=1` | 以桌面模式 UI 启动（CPUI 拉起时自动附带） |
| `?song=<id>` | 预选曲目（内置 id 如 `neon-runner`，或用户曲目 id） |
| `?mode=tour\|boss` · `?scene=0..3` · `?difficulty=casual\|normal\|hard` | 预选模式 / 场景 / 难度 |
| `?autostart=1` | 加载完成后自动开局（CPUI 一键启动使用） |
| `?embed=1` | 内嵌在「音乐中枢」窗口的 WebView2 视图内运行（CPUI 内嵌启动时自动附带）：显示「返回音乐中枢（F10）」按钮并启用到中枢的退出通道；普通浏览器里该参数无效 |
| `?web=1` | 强制 Web 模式（IndexedDB 曲库） |
| `?god=1` · `?skipboss=1` | 调试：无敌 / 开局直接跳到 Boss |

---

## 界面截图

所有截图均为真实运行的画面（`docs/shots/`，由 `scripts/smoke-test.mjs` 与 `scripts/screenshot.mjs` 无头/有头截取）。

**主菜单**（全息棱镜吸引态 + 曲目卡 + 场景/难度选择）

![主菜单](docs/shots/menu.png)

**CPUI 音乐中枢**（左：曲库列表与波形；右：当前曲目 + 出击设置 + 运行状态）

![CPUI 音乐中枢](docs/shots/hub.png)

**游戏内曲库弹窗**

![游戏内曲库](docs/shots/library.png)

**战斗画面（第 3 幕 · 霓虹矩阵）与 Boss 战多阶段**

![战斗画面](docs/shots/play-neon.png)

![Boss 战 · 霓虹九头蛇](docs/shots/boss-neon.png)

![Boss 战 · 阶段二](docs/shots/boss-neon-p2.png)

**Boss 战 · 其余三位首领（3D 实体建模）**

![Boss 战 · 星环守望者](docs/shots/boss-astral.png)

![Boss 战 · 日冕巨像](docs/shots/boss-solar.png)

![Boss 战 · 棱镜圣母](docs/shots/boss-emerald.png)

**Boss 实体建模特写**（调试镜头放大并隐藏背景/子弹/HUD，仅展示模型本身）

![星环守望者 · 实体特写](docs/shots/boss-model-astral.png)

![日冕巨像 · 实体特写](docs/shots/boss-model-solar.png)

![霓虹九头蛇 · 实体特写](docs/shots/boss-model-neon.png)

![棱镜圣母 · 实体特写](docs/shots/boss-model-emerald.png)

**设置面板（光强度滑条）与光强度 40% / 160% 实机对比**

![设置面板](docs/shots/settings.png)

![光强度 40%](docs/shots/light-40.png)

![光强度 160%](docs/shots/light-160.png)

**场景转场与后续场景（第 4 幕 · 翡翠幻境）**

![场景转场](docs/shots/transition.png)

![第 4 幕 翡翠幻境](docs/shots/play-emerald.png)

**结算界面（胜利 / 阵亡）与暂停**

![胜利结算](docs/shots/result-victory.png)

![阵亡结算](docs/shots/result-defeat.png)

![暂停](docs/shots/pause.png)

---

## 架构与目录结构

```
┌───────────────────────────────┐        ┌──────────────────────────────────────────┐
│  前端 (Vite + Three.js)        │  HTTP  │  Rust 原生进程 prism-rush.exe             │
│  dist/ ← vite build           │◄──────►│  ├─ CPUI 0.4.3「音乐中枢」窗口 (hub.rs)    │
│  · 玩法 / 弹幕 / Boss / 后处理  │  /api  │  ├─ 内嵌游戏视图 WebView2 (embed.rs)       │
│  · 音频引擎 / 曲库前端          │ :47820 │  │   · 铺满同一窗口客户区的子视图（单窗口）  │
│  · 曲库弹窗 / 主菜单 / HUD      │        │  ├─ axum 本地服务 127.0.0.1:47820         │
└──────────────┬────────────────┘        │  │   · 曲库 API / 音频 Range 流 / 静态资源  │
               │  ←?embed=1 同一窗口内嵌   │  │   · 静态资源：release 内嵌 dist/（rust-embed）│
               └─────────────────────────│──►│  ├─ 音频分析 symphonia + lofty (analyze.rs)│
                                         │  └─ 浏览器启动器 --app= (launcher.rs，仅回退用)│
                                         └──────────────────────────────────────────┘
```

**单窗口内嵌流程**：点击「开始巡演 / 直击首领」→ `hub.rs` 取得 CPUI 主窗口 HWND，惰性创建 `embed.rs` 的 `GameView`（后台 STA 线程 `CoreWebView2Environment` / `Controller`，父窗口 = CPUI 主窗口，用户数据目录 `data/webview2`）→ 导航到 `…&embed=1` 的内嵌 URL → 视图铺满客户区并跟随窗口尺寸、聚焦；页面检测到内嵌环境（`?embed=1` 且 `window.chrome.webview` 可用）时给 `body` 加 `embedded` 类，并在主菜单 / 暂停 / 结算中显示「返回音乐中枢（F10）」按钮（普通浏览器中该按钮隐藏）。页面内点「返回音乐中枢」/ 按 `F10` → `postMessage({type:"hub-exit"})` → 视图隐藏并卸载（`about:blank`）→ 恢复音乐中枢界面。关闭主窗口时 `close_requested` 发异步关闭通知后立即放行，CPUI 走完标准关窗流程并退出进程。若 WebView2 不可用（非 Windows / 初始化失败 / 设置 `PRISM_EXTERNAL=1`）则回退到 `launcher.rs` 的 Edge/Chrome `--app` 独立窗口。

- **端口**：默认 `47820`，被占用时顺延尝试共 8 个端口；若默认端口已有同款后端（`/api/health` 返回 `service: prism-rush`）则直接复用。
- **数据目录解析**（`native/src/model.rs`）：`PRISM_DATA_DIR` → 否则从 exe 所在目录向上最多 5 层查找含 `package.json` + `public/music` 的项目根目录（找不到则用 exe 所在目录）→ `<root>/data`。
- **前端模式检测**（`src/library.js`）：`fetch('api/health')` 成功 → `desktop` 模式（Rust 曲库 API）；否则退化为 `web` 模式（IndexedDB）。

### 目录结构

```
prism-rush/
├─ index.html                 页面骨架：HUD / 主菜单 / 曲库 / 设置 / 操作说明 / 重命名 / 确认 / 暂停 / 结算
├─ src/
│  ├─ main.js                 应用状态机：主菜单、弹窗与焦点导航、曲库交互、启动流程、window.__PRISM__ 调试接口
│  ├─ library.js              曲库前端（desktop: Rust API + 拖拽导入；web: IndexedDB）
│  ├─ style.css               界面样式（霓虹玻璃拟态 + 动效）
│  ├─ audio/engine.js         音频引擎：解码、BPM 相位与节拍事件、失焦/暂停处理
│  └─ game/
│     ├─ game.js              Three.js 场景、玩家/敌机/弹幕/波次/Boss/粒子/后处理/结算数据
│     ├─ scenes.js            四场景与首领配置、三难度、三武器
│     ├─ patterns.js          弹幕模式库
│     ├─ fx.js                粒子、拖尾、辉光等特效
│     └─ input.js             键鼠 + 手柄（Gamepad API）统一输入抽象（边沿检测、死区、震动）
├─ public/music/              内置 4 首演示曲（WAV）+ manifest.json（scripts/gen-music.mjs 生成）
├─ native/                    Rust crate `prism-rush`（CPUI 音乐中枢 + 曲库服务，见 Cargo.toml）
│  ├─ src/main.rs             入口：默认 CPUI；`--serve` / `--headless` 仅启动本地服务
│  ├─ src/hub.rs              CPUI 界面：曲库列表 / 当前曲目 / 出击设置 / 运行状态 / 导入扫描 / 重命名删除 / 内嵌游戏视图调度
│  ├─ src/embed.rs            内嵌游戏视图：后台 STA 线程创建 WebView2 环境与控制器（父窗口 = 音乐中枢），跟随尺寸、聚焦、退出通知、关闭
│  ├─ src/server.rs           axum 路由、曲库存取、导入/扫描/更新/删除、Range 音频流、静态资源
│  ├─ src/analyze.rs          音频解码分析：BPM 估计、160 段波形、元数据
│  ├─ src/launcher.rs         查找 Edge/Chrome/Brave 等并以 `--app=<url>` 应用窗口启动游戏（仅内嵌不可用时的回退路径；含 `embedded_game_url`）
│  └─ src/model.rs            Song/Manifest 模型、路径解析、内置曲目清单
├─ scripts/
│  ├─ gen-music.mjs           纯 JS 合成 4 首内置 WAV 与 manifest.json
│  ├─ dev.mjs                 开发模式（vite build → cargo debug → PRISM_STATIC_DIR 启动 CPUI）
│  ├─ build-native.mjs        release 构建 + 复制 prism-rush.exe 到根目录 + 生成 PRISM RUSH.bat
│  ├─ launch.mjs              npm start：启动成品（无成品时回退 dev）
│  ├─ screenshot.mjs          无头浏览器截图（README 素材/视觉回归）
│  └─ smoke-test.mjs          自动冒烟测试（desktop / gamepad / web 三套件）
├─ docs/
│  ├─ shots/                  界面与战斗截图
│  └─ smoke-report.json       最近一次冒烟测试报告
├─ dist/                      前端构建产物（release 编译时被 rust-embed 内嵌进 exe）
├─ data/                      运行期数据（首次运行自动创建：library/、library.json、browser-profile/）
├─ prism-rush.exe             成品可执行文件（npm run build 生成，内嵌 dist/）
└─ PRISM RUSH.bat             Windows 双击启动器
```

---

## HTTP API

本地服务默认监听 `http://127.0.0.1:47820`（仅回环地址）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 健康检查：`{ ok, service:"prism-rush", name, version, mode, port, dataDir, songs, builtin, userSongs }` |
| `GET` | `/api/songs` | 曲库列表：`{ songs: [内置…用户…], builtin, userSongs }`（每首含 `id/title/artist/album/duration/format/size/bpm/offsetBeats/source/favorite/wave/scene/desc/file`） |
| `POST` | `/api/songs/import` | `multipart/form-data` 上传音频（一个或多个 `file` 字段）：入库 + 分析，返回新增的曲目与跳过数 |
| `POST` | `/api/songs/scan` | `{ "dir": "D:\\Music" }` 递归扫描文件夹（≤6 层、跳过隐藏文件、按路径去重），返回 `added / skipped / errors` |
| `PATCH` | `/api/songs/{id}` | 修改用户曲目：`title`、`artist`、`album`、`favorite`、`bpm`（50–220）、`offsetBeats`（−16..16）、`scene`；内置曲目返回 400 |
| `DELETE` | `/api/songs/{id}` | 删除用户曲目（含 `data/library/` 下音频文件）；内置曲目返回 400 |
| `GET` | `/api/songs/{id}/audio` | 音频流（支持 `Range` 分段请求；内置曲取自内嵌 dist，用户曲取自 `data/library/`） |
| `GET` | `/*` | 前端静态资源（`PRISM_STATIC_DIR` 设置时读磁盘，否则读内嵌 `dist/`；SPA 回退到 `index.html`） |

---

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `PRISM_DATA_DIR` | 覆盖运行期数据目录（默认 `<项目根>/data`） |
| `PRISM_STATIC_DIR` | 前端静态资源目录（开发时直读 `dist/`，改前端无需重编译 Rust） |
| `PRISM_BROWSER` | 指定回退到外部窗口时所用浏览器 exe 的完整路径（优先于自动查找） |
| `PRISM_EXTERNAL` | 设为 `1` / `true`：强制跳过内嵌 WebView2 视图，始终用外部浏览器 `--app` 窗口打开游戏（调试/对比用） |
| `PRISM_WEBVIEW_DEBUG` | 设为端口号（如 `9223`）：给内嵌 WebView2 开启远程调试端口（自动化验证用，勿日常开启） |
| `PRISM_AUTOLAUNCH` | 设为 `tour` / `boss`：音乐中枢首帧自动拉起一次内嵌游戏（自动化验证用） |
| `PRISM_URL` | 测试/截图脚本的目标地址（默认 `http://127.0.0.1:47820/`） |
| `BROWSER_PATH` | 测试/截图脚本指定 Chromium 内核浏览器（默认自动查找 Edge / Chrome） |
| `GPU=0` · `HEADFUL=1` | 强制软件渲染（SwiftShader）· 有界面模式运行测试/截图 |
| `SMOKE_SHOTS=0` | 冒烟测试不截图（跳过 `docs/shots/*.png` 写入） |
| `OUT` / `OUT_DIR` · `EVAL` · `WAIT2` | `screenshot.mjs`：输出路径 · 截图前执行的 JS · 二次等待毫秒数 |
| `TEMP` / `TMP` · `CARGO_HOME` | 构建脚本会统一指向项目内 `.tmp/` 与 `.cache/cargo`（存在时），不向系统盘写临时文件 |

---

## 构建、开发与发布

| 命令 | 说明 |
| --- | --- |
| `npm install` | 安装前端依赖 |
| `npm run dev` | 开发模式：`vite build` → `cargo build`（debug）→ 以 `PRISM_STATIC_DIR=dist` 启动 CPUI 音乐中枢 |
| `npm run dev -- --watch` | 同上，前端改为 `vite build --watch` 持续增量构建 |
| `npm run dev -- --skip-build` | 跳过构建，直接启动已编译好的 debug exe |
| `npm run dev:web` | 纯前端 Vite 开发服务器（`http://127.0.0.1:5173`，`/api` 代理到 `47820`） |
| `npm run build:web` | 仅构建前端 → `dist/` |
| `npm run build:native` | 仅构建 Rust release 壳（`--debug` 构建 debug 版；`--skip-web` 跳过 dist 缺失检查）→ 复制 `prism-rush.exe` 到根目录 + 生成 `PRISM RUSH.bat` |
| `npm run build` | `build:web` + `build:native`（完整发布，首次约 1~3 分钟） |
| `npm start` | 启动根目录 `prism-rush.exe`（没有则回退 `npm run dev`） |
| `npm run music` | 重新合成 4 首内置演示曲（`public/music/*.wav` + `manifest.json`） |
| `npm run shot -- <tag> [query] [waitMs] [w] [h] [baseUrl]` | 无头浏览器截图到 `docs/shots/<tag>.png` |
| `npm test` | 自动冒烟测试（需先启动本地服务，见下） |

**release 构建细节**（`native/Cargo.toml`）：`opt-level = 3`、`lto = "thin"`、`codegen-units = 4`、`strip = true`、`panic = "abort"`，Windows 下 `#![windows_subsystem = "windows"]` 不弹控制台窗口。前端 `dist/` 通过 `rust-embed`（`#[folder = "../dist/"]`）整体内嵌进 exe，内置曲目清单在编译期 `include_str!` 进二进制，因此成品 exe 可独立运行。

> 若在本机构建时 `cargo` 不在 PATH 中，`scripts/build-native.mjs` / `scripts/dev.mjs` 会自动尝试 `%USERPROFILE%\.cargo\bin\cargo.exe`；也可通过环境变量 `CARGO` 指定。若根目录 `prism-rush.exe` 正在运行，请先关闭再重新构建（否则复制会失败并给出提示）。

---

## 自动化测试与素材脚本

### 冒烟测试 `scripts/smoke-test.mjs`

使用 `playwright-core` 驱动本机 Edge/Chrome（真实 GPU，失败回退 SwiftShader），覆盖三套件并写出 `docs/smoke-report.json`：

| 套件 | 运行方式 | 覆盖内容（近期记录：desktop 46 项 / gamepad 13 项 / web 8 项） |
| --- | --- | --- |
| `desktop` | `?desktop=1` | 主菜单断言（4 内置曲、4 场景卡、3 难度、曲目列表）→ 场景/难度/曲目切换 → 键盘焦点导航 → 曲库弹窗（行点击、收藏、试听/停止）→ 开局（玩家可见）→ W 移动、鼠标射击与瞄准、数字键切武器、Space 冲刺、F 超载、P 暂停/恢复 → 跳 Boss（登场、开火、阶段 2、掉血、击杀、慢动作、转场、进入第 4 幕）→ 直击 Boss 胜利结算 → 阵亡结算 → 重开 → 场景 0/1 Boss 截图 → 控制台无错误 |
| `gamepad` | `?desktop=1` + 注入的虚拟手柄（Xbox Wireless Controller，standard 映射，含 `vibrationActuator` 计数） | 手柄连接状态与名称显示、十字键菜单导航、A 确认开局、左摇杆移动、RT 射击、右摇杆瞄准、RB 切武器、LT 冲刺、A 游戏内射击、START 暂停/恢复、震动触发 |
| `web` | `?web=1`（无后端降级模式） | 文件选择导入音频 → 解码入库（`neon_runner · 140 BPM · 41.7s · wave=160`）→ 重命名 → 收藏 → 选用并开局（blob: 音频 URL）→ 返回主菜单 → 删除（二次确认）→ 关闭弹窗 |

```powershell
# 终端 A：以测试数据目录启动无界面本地服务（跑完 Ctrl+C 结束）
$env:PRISM_DATA_DIR = "$PWD\.tmp\test-data"; $env:PRISM_STATIC_DIR = "$PWD\dist"
.\prism-rush.exe --serve

# 终端 B：运行测试
npm test                          # 三套件全跑（desktop ≈ 110s，gamepad ≈ 10s，web ≈ 30s）
npm test -- --only=desktop        # 或 --only=gamepad / --only=web
npm test -- --no-shots            # 不写 docs/shots/*.png
npm test -- http://127.0.0.1:47820/   # 指定服务地址
```

- 测试脚本的通用环境变量：`PRISM_URL`、`BROWSER_PATH`、`GPU=0`、`HEADFUL=1`、`SMOKE_SHOTS=0`。
- `docs/smoke-report.json` 只保留最近一次运行的结果；三套件中 `web` 套件会向测试数据目录写入一首导入曲。

### 截图 `scripts/screenshot.mjs`

```powershell
npm run shot -- menu "menu" 3500 1600 960                        # 主菜单
npm run shot -- play-neon "?desktop=1&scene=2&autostart=1" 6000 1600 960
$env:EVAL = "window.__PRISM__.skipToBoss()"; npm run shot -- boss-neon "?desktop=1&scene=2&autostart=1" 5000 1600 960
```

### 页面调试接口 `window.__PRISM__`

`game`、`input`、`library`、`app`、`SCENES`、`WEAPONS`、`DIFFICULTIES`，以及 `start(mode)`、`select(id)`、`setScene(i)`、`setDifficulty(id)`、`god(v)`、`skipToBoss()`、`killBoss()`、`damageBoss(n)`、`addScore(n)`、`setLight(percent)`（光强度 40–160，100 默认，等价于拖动设置里的滑条并持久化）、`openLibrary()`、`exitToHub()`（内嵌模式：请求返回音乐中枢）、`embedded`（是否运行在内嵌视图中）、`version`（测试脚本即基于此驱动完整流程）。

> 也可直接通过 `__PRISM__.game.setLight(gain)`（0.4–1.6）以及 `game.lightGain` / `game.bloomPass.strength` / `game.lightPass.uniforms.uGain.value` 观察光强度管线数值。

---

## 已知限制

- **平台**：主要面向 Windows 10/11 构建与验证（CPUI 原生窗口 + 同窗口内嵌 WebView2 游戏视图）；macOS / Linux 无 WebView2，内嵌不可用时会回退到 `launcher.rs` 的外部浏览器 `--app` 分支，但未实机验证。
- **浏览器解码能力**：`WMA` / `AIFF` 等格式可被入库与管理，但能否播放取决于浏览器/系统解码器；如遇无法播放，请改用 MP3 / WAV / FLAC / OGG / M4A / AAC。
- **自动播放策略**：内嵌视图与回退窗口都附带 `--autoplay-policy=no-user-gesture-required`，自动开局即可出声；在普通浏览器标签页里打开时，若被静音，点击一下页面或按任意键即可解锁音频。
- **Vite 开发服务器**：个别环境（如本机）下 `vite` dev server 的依赖预构建可能卡住，此时请使用 `npm run dev`（`vite build` + `PRISM_STATIC_DIR` 实时读盘）或 `npm run dev -- --watch`。
- **曲库规模**：文件夹扫描单次有文件数上限并跳过隐藏文件与超过 6 层深度的子目录；超大曲库的 BPM 分析在后台线程逐个进行，界面保持可操作。
- **内置曲目**：只读（收藏/选用仅当前会话生效），不会写入 `data/library.json`。
- **单窗口与回退**：正常路径下游戏画面内嵌在「音乐中枢」同一窗口，全程只有一个窗口、一个 `prism-rush.exe` 进程；按 `F10` / 「返回音乐中枢」回到中枢界面。仅当 WebView2 不可用或设置 `PRISM_EXTERNAL=1` 时才回退到外部 Edge/Chrome `--app` 窗口（独立 `data/browser-profile` 配置目录，此时游戏窗口是独立浏览器进程，关闭音乐中枢不会关闭游戏窗口）。