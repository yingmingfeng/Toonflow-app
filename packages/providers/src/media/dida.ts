const rules = [
  {
    type: "input",
    field: "apiUrl" as const,
    title: "dida 网关地址",
    value: "http://127.0.0.1:43117",
  },
  {
    type: "input",
    field: "apiKey" as const,
    title: "dida 网关令牌",
    value: "",
    props: { type: "password", showPassword: true, autocomplete: "off" },
  },
] as const;

const version = "1.0.0";

type DidaConfig = ProviderConfig<typeof rules>;

function endpoint(config: { apiUrl: string }, path: string) {
  return `${config.apiUrl.replace(/\/+$/, "")}${path}`;
}

async function bodyOf(response: Response): Promise<Record<string, unknown>> {
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`dida 网关返回了非 JSON 响应（HTTP ${response.status}）`);
  }
  if (!response.ok) {
    const message = body && typeof body === "object" && "error" in body ? String((body as { error: unknown }).error) : text;
    throw new Error(message || `dida 网关请求失败（HTTP ${response.status}）`);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("dida 网关响应格式无效");
  }
  return body as Record<string, unknown>;
}

async function upload(this: ProviderContext<DidaConfig>, input: MediaInput): Promise<string> {
  let bytes: Uint8Array;
  let name = "upload.bin";
  let mimeType = "application/octet-stream";
  if (input.type === "url") {
    const response = await this.tool.fetch(input.url);
    if (!response.ok) throw new Error(`参考素材下载失败（HTTP ${response.status}）`);
    const length = Number(response.headers.get("content-length") ?? "0");
    if (length > 100 * 1024 * 1024) throw new Error("参考素材超过 100MB 上限");
    bytes = new Uint8Array(await response.arrayBuffer());
    name = input.name ?? decodeURIComponent(new URL(input.url).pathname.split("/").pop() ?? name);
    mimeType = input.mimeType ?? response.headers.get("content-type") ?? mimeType;
  } else {
    bytes = input.type === "binary" ? input.data : Uint8Array.from(Buffer.from(input.data, "base64"));
    name = input.name ?? name;
    mimeType = input.mimeType;
  }
  if (bytes.byteLength > 100 * 1024 * 1024) throw new Error("参考素材超过 100MB 上限");
  const response = await this.tool.fetch(endpoint(this.config, `/v1/assets?filename=${encodeURIComponent(name)}`), {
    method: "PUT",
    headers: { Authorization: `Bearer ${this.config.apiKey}`, "Content-Type": mimeType },
    body: Buffer.from(bytes),
  });
  const body = await bodyOf(response);
  if (typeof body.id !== "string" || !body.id) throw new Error("dida 网关没有返回素材 ID");
  return `dida-asset://${body.id}`;
}

async function generate(this: ProviderContext<DidaConfig>, path: string, request: Record<string, unknown>): Promise<MediaAsset[]> {
  const response = await this.tool.fetch(endpoint(this.config, path), {
    method: "POST",
    headers: { Authorization: `Bearer ${this.config.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify(request),
  });
  const body = await bodyOf(response);
  if (!Array.isArray(body.assets)) throw new Error("dida 网关没有返回媒体资产");
  return body.assets.map((asset) => {
    if (!asset || typeof asset !== "object" || Array.isArray(asset)) throw new Error("dida 媒体资产格式无效");
    const item = asset as { url?: unknown; mediaType?: unknown; name?: unknown; mimeType?: unknown };
    if (typeof item.url !== "string" || !item.url) throw new Error("dida 媒体资产缺少地址");
    return {
      type: "url",
      url: item.url,
      mediaType: item.mediaType === "video" ? "video" : item.mediaType === "audio" ? "audio" : "image",
      ...(typeof item.name === "string" ? { name: item.name } : {}),
      ...(typeof item.mimeType === "string" ? { mimeType: item.mimeType } : {}),
    };
  });
}

export default {
  id: "dida",
  label: "dida 已配置模型",
  version,
  rules,
  // <dida-models>
  models: [],
  // </dida-models>
  async generateImage(request: ImageRequest) {
    const images = await Promise.all((request.images ?? []).map((input) => upload.call(this, input)));
    const mask = request.mask ? await upload.call(this, request.mask) : undefined;
    return generate.call(this, "/v1/generate/image", {
      model: request.model,
      prompt: request.prompt,
      images,
      ...(mask ? { mask } : {}),
      ...(request.n !== undefined ? { n: request.n } : {}),
      ...(request.ratio ? { ratio: request.ratio } : {}),
      ...(request.size ? { size: request.size } : {}),
      ...(request.quality ? { quality: request.quality } : {}),
      ...(request.outputFormat ? { outputFormat: request.outputFormat } : {}),
      other: request.other ?? {},
    });
  },
  async generateVideo(request: VideoRequest) {
    const images = await Promise.all((request.images ?? []).map((input) => upload.call(this, input)));
    const videos = await Promise.all((request.videos ?? []).map((input) => upload.call(this, input)));
    const audios = await Promise.all((request.audios ?? []).map((input) => upload.call(this, input)));
    const firstFrame = request.firstFrame ? await upload.call(this, request.firstFrame) : undefined;
    const lastFrame = request.lastFrame ? await upload.call(this, request.lastFrame) : undefined;
    return generate.call(this, "/v1/generate/video", {
      model: request.model,
      prompt: request.prompt,
      images,
      videos,
      audios,
      ...(firstFrame ? { firstFrame } : {}),
      ...(lastFrame ? { lastFrame } : {}),
      ...(request.duration !== undefined ? { duration: request.duration } : {}),
      ...(request.ratio ? { ratio: request.ratio } : {}),
      ...(request.resolution ? { resolution: request.resolution } : {}),
      ...(request.generateAudio !== undefined ? { generateAudio: request.generateAudio } : {}),
      ...(request.watermark !== undefined ? { watermark: request.watermark } : {}),
      other: request.other ?? {},
    });
  },
  async generateAudio(request: AudioRequest) {
    const audios = await Promise.all((request.audios ?? []).map((input) => upload.call(this, input)));
    const kind = request.model.startsWith("speech:") ? "speech" : "music";
    const other = request.other ?? {};
    return generate.call(this, "/v1/generate/audio", {
      model: request.model,
      kind,
      ...(request.text ? { text: request.text } : {}),
      ...(request.prompt ? { prompt: request.prompt } : {}),
      ...(request.voice ? { voice: request.voice } : {}),
      ...(typeof other.voice_description === "string" ? { voice_description: other.voice_description } : {}),
      ...(typeof other.duration === "number" ? { duration: other.duration } : {}),
      ...(typeof other.lyrics === "string" ? { lyrics: other.lyrics } : {}),
      audios,
      other,
    });
  },
} satisfies ProviderDefinition<typeof rules>;
