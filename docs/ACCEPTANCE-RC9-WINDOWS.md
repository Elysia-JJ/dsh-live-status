# RC9 Windows 实机验收记录

- 版本：**dsh-live-status 1.2.0-rc.9**
- 来源：`dsh-live-status-1.2.0-rc.9.tgz`（70 KB）+ `...-rc.9-source.zip`（103 KB）
- 环境：Windows 11 + DSH 0.2.2-rc.5，profile `desktop`
- 时间：2026-12-10 22:03 – 22:2x
- 未修改任何插件源码；未发布正式版本

## 一、安装与版本确认（真实实机）

| 步骤 | 结果 |
|---|---|
| 备份 rc.8 | `backup\dsh-live-status-rc8-20261210-220327\`（含源码 + 数据快照） |
| 安装 rc.9 | `dsh plugin add ...rc.9.tgz` → `installed: 1.2.0-rc.9` |
| 包一致性 | tgz/zip 版本一致；16 个顶层条目，15 个文件**逐字节相同**，不同项 0 |
| **完整重启 DSH** | 用延迟脚本结束 `DeepSeek Harness` 并重新启动（非重挂载） |
| **host.log 确认** | `apply() 进入；plugin=1.2.0-rc.9；node=v24.21.0` ✅ |
| 采集器 | 旧实例 `SIGTERM` 退出 → 新 pid 19948 启动 |

## 二、下载进度验收（真实实机）—— ❌ 未通过

### 实测步骤
1. 本地 HTTP 服务提供 8 MB 文件
2. 后台任务：`curl.exe -o C:\...\final2.bin --limit-rate 50k http://127.0.0.1:8751/src.bin`
3. 采集器侧确认：`activityKind=download`、`file` 观测 648 KB / 51 KB/s
4. 用户实际打开面板查看

### 用户实测结果
> "2 和 3 都算" —— 即：**只能看到「进度未知」**，且**有时找不到下载任务行**

### 采集器侧数据（真实）
```json
{
  "jobId": "pwsh-b697ceeb1b144f25",
  "activityKind": "download",
  "status": "running",
  "file": { "name": "final2.bin", "sizeBytes": 663552, "speedBps": 52224, "precise": false },
  "health": { "key": "unknown", "evidence": ["仅有文件长度观测，无法确认实际传输"] }
}
```
- **没有 `progress` 字段**：watcher 侧不解析输出文本（预期，解析在客户端）
- 文件长度/速度正常，但按设计不能当"已下载"

## 三、为什么进度仍是未知（按 rc.9 代码逐条定位）

### 3.1 目标选择：同时有 ≥2 个活动任务时不会自动选

`chooseOutputTarget()`（client.js:394）：

```js
const active = rows.filter(j => j.status === 'running' || j.status === 'unknown');
const target = active.length === 1
  ? active[0]
  : showJobs ? active.find(j => j.id === openJob) : null;
if (!target || target.status !== 'running' || target.activityKind !== 'download' ...) return null;
```

实测当时的活动任务：

| jobId | activityKind | status |
|---|---|---|
| pwsh-223269e92dbb49a1 | execute（HTTP 服务） | running |
| pwsh-b697ceeb1b144f25 | download | running |

**活动任务数 = 2 → 自动选中为 null**；必须展开「后台任务」并点中该行（`showJobs && openJob`）才会订阅。这正是"找不到下载任务行"的成因。

### 3.2 连锁：没有目标 → 不订阅 → 没有 observed → 永远未知

`observeDownload()`（client.js:403）只有在 `target` 存在时才 `service.observe(sid,id)`；没有目标就返回空函数。于是 `observed[id]` 永远不存在，`outputView()` 返回 null，进度无从解析。

### 3.3 其它已排除的门槛
- `activityKind` 只认**命令第一个词**：`Start-Sleep; curl` 会被判 `execute`（实测两次踩中），纯 `curl.exe -o ...` 才判 `download`
- 解析器按 `[\r\n]+` 切分、要求**完整行**（末尾未终止的半行会被丢弃），curl 的 CR 刷新可处理
- `gapBefore/lossy` 为真时直接放弃解析（设计如此）

## 四、按你要求返回的结构性证据

### 4.1 jobs 服务注入情况
```js
// rc.9 client.js 末尾
return {
  inject: ['slots', 'jobs'],
  apply(ctx) {
    ctx.slots.register(..., props => StatusChip({ ...props, jobsService: ctx.jobs }));
  },
};
```
- 注入声明正确：`['slots','jobs']`，并把 `ctx.jobs` 传给组件
- 该服务由内置 `@deepseek-ai/dsh-client-ui-jobs` 安装（其 client 入口 `inject = ['jobs','slots','locale']`）
- **运行时是否解析出 `ctx.jobs`：未能直接证明**（面板未报错、也未出现进度，属于"静默 null"路径，无法排除）

### 4.2 `state.observed` 的脱敏字段结构（来自 ClientJobsModel 源码）

```js
observed[jobId] = {
  jobId: string,
  text: string,        // 渲染尾部文本
  gapBefore: boolean,  // 有淘汰/续读缺口
  streaming: boolean,  // 是否仍在流式
  error?: string,      // 订阅失败时的字符串化错误
}
```

- 存储：`ClientJobsModel.observedStates: Map<jobId, { view, cursor }>`，快照里只暴露 `view`
- 尾部上限：`RENDER_TAIL_LIMIT = 128 * 1024` **UTF-16 code units**；超限截断并置 `gapBefore = true`

### 4.3 `text` 字段类型与 CR/LF

- 类型：**string（UTF-8 解码后的 JS 字符串）**
- 拼接方式（源码）：`state.view.text + frame.chunks.map(c => c.text).join('')` —— **逐字拼接，不归一化、不去 CR**
- 因此 **CR/LF 原样保留**（curl 的 `\r` 刷新会留在字符串里），需要按 `[\r\n]+` 切分；rc.9 的 `streamMeter()` 正是这么做的

## 五、回归（真实实机）

| 项 | 结果 |
|---|---|
| 鲸子冲锋 | ✅ `recentCue: collaborate / 刚刚派遣子代理 / 亿万鲸子，冲锋！` |
| 短动作回显 | ✅ `recentCue: read / 刚刚读取 · 工具已返回` |
| 等待独白 | ⏸ RC7 已验证，RC9 未复测 |
| 失败恢复 | ⏸ RC7 已验证，RC9 未复测 |
| 计划同步 | ⏸ RC7 已验证，RC9 未复测 |

## 六、结论分类

### 真实实机通过
- 安装 rc.9（tgz）并**完整重启**后宿主加载新版：`plugin=1.2.0-rc.9`
- 采集器重启、数据落盘正常
- 下载任务被正确识别为 `activityKind=download`
- 文件层进度（大小/速度）真实可测
- 鲸子冲锋、短动作回显

### 真实实机未通过
- **面板下载百分比 / 已下载 / 速度 / ETA 仍不可见**
- **多任务时找不到可展开的下载任务行**

### 未验证
- 订阅释放（关面板 / 切会话 / 任务结束 / 输出过期）——无法直接观测客户端流生命周期
- 等待独白、失败恢复、计划同步在 rc.9 上的复测

## 七、给白龙娘的两条最小修复建议

1. **目标选择放宽**：`active.length===1` 太严。建议：当存在唯一 `activityKind==='download'` 的运行任务时也自动选中，而不是要求"全部活动任务数=1"。
2. **进度未知时要能自证**：把 `ctx.jobs` 是否存在、`observed[id]` 是否存在、`text` 长度写进面板的一行诊断（或写进 `/api/live-status` 的 job 条目），否则"未知"无法区分是没订阅、没文本、还是解析失败。
