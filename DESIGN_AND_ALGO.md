# 骑砍 2 帝国板棋（Tablut）AI — 工作流程与算法设计文档

> **项目目录**：`D:\0-code\10-others\MandB\tablut-ai\`  
> **线上地址**：https://portal.psyventures.cn/tablut/  
> **核心定位**：规则 100% 对齐《骑马与砍杀 2：霸主》`SandBox.dll` 的零依赖单文件板棋 AI（兼顾酒馆赢钱辅助与休闲人机对弈）。

---

## 一、完整工作流程

```mermaid
flowchart TD
    A["1. 调研 GitHub 开源方案"] --> B{"是否有开箱即用<br/>且对齐骑砍2规则的辅助工具?"}
    B -- "仅算法仓库, 无直接辅助工具" --> C["2. 技术路线决策"]
    C --> D["选择 Alpha-Beta 剪枝<br/>(零训练 / 秒级响应 / 碾压酒馆AI)"]
    D --> E["3. 定位本机 SandBox.dll<br/>反编译提取官方源码"]
    E --> F["核对精确规则:<br/>BoardGameTablut.cs"]
    E --> G["剖析原版 AI:<br/>BoardGameAITablut.cs<br/>TreeNodeTablut.cs"]
    F --> H["4. 实现纯 JS 核心引擎<br/>tablut-engine.js"]
    G --> H
    H --> I["5. 自动化验证与基准测试<br/>test.js"]
    I --> I1["精确规则单测"]
    I --> I2["Zobrist Hash / Undo 一致性"]
    I --> I3["1步杀王/逃生战术测试"]
    I --> I4["对抗还原版酒馆 MCTS AI (8-0)"]
    I --> J["6. 构建单文件 Web UI<br/>ui-template.html + build.js -> index.html"]
    J --> K["7. 静态部署至 VPS<br/>/var/www/portal/tablut/index.html"]
```

### 各阶段说明

1. **开源调研**
   - 检索 GitHub 上与骑砍 2 六种酒馆棋相关的仓库（`tianchucai/Bannerlord-Board-Games`、`Pyrus-ussuriensis/AlphaZero_Tablut`、`AQUIN0S/konane-engine`、`Rparmar01/Tablut` 等）。
   - 结论：有若干算法/小程序实现，但**不同仓库的细节规则存在分歧**（例如士兵能否穿过空王座），且没有开箱即用的辅助工具。
2. **技术路线选择（AB 剪枝 vs 深度学习）**
   - 目标是稳赢骑砍 2 酒馆 AI，而非逼近博弈论完全解。
   - **Alpha-Beta 剪枝 + 工程优化**无需训练、无 GPU/PyTorch 依赖、响应迅速、可直接跑在浏览器 Web Worker 里，是性价比最高的方案。
3. **从游戏本体提取真值规则**
   - 定位本机安装路径：  
     `D:\Program Files (x86)\Steam\steamapps\common\Mount & Blade II Bannerlord\Modules\SandBox\bin\Win64_Shipping_Client\SandBox.dll`
   - 使用 `ilspycmd` 反编译三个关键类：
     - `SandBox.BoardGames.BoardGameTablut`（精确规则）
     - `SandBox.BoardGames.AI.BoardGameAITablut`（难度参数）
     - `SandBox.BoardGames.AI.TreeNodeTablut`（搜索算法）
4. **引擎开发**（[tablut-engine.js](file:///D:/0-code/10-others/MandB/tablut-ai/tablut-engine.js)）
   - 采用 UMD 模块写法，同时兼容 Node.js 测试与浏览器 Web Worker。
5. **测试与压测**（[test.js](file:///D:/0-code/10-others/MandB/tablut-ai/test.js)）
   - 验证全部精确规则、Zobrist 哈希增量更新与回溯一致性、战术杀招检测。
   - 还原官方 `TreeNodeTablut` 作为基准对手，实测胜率。
6. **界面设计与单文件打包**（[ui-template.html](file:///D:/0-code/10-others/MandB/tablut-ai/ui-template.html)、[build.js](file:///D:/0-code/10-others/MandB/tablut-ai/build.js)）
   - 将 `tablut-engine.js` 内联注入 `index.html`，通过 **Blob Web Worker** 在后台线程搜索，双击 `index.html` 即可离线运行，无需本地服务器。
7. **VPS 部署**
   - 上传单文件成品至 `39.99.245.245` 的 `/var/www/portal/tablut/index.html`，直接复用现有 `portal.psyventures.cn` 的 Nginx + Let's Encrypt HTTPS 站点，**零配置改动、零重启风险**。

---

## 二、《骑砍 2》官方 Tablut 精确规则（与常见误区对比）

以下规则均直接对照反编译得到的 `BoardGameTablut.cs`：

| 规则项 | 骑砍 2 官方实现（本引擎对齐） | 常见互联网/比赛版误区 |
| :--- | :--- | :--- |
| **棋盘与中心** | 9×9 棋盘，中心王座为 `(4,4)`（`E5`） | — |
| **先手与子力** | 黑方（进攻）16 子**固定先手**；白方（防守）8 兵 + 1 王 | 部分版本白先或称呼相反 |
| **王座通行** | **任何棋子（含王与士兵）都不能停在或穿过 `E5`** | 有的仓库误写为士兵可穿过空王座 |
| **普通吃子** | 主动走子将敌子夹在**己子-己子**或**己子-空王座**之间即吃掉 | 主动走入敌方夹缝**不会**自杀 |
| **王座砧板** | **空王座**对黑白双方都视作敌对砧板；王在王座上时王座非空，黑方不可借其夹杀邻兵 | — |
| **吃王条件** | **与普通士兵完全相同，两侧夹击即吃王**（哪怕王仍在王座上） | 经典 Hnefatafl 常要求四面合围 |
| **白方胜利** | 白王走到**任意边缘格**（`x==0/8` 或 `y==0/8`）即胜 | 比赛版常限定只能逃到 4 个角落 |
| **无子可动** | 轮到某一方走棋且无合法步时判该方负 | — |

> **原版 AI 的额外 Bug**：`BoardGameTablut.GetWinningMoveIfPresent` 中有一处循环条件写成了 `for (int k = num9; k < num9; k++)`，导致游戏 AI 会漏掉特定方向的 1 步杀王机会。本引擎的 `findKingCaptureInOne` 已完整覆盖四个方向，无此缺陷。

---

## 三、原版酒馆 AI 的弱点分析

从 `BoardGameAITablut.cs` 与 `TreeNodeTablut.cs` 可以看到，游戏内置 AI 是一个**不带局面评估函数的浅层随机模拟 MCTS**：

| 难度档 | 最大展开深度 `MaxDepth` | 模拟采样数 `_sampleCount` | UCT 常数 |
| :--- | :---: | :---: | :---: |
| Easy (0) | 3 | 30,000 | 1.5 |
| Normal (1) | 4 | 47,000 | 1.5 |
| Hard (2) | 5 | 64,000 | 1.5 |

它的核心短板：
1. **无启发式评估**：叶节点全靠随机走子到终局（除了 1 步直接赢棋检测），战术噪音很大。
2. **树深浅、无全局置换表**：面对提前 2~3 步布置的双向逃逸（Fork）或合围陷阱时几乎看不见。
3. **无杀王/护王组合搜索**：容易在开局 6~20 步内就被更深的确定性搜索击穿。

---

## 四、自研 Alpha-Beta 引擎核心算法逻辑

代码位于 [tablut-engine.js](file:///D:/0-code/10-others/MandB/tablut-ai/tablut-engine.js)，核心模块如下：

### 1. 棋盘表示与零 GC 状态更新

- 棋盘使用扁平 `Uint8Array(81)`，`idx = y * 9 + x`：
  - `0 = EMPTY`，`1 = BLACK`（进攻），`2 = WHITE`（防守兵），`3 = KING`（白王）。
- 维护增量状态字段：`blackCount`、`whiteCount`、`kingIdx`、`turn`、`hashHi`、`hashLo`。
- **走法编码**：单个 32 位整数 `mv = from | (to << 7)`。
- **可逆 `doMove` / `undoMove`**：每层递归预分配 `capIdx` 与 `capPiece`（每步最多吃 4 子），返回 `undoToken = (capCount << 8) | (oldKingIdx + 1)`，搜索全程零对象分配、零数组克隆，这是纯 JS 能跑到 **~114 万 NPS** 的关键。

### 2. 双 32 位 Zobrist 哈希与置换表（TT）

- 使用确定性 PRNG（Mulberry32）为 `piece × cell` 与行棋方各生成高/低 32 位随机键（`Z_PIECE_HI` / `Z_PIECE_LO`），避开 JS `BigInt` 的装箱开销。
- 置换表容量：`TT_SIZE = 1 << 20`（**1,048,576 条目**），全部用定长 TypedArray 存储：
  - `ttKeyHi`, `ttKeyLo`, `ttScore`, `ttMove`, `ttDepth`, `ttFlag`, `ttGen`
- 标志位：
  - `TT_FLAG_EXACT (1)`：精确分
  - `TT_FLAG_LOWER (2)`：fail-high 下界（`>= beta`）
  - `TT_FLAG_UPPER (3)`：fail-low 上界（`<= alpha`）
- 替换策略：不同局面、新搜索代次（`gen`）、更深深度或精确分时覆盖；杀棋分数按 `ply` 做距离归一化存储与取出，确保优先选择**最快杀招**。

### 3. 搜索框架

```text
Iterative Deepening (depth = 1 .. maxDepth, 默认限时 2000ms)
  ├── 根节点先调用 findImmediateWin()：若 1 步可达胜局直接返回
  ├── 每层对 rootMoves 做 PVS + Alpha-Beta 搜索
  ├── 按得分重新排序 rootMoves，为下一层提供最优 PV 起点
  ├── 每 2048 节点检查一次时间截止 (deadline)
  ├── 若已找到必胜杀招 (score >= MATE_SCORE - 100) 立即提前结束
  └── 若已耗时 > 65% 时间预算且 depth >= 3，不再开启下一层（避免超时浪费）
```

在 `negamax(pos, depth, alpha, beta, ply)` 内部：
1. **终局判断**：王被吃 / 王到边缘 / 无子可走。
2. **重复局面惩罚**：检查 `repMap`，避免重复兜圈（实局中出现 2 次以上返回 `-50`；根节点对已走过的局面额外减去 `cnt * 40`）。
3. **精确 1 步终局短路**：
   - 白方回合若 `countKingEscapeRays > 0` → 直接返回 `MATE_SCORE - (ply + 1)`。
   - 黑方回合若 `findKingCaptureInOne !== null` → 直接返回 `MATE_SCORE - (ply + 1)`。
4. **置换表探测**：若 `ply > 0` 且命中满足深度与界限条件则直接剪枝返回；同时提取 `ttMove` 用于走法排序。
5. **走法排序**（懒选择排序 `pickNextMove`，早剪枝时免全排序）：
   1. `ttMove`（权重 `10,000,000`）
   2. 王直接上边格（`9,000,000`）
   3. 吃子走法（`5,000,000 + capPotential`，杀王为 `+100,000`、吃兵为 `+1,200`）
   4. Killer 杀手走法 `killers1` / `killers2`（`2,000,000` / `1,900,000`）
   5. History 历史启发 `history[from * 81 + to]`（截断时 `+= depth * depth`，每轮搜索右移衰减 `>>= 1`）
   6. 位置与战术偏置：白方偏好王靠近边格；黑方偏好切入王所在行列（`+180`）和贴身围王（`+260`）。
6. **PVS（主变搜索）+ 轻度 LMR（后期降深）**：
   - 首选走法用完整 `[alpha, beta]` 窗口搜索。
   - 后续走法先用零窗口 `[-alpha - 1, -alpha]` 试探；若 `depth >= 3`、`i >= 12`、非吃子且非王移动，则降深 `1` 层（`i >= 28` 降深 `2` 层）。
   - 若零窗口试探突破 `alpha`，再用完整窗口重搜确认。

### 4. 局面评估函数 `evaluate(pos)`

内部先从**白方（防守方）视角**计算 `score`（正数=白优，负数=黑优），最后若当前轮到黑方则取反，再加 `+12` 的先手行棋微调：

| 评估维度 | 权重/规则（对照源码真实数值） | 设计意图 |
| :--- | :--- | :--- |
| **子力差** | `whiteCount × 220 - blackCount × 125` | 反映初始 8:16 不对称平衡，鼓励吃子 |
| **位置表 (PST)** | `KING_PST` / `WHITE_PST` / `BLACK_PST` | 黑方偏好外圈封锁格与菱形防线；白方偏好中路支撑；王偏好靠外但非中心 |
| **逃逸射线威胁** | 轮到白方且 `>=1` 条直达边格线 → 立即判胜<br/>轮到黑方且 `>=2` 条线（无 1 步杀王）→ `+18000`<br/>轮到黑方且 `==1` 条线 → `+1400` | 识别必胜双线 Fork 与强迫黑方封堵的先手威胁 |
| **1 步被杀风险** | 轮到白方且无逃逸线，但黑方下步可 1 步杀王 → `-900` | 迫使白方优先避险护王 |
| **王的自由度** | `kingSpace × 18`；`0` 格 `-500`，`1` 格 `-180` | 鼓励白王保持机动、黑方挤压王的活动空间 |
| **王被夹击压力** | 每个相邻敌子/空王座 `-65`；王离开王座时，每个“一侧已封、另一侧空着”的双向夹杀口 `-210` | 专门针对骑砍 2 **两侧夹击吃王**规则 |
| **最少阻挡射线** | 四方向最少阻挡数 `minBlockers × (-45)`；仅有 1 枚阻挡子且无邻近威胁的方向 `+90` | 引导白王往薄弱面突破，同时让黑方优先堵死薄弱线 |
| **局部活跃度** | `(whiteMobility - blackMobility) × 4` | 计算棋子 1 格邻居空格数，鼓励展开子力 |
| **王周围兵力对比** | `(whiteNearKing - blackNearKing) × 14`（曼哈顿距离 `<= 3`） | 争夺王周边的战术控制权 |
| **黑方外圈密封度** | `min(topEdgeGuard, botEdgeGuard, leftEdgeGuard, rightEdgeGuard) × (-22)` | 防止黑方顾此失彼，鼓励四面保持均衡封锁 |
| **先手微调** | 当前行棋方 `+12` | 略微鼓励主动权 |

### 5. 前端线程隔离与主变提取

- 打包脚本 [build.js](file:///D:/0-code/10-others/MandB/tablut-ai/build.js) 将 `tablut-engine.js` 源码注入 `index.html` 的 `<script id="__engineSource">` 标签。
- 运行时用 `Blob` + `URL.createObjectURL` 启动独立 **Web Worker**，每完成一层迭代加深即向主线程推送 `progress` 消息，实时更新推荐箭头、评分条、主变（PV，从 TT 沿 `ttMove` 提取）与 Top 3 候选走法。
- 若浏览器环境限制 Blob Worker，自动回退到主线程 `fallbackAI`。

---

## 五、实测结果

在 Node.js 中运行 [test.js](file:///D:/0-code/10-others/MandB/tablut-ai/test.js)：

- **规则与哈希校验**：全部通过（涵盖王座禁入禁穿、空王座双向砧板、王在王座 2 子夹杀、占王座不可作砧板、任意边格逃生、不自杀、`doMove/undoMove` 逐字节与哈希还原）。
- **搜索性能**（开局 1.5s 预算）：
  - `depth = 6`
  - `nodes = 1,714,176`
  - `nps = 1,142,784`（约 **114 万节点/秒**）
- **对阵还原版酒馆 MCTS AI**（`MaxDepth=4`, `sampleCount=1500`，本引擎仅限时 `250ms`）：
  - 本引擎执黑：**4 胜 0 负**（17~19 步终局）
  - 本引擎执白：**4 胜 0 负**（6 步直接破局）
- **自博弈 d6 vs d6**（1.5s 限时）：
  - 前 30 步黑方连吃 3 名白兵，评分稳定压制至 `+2018`。

---

## 六、文件清单与后续扩展方向

| 文件 | 作用 |
| :--- | :--- |
| [index.html](file:///D:/0-code/10-others/MandB/tablut-ai/index.html) | 打包后的单文件成品（102.9 KB），双击即用 / 已部署至 VPS |
| [tablut-engine.js](file:///D:/0-code/10-others/MandB/tablut-ai/tablut-engine.js) | 核心规则、Zobrist TT、Alpha-Beta 引擎 |
| [ui-template.html](file:///D:/0-code/10-others/MandB/tablut-ai/ui-template.html) | Web 界面源码（酒馆辅助 / 人机对弈 / 双人同屏 / 摆盘编辑 / 90° 旋转） |
| [build.js](file:///D:/0-code/10-others/MandB/tablut-ai/build.js) | 将引擎与模板打包为单文件 `index.html` |
| [test.js](file:///D:/0-code/10-others/MandB/tablut-ai/test.js) | 规则单测、战术测试与 MCTS 对抗基准 |
| [DESIGN_AND_ALGO.md](file:///D:/0-code/10-others/MandB/tablut-ai/DESIGN_AND_ALGO.md) | 本文档 |

### 后续可扩展方向
1. **更强棋力**：增加静态/吃子搜索（Quiescence Search）与常见开局库，进一步消除水平线效应。
2. **其他 5 种酒馆棋**：同样可从 `SandBox.dll` 提取精确规则，用同一套架构扩展 `Konane`（斯特吉亚跳棋）、`Seega`（阿塞莱塞加）、`Bagh-Chal`（巴旦尼亚羊狼棋）、`Mu Torere`（瓦兰迪亚舞棋）、`Puluc`（库塞特普鲁克）。
3. **游戏内联机辅助**：若后续嫌手动同步麻烦，也可直接基于本引擎逻辑做成骑砍 2 C# Mod，实时读盘显示推荐走法。
