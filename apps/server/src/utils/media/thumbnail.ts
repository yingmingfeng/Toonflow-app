import { lstat, mkdtemp, readFile, realpath, rm } from "@toonflow/file";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getStatus } from "@/utils/ffmpeg";

const thumbnails = new Map<string, Promise<Buffer>>();
const cacheLimit = 256;
/*
 * 封面提取并发度。
 *
 * 完全串行时，一个 125 个视频的导入画布要约 250 秒才能全部出封面——
 * 这段时间用户看到整片黑块，像是坏了。但也不能全放开：FFmpeg 抽帧是 CPU
 * 密集型，同时起几十个进程会把机器拖死。取 3 作为折中。
 */
const MAX_CONCURRENT = 3;
let active = 0;
const waiting: Array<() => void> = [];

async function withSlot<T>(task: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  active += 1;
  try {
    return await task();
  } finally {
    active -= 1;
    waiting.shift()?.();
  }
}

async function extractThumbnail(path: string) {
  const { tools } = await getStatus();
  const ffmpegPath = tools.ffmpeg.path;
  if (!ffmpegPath || tools.ffmpeg.error) {
    throw Object.assign(new Error("当前环境未安装 FFmpeg，视频封面暂不可用"), { status: 424 });
  }

  const timeout = AbortSignal.timeout(20000);
  const temporaryRoot = await realpath(tmpdir());
  const directory = await mkdtemp(join(temporaryRoot, "toonflowVideoThumbnail"));
  const output = join(directory, "thumbnail.jpg");
  const mov = /\.(mp4|mov|m4v)$/i.test(path);
  const inputOptions = mov
    ? ["-format_whitelist", "mov", "-enable_drefs", "0", "-use_absolute_path", "0"]
    : ["-format_whitelist", "matroska,webm"];
  try {
    const child = Bun.spawn([
      ffmpegPath, "-hide_banner", "-v", "error", "-nostdin", "-n",
      "-protocol_whitelist", "file", "-max_streams", "32", ...inputOptions,
      "-i", path, "-map", "0:v:0", "-frames:v", "1", "-threads", "1",
      "-vf", "scale=480:270:force_original_aspect_ratio=decrease,pad=480:270:(ow-iw)/2:(oh-ih)/2:color=black",
      "-q:v", "5", "-f", "image2", "-update", "1", output,
    ], {
      cwd: directory,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
      windowsHide: true,
      signal: timeout,
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "FFREPORT")),
    });
    const readErrors = async () => {
      const decoder = new TextDecoder();
      let details = "";
      for await (const chunk of child.stderr) details = (details + decoder.decode(chunk, { stream: true })).slice(-2000);
      return details + decoder.decode();
    };
    const [details, code] = await Promise.all([readErrors(), child.exited]);
    if (timeout.aborted) throw Object.assign(new Error("视频封面生成超时"), { status: 504 });
    if (code !== 0) {
      console.warn("视频封面生成失败", details.trim());
      throw Object.assign(new Error("无法生成视频封面，文件格式或编码可能不受支持"), { status: 422 });
    }
    const data = await readFile(output);
    if (!data.length || data.length > 2 * 1024 * 1024) throw Object.assign(new Error("视频封面内容无效"), { status: 422 });
    return data;
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(error => console.warn("视频封面临时目录清理失败", error));
  }
}

export async function getVideoThumbnail(path: string) {
  const file = await lstat(path);
  if (!file.isFile()) throw Object.assign(new Error("只能读取文件"), { status: 400 });
  const key = JSON.stringify([path, file.size, file.mtimeMs]);
  const cached = thumbnails.get(key);
  if (cached) return cached;

  // 小并发提取：串行太慢（导入画布动辄上百个视频），全并发又会压垮 CPU。
  const pending = withSlot(() => extractThumbnail(path));
  if (thumbnails.size >= cacheLimit) {
    const oldest = thumbnails.keys().next().value;
    if (oldest !== undefined) thumbnails.delete(oldest);
  }
  thumbnails.set(key, pending);
  try {
    return await pending;
  } catch (error) {
    if (thumbnails.get(key) === pending) thumbnails.delete(key);
    throw error;
  }
}
