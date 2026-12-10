# dsh-live-status · 实况

> 原作者 / Author: **Elysia-JJ** · 原始项目 / Original: [dsh-live-status](https://github.com/Elysia-JJ/dsh-live-status) · License: MIT

给 DeepSeek Harness 加一条**执行状态带**：会话标题栏一个小圆片，点开看这个会话此刻在干什么。

数据来自**会话日志 + 运行时内存**，不是 Agent 自己汇报，所以不会美化。

```
实况  进行中 32 秒  [实时]                    本会话 ✕
1  进程   执行中 8 秒
         第 12 步 · --check
         「跑一下 --check，看它怎么说」
2  计划   ✓ 定位问题  ▶ 改代码  · 回归测试
3  异常   无
最近动作  23:04:12 执行 · --check
```

## 运行状态与健康状态是两件事

`运行状态` 说的是 Agent 在做什么：`空闲 / 思考中 / 处理结果 / 执行中 / 等你`。

`健康状态` 说的是**有没有实际进展**，每条结论都带证据与观测时间（点徽章展开）：

| 健康 | 含义 | 典型证据 |
|---|---|---|
| 活动正常 | 有可观测的进展 | 后台任务文件 3 秒前还在增长 |
| 正常等待 | 在等你回话 | 运行时提示等待交互 |
| 疑似停滞 | 有任务在跑，但超过 2 分钟没有任何进展 | 「最近文件增长 123 秒前」 |
| 执行失败 | 本轮或后台任务失败 | 「exit code: 1」 |
| 状态未知 | 拿不到可靠证据 | 「后台任务在跑，但没有可观测的进展数据」 |

原则：**进程存在 ≠ 有进展；日志没更新 ≠ 卡死；没有证据就显示未知，不猜。**

## 后台任务

会话里跑了后台任务时，面板会多出「后台任务」一栏，逐个显示：

- 任务 ID、类型、启动时间、已经跑了多久
- 状态：运行中 / 完成 / 失败 / 已停止
- **真实进度**：命令行里写了输出路径（`-o` / `--output` / `-OutFile` / `>`）时，读该文件的实际大小并算出平滑速度
- 退出码与详情（DSH 对非零退出也记 `completed`，这里会解析 `exit code: N` 区分成功失败）

**拿不到总大小就不显示百分比**，只报已下载量和速度；用变量拼路径（如 `-o "$out"`）无法跟踪，就不显示进度。

## 能看到什么

| 显示 | 含义 | 来源 |
|---|---|---|
| `进行中 N 秒` | 这一轮总共跑了多久 | 运行时内存（实时） |
| `进程` 右边 | 当前动作：`思考中 / 执行中 / 读取中 / 修改中 / 搜索中 / 派子代理中 / 等你 / 空闲` + 该动作时长 | 会话日志的 `tool/call` ↔ `tool/result` 配对 |
| `计划` | Agent 用 `todo_write` 写的待办，带 `✓ ▶ ·` | 会话日志 |
| `异常` | 本轮 2 分钟内的报错，带工具名 | 会话日志 |
| `最近动作` | 最近 5 步，带动词 | 会话日志 |
| 小圆片 `+N` | 还有几个会话在跑 | 运行时内存 |

## 安装

```sh
# 三种任选
dsh plugin --profile <你的 profile> add dsh-live-status              # npm
dsh plugin --profile <你的 profile> add ./dsh-live-status-1.1.4.tgz  # 本地 tarball
dsh plugin --profile <你的 profile> add github:<你>/dsh-live-status   # GitHub
```

装完**重启 DSH**。采集器由宿主自动拉起，不需要手动开进程。

## 数据与隐私

- **只读**本机会话日志：`~/.dsh/sessions/<workspace>/<sessionId>/session.v4.jsonl.zstd`
- **不联网、不上传**，没有任何遥测
- 推导结果写在 `%LOCALAPPDATA%\dsh-live-status`（macOS 是 `~/Library/Application Support/dsh-live-status`，Linux 是 `~/.local/share/dsh-live-status`）
- 卸载插件**不会**自动删这个目录，想清干净手动删掉即可
- 采集器是一个常驻子进程（`node watcher.mjs`），DSH 退出时一起退出

## 设计取舍

- **只读，不干预**：不拦命令、不改流程、不替 Agent 做决定
- **四栏，不堆指标**：只保留「进程 / 计划 / 异常 / 最近动作」，要的是看懂，不是看全
- **不编造**：拿不到的信息就不显示（例如做不到逐字级的“输出中”就不硬写），计划栏也不拿实际动作凑数

## 让「计划」先出现（可选，推荐）

计划栏的内容来自 Agent 主动调用 `todo_write`。插件改不了系统提示，但 DSH 支持全局指令文件：

1. 在 `~/.dsh/AGENTS.md` 写入：

```markdown
## 计划先行（重要）

- 只要这一轮会调用任何工具，第一个工具调用必须是 `todo_write`（2–5 条，第一条 in_progress）。
- 每完成一项，立即再写一次：该项改 completed、下一项改 in_progress。
- 只有纯文字回答可以跳过。
```

2. 确认 `agent-instructions` 这一行是启用的（默认开启；被关过就在「插件」里打开）。

之后计划栏会出现在执行之前。不配也不影响其它功能，只是计划栏会显示「本轮未列步骤」。

## 已知限制

- 「输出中」做不到：运行时只暴露运行/空闲/等待，不暴露“正在打字”
- 逐工具状态要求日志里已有该工具的 `tool/call`；极短动作可能一闪而过
- 计划栏依赖 Agent 写待办；不写就是空的（插件不做推算代替）
- 只有中文；配色走 CSS 变量，浅色主题下对比度尚未调优
- **不提供 CPU / 内存 / IO / PID**：DSH 的 JobView 不含 PID，为避免"仅凭进程名归属"，干脆不做进程级采样
- 「其他会话」只显示谁在跑，**不能点击跳转**（宿主未向该插槽开放导航 API）

## 兼容性

开发和验证基于 **DSH 0.2.2-rc.5**（V1.2.0-rc.1），依赖这些具体行为：

- 宿主行 `inject` 必须是数组（对象形式会让 fiber 停在 `pending`）
- `ctx.connection.fetch.register` 用于暴露 `/api/live-status`
- 客户端插槽 `conversation.session.header.utilities`
- 客户端标准 props `useSessionStatus`

DSH 后续版本若改动这些，插件可能失效（表现为「无记录」或完全不出现）。

## 作者 / Author

- **发起与设计**：Elysia-JJ
- **原始项目**：[dsh-live-status（实况）](https://github.com/Elysia-JJ/dsh-live-status)
- **实现**：在本项目作者的指令、设计与验收下，由 DeepSeek Harness 内的 AI Agent 编写代码
- **许可证**：MIT

> 如果你是拿这个项目改的，改得再像另一个东西都行，但请保留 `LICENSE` 里的版权与许可声明 —— 这是 MIT 唯一的硬性要求。

## 许可证

MIT
