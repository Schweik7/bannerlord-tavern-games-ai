# 骑砍 2 酒馆板棋 AI 全集（Bannerlord Tavern Games AI）

> **License**: [MITNC-1.0 (MIT + NO CLAUDE)](./LICENSE) — `SPDX-License-Identifier: LicenseRef-MITNC-1.0`

收录《骑马与砍杀 2：霸主》（*Mount & Blade II: Bannerlord*）全部 **6 种文化酒馆板棋** 的独立离线 AI 引擎与单文件网页工具（双击 `index.html` 即用，内置 **Blob Web Worker** 多线程后台搜索，零环境依赖）。

所有规则均直接从游戏本体 `SandBox.dll` 的 `BoardGame*.cs` 类核对还原，避免与现实/比赛版规则混淆。

---

## 收录棋类与算法

| 文化 | 棋类 | 引擎 | 算法与实测 | 骑砍 2 关键官方规则 |
| :--- | :--- | :--- | :--- | :--- |
| 帝国 | **Tablut（板棋）** | `tablut-engine.js` | 迭代加深 Alpha-Beta + Zobrist TT + PVS + LMR（开局 1.5s **depth=6 / ~114 万 NPS**，对还原版酒馆 MCTS **8-0**） | 黑方 16 子先手；王座 `E5` 禁入禁穿；王也是**两侧夹击即死**；王走到**任意边缘格**白胜 |
| 斯特吉亚 | **Konane（跳棋）** | `konane-engine.js` | 深层 Alpha-Beta + Zobrist TT（开局 0.8s **depth=12 / 116 万节点**，对随机 **6/6**） | 6×6 棋盘、开局两步移子、**仅直线 1 跳或 2 跳** |
| 巴旦尼亚 | **BaghChal（羊狼棋）** | `baghchal-engine.js` | 深层 Alpha-Beta + Zobrist TT（开局 0.8s **depth=10 / ~360 万 NPS**） | 斜线仅存在于 `(x+y)%2===0` 节点；吃 5 羊虎胜，困死 4 虎羊胜 |
| 瓦兰迪亚 | **MuTorere（舞棋）** | `mu-torere-engine.js` | **逆向分析精确残局库**（0ms 遍历全部 `1,180` 可达状态，理论绝对不败） | **连续 4 黑 + 4 白**初始摆放；外圈子仅在邻接敌子时可进中枢 `0` |
| 阿塞莱 | **Seega（塞加）** | `seega-engine.js` | 智能布子启发 + 连吃/破僵/封线 Alpha-Beta | 预摆 2+2，每回合连放 2 子（禁放 C3）；**C3 免疫夹吃**；支持连吃奖励回合 |
| 库塞特 | **Puluc（普鲁克）** | `puluc-engine.js` | **精确概率 Expectiminimax**（4 棒概率 `1:25%, 2:37.5%, 3:25%, 4:6.25%, 5:6.25%`） | 俘虏整叠敌子后立刻掉头回营，回营永久消灭敌子 |

## 功能模式

* **🧭 酒馆辅助**：选择自己执哪一方，同步游戏走法即可自动画出推荐箭头、候选走法及评分/期望值，一键「执行推荐」。
* **🎮 人机对弈**：自由选择阵营与 AI 思考时间（`0.4s / 1s / 2s / 4s`），支持悔棋、重做与步数跳转。
* **👥 双人同屏**：本地对战与复盘。

## 使用方法

### 直接使用（零安装）
直接用浏览器双击打开 [index.html](index.html) 即可离线运行。

### 重新构建与运行测试
```bash
node build.js      # 将 6 个引擎与 ui-template.html 打包为单文件 index.html
node test-all.js   # 运行全部 5 款新棋类的规则单测、哈希校验与搜索基准
```

## 目录结构

```text
.
├── index.html              # 打包完成的 6 合 1 单文件成品
├── ui-template.html        # 统一界面模板
├── build.js                # 单文件打包脚本
├── test-all.js             # 自动化测试套件
├── tablut-engine.js        # 帝国 Tablut 引擎
├── konane-engine.js        # 斯特吉亚 Konane 引擎
├── baghchal-engine.js      # 巴旦尼亚 BaghChal 引擎
├── mu-torere-engine.js     # 瓦兰迪亚 MuTorere 逆向残局库引擎
├── seega-engine.js         # 阿塞莱 Seega 引擎
├── puluc-engine.js         # 库塞特 Puluc Expectiminimax 引擎
├── DESIGN_AND_ALGO.md      # 详细工作流程与 Tablut 算法设计文档
├── LICENSE                 # MITNC-1.0 (MIT + NO CLAUDE)
└── README.md
```

## 许可协议

本项目采用 **[MITNC-1.0 (MIT + NO CLAUDE License)](./LICENSE)**（`LicenseRef-MITNC-1.0`），基于 [the-shop/mitnc](https://github.com/the-shop/mitnc)。  
除协议第 2 条定义的受排除方（Anthropic, PBC 及其关联方与 AI 系统）外，任何个人或组织均可自由使用、修改、分发与商用；所有衍生作品须保留第 2 条限制。
