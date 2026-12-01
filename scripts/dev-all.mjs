/**
 * 并行启动前端与后端开发服务。
 *
 * 为什么不用 `bun run --filter '@toonflow/web' --filter '@toonflow/server' dev`：
 * 实测该写法只启动了其中一个包（server 起来了、web 的 Vite 从未启动），
 * 而清单里 development 指向 web，导致 dida 标签加载时白屏。这里显式起两个
 * 子进程，任一退出即清理另一个，行为可预期。
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const bun = process.execPath;
// 必须用 fileURLToPath：直接取 URL.pathname 会把中文目录编码成 %XX，cwd 失效报 ENOENT。
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

const targets = [
  { name: "web", filter: "@toonflow/web" },
  { name: "server", filter: "@toonflow/server" },
];

const children = new Map();
let exiting = false;

function shutdown(code) {
  if (exiting) return;
  exiting = true;
  for (const child of children.values()) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
    }
  }
  setTimeout(() => process.exit(code), 300);
}

for (const target of targets) {
  const child = spawn(bun, ["run", "--filter", target.filter, "dev"], {
    cwd: root,
    stdio: "inherit",
    windowsHide: true,
  });
  children.set(target.name, child);
  child.on("exit", (code) => {
    // 任一子进程退出（含 Ctrl+C）就一起停，避免留下半套服务。
    shutdown(code ?? 0);
  });
  child.on("error", (error) => {
    console.error(`[dev] 启动 ${target.name} 失败：`, error);
    shutdown(1);
  });
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => shutdown(0));
}
