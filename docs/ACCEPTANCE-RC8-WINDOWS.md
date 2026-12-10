# RC8 Windows 实机验收记录（采集器稳定性）

- 版本：**dsh-live-status 1.2.0-rc.8**
- 来源：`dsh-live-status-1.2.0-rc.8.tgz`（58.8 KB）+ `...-rc.8-source.zip`（89.5 KB）
- 环境：Windows 11 + DSH 0.2.2-rc.5，profile `desktop`
- 时间：2026-12-10 21:49 –
- 未修改任何插件源码；未发布正式版本

## 一、包一致性

| 项 | 结果 |
|---|---|
| tgz / zip 版本 | 1.2.0-rc.8 / 1.2.0-rc.8 |
| client.js 一致 | ✅ 字节相同 |
| watcher.mjs 一致 | ✅ 字节相同 |
| index.js 一致 | ✅ 字节相同 |
| 运行模块 | health.mjs / activity.mjs / narrative.mjs 均在包内 |

旧版备份：`backup\dsh-live-status-rc7-20261210-214939\`（rc.7 源码 + 数据快照）

## 二、⚠️ 首要发现：宿主缓存旧模块，装新版不生效

安装 rc.8 后重新挂载插件，`host.log` 里出现的仍是 **rc.7 的日志文本**：

```
21:49:49  apply() 进入；node=v24.21.0
21:49:49  已发起 spawn，pid=34480 attempt=0      ← 这句只存在于 rc.7 的 index.js
21:49:49  采集器关闭 code=0 signal=null
```

- rc.8 的 `index.js` 用的是英文 `watcher spawn pid=...`，日志里一次都没出现
- 结论：**卸载/安装/重挂载只重跑 `apply()`，不会重新加载模块代码**；换版本必须重启 DSH
- 影响：本次无法在 GUI 内验证 rc.8 的新逻辑，改用**独立进程直接调用 rc.8 导出的 `superviseWatcher`** 验证

## 三、rc.8 采集器托管验证（独立进程，真实 spawn）

### 3.1 锁冲突：不抢占

```
伪造锁 pid=20500（存活）
[2] 锁冲突: { lockA: 10244, aAlive: true, bExit: 0, lockAfterB: 10244 }
```

- 已有存活实例持锁时，新实例 `exit code=0`，**不删除、不覆盖锁**（`lockAfterB` 未变）
- 旧实例被强杀后锁文件残留（`lockAfterKill: "10244"`），但该 pid 已死，下次启动会正常接管

### 3.2 自动重试（锁冲突场景，code=0 也重试）

```
0s    watcher spawn pid=29600 attempt=0
0.1s  watcher closed code=0
0.4s  watcher spawn pid=25636 attempt=1
0.5s  watcher closed code=0
1.1s  watcher spawn pid=32256 attempt=2
1.2s  watcher closed code=0
2.1s  watcher spawn pid=9580  attempt=3
2.2s  watcher closed code=0
3.4s  watcher spawn pid=34648 attempt=4
3.5s  watcher closed code=0
```

- **code=0 也会重试**（RC7 之前是不重试的），退避序列按 300/600/900/1200 ms 递增
- 5 次后预算耗尽停止，锁始终未被强占

### 3.3 崩溃自动拉起（非 0 退出）

```
watcher spawn pid=35360 attempt=0
watcher closed code=1 signal=null
watcher spawn pid=18316 attempt=1
```

## 四、结论

| 项 | 结果 |
|---|---|
| 锁冲突不抢占 | ✅ |
| code=0 自动重试 + 退避 | ✅（RC7 缺陷已修复） |
| 非 0 崩溃自动拉起 | ✅ |
| 重挂载 | ⚠️ apply 会重跑，但**模块代码不刷新**，换版本需重启 DSH |
| 陈旧锁残留 | ⚠️ 强杀后锁文件留在磁盘（pid 已死，不影响下次接管，但会被 `process.kill(pid,0)` 误判的概率取决于 pid 复用） |

## 五、未验证

- GUI 内 rc.8 的实际渲染与交互（宿主加载的仍是 rc.7 代码，需重启 DSH 后才能看 rc.8 效果）
- 多任务折叠、主题、窄屏（无浏览器控制能力）

## 六、补充：宿主启动 exit 0 的复现结论

- 观察到两次「宿主 spawn 后 130 ms 内 exit code=0」；当时数据目录里存在上一轮遗留的锁/实例。
- 清理锁与残留进程后，**同样方式启动（stdio ignore + windowsHide）可稳定运行**（实测 pid 864，锁=864，数据正常刷新）。
- 因此判定为**上一轮实例/锁竞争导致的暂时现象**，非稳定复现的缺陷。
- 但仍有两点建议：
  1. watcher.pid.recover 守卫目录若因崩溃残留，会导致后续启动一律 exit 0 且无提示（本次未复现，属代码路径风险）。
  2. 宿主对 code=0 的重试依赖 rc.8 的 superviseWatcher；在**宿主仍缓存旧 index.js** 的情况下（见第二节），这个修复不会生效——升级后必须重启 DSH。