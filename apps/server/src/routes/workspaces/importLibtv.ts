import { Router } from "express";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { unzipSync } from "fflate";
import { z } from "zod";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";
import { success } from "@/lib/responseFormat";

/**
 * 从 libtv 导出文件夹导入画布。
 *
 * 源文件在本机（导出器产出）：manifest.json + assets/*。不走 HTTP 上传——单个画布的
 * 素材可达 1.8 GB，multipart/内存 ZIP 都装不下。前端用本机目录选择器拿到路径，
 * 后端只读源目录，把素材复制进工作区 assets/libtv/，再生成一张 toonflowCanvas。
 *
 * 节点语义：生成结果/参考素材以 libtvNode（只读复刻节点）呈现，按产出类型注册
 * IMAGE/VIDEO/STRING 输出端口，可作为入节点拖线给 Toonflow 原生生成节点。
 * 分组用 canvasGroup 节点，保留作者命名与 parentNode 归属。
 */

const inputSchema = z.strictObject({
  directory: z.string().min(1).max(4096),
  sourcePath: z.string().min(1).max(4096),
  name: z.string().trim().min(1).max(200).optional(),
});

type LibtvManifest = {
  format: string;
  version: number;
  source: { name?: string; projectUuid?: string; spaceId?: string };
  viewport: { x: number; y: number; zoom: number };
  nodes: Array<{
    id: string;
    name?: string;
    sourceType?: number;
    outputType: string;
    position: { x: number; y: number };
    measured?: unknown;
    parentKey?: string | null;
    data: Record<string, unknown>;
  }>;
  connections: Array<{ id: string; source: string; target: string; sourceHandle?: string; targetHandle?: string }>;
  assets: Record<string, { kind: string; sourceUrl?: string }>;
};

function dataTypeOf(outputType: string): "IMAGE" | "VIDEO" | "STRING" {
  if (outputType === "IMAGE") return "IMAGE";
  if (outputType === "VIDEO") return "VIDEO";
  return "STRING";
}

function mimeOf(dataType: "IMAGE" | "VIDEO" | "STRING"): string {
  if (dataType === "IMAGE") return "image/png";
  if (dataType === "VIDEO") return "video/mp4";
  return "text/plain";
}

function safeName(name: string, fallback: string) {
  const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/, "").slice(0, 80);
  if (!cleaned || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(cleaned)) return fallback;
  return cleaned;
}

function isWithin(root: string, path: string) {
  const relativePath = path.slice(root.length);
  return relativePath === "" || (relativePath.startsWith(sep) && !relativePath.includes(".."));
}

/**
 * 素材相对路径 → 预生成缩略图的相对路径。
 * 约定与导出器一致：assets/<hash>.<ext> → thumbs/<hash>.jpg。
 * 文件不存在时前端会回退到原图/服务端生成，不需要在这里判断。
 */
function thumbPathOf(asset: string): string {
  return `thumbs/${basename(asset).replace(/\.[^.]+$/, "")}.jpg`;
}

export default Router().post("/", validateFields(inputSchema.shape), async (req, res) => {
  u.mcpControl.assertAppRequest(req);
  const input = inputSchema.parse(req.body);
  const directory = await u.workspace.resolveWorkspace(req, input.directory);

  if (!isAbsolute(input.sourcePath)) throw Object.assign(new Error("导出路径必须是绝对路径"), { status: 400 });
  const inputPath = await realpath(input.sourcePath).catch(() => {
    throw Object.assign(new Error("导出路径不存在"), { status: 404 });
  });
  const inputStat = await stat(inputPath);

  /*
   * sourcePath 支持两种形态：文件夹（manifest.json + assets/）或 .zip 压缩包。
   *
   * 文件夹：素材留在原地不复制，节点记源目录路径（导入毫秒级完成）。
   * zip：必须解压到**持久目录**——节点要长期引用这些素材，解压到临时目录
   *      在导入完成后就会被清掉，画布会立刻变成一堆坏图。这里落到工作区
   *      `.toonflow/libtv-sources/` 下，按画布名分目录，失败才清理。
   */
  let sourceRoot: string;
  let extractedRoot: string | undefined;
  if (inputStat.isDirectory()) {
    sourceRoot = inputPath;
  } else if (inputStat.isFile() && /\.zip$/i.test(inputPath)) {
    const archive = await readFile(inputPath);
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(new Uint8Array(archive));
    } catch {
      throw Object.assign(new Error("zip 解压失败，文件可能已损坏"), { status: 400 });
    }
    const sourceBase = join(directory, ".toonflow", "libtv-sources");
    await mkdir(sourceBase, { recursive: true });
    extractedRoot = await mkdtemp(join(sourceBase, "src-"));
    for (const [rawName, bytes] of Object.entries(entries)) {
      if (rawName.endsWith("/")) continue;
      // 解压前挡掉 zip slip：条目路径不允许逃出目标目录。
      const target = resolve(extractedRoot, rawName);
      if (relative(extractedRoot, target).startsWith("..")) continue;
      await mkdir(resolve(target, ".."), { recursive: true });
      await writeFile(target, bytes);
    }
    // zip 内可能再套一层目录（导出器常打成 out-xxx/manifest.json），定位 manifest 所在层。
    sourceRoot = await locateExportRoot(extractedRoot);
  } else {
    throw Object.assign(new Error("导出路径必须是文件夹或 .zip 压缩包"), { status: 400 });
  }

  let imported = false;
  try {
    let manifest: LibtvManifest;
    try {
      manifest = JSON.parse(await readFile(join(sourceRoot, "manifest.json"), "utf-8")) as LibtvManifest;
    } catch {
      throw Object.assign(new Error("导出包缺少有效的 manifest.json"), { status: 400 });
    }
    if (manifest.format !== "libtv-canvas-export" || !Array.isArray(manifest.nodes) || !Array.isArray(manifest.connections)
      || !manifest.viewport || ![manifest.viewport.x, manifest.viewport.y, manifest.viewport.zoom].every(Number.isFinite)) {
      throw Object.assign(new Error("manifest.json 格式无效或版本不匹配"), { status: 400 });
    }

    imported = true;
    return await importFromRoot(req, res, directory, sourceRoot, manifest, input.name);
  } finally {
    // 成功时保留解压出来的素材（节点长期引用）；失败清理，别留垃圾。
    if (extractedRoot && !imported) {
      await rm(extractedRoot, { recursive: true, force: true }).catch(() => {});
    }
  }
});

/** 在已定位的导出根目录上执行导入（文件夹与 zip 解压后共用）。 */
async function importFromRoot(
  _req: unknown,
  res: { json: (body: unknown) => void },
  directory: string,
  sourceRoot: string,
  manifest: LibtvManifest,
  nameHint?: string,
): Promise<void> {
  // 只锁实际要写的具体路径，不锁工作区根目录——后者会与编辑器等既有锁冲突（EBUSY）。
  const baseName = safeName(nameHint || manifest.source?.name || "libtv 画布", "libtv 画布");
  let canvasId = `${baseName}.json`;
  for (let number = 2; ; number++) {
    const resolved = await u.workspaceFile.resolveWorkspacePath(directory, canvasId, true);
    if (!(await stat(resolved.path).then(() => true, () => false))) break;
    canvasId = `${baseName} (${number}).json`;
  }
  const canvasTarget = await u.workspaceFile.resolveWorkspacePath(directory, canvasId, true);
  const release = u.workspaceFile.lockWorkspaceFiles([canvasTarget.path]);
  try {

    /*
     * 不再把素材复制进工作区。
     *
     * 一个画布的素材可达 1.8 GB，逐个 copyFile 会让「导入」从毫秒级变成几分钟，
     * 而这些副本除了占盘没有任何好处：素材是哈希命名的不可变文件，原样留在导出包里
     * 就能通过 /api/workspaces/libtvAsset 按需读取（支持 Range，视频可拖动）。
     *
     * 这里只做存在性校验——不读内容，125 个素材不到 1 秒。
     */
    const assetNames = Object.keys(manifest.assets || {});
    for (const assetName of assetNames) {
      if (!/^[a-f0-9]{20}\.(png|jpe?g|gif|webp|mp4|mov|webm|mp3|wav|m4a)$/i.test(assetName)) {
        throw Object.assign(new Error(`素材文件名非法：${assetName}`), { status: 400 });
      }
      const realSource = await realpath(join(sourceRoot, "assets", assetName)).catch(() => {
        throw new Error(`素材缺失：${assetName}`);
      });
      if (!isWithin(sourceRoot, realSource)) throw new Error(`素材路径越界：${assetName}`);
    }

    const groupNames = new Map<string, string>();
    for (const node of manifest.nodes) {
      if (node.outputType === "GROUP" && node.name) groupNames.set(node.id, node.name);
    }

    const nodes = manifest.nodes.map((node) => {
      const dataType = dataTypeOf(node.outputType);
      const data = node.data || {};
      const builtinResult = Array.isArray(data.url) ? (data.url[0] as string | undefined) : undefined;
      /*
       * 素材保留在导出包里，节点只记「源包根 + 包内相对路径」：
       * - sourceRoot：绝对路径，供 libtvAsset 路由定位；
       * - resultAsset：包内相对路径（assets/xxx.png），不做工作区拷贝；
       * - thumbAsset：导出器预生成的缩略图（thumbs/xxx.jpg），没有则前端回退。
       * 保留旧 resultUrl 字段兼容本次改动之前导入的画布（那种引的是工作区副本）。
       */
      const resultAsset = builtinResult?.startsWith("assets/") ? builtinResult : undefined;
      const resultUrl = resultAsset ? `assets/libtv/${basename(resultAsset)}` : undefined;
      const params = (data.params && typeof data.params === "object" ? data.params : {}) as Record<string, unknown>;
      const pickRefs = (key: string): Array<{ kind: string; asset: string; label?: string }> => {
        const list = params[key];
        if (!Array.isArray(list)) return [];
        return list.flatMap((item: unknown) => {
          if (!item || typeof item !== "object") return [];
          const value = item as { url?: unknown; label?: unknown };
          if (typeof value.url !== "string" || !value.url.startsWith("assets/")) return [];
          const file = basename(value.url);
          const ext = file.split(".").at(-1)?.toLowerCase();
          const kind = ext === "mp4" || ext === "webm" || ext === "mov" ? "video"
            : ext === "mp3" || ext === "wav" || ext === "m4a" ? "audio" : "image";
          return [{ kind, asset: `assets/${file}`, label: typeof value.label === "string" ? value.label : undefined }];
        });
      };
      const references = [
        ...pickRefs("imageList"), ...pickRefs("videoList"), ...pickRefs("audioList"), ...pickRefs("mixedList"),
      ];
      const prompt = typeof params.prompt === "string" ? params.prompt : "";
      const model = typeof params.model === "string" ? params.model : "";
      const parentKey = node.parentKey && groupNames.has(node.parentKey) ? node.parentKey : undefined;

      if (node.outputType === "GROUP") {
        return {
          id: node.id,
          type: "canvasGroup",
          position: node.position,
          data: { label: node.name || "分组" },
        };
      }

      const mime = mimeOf(dataType);
      const handles = [{ id: "output", type: "source", dataType, label: `${dataType === "IMAGE" ? "图片" : dataType === "VIDEO" ? "视频" : "文本"}输出` }];
      const outputs = {
        output: dataType === "STRING"
          ? { dataType: "STRING", value: prompt }
          : { dataType, value: { url: resultUrl || "", mimeType: mime } },
      };
      const nodeData = {
        label: node.name || `libtv ${dataType}`,
        handles,
        outputs,
        libtv: {
          name: node.name || "",
          sourceType: node.sourceType,
          outputType: dataType,
          prompt,
          model,
          action: typeof data.action === "string" ? data.action : "",
          params,
          sourceRoot,
          resultAsset,
          thumbAsset: resultAsset ? thumbPathOf(resultAsset) : undefined,
          references: references.map((ref) => ({ ...ref, thumbAsset: thumbPathOf(ref.asset) })),
          resultUrl,
          groupName: parentKey ? groupNames.get(parentKey) || "" : "",
        },
      };
      return parentKey ? { id: node.id, type: "remote-libtvNode", position: node.position, parentNode: parentKey, data: nodeData }
        : { id: node.id, type: "remote-libtvNode", position: node.position, data: nodeData };
    });

    const nodeIds = new Set(nodes.map(node => node.id));
    const edges = manifest.connections
      .filter(edge => nodeIds.has(edge.source) && nodeIds.has(edge.target))
      .map(edge => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        sourceHandle: edge.sourceHandle || "output",
        targetHandle: edge.targetHandle || "in",
      }));

    const canvas = {
      toonflowCanvas: true,
      nodes,
      edges,
      viewport: { x: manifest.viewport.x, y: manifest.viewport.y, zoom: Math.max(0.2, Math.min(8, manifest.viewport.zoom)) },
      libtvImport: { projectUuid: manifest.source?.projectUuid, spaceId: manifest.source?.spaceId, assetCount: assetNames.length },
    };
    await u.workspaceFile.writeWorkspaceFile(canvasTarget.path, JSON.stringify(canvas, null, 2), true);

    res.json(success({ id: canvasId, name: basename(canvasId, ".json"), nodes: nodes.length, edges: edges.length, assets: assetNames.length }));
  } finally {
    release();
  }
}

/**
 * 在解压后的目录里找 manifest.json 所在层：
 * 导出器常把内容打进一层父目录（out-xxx/manifest.json），也可能直接落在根。
 * 只向下找一层，够覆盖常见打包方式，又不会误入assets目录。
 */
async function locateExportRoot(root: string): Promise<string> {
  const direct = join(root, "manifest.json");
  if (await stat(direct).then(() => true, () => false)) return root;
  const { readdir } = await import("node:fs/promises");
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const candidate = join(root, entry.name, "manifest.json");
    if (await stat(candidate).then(() => true, () => false)) {
      return join(root, entry.name);
    }
  }
  return root;
}
