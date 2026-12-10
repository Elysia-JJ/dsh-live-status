# RC7 Windows 实机验收记录

- 被测版本：**dsh-live-status 1.2.0-rc.7**
- 来源：`dsh-live-status-1.2.0-rc.7.tgz`（55.3 KB）与 `...-rc.7-source.zip`（83.7 KB）
- 环境：Windows 11 + DSH 0.2.2-rc.5，profile `desktop`
- 时间：2026-12-10 21:38 – 21:44
- 方式：从 tgz 安装 → 宿主重新挂载 → 1 秒间隔采样采集器落盘 JSON + 读取日志事件
- 未修改任何插件源码；未发布正式版本

## 一、包内一致性核对

| 项 | tgz | zip |
|---|---|---|
| package.json 版本 | 1.2.0-rc.7 | 1.2.0-rc.7 |
| 包名 | dsh-live-status | dsh-live-status |
| client.js 模块 id | dsh-live-status | dsh-live-status |
| client.js 二进制一致 | — | ✅ 与 tgz 完全相同 |
| watcher.mjs 一致 | — | ✅ 完全相同 |
| 运行模块 | health.mjs / activity.mjs / narrative.mjs 均在 | 同 |

## 二、F1–F5 复验结果

### F1 ✅ 已修复：子代理瞬时调用后 recentCue 保留台词

```
21:42:24 | tool | execute | pwsh | cue=collaborate:刚刚派遣子代理:亿万鲸子，冲锋！
21:42:25 | ...  同上
21:42:26 | ...  同上
```
- 子代理 `subagent` 工具调用依旧在 0.05 秒内返回，但 **`recentDispatch` 保留了 12 秒**，`recentCue` 正确输出 `collaborate` + 「亿万鲸子，冲锋！」。
- 说明 RC7 把“瞬时事件”和“当前挂起动作”分开了，符合要求。

### F2 ✅ 已修复：短动作有 12 秒近期回显

```
21:42:12 | thinking | cue=read:刚刚读取 · 工具已返回
21:42:18 | thinking | cue=search:刚刚搜索 · 工具已返回
21:43:15 | thinking | cue=modify:刚刚修改 · 工具已返回
```
- `read / grep / edit` 都在数据里出现 `recentActivity` 回显。
- **回显不冒充挂起动作**：同一行 `runState=thinking`、`activityKind` 为空，未进入 `tool` 状态；文案也标明「工具已返回」。

### F3 ❗ 结论：`JobView.output.text` 不存在，进度行无法取得

从 DSH 宿主声明（`app.asar` 内 `JobView` 类型 + zod schema）确认，`output` 只有三个字段：

```
output: {
  total: number,      // 输出环偏移，非下载字节
  earliest: number,   // 最早保留字节
  spillPaths?: string[]
}
```

- **没有 `text` 字段**。输出正文是另一条 `output` 帧（`chunks`）+ 独立的 job 输出读取通道，不在 `JobView` 里。
- 因此 RC7 的 `parseDownloadOutput(output?.text)` 在 `JobView` 来源上永远拿不到文本 → curl/aria2 进度行**无法从 JobView 获取**。
- RC7 契约里 `JobView.progress` 是“生产者自报的字符串”，而本机后台任务由 `pwsh` 产生，不写 `progress`，实测为空。
- 实测下载（8 MB、`--limit-rate 120k`、绝对路径 `-o`）得到的仍是文件长度观测，`health.unknown`，证据「仅有文件长度观测，无法确认实际传输」。

> 结论：**要在 Windows 上显示真实下载百分比，必须换数据源**（例如解析 spill 文件内容、或让 job 生产者写 `progress`），仅靠 `JobView` 不可能达到。

### F4 ✅ 已修复：失败不再锁定整体健康，且保留近期失败记录

两次失败（exit 5 / exit 6）后：
```
health=unknown
证据: 采集器心跳 0 秒前 | 近期后台失败 2 项；历史失败不代表当前动作失败，也未确认修复 | ...
errors 条数=1
```
再跑一次成功任务（exit 0）后：
```
health=unknown（未回退到 failed）
证据仍保留「近期后台失败 2 项」
```
- 与 RC6 的「一直 failed 不恢复」相比已修复：整体不再被历史失败锁死。
- 保留近期失败记录 ✔；但因仍有 4 个无进展证据的运行中任务，整体判 `unknown` 而非 `ok`（符合“没有证据不猜”）。

### F5 ✅ 已修复：等待阶段独白正确切换

```
21:42:57 | tool | waiting | ask_user_question | speech=小鲸暂停营业，等你发话。
```
- `activityKind=waiting` 正确，独白为等待类台词，不再被失败语句压制。

## 三、计划停更提示

| 时点 | planUpdatedAt 年龄 | 未完成项 | stale（客户端公式） | 面板表现 |
|---|---|---|---|---|
| todo_write 之前 | 312 秒 | 6 | **true** | 显示「计划可能未同步 · …」 |
| 主动 todo_write 之后 | 6 秒 | 3 | **false** | 恢复正常同步显示 |

- 触发条件与 `client.js planSync()` 一致：`age>=60 且存在未完成项 且 之后有新事件`。
- 实测通过：久未更新会提示，更新后立即同步。

## 四、其他观察（安装路径）

- 升级到新版本时，**旧采集器可能仍持有 `watcher.pid` 锁**，新采集器启动即 `code=0` 退出（host.log 只有一次 spawn 记录），表现为面板没数据。
- 本次处理：确认旧实例退出 → 清理 `%LOCALAPPDATA%\dsh-live-status\watcher.pid` → 重新挂载插件，采集器恢复（pid 7632）。
- 建议：安装/升级流程里把“确保旧采集器退出”写成一步，或让采集器在 uid 校验（进程创建时间 + 命令行）后才认锁。

## 五、结论

| 项 | 结果 |
|---|---|
| F1 鲸子台词 | ✅ 修复 |
| F2 短动作 12 秒回显 | ✅ 修复，且不冒充挂起动作 |
| F3 JobView.output.text | ❗ 不存在，需换数据源（非代码 bug，是宿主契约限制） |
| F4 失败解锁 + 保留记录 | ✅ 修复 |
| F5 等待独白 | ✅ 修复 |
| 计划停更提示 | ✅ 通过 |

**未验证**：多任务折叠交互、浅色主题、窄屏布局（无浏览器控制能力，需人工目测）。

## 六、备份与回退

- rc.6 备份：`default-workspace\backup\dsh-live-status-rc6-20261210-213813\`（含源码 + 数据快照）
- 当前安装：`dsh-live-status 1.2.0-rc.7`（来自 tgz）
- 回退：`dsh plugin remove dsh-live-status` → `dsh plugin add <备份目录>`
