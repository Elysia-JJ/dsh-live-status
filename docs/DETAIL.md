# 实况 · 实现说明

## 结构

```
index.js         宿主端：注册 GET /api/live-status?sid=<会话id|_summary>，并跟随 DSH 生命周期拉起采集器
watcher.mjs      采集器：读会话日志（zstd 多帧），推导每个会话的状态，写成本机 JSON + 一份 _summary.json
client.js        面板 UI：注册进 conversation.session.header.utilities 插槽
cordis.patch.yml 往 profile 插一行宿主插件
```

## 数据流

```
会话日志 ~/.dsh/sessions/**/session.v4.jsonl.zstd
        │  (每 3 秒增量解压尾部 260 帧)
        ▼
   watcher.mjs  ──►  %LOCALAPPDATA%\dsh-live-status\sessions\<sid>.json
        │                                     _summary.json
        │  (宿主读文件)
        ▼
 GET /api/live-status?sid=…  ──►  client.js（每 2 秒拉一次）
```

客户端**不需要知道任何磁盘路径**，换机器/换用户都能用。

## 关键判定

- **正在跑哪个工具**：某次 `tool/call` 还没有配对的 `tool/result`（按 `callId` 配对）→ 该工具此刻正在运行
- **进行中时长**：客户端从 `useSessionStatus` 的 `running` 由 false 变 true 起算
- **动作时长**：取自该 `tool/call` 的事件时间
- **异常**：本轮（`data.turn` 相同）且 2 分钟内的 `tool/result.isError` / `llm/retry` / `job/settled.error`
- **计划**：本轮最后一条 `todo/write`；换轮清空
- **独白**：按「时刻」选择模板池（开场/短思考/长思考/读结果/动手/打转/派子代理/空闲/出错），派子代理固定一句

## 单实例与生命周期

- 锁文件 `watcher.pid`，每 3 秒刷新 mtime；启动时若锁新鲜且 pid 存活则退出
- **陈旧锁接管**：锁超过 60 秒没刷新，视为上次遗留并直接接管（避免崩溃后界面永久停更）

## 已知坑（开发记录）

1. `inject` 写成对象 `{optional:[...]}` 会让 fiber 永远 `pending` → 必须用数组
2. `package.json` 的 `exports` 必须包含 `./cordis.patch.yml`，否则宿主行不会被插入（客户端照常加载，表现为“面板在但没数据”）
3. 早期用「最后一条事件类型」判断是否在执行，会被 `job/registered` 之类的尾巴事件带偏 → 改用 callId 配对
