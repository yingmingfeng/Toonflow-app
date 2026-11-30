# Toonflow × dida 插件

把 Toonflow 工作台直接接入 dida 会话标签。

## 运行方式

Toonflow 是 Bun + Vue 的全栈工程。生产构建后，`apps/server` 在同一个端口提供：

- `build/web` 前端静态资源；
- 同源 `/api/*` 接口；
- Agent、项目文件、任务队列、FFmpeg 等后端能力。

因此插件不需要复制前端文件，也不需要 iframe。开发模式通过 `development` 声明前端入口、`developmentBackend` 声明后端服务，通过 `devServer` 描述启动命令（端口刻意避开 5173/3000 等常见默认端口）：

```json
{
  "entryUrl": "../build/web/index.html",
  "development": "http://127.0.0.1:13711/",
  "developmentBackend": "http://127.0.0.1:13710/",
  "devServer": {
    "command": "bun",
    "args": ["run", "dev"],
    "cwd": "..",
    "healthcheck": "/"
  }
}
```

`entryUrl` 指向静态构建产物，`development` 指向开发服务。dida 开发模式会按 `devServer` 启停 Toonflow，并在顶部标签中直接加载 `development` 地址。Windows 上如果 `bun` 只有 `.cmd` 垫片，`command` 要改成真实 `bun.exe` 的绝对路径。

## 安装

先安装依赖并构建 Toonflow：

```bash
bun run --cwd E:/VibeCoding/workspace/应用插件/Toonflow-app install --frozen-lockfile
bun run --cwd E:/VibeCoding/workspace/应用插件/Toonflow-app build
```

再登记 dida 开发插件：

```bash
node E:/VibeCoding/workspace/应用插件/Toonflow-app/dida-plugin/install.mjs
```

脚本不复制源码，只把 `Toonflow-app/dida-plugin` 写入 `~/.dida/plugins/dev-plugins.json`，并将入口登记到 `plugins.json`。之后在 dida 插件页进入「开发模式」，点击启动服务并打开 Toonflow。

## 边界

- 开发服务由 dida 按 `devServer` 配置启停；服务已在运行时不会重复拉起。
- Toonflow 的账号与登录态由 Toonflow 页面自己管理。
- 插件使用 dida 的 bridge 运行时，不授予 Node 或任意文件权限。
- 当前入口只允许 dida 接受的本机 HTTP(S) 地址，不支持公网 URL。
- `entryUrl` 是静态产物登记入口；`build/web` 仍使用 `/assets` 与 `/api`，直接 `file://` 打开不是独立生产方案，生产模式仍需后端托管或额外适配。
