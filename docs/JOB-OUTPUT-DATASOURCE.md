# 后台任务输出（真实下载进度）数据源调查报告

- 目的：为 RC8 之后的「下载进度适配器」确定**唯一可靠**的数据来源
- 调查对象：本机 DSH 0.2.2-rc.5，`D:\DeepSeek\resources\app.asar`
- 约束：只读调查；未修改任何插件源码；未读取无关私人文件；样本已脱敏
- 结论前提：**`JobView.output` 不含 text**（RC7 报告已确认），真实文本只能走「作业输出流」

## 一、结论摘要

| 问题 | 结论 |
|---|---|
| JobView 里有没有输出文本 | ❌ 没有。`output` 只有 `total / earliest / spillPaths?` |
| 输出文本在哪 | 独立的 **observe 输出流**：帧 `opened` → `output` → `status` |
| 宿主接口 | `observeJobOutput(registry, request, options, signal)`，`request = { jobId, sessionId?, from? }` |
| 浏览器接口 | `ctx.jobs.observe(sessionId, jobId)`（`IJobs` 服务，内置 jobs UI 用同一接口） |
| 每帧结构 | `{ type:'output', chunks:[{at, text, channel?, gapBefore?}], next, lossy? }` |
| 编码 | UTF-8 文本；`at` 是**字节**偏移（UTF-8 字节数），不是字符 |
| 推送节奏 | `observeFlushMs` 默认 **100 ms**；`observeMaxFrameBytes` 默认 **64 KB** |
| 能否只读订阅 | ✅ 文档明确：reads are **non-consuming**，不影响模型游标/通知；不发 LLM 请求 |
| curl 进度行能否拿到 | ✅ 只要该 job 的 stderr 进入输出环；样本见第四节 |
| 权限 | 会话可见性围栏：`registry.get(id, sessionId)`，不可见即 `job/not-found` |
| 对 Agent 的干扰 | 无：`observe` 只开一条 Gateway 流，不改 job 状态、不 kill、不写入；多观察者共享同一条流 |

## 二、接口清单

### 2.1 宿主（Host 内部）

```ts
async function* observeJobOutput(
  registry: JobRegistry,
  request: { jobId: string; sessionId?: SessionId; from?: number },
  options: { flushMs: number; maxFrameBytes: number },
  signal: AbortSignal,
): AsyncGenerator<Frame>
```

- `from`：从绝对字节偏移续读，必须是 ≥0 的安全整数；省略则从 `job.output.earliest` 开始
- 每个 generation 的帧序：`opened` → 若干 `output`（合并写）→ `status`（终态）
- 中途被移除：以 `removed` 的终态投影收尾，不报错
- 断线重连：把上一帧的 `next` 作为新的 `from`

### 2.2 浏览器（插件可用）

```ts
// 内置 @deepseek-ai/dsh-client-ui-jobs 的 client 入口
export const inject = ['jobs', 'slots', 'locale'];

// 打开某个 job 的输出流（多次调用共享同一条流）
const close = ctx.jobs.observe(sessionId, jobId);
// 行数据在服务状态里：ctx.jobs.state → { rows, observed }
// observed[jobId] 里是渲染尾部文本（就是界面里看到的输出）
```

- `ctx.jobs.watchRows(sessionId)`：会话内任务名册流
- `ctx.jobs.kill(sessionId, jobId)`：请求停止（**不要用**，适配器只用只读）
- 名字册/输出都是「多观察者共享一条流、最后一个释放才关闭」

## 三、字段语义

### 3.1 帧

| 帧 | 字段 | 含义 |
|---|---|---|
| `opened` | `job`、`from` | 起始锚点：JobView + 实际起始偏移 |
| `output` | `chunks[]`、`next`、`lossy?` | 一批输出；`next` 为下一帧起始偏移；`lossy` 表示请求偏移到本帧之间已有字节被淘汰 |
| `status` | `job` | 终态（completed / killed / failed），generation 结束 |

### 3.2 chunk

| 字段 | 含义 |
|---|---|
| `at` | 该 chunk 首字节的**绝对偏移**，一旦分配不再变化 |
| `text` | 追加时的文本（可能被保留策略截掉尾部） |
| `channel` | `stdout` / `stderr` / `log`，生产者提供时才有；**curl 进度在 stderr** |
| `gapBefore` | 紧邻前面的字节丢了（生产者丢弃或保留淘汰） |

### 3.3 偏移与容量

- `output.total`：下一个 chunk 的起始偏移（环形缓冲「写指针」）；**不是文件字节数、不是下载量**
- `output.earliest`：仍保留的最老字节偏移；大于 0 说明头部已被淘汰
- `output.spillPaths`：完整流落盘文件路径数组（保留淘汰后才出现）；可读，但**本次 8 MB 下载没有产生**（输出量小，全在内存环里）

## 四、实测：curl 进度输出样本

命令（本地 8 MB 文件、限速 200k、输出到绝对路径）：

```
curl.exe -o C:\...\probe.bin --limit-rate 200k http://127.0.0.1:8751/src.bin
```

curl 的 stderr（脱敏后，`<CR>` / `<LF>` 为控制字符可见化）：

```
  % Total    % Received % Xferd  Average Speed   Time    Time     Time  Current<CR><LF>
                                 Dload  Upload   Total   Spent    Left  Speed<CR><LF><CR>
  0     0    0     0    0     0      0      0 --:--:-- --:--:-- --:--:--     0<CR>
  1 8192k    1  163k    0     0   200k      0  0:00:40 --:--:--  0:00:40  199k<CR>
  4 8192k    4  363k    0     0   199k      0  0:00:40 --:--:--  0:00:40  199k<CR>
```

- 典型行形如 `  4 8192k    4  363k    0     0   199k      0  0:00:40 --:--:--  0:00:40  199k`
- 分隔符是 `\r`（回车），**不是换行**，需要按 `[\r\n]+` 切分
- 该行格式与 RC7/RC8 `activity.mjs` 里 `parseProgress` 的前置判断一致：`/^\d{1,3}\s+\d/`
- 8 秒采样得到 871 字符、11 个 `\r`，说明 curl 大约每 0.5–1 秒刷新一次

## 五、适配器最小读取示例（只读、不起 LLM）

```js
// 客户端插件
export const inject = ['jobs', 'slots'];

// 打开某个后台任务的输出流（返回释放函数）
const close = ctx.jobs.observe(sessionId, jobId);

// 定时从渲染尾部取样，只解析末尾若干行
const timer = setInterval(() => {
  const view = ctx.jobs.state?.[jobId];      // 渲染尾部（含 text / gapBefore）
  const text = view?.text || '';
  const tail = text.slice(-8192).split(/[\r\n]+/).slice(-40);
  for (const line of tail.reverse()) {
    const m = /^\s*(\d{1,3})\s+(\d+)([kKmM]?)\s+(\d+)\s+(\d+)([kKmM]?)\s+/.exec(line);
    if (m) { /* 百分比 = m[1]；已下载 = m[4]+单位 m[5] */ break; }
  }
}, 1000);

// 释放
close(); clearInterval(timer);
```

要点：
- 只读：不调用 `kill`、不写 job、不产生模型请求
- 只解析**末尾窗口**，避免每次都扫全量文本
- 认不出的格式一律返回 `null`（显示「进度未知」），不猜

## 六、对适配器实现的具体建议

1. **数据源优先级**：`ctx.jobs.observe()` 的 `text`（含 stderr）→ `JobView.progress`（生产者自报字符串）→ 都没有就显示未知。
2. **必须处理 `lossy` / `gapBefore`**：保留淘汰时行会被截断，解析失败要回落，不能把半行当有效进度。
3. **UTF-8 字节 vs 字符**：`at` / `next` 是字节偏移；用字符索引续读会错位。
4. **不要在插件里轮询 `spillPaths` 文件**：本次验证 8 MB 下载根本没有 spill 文件（输出量小），该路径只在保留淘汰后才出现，不能作为常规数据源。
5. **频率**：`observe` 自带 100 ms 合并，插件侧 1 秒取样足够；不要自己高频读。
6. **aria2 变体**：aria2 的进度行形如 `[#1a2b3c 1.2MiB/8.0MiB(15%) CN:1 DL:1.2MiB ETA:5s]`，需要单独一条正则，不能与 curl 共用。

## 七、尚未验证的部分（如实标注）

- **端到端未验证**：本次没有在运行中的插件里接 `ctx.jobs.observe` 实测取到 curl 的 stderr 文本（那需要改插件源码，被明确禁止）。
- **已确认的是契约与可达性**：接口、帧结构、只读性、权限围栏均来自宿主声明与内置 jobs UI 的实际用法（`inject=['jobs','slots','locale']`、`ctx.jobs.observe(...)`）。
- **未取到 `spillPaths` 的真实样本**：8 MB 下载输出量不足以触发落盘。
- **`JobView.progress` 在 pwsh 生产者下为空**（实测），所以进度几乎只能靠输出流。
