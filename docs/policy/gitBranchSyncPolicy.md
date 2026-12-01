# Git 分支与上游同步规范

## 远端角色

| 远端名 | 地址 | 角色 |
| --- | --- | --- |
| `origin` | `https://github.com/HBAI-Ltd/Toonflow-app.git` | 上游官方仓库，只读 |
| `fork` | `https://github.com/yingmingfeng/Toonflow-app.git` | 个人 fork，日常推送目标 |

- 未经明确授权，禁止向 `origin` 推送、删除分支或标签。
- 日常开发与交付只推送到 `fork`。

## 分支角色

- `fork/master`：个人主线，承载独立修改与已完成的功能合并。
- `mainline`：`fork/master` 的本地工作分支，只在本地使用。
- `fork/upstream-sync`：`origin/master` 的逐提交镜像，只读，不写个人提交。
- `fork/feat/dida-provider-integration`：已完成并合入 `fork/master` 的功能分支，保留作历史记录。

## 初始化

```bash
git fetch fork --prune
git fetch origin --prune

git switch -c mainline --track fork/master
git merge --no-ff fork/feat/dida-provider-integration
git push fork mainline:master

git switch -c upstream-sync --track origin/master
git push fork upstream-sync:upstream-sync
```

## 日常同步上游

```bash
git switch upstream-sync
git fetch origin --prune
git merge --ff-only origin/master
git push fork upstream-sync:upstream-sync
```

- `upstream-sync` 只允许快进；快进失败说明分支被污染，必须先查明原因，不得强制覆盖。
- 不得把 `mainline` 或个人提交合并进 `upstream-sync`。
- 不得从 `mainline` 反向合并回 `upstream-sync`。

## 有选择地吸收上游改动

```bash
git switch mainline
git cherry-pick <上游提交sha>
```

- 从 `upstream-sync` 中分析提交，只 cherry-pick 需要的提交到 `mainline`。
- cherry-pick 会生成新的提交哈希；之后不要对 `mainline` 做 `git merge upstream-sync` 全量合并，否则已吸收的改动会被重复引入并产生冲突。
- 用以下命令查看上游还有哪些提交未被等价应用：

```bash
git log --oneline --right-only --cherry-pick mainline...upstream-sync
```

- 若决定全量对齐上游，应新建临时分支验证冲突规模，不直接在 `mainline` 上操作。
- 向上游官方仓库提 PR 时，从 `upstream-sync` 新建主题分支，不从 `mainline` 或 `fork/master` 提 PR。
