# 发布流程

改完代码要发版时，照这个顺序做。所有命令都在仓库根目录执行。

## 1. 改版本号

`package.json` 里的 `version`，按语义化改：

- 修 bug / 文案：`1.1.4` → `1.1.5`
- 加功能：`1.1.x` → `1.2.0`
- 不兼容改：`1.x` → `2.0.0`

## 2. 写 CHANGELOG

在 `CHANGELOG.md` 顶部加一节，写清楚「改了什么 / 为什么」，别只写“优化”。已知限制有变化也要同步到 README。

## 3. 本地验证

```powershell
# 语法
node --check index.js; node --check client.js; node --check watcher.mjs

# 装到自己的 profile 试（会改动正在用的插件，注意）
# dsh plugin --profile <profile> add ./<包>.tgz
```

## 4. 提交与打标签

```powershell
git add -A
git commit -m "feat: 简述这版做了什么"
git tag -a v1.1.5 -m "1.1.5: 一句话说明"
git push origin main
git push origin v1.1.5
```

## 5. 打安装包（可选，给不用 git 的人）

```powershell
npm pack
```

产物 `dsh-live-status-<version>.tgz` 不要提交进仓库（`.gitignore` 已排除）。

## 6. 在 GitHub 建 Release

仓库页 → **Releases** → **Draft a new release** → 选刚推的 tag → 标题填版本号 → 正文里贴 CHANGELOG 那一段 → 发布。

**Release 的意义**：别人能看到“这是个有版本记录的项目”，而不是一次性代码；也方便别人引用具体版本。

## 7. 提交信息规范

采用 Conventional Commits，英文、一句话、说清做了什么：

```
feat: add live session status bar
fix: keep panel position when sidebar is open
docs: update project attribution
refactor: split watcher into modules
chore: bump version to 1.1.6
```

- 前缀只用 `feat` / `fix` / `docs` / `refactor` / `chore` / `test`
- 不用句号结尾，不加 emoji，不写“优化”这种空话
- 一条提交只做一件事；改版本号单独一条 `chore: bump version to x.y.z`
- **不重写已公开的历史**，风格从下一条提交开始统一

## 8. 别忘的几条

- 兼容性只在验证过的 DSH 版本上声明，别写“支持所有版本”
- 别人的名字 / 仓库 / 代码不要写进 README 做对比
- 提交作者身份保持中性（本仓库已设为 `dsh-live-status <dsh-live-status@users.noreply.github.com>`）
