# RC5 / RC6 Windows 实机验收记录

- 被测版本：**dsh-live-status 1.2.0-rc.6**（源码包 `dsh-live-status-1.2.0-rc.6-source.zip`）
- 环境：Windows 11 + DSH 0.2.2-rc.5，profile `desktop`
- 时间：2026-12-10 21:24 起
- 安装方式：备份旧插件（`@local/live-status` 1.1.4）→ `dsh plugin remove` → `dsh plugin add <rc6 目录>` → 宿主重新挂载
- 采样方式：每 2 秒读取采集器落盘 JSON（`%LOCALAPPDATA%\dsh-live-status\sessions\<sid>.json`），另用日志事件分析工具挂起时长
- 未改动任何插件代码与台词；仅新增本记录文件

## 一、结论速览

| 验收项 | 结果 | 说明 |
|---|---|---|
| 动态工作状态 | ⚠️ 部分 | `pwsh` 可见（69 次中 30 次挂起 >3 秒）；读/写/改/搜几乎不可见（见 F2） |
| 真实下载进度 | ⚠️ 不达标 | 只显示「已观测 X（进度未知）」，无百分比/ETA（见 F3） |
| 前后台并行 | ✅ 通过 | 后台下载运行中，前台命令照常驱动状态，任务列表并存 |
| 多任务折叠 | ✅ 数据通过 / UI 未验 | 同时存在 7–15 个任务，运行/完成/失败分列；折叠交互需人工目测 |
| 动态独白 | ✅ 通过 | 采样到 5 种不同台词，随状态切换 |
| 连续失败与恢复 | ❌ 未恢复 | 失败后即使后续任务成功，本轮内健康仍为 `failed`（见 F4） |
| 等待阶段 | ✅ 通过 | `activityKind=waiting`、`actionName=ask_user_question` 持续 16 秒以上（见 F5 关于独白） |
| 「亿万鲸子，冲锋！」原始触发 | ❌ 不可达 | `subagent` 工具调用挂起 0.05 秒，采集器采不到 `collaborate`（见 F1） |

## 二、问题清单（含复现步骤与证据）

### F1（阻断）「亿万鲸子，冲锋！」永远不会出现

- **期望**：派子代理时显示 `collaborate` 与台词。
- **实际**：实测 2 次 `subagent` 工具调用，挂起时长 **0.0 秒 / 0.05 秒**，采集器 3 秒一轮，采不到 `runState=tool && actionName=subagent`。
- **证据**：
  ```
  subagent 调用次数: 2
    call_00_ET_5Y3mG3a  21:26:00 -> 21:26:00  挂起 0.0 秒
    call_00_MHgxT8Hbmk  21:26:24 -> 21:26:24  挂起 0.0 秒
  ```
  40 次 2 秒间隔采样中 `activityKind=collaborate` 出现 **0 次**。
- **复现**：任意会话里调用 `subagent`，同时每 1 秒读取状态 JSON，观察 `activityKind`。
- **建议方向**（不改代码，仅建议）：触发条件改为监听 `subagent/catalog` 事件（含 `childCreatedAt`）或「存在存活子代理」的运行时状态，而不是等待一个 0.05 秒的 tool 挂起。

### F2（中）「读取中 / 修改中 / 搜索中」几乎不可见

- 实测工具挂起时长中位数：`read` 0.01s、`write` 0.02s、`edit` 0.01s、`grep` 0.39s，`pwsh` 1.77s（30/69 超过 3 秒）。
- 采集周期 3 秒 → 读/写/改/搜基本不会出现在面板上，只有慢命令能看到「执行中」。
- **影响**：README 宣称的动态工作状态里，除执行/思考外多数是理论状态。
- **建议**：术语上区分「当前挂起动作」与「最近完成动作」，或对短动作做 N 秒残留显示。

### F3（中）真实下载进度显示为“未知”

- 8 MB 本地文件、`curl --limit-rate 120k`、绝对路径 `-o`：
  ```
  file: { name: dl2.bin, sizeBytes: 1290240, precise: false,
          deltaBytes: 409600, speedBps: 136442, lastGrowthAt: ... }
  health: { key: unknown, evidence: ["仅有文件长度观测，无法确认实际传输"] }
  ```
- 文件长度与速度能测到（136 KB/s ≈ 设定 120k），但面板按设计只显示「已观测」，不显示已下载/百分比。
- 宿主的 `JobView.progress` 在 pwsh 启动的 curl 场景下没有数值 → 进度条始终“未知”。
- **复现**：`curl -o <绝对路径> --limit-rate 120k <8MB 本地 URL>`（后台任务），观察 `file.precise=false`。

### F4（中）失败后不恢复

- 复现：同一轮内先让两个后台任务失败（`exit 3`、`exit 4`），再跑一个成功任务（`exit 0`）。
- 结果：健康持续 `failed`，证据反复列出「任务明确失败或停止」，独白持续「有后台任务失败，小鲸先把异常亮出来。」
- 原因（读 `health.mjs`）：`relevant` 包含「本轮内已结束」的任务，失败任务在本轮内不会被排除。
- 早期观察到一次 `failed → unknown`，原因是列表裁剪把失败任务挤出前 N 条，而非恢复逻辑。
- **建议**：失败证据加时效（如最近 2 分钟），或成功任务后衰减。

### F5（轻）等待时独白被失败语句压制

- 等待阶段 `activityKind=waiting` 正常，但 `speech` 仍是「有后台任务失败…」，因为台词优先级中 `healthKey==='failed'` 高于 `waiting`。
- 与 F4 同源；失败状态恢复后自然消失。

## 三、通过项的证据

**前后台并行 + 多任务**
```
21:25:14 | tool | execute | pwsh | ... | jobs=8(3run)
21:25:22 | tool | execute | pwsh | ... | jobs=8(3run)
```
后台下载与前台命令同时存在，任务数 7–15 之间波动，运行/完成/失败分列。

**动态独白**（5 种，随状态切换）
```
脑瓜正在整理思路。
命令小队已经出发。
小鲸的工具箱开张了。
嘿咻，开始执行。
有后台任务失败，小鲸先把异常亮出来。
```

**等待阶段**
```
21:28:16 | tool | waiting | ask_user_question | ... (持续到 21:28:30 之后)
```

## 四、未能验证

- **多任务折叠的视觉交互**（展开/折叠、滚动、高度限制）——无浏览器控制能力，需人工目测。
- **浅色/深色主题、窄屏布局**——同上。
- **RC5 进度条解析**（宿主 `JobView.progress` 的百分比/字节对象格式）——本机 pwsh+curl 场景下宿主未提供该字段，无法构造。

## 五、备份与回退

- 旧插件备份：`default-workspace\backup\dsh-live-status-20261210-212414\`（含 1.1.4 源码与 `data-snapshot`）
- 回退：`dsh plugin remove dsh-live-status` → `dsh plugin add <备份目录>`
- 未发布任何正式版本，未推送到远端仓库。
