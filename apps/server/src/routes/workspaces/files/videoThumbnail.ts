import { Router } from "express";
import { z } from "zod";
import { getVideoThumbnail } from "@/utils/media/thumbnail";
import u from "@/utils";
import { validateFields } from "@/lib/middleware";

const inputSchema = z.object({
  directory: z.string().min(1).max(4096),
  path: z.string().min(1).max(4096),
});

export default Router().get("/", validateFields(inputSchema.shape, "query"), async (req, res) => {
  const { path } = await u.workspaceFile.resolveWorkspaceFile(req, req.query.directory as string, req.query.path as string);
  if (!/\.(mp4|mov|webm|m4v)$/i.test(path)) throw Object.assign(new Error("只能生成视频封面"), { status: 400 });
  const thumbnail = await getVideoThumbnail(path);
  res.type("jpg").set("Cache-Control", "no-store").send(thumbnail);
});
