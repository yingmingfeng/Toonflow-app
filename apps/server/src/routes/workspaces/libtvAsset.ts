import { Router } from "express";
import { realpath, readFile, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { sendFile } from "@/utils/fileHttp";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";

/**
 * 按需读取 libtv 导出包内的素材。
 *
 * 为什么不把素材复制进工作区：一个画布的素材可达 1.8 GB，导入时全量复制会让
 * 「导入」这个动作从毫秒级变成几分钟。导入只解析 manifest.json，素材留原地，
 * 浏览时再按需读——导入快，且不额外占盘。
 *
 * 安全边界（这个路由能读工作区之外的绝对目录，必须收紧）：
 * - 只允许本机访问；
 * - root 必须是合法的 libtv 导出包（有 manifest.json 且 format 匹配）；
 * - path 解析后必须仍在 root 内（挡 ../ 与符号链接逃逸）。
 */
const inputSchema = z.object({
  root: z.string().min(1).max(4096),
  path: z.string().min(1).max(4096),
});

/** 只暴露素材与缩略图，避免借这个路由读包里的其它文件。 */
const ALLOWED_DIRS = ["assets", "thumbs"];

export default Router().get(
  "/",
  validateFields(inputSchema.shape, "query"),
  async (req, res) => {
    if (!u.workspace.isLocalHostRequest(req)) {
      throw Object.assign(new Error("仅允许本机访问"), { status: 403 });
    }
    const root = String(req.query.root ?? "");
    const requested = String(req.query.path ?? "");
    if (!isAbsolute(root)) throw Object.assign(new Error("导出包路径必须是绝对路径"), { status: 400 });

    const rootReal = await realpath(root).catch(() => {
      throw Object.assign(new Error("导出包目录不存在或已被移动"), { status: 404 });
    });
    // 必须是 libtv 导出包：防止把任意目录当素材根
    const manifestRaw = await readFile(join(rootReal, "manifest.json"), "utf-8").catch(() => "");
    if (!manifestRaw || !manifestRaw.includes('"libtv-canvas-export"')) {
      throw Object.assign(new Error("该目录不是 libtv 导出包"), { status: 400 });
    }

    const target = resolve(rootReal, requested);
    const rel = relative(rootReal, target);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
      throw Object.assign(new Error("素材路径越界"), { status: 400 });
    }
    if (!ALLOWED_DIRS.includes(rel.split(sep)[0] ?? "")) {
      throw Object.assign(new Error("只能读取导出包内的素材与缩略图"), { status: 400 });
    }

    const targetReal = await realpath(target).catch(() => {
      throw Object.assign(new Error("素材不存在"), { status: 404 });
    });
    if (relative(rootReal, targetReal).startsWith("..")) {
      throw Object.assign(new Error("素材路径越界"), { status: 400 });
    }
    const info = await stat(targetReal);
    if (!info.isFile()) throw Object.assign(new Error("只能读取文件"), { status: 400 });

    // 素材不可变（哈希命名），允许浏览器缓存；素材被替换时文件名也会变。
    res.set("Cache-Control", "private, max-age=86400");
    await sendFile(res, targetReal, { dotfiles: "deny" }, (error) => {
      if (error) console.warn("[libtv] 素材读取失败", error);
    });
  },
);
