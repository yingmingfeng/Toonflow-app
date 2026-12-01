import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const dataDir = process.env.TOONFLOW_DATA_DIR ?? path.join(root, "data");
const settingsPath = path.join(dataDir, "settings.json");
const gatewayStatePath = path.join(
  process.env.APPDATA ?? path.join(process.env.USERPROFILE ?? "", "AppData", "Roaming"),
  "dida",
  "toonflow-gateway.json",
);

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return fallback;
    throw error;
  }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(temp, file);
}

function slug(value) {
  const normalized = String(value)
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase();
  return normalized || "provider";
}

function uniqueProviderId(provider, api, baseUrl) {
  const digest = createHash("sha256").update(`${provider}\n${api}\n${baseUrl}`).digest("hex").slice(0, 6);
  return `dida-${slug(provider)}-${digest}`;
}

function apiUrlOf(entry, custom) {
  let value = String(entry.baseUrl || custom?.baseUrl || "")
    .trim()
    .replace(/\/+$/, "");
  if (!value) return "";
  value = value.replace(/\/chat\/completions$/i, "").replace(/\/messages$/i, "");
  if (entry.api === "anthropic-messages") value = value.replace(/\/v1$/i, "");
  else if (!entry.isCompleteUrl && new URL(value).pathname === "/") value += "/v1";
  return value;
}

function rulesOf(params) {
  return (Array.isArray(params) ? params : [])
    .filter((spec) => spec && typeof spec.id === "string" && spec.disabledBadge !== "agent")
    .map((spec) => {
      const base = { field: spec.id, title: spec.label || spec.id, value: spec.defaultValue ?? "" };
      if (spec.kind === "enum") {
        return { type: "select", ...base, options: (spec.options ?? []).map((value) => ({ value, label: value })) };
      }
      if (spec.kind === "number") {
        return {
          type: "input",
          ...base,
          props: {
            type: "number",
            ...(spec.min !== undefined ? { min: spec.min } : {}),
            ...(spec.max !== undefined ? { max: spec.max } : {}),
            ...(spec.step !== undefined ? { step: spec.step } : {}),
          },
        };
      }
      if (spec.kind === "textarea") {
        return { type: "textarea", ...base, props: { rows: spec.rows ?? 3, ...(spec.maxLength ? { maxLength: spec.maxLength } : {}) } };
      }
      return { type: "input", ...base };
    });
}

function imageModeOf(caps) {
  const modes = Object.keys(caps?.modes ?? {});
  const mapped = [];
  if (modes.includes("text2image")) mapped.push("text");
  if (modes.includes("image2image")) mapped.push("singleImage");
  if (modes.includes("compose")) mapped.push("multiReference");
  return mapped.length ? mapped : ["text"];
}

function videoModeOf(caps) {
  const modes = Object.keys(caps?.capabilities ?? {});
  const mapped = [];
  if (modes.includes("text2video")) mapped.push("text");
  if (modes.includes("image2video")) mapped.push("singleImage");
  if (modes.includes("startEnd")) mapped.push("startEndRequired");
  return mapped.length ? mapped : ["text"];
}

async function fetchCatalog(baseUrl, token, kind) {
  const query = kind === "text" ? "?kind=text" : "";
  const response = await fetch(`${baseUrl}/v1/models${query}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`读取 dida 模型目录失败（HTTP ${response.status}）`);
  const body = await response.json();
  if (!Array.isArray(body.data)) throw new Error("dida 模型目录格式无效");
  return body.data;
}

const state = readJson(gatewayStatePath, null);
if (!state?.baseUrl || !state?.credential) {
  console.log("[dida-sync] dida 网关未启动，保留 Toonflow 现有供应商配置。");
  process.exit(0);
}

const [mediaModels, textModels] = await Promise.all([
  fetchCatalog(state.baseUrl, state.credential),
  fetchCatalog(state.baseUrl, state.credential, "text"),
]);

const settings = readJson(settingsPath, {});
const providerFile = readJson(path.join(process.env.USERPROFILE ?? "", ".dida", "dida-providers.json"), {});
const customProviders = Array.isArray(providerFile.providers) ? providerFile.providers : [];
const existing = Array.isArray(settings.customProviders) ? settings.customProviders : [];
const groups = new Map();
for (const entry of textModels) {
  const custom = customProviders.find((item) => item.name === entry.provider);
  const apiUrl = apiUrlOf(entry, custom);
  if (!apiUrl || (!entry.apiKey && !custom?.apiKey)) continue;
  const key = `${entry.provider}\n${entry.api}\n${apiUrl}`;
  if (!groups.has(key))
    groups.set(key, {
      provider: entry.provider,
      api: entry.api,
      apiUrl,
      apiKey: entry.apiKey || custom?.apiKey || "",
      headers: { ...(custom?.headers ?? {}), ...(entry.headers ?? {}) },
      models: [],
    });
  const group = groups.get(key);
  if (!group.models.some((model) => model.id === entry.model)) group.models.push({ id: entry.model, label: entry.label || entry.model });
}

const syncedText = [...groups.values()].map((group) => ({
  id: uniqueProviderId(group.provider, group.api, group.apiUrl),
  label: `dida · ${group.provider}`,
  apiUrl: group.apiUrl,
  apiKey: group.apiKey,
  protocol: group.api,
  ...(group.headers ? { headers: group.headers } : {}),
  models: group.models,
}));
const syncedIds = new Set(syncedText.map((provider) => provider.id));
settings.customProviders = [
  ...existing.filter((provider) => typeof provider?.id !== "string" || (!provider.id.startsWith("dida-") && !syncedIds.has(provider.id))),
  ...syncedText,
];
settings.mediaProviderConfigs = {
  ...(settings.mediaProviderConfigs && typeof settings.mediaProviderConfigs === "object" ? settings.mediaProviderConfigs : {}),
  dida: { apiUrl: state.baseUrl, apiKey: state.credential },
};
writeJsonAtomic(settingsPath, settings);

const models = mediaModels.map((model) => ({
  id: model.id,
  label: model.label || model.model,
  type: model.type,
  ...(model.kind === "music" || model.kind === "speech" ? { associationSkills: model.kind } : {}),
  ...(model.type === "image" ? { mode: imageModeOf(model.caps) } : {}),
  ...(model.type === "video" ? { mode: videoModeOf(model.caps) } : {}),
  ...(model.params?.length ? { rules: rulesOf(model.params) } : {}),
}));
const templatePath = path.join(root, "packages", "providers", "src", "media", "dida.ts");
const template = fs.readFileSync(templatePath, "utf8");
const start = template.indexOf("// <dida-models>");
const end = template.indexOf("// </dida-models>");
if (start < 0 || end < 0) throw new Error("dida 供应商模板缺少模型标记");
const formatted = JSON.stringify(models, null, 2).replace(/\n/g, "\n  ");
const source = `${template.slice(0, start)}// <dida-models>\n  models: ${formatted},\n  // </dida-models>${template.slice(end + "// </dida-models>".length)}`;
const providerDir = path.join(dataDir, "providers");
fs.mkdirSync(providerDir, { recursive: true });
fs.writeFileSync(path.join(providerDir, "dida.ts"), source, { mode: 0o600 });
console.log(`[dida-sync] 已同步 ${syncedText.length} 个文本供应商、${models.length} 个媒体模型。`);
