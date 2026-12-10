# RC10 Windows 实机验收记录（下载进度专项）

- 版本：**dsh-live-status 1.2.0-rc.10**
- 来源：`dsh-live-status-1.2.0-rc.10.tgz`（80.6 KB）+ `...-rc.10-source.zip`（119 KB）
- 环境：Windows 11 + DSH 0.2.2-rc.5，profile `desktop`
- 时间：2026-12-10 22:20 – 22:2x
- 未修改插件源码；未发布正式版本；**未停止任何其他后台任务**

## 一、安装与重启（真实实机）

| 项 | 结果 |
|---|---|
| 备份 RC9 | `backup\dsh-live-status-rc9-20261210-222018\`（含源码 + 数据快照） |
| 安装 RC10 | `installed: 1.2.0-rc.10` |
| 包一致性 | tgz / zip 均为 `1.2.0-rc.10` |
| 完整重启 | 延迟脚本结束 `DeepSeek Harness` 后重新启动 |
| **host.log** | `apply() 进入；plugin=1.2.0-rc.10；node=v24.21.0` ✅ |
| 采集器 | 旧实例 SIGTERM→ 新 pid 33592 |

## 二、下载进度：❌ 仍未显示，但根因已定位

### 现场条件（按你的要求，没有为插件停任何任务）

| jobId | activityKind | 说明 |
|---|---|---|
| pwsh-ccd93dd9c2134366 | execute | 本地 HTTP 服务 |
| pwsh-f35f02633415427c | **download** | `curl.exe -o ...rc10.bin --limit-rate 60k` |

- 运行中的下载任务数 = **1**（rc.10 的新规则本应自动选中）
- 采集器侧：`startedAt=1796912486389`、`callId=call_00_ET_Pjyb…`、`status=running`

### 面板实测

用户实看：**仍然未知**；面板新增的「进度诊断」原文为：

> **进度诊断 · 宿主任务未匹配**

（无法提供截图：本会话没有浏览器控制能力，只能读到你转述的文本。）

### 根因：`props.useJobs` 在这个插槽里不存在

1. rc.10 `chooseOutputTarget()`（client.js:426-433）要求下载任务能**在宿主行里找到同 id + running + 同 startedAt** 的记录：
   ```js
   const h = host.find(j => j.id===target.id && j.status==='running' && Number(j.startedAt)===Number(target.startedAt));
   if (!h) return null;
   ```
2. `hostRows` 来自 `props.useJobs`（client.js:566-567）：
   ```js
   if (typeof props.useJobs === 'function' && sid) { … }
   ```
3. 但 `useJobs` **不是通用插槽属性**。宿主里它只由 jobs 插件在自己的 slots 注册时通过 `inject` 提供：
   ```js
   // @deepseek-ai/dsh-client-ui-jobs
   ctx.slots.register({ name:'conversation.session.header.actions', id:'job-list',
     inject: () => ({ hooks:{ jobs: ctx.jobs.state }, watchRows, observe, killJob }) })
   ```
   而 `conversation.session.header.utilities`（本插件所在插槽）渲染时只传 `{}`（宿主源码 `renderSlot('conversation.session.header.utilities', {})`），其标准 props 里是 `useSession/useSessions/useSessionStatus/useWorkspaces/useInput/...`，**没有 `useJobs`**。
4. 于是 `hostRows` 恒为空 → `host.find(...)` 失败 → `target = null` → 诊断输出「宿主任务未匹配」，且**根本不会调用 `observe`**，所以百分比/速度/ETA 永远出不来。

## 三、修复建议（不改源码，仅给白龙娘）

**用已经注入进来的 `ctx.jobs` 取宿主行，不要依赖 `props.useJobs`：**

```js
// 现在（在本插槽里恒为 undefined）
const rows = props.useJobs?.(s => s.rows[sid]) ?? [];

// 建议
const model = props.jobsService?.state;            // 就是 ClientJobsModel
const rows  = model?.getSnapshot().rows[sid] ?? []; // 或 model.subscribe(...) 订阅
```

依据：`jobsService = ctx.jobs` 已经通过 `inject: ['slots','jobs']` 拿到；`ClientJobsModel.getSnapshot()` 返回 `{ rows, observed }`，`rows[sessionId]` 就是 `props.useJobs` 想拿的同一个快照。

同时建议：把「宿主行匹配」失败与「服务缺失」区分开——现在两者都落到同一句「宿主任务未匹配」，容易误判成插件没装好。

## 四、本次已通过 / 未通过 / 未验证

### 真实实机通过
- 安装 RC10 + 完整重启 + `plugin=1.2.0-rc.10` 确认
- 采集器正常、数据落盘正常
- **复合后台命令识别**：命令以 `Start-Sleep -Seconds 2` 开头、后面才是 `curl.exe -o …`，仍被正确判为 `activityKind=download`（RC9 判成 execute，RC10 已修复）
- 多任务并存（HTTP 服务 + 下载同时运行）不影响采集器

### 真实实机未通过
- **下载百分比 / 已下载 / 速度 / ETA**：仍为未知
- 「唯一运行中的下载任务自动显示」：未生效（被宿主行匹配挡掉）

### 未验证
- 多个下载并存时的折叠与「请展开此任务订阅」提示（代码路径确定，但未实机确认）
- 关闭面板释放订阅（无法观测客户端流生命周期）
- 7 项模拟浏览器测试的真实性（不在实机范围内）

## 五、结论

RC10 修好了「复合命令识别」，也加了诊断，方向正确；但**进度卡在最后一个门槛**：`props.useJobs` 在本插槽不存在，导致宿主行匹配永远失败。改一行取数来源（用 `props.jobsService.state`）即可打通。
