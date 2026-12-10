# dsh-live-status · 实况

**让 Agent 的工作看得见。 / See your agent in action.**

![实况 v1.2.0 宣传封面（界面示意，演示数据）](docs/media/cover-v1.2.0.png)

「实况」是 DeepSeek Harness（DSH）的轻量级实时状态监控插件。点开会话标题栏的小状态圆片，就能查看 Agent 的工作状态、下载进度、后台任务、计划与近期异常，无需反复询问 Agent。

A lightweight live status panel for DeepSeek Harness. See what your agent is doing, follow supported downloads, and inspect task plans and recent errors without asking the model for updates.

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

## 功能 / Features

- **动态工作状态 / Live activity**：读取、修改、搜索、等待、协作等；极短工具动作以「刚刚…」回显，不冒充仍在执行。
- **真实下载进度 / Real download progress**：可读取的下载器输出支持百分比、下载量、速度及 ETA；无法确认时显示未知。
- **并行任务 / Background jobs**：前后台独立展示，唯一下载任务可自动显示，多任务按需展开。
- **健康监测 / Health monitoring**：根据观测证据区分活动正常、正常等待、疑似停滞、失败与未知；历史失败不等于当前失败。
- **任务计划 / Task plans**：显示 Agent 主动更新的计划、完成比例与停更提示。
- **灵动独白 / Live narrative**：基于事件的趣味台词，不是模型真实内心思考。无需额外模型调用。

## 界面预览 / UI preview

![RC12 实际代码在模拟宿主中的浏览器渲染](docs/media/preview-download-rc12.png)

*上图为 RC12 实际代码在模拟宿主中的渲染，数值为演示数据。 / Rendered from RC12 code in a simulated host; demo values.*

## 能看到什么 / What you see

| 显示 | 含义 | 来源 |
|---|---|---|
| `进行中 N 秒` | 这一轮总共跑了多久 | 日志绝对起始时间 |
| `进程` 右边 | 当前动作：`思考中 / 执行中 / 读取中 / 修改中 / 搜索中 / 派子代理中 / 等你 / 空闲` + 该动作时长 | 会话日志的 `tool/call` ↔ `tool/result` 配对 |
| `计划` | Agent 用 `todo_write` 写的待办，带 `✓ ▶ ·` | 会话日志 |
| `异常` | 本轮 2 分钟内的报错，带工具名 | 会话日志 |
| `最近动作` | 最近 5 步，带动词 | 会话日志 |
| 小圆片 `⚙N` | 当前会话后台运行任务数 | 宿主及采集器任务数据 |

## 运行状态与健康状态是两件事

`运行状态` 说的是 Agent 在做什么：`空闲 / 思考中 / 读取中 / 修改中 / 搜索中 / 下载中 / 测试中 / 绘图中 / 协作中 / 输出中 / 查看后台 / 整理计划 / 处理结果 / 执行中 / 交付中 / 等你`（按可观测工具或宿主状态分类）。

`健康状态` 说的是**有没有实际进展**，每条结论都带证据与观测时间（点徽章展开）：

| 健康 | 含义 | 典型证据 |
|---|---|---|
| 活动正常 | 有可观测的进展 | 宿主输出字节确实增加（不是下载进度） |
| 正常等待 | 在等你回话 | 运行时提示等待交互 |
| 疑似停滞 | 有任务在跑，但超过 2 分钟没有任何进展 | 曾有活动，超过阈值无新增证据 |
| 执行失败 | 本轮或后台任务失败 | 「exit code: 1」 |
| 状态未知 | 拿不到可靠证据 | 「后台任务在跑，但没有可观测的进展数据」 |

原则：**进程存在 ≠ 有进展；日志没更新 ≠ 卡死；没有证据就显示未知，不猜。**

## 后台任务与下载进度

单个后台任务融入进程区，多任务默认折叠为数量与健康摘要，点击后显示有高度限制的可滚动列表；没有任务时不占空间，近期已结束任务按需展开。任务详情保留：

- 任务 ID、类型、启动时间、已经跑了多久
- 状态：运行中 / 完成 / 失败 / 已停止
- **文件长度观测**：命令行中明确、可解析的本地绝对输出路径（`-o` / `--output` / `-OutFile` / `>`），显示逻辑文件长度及长度变化率；**不能将其当作已传输字节**。
- 退出码与详情（DSH 对非零退出也记 `completed`，这里会解析 `exit code: N` 区分成功失败）

进度条优先读取 DSH jobs 独立输出订阅中的标准 curl / aria2 进度行，兼容宿主 `JobView.progress` 的明确数字；不转发原始进度文本。未识别格式、总量缺失或无法关联时显示进度未知——**不定进度条不代表传输正常**。

- 只读订阅：面板打开且存在唯一运行中的下载任务时自动订阅；多个下载任务需点开对应任务。
- 每秒采样，最多解析末尾 8192 字符；保留数值，不转发原始输出。
- 首次订阅不把已有缓存尾部冒充新进度；超过 15 秒未见新完整输出则移除该来源的数字进度。
- 回车分隔的 curl meter、aria2 独立格式、残缺或有缺口的输出都会降级为未知。
- 不使用 `JobView.output.total`、文件长度或 spill 路径计算下载百分比。

## 实况独白

统一采用可爱、幽默、少量抽象的鲸鱼风格，无性格选择器、无额外模型调用、无新增设置界面。以当前活动、已确认的源文件名、待办数量、任务状态、宿主已解析下载进度及配对工具结果为依据；相同动作采用稳定的台词模板，不按秒随机切换。

独白是基于可观测事件的拟人描述，**并非模型内部思考**，不参与健康判定。文件名仅取明确 `read/write/edit` 参数中的受限 basename；不把原始命令、搜索词、输出、URL 或错误内容塞进独白。子代理调用固定保留「亿万鲸子，冲锋！」。

## 安装 / Installation

从 [Releases](https://github.com/Elysia-JJ/dsh-live-status/releases) 下载与所需版本匹配的 `.tgz` 插件安装包，在该文件所在目录执行：

```sh
dsh plugin --profile desktop add ./dsh-live-status-1.2.0-rc.12.tgz
```

以上是当前已验收下载功能的 RC12 候选版示例。正式版发布后请使用正式附件名及对应命令。使用其他 profile 时替换 `desktop`。

升级前备份旧插件，确保没有重要任务运行；安装后**完整退出并重启 DSH**（不是仅重挂载或刷新窗口），仅重挂载可能继续使用旧模块。通过 `host.log` 核对加载版本（应出现 `plugin=1.2.0-…`）。

For other profiles, replace `desktop`. Fully quit and restart DSH after upgrading; remounting alone may leave cached modules loaded.

## 数据与隐私

- **只读**本机会话日志：`~/.dsh/sessions/<workspace>/<sessionId>/session.v4.jsonl.zstd`
- **不联网、不上传**，没有任何遥测
- 推导结果写在 `%LOCALAPPDATA%\dsh-live-status`（macOS 是 `~/Library/Application Support/dsh-live-status`，Linux 是 `~/.local/share/dsh-live-status`）
- 卸载插件**不会**自动删这个目录，想清干净手动删掉即可
- 采集器是一个常驻子进程（`node watcher.mjs`），DSH 退出时一起退出

## 设计取舍

- **只读，不干预**：不拦命令、不改流程、不替 Agent 做决定
- **少栏，不堆指标**：只保留「进程 / 计划 / 异常 / 最近动作」，要的是看懂，不是看全
- **不编造**：拿不到的信息就不显示，计划栏也不拿实际动作凑数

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

## 兼容性与限制 / Compatibility and limitations

- **已实机验证**：Windows 11 · DSH 0.2.2-rc.5 · desktop。RC12 已通过 curl 限速下载专项实机验证，包括 HTTP 服务与下载并行、严格任务身份校验，以及实时变化的百分比、大小、速度和 ETA。
- **仍需综合验收**：多个下载并行的折叠交互、原生宿主订阅释放、下载完成后的收起行为、浅色主题/窄屏实机与长期性能。aria2 解析支持不等同于已在真实宿主验证。
- 仅支持能读取且格式可识别的下载输出，**不承诺所有下载器或所有 DSH 版本均可显示百分比**。文件长度不是下载进度；续传或多文件时下载器报告可能不代表整文件比例。
- 「输出中」依赖宿主 partial blocks，仅表示观测到文本块，不保证实时逐字输出。
- 极短动作完成后最多回显最近 12 秒，标为「刚刚…」，不冒充当前挂起动作；多个连续短动作仅回显最近一个。
- 计划栏依赖 Agent 写待办；未完成且后续有日志活动、超过 60 秒未更新时提示可能未同步（插件不做推算代替）。
- **不提供 CPU / 内存 / IO / PID**：DSH 的 JobView 不含 PID，为避免"仅凭进程名归属"，不做进程级采样。
- 当前 UI 为中文；默认深色，配色走 CSS 变量，移动端宽度已调整，深浅主题与触屏仍待实机验收。
- 宿主原始 JobView 标签、详情和进度字符串不直接显示（仅抽取经格式校验的数字），以减少凭据泄露风险。
- 依赖这些宿主行为：`inject` 必须是数组、`ctx.connection.fetch.register`、插槽 `conversation.session.header.utilities`、标准 props `useSessionStatus`。DSH 后续版本若改动这些，插件可能失效。
- 本地只读监控，不主动上传遥测、不额外调用 LLM；本地日志和摘要仍可能包含任务信息，请勿未经脱敏公开。

### RC8 升级注意事项

卸载或重挂载旧插件时确认旧采集器已退出；新版遇到锁冲突导致的退出（包括退出码 0）将进行有限退避重试，最长累计约 77 秒。不强制杀死未知 PID，也不自动删除仍可能有效的锁。若重试耗尽，完全退出 DSH 后检查旧 watcher 是否仍存活；仅在确认旧实例及所有竞争启动均已退出后，人工检查并清理残留 `watcher.pid` 或 `watcher.pid.recover`，然后重启。PID 复用与恢复守卫残留仍是已知限制。

## 开发历史与验收记录

- [CHANGELOG.md](CHANGELOG.md)：1.1.4 → 1.2.0-rc.12 的逐版变更
- [docs/](docs/)：RC6–RC12 的 Windows 实机验收记录、性能数据与宿主接口调查
- [ACCEPTANCE.md](ACCEPTANCE.md) / [PERFORMANCE.md](PERFORMANCE.md)：当前版本的验收与性能文档

历史版本保持不动：`v1.1.4`、`v1.1.5` 标签与对应发布均保留。

## 作者与许可证 / Author & License

- 发起与设计 / Project initiator: **Elysia-JJ**
- 实现 / Implementation: DeepSeek Harness AI Agent and ChatGPT assisted development, under the author's design and acceptance.
- 原始仓库 / Original repository: [Elysia-JJ/dsh-live-status](https://github.com/Elysia-JJ/dsh-live-status)
- [MIT License](LICENSE)

> 如果你是拿这个项目改的，改得再像另一个东西都行，但请保留 `LICENSE` 里的版权与许可声明 —— 这是 MIT 唯一的硬性要求。

亿万鲸子，冲锋！🐋
