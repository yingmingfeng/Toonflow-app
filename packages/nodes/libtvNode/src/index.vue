<template>
  <nodeSkeleton
    v-bind="nodeProps"
    readOnly
    topWidth="360px"
    :downloadUrl="downloadUrl"
    :downloadName="resultFileName">
    <div class="libtvBody nopan nowheel">
      <!-- 媒体：独立一块，和信息面板分开，对齐 libtv 的两段式观感 -->
      <div class="libtvMedia" :class="{ empty: !hasMedia }">
        <template v-if="hasMedia">
          <img
            v-if="outputType === 'IMAGE'"
            class="libtvImage"
            :src="imageSrc"
            :alt="displayName"
            draggable="false" />
          <mediaPreview
            v-else-if="outputType === 'VIDEO' && resultMedia"
            :media="resultMedia"
            kind="video"
            :thumbnailUrl="resultThumbnailUrl"
            :active="activeVideo === 'result'"
            :label="displayName"
            @update:active="setActiveVideo('result', $event)" />
        </template>
        <div v-else class="libtvMediaEmpty" role="status">
          <component :is="outputType === 'VIDEO' ? IconVideo : IconPhoto" :size="22" aria-hidden="true" />
          <span>{{ outputType === "STRING" ? "纯文本节点" : "暂无素材" }}</span>
        </div>
        <!-- 左上角类型角标：素材/生成 区分，避免把导入的参考素材当生成结果 -->
        <span class="libtvKind">{{ kindLabel }}</span>
        <!-- readOnly 节点不渲染骨架顶栏，下载入口只能放在媒体上（悬停出现） -->
        <a
          v-if="downloadUrl"
          class="libtvDownload"
          :href="downloadUrl"
          :download="resultFileName"
          title="下载原文件"
          aria-label="下载原文件"
          @click.stop>
          <IconDownload :size="14" aria-hidden="true" />
        </a>
      </div>

      <!-- 信息面板 -->
      <div class="libtvPanel">
        <!-- 参数条：模型 · 画幅 · 分辨率 · 数量（视频补时长/音轨） -->
        <div v-if="metaItems.length" class="libtvMeta">
          <template v-for="(item, index) in metaItems" :key="item.key">
            <span v-if="index" class="libtvDot" aria-hidden="true">·</span>
            <span class="libtvMetaItem" :class="item.emphasis ? 'isModel' : ''">{{ item.value }}</span>
          </template>
        </div>

        <!-- 提示词：默认四行，可展开 -->
        <div v-if="prompt" class="libtvPromptBlock">
          <div class="libtvPrompt" :class="promptExpanded ? 'expanded' : 'clamped'">{{ prompt }}</div>
          <div class="libtvPromptFoot">
            <button class="libtvLink" type="button" @click.stop="promptExpanded = !promptExpanded">
              {{ promptExpanded ? "收起" : "展开全部" }}
            </button>
            <span class="libtvCount">{{ prompt.length }} 字</span>
            <button class="libtvIconBtn" type="button" title="复制提示词" aria-label="复制提示词" @click.stop="copyPrompt">
              <IconCopy :size="14" aria-hidden="true" />
            </button>
          </div>
        </div>
        <div v-else class="libtvPromptEmpty">（无提示词）</div>

        <!-- 参考资料：横向缩略图条 -->
        <div v-if="referenceMedia.length" class="libtvRefs">
          <div v-for="(ref, index) in referenceMedia" :key="index" class="libtvRef" :title="ref.label || `参考 ${index + 1}`">
            <mediaPreview
              v-if="ref.kind !== 'audio'"
              :media="ref.media"
              :kind="ref.kind"
              :thumbnailUrl="ref.thumbnailUrl"
              :active="activeVideo === `ref-${index}`"
              :label="ref.label || `参考 ${index + 1}`"
              compact
              @update:active="setActiveVideo(`ref-${index}`, $event)" />
            <div v-else class="libtvRefAudio"><IconMusic :size="16" aria-hidden="true" /></div>
            <span class="libtvRefIndex">{{ index + 1 }}</span>
          </div>
        </div>

        <!-- 相机：仅当导出数据里确实启用了相机控制才显示 -->
        <div v-if="cameraSummary" class="libtvCamera">
          <IconCamera :size="13" aria-hidden="true" />
          <span>{{ cameraSummary }}</span>
        </div>

        <!-- 底部：分组标签 -->
        <div v-if="groupName" class="libtvFoot">
          <span class="libtvGroupTag">{{ groupName }}</span>
        </div>
      </div>
    </div>
  </nodeSkeleton>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { ElMessage } from "element-plus";
import {
  IconBox,
  IconCamera,
  IconCopy,
  IconDownload,
  IconMusic,
  IconPhoto,
  IconVideo,
} from "@tabler/icons-vue";
import { nodeSkeleton, useNode, type NodeDataType, type NodeHandle, type NodeMediaValue, type NodeOutput } from "@toonflow/nodes-scaffold/runtime";
import mediaPreview from "./components/mediaPreview.vue";

defineOptions({
  inheritAttrs: false,
  icon: IconBox,
  handles: [] satisfies NodeHandle[],
});

const { node, nodeProps, handles, outputs, files, updateNodeInternals } = useNode({ label: "libtv 节点" });
const workspaceFiles = files.getWorkspaceFiles();
const activeVideo = ref<string>();
const promptExpanded = ref(false);

type LibtvData = {
  sourceType?: number;
  outputType?: string;
  name?: string;
  prompt?: string;
  model?: string;
  action?: string;
  params?: Record<string, unknown>;
  references?: Array<{ kind: "image" | "video" | "audio"; asset: string; label?: string; thumbAsset?: string }>;
  /** 导出包根目录（绝对路径）：素材按需从这里读，不复制进工作区。 */
  sourceRoot?: string;
  /** 包内相对路径（assets/xxx.png）。 */
  resultAsset?: string;
  /** 导出器预生成的缩略图相对路径（thumbs/xxx.jpg）。 */
  thumbAsset?: string;
  /** 旧画布兼容：早期导入会把素材复制到工作区 assets/libtv/ 下。 */
  resultUrl?: string;
  groupName?: string;
};

/** 把「导出包根 + 包内相对路径」拼成可读 URL；缺任一项返回空串。 */
function libtvAssetUrl(root: string | undefined, asset: string | undefined): string {
  if (!root || !asset) return "";
  return `/api/workspaces/libtvAsset?${new URLSearchParams({ root, path: asset })}`;
}

const info = computed<LibtvData>(() => ((node.data as typeof node.data & { libtv?: LibtvData }).libtv ?? {}));
const displayName = computed(() => info.value.name || node.data.label || "libtv 节点");
const rawType = computed(() => info.value.outputType || "TEXT");
const outputType = computed(() => (rawType.value === "IMAGE" || rawType.value === "VIDEO" ? rawType.value : "STRING"));
const prompt = computed(() => info.value.prompt || "");
const model = computed(() => info.value.model || "");
const references = computed(() => info.value.references || []);
const groupName = computed(() => info.value.groupName || "");

/** 素材节点（image_resource / video_resource）与生成结果要能区分开。 */
const kindLabel = computed(() => {
  const action = info.value.action || "";
  if (action.endsWith("_resource")) return "素材";
  if (action.endsWith("_generate")) return "生成";
  return outputType.value === "VIDEO" ? "视频" : outputType.value === "IMAGE" ? "图片" : "文本";
});

/**
 * 媒体地址：新画布直接指向导出包（按需读取，不占工作区）；旧画布回退到工作区副本。
 * 节点只持有「根 + 相对路径」，源包被移动/删除时会读不到——这是不复制素材的代价，
 * 换来的是一次导入从分钟级降到秒级。
 */
const resultSrc = computed(() =>
  libtvAssetUrl(info.value.sourceRoot, info.value.resultAsset) || info.value.resultUrl || "",
);
const resultMedia = computed<NodeMediaValue | undefined>(() => {
  const url = resultSrc.value;
  if (!url || outputType.value === "STRING") return undefined;
  return { url, mimeType: outputType.value === "IMAGE" ? "image/png" : "video/mp4" };
});
/** 缩略图：导出器预生成的 thumbs/<hash>.jpg；没有则返回空串，由组件回退。 */
const resultThumbnailUrl = computed(() => libtvAssetUrl(info.value.sourceRoot, info.value.thumbAsset));
const hasMedia = computed(() => (outputType.value === "IMAGE" || outputType.value === "VIDEO") && !!resultSrc.value);
const downloadUrl = computed(() => resultSrc.value);
const resultFileName = computed(() =>
  (info.value.resultAsset || info.value.resultUrl || "").split(/[\\/]/).at(-1) || "素材",
);
/** 图片用缩略图做占位、原图按需加载；直接渲染原图会让首屏同时拉几十张大图。 */
const imageSrc = computed(() => resultThumbnailUrl.value || resultSrc.value);

/** 模型 id 转可读名：lib-image-2.5-s → Lib Image 2.5 S。 */
function prettyModel(id: string): string {
  return id
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => (/^[0-9.]+$/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(" ");
}

/**
 * 参数条：只放导出数据里真实存在的字段。
 * libtv 面板上的「风格/配色/构图」是它的操作入口，导入数据里没有对应内容，
 * 做成按钮只会点了没反应 —— 这里只呈现元信息，不复刻假交互。
 */
const metaItems = computed<Array<{ key: string; value: string; emphasis?: boolean }>>(() => {
  const params = (info.value.params || {}) as Record<string, unknown>;
  const settings = (params.settings && typeof params.settings === "object" ? params.settings : {}) as Record<string, unknown>;
  const items: Array<{ key: string; value: string; emphasis?: boolean }> = [];
  if (model.value) items.push({ key: "model", value: prettyModel(model.value), emphasis: true });
  const ratio = typeof settings.ratio === "string" ? settings.ratio : "";
  if (ratio) items.push({ key: "ratio", value: ratio });
  const resolution = typeof settings.resolution === "string" ? settings.resolution.toUpperCase() : "";
  if (resolution) items.push({ key: "resolution", value: resolution });
  if (outputType.value === "VIDEO") {
    const duration = Number(settings.duration);
    if (Number.isFinite(duration) && duration > 0) items.push({ key: "duration", value: `${duration}s` });
    if (settings.enableSound === "on") items.push({ key: "sound", value: "含音轨" });
  }
  const count = Number(params.count);
  if (Number.isFinite(count) && count > 1) items.push({ key: "count", value: `${count} 张` });
  return items;
});

/** 相机参数：导出里相机控制有实际配置时才显示一行摘要。 */
const cameraSummary = computed(() => {
  const params = (info.value.params || {}) as Record<string, unknown>;
  const camera = (params.cameraControl && typeof params.cameraControl === "object"
    ? params.cameraControl
    : {}) as Record<string, unknown>;
  if (!camera.enabled) return "";
  const parts = [camera.camera, camera.lens, camera.focal, camera.aperture]
    .filter((part): part is string => typeof part === "string" && !!part)
    .map((part) => part.replace(/_/g, " "));
  return parts.join(" · ");
});

const referenceMedia = computed(() =>
  references.value.map((ref) => {
    const src = libtvAssetUrl(info.value.sourceRoot, ref.asset) || workspaceFiles.readUrl(ref.asset || "");
    return {
      ...ref,
      media: { url: src, mimeType: ref.kind === "image" ? "image/png" : "video/mp4" },
      // 图片参考也用预生成缩略图；视频没缩略图时 mediaPreview 会显示占位并在播放时取原片。
      thumbnailUrl: libtvAssetUrl(info.value.sourceRoot, ref.thumbAsset),
    };
  }),
);

function setActiveVideo(key: string, active: boolean) {
  activeVideo.value = active ? key : undefined;
}

// 输出端口跟随 libtv 节点的产出类型；作为入节点供下游生成节点引用。
const handleId = "output";
const dataType = outputType.value as NodeDataType;
const outputLabel = outputType.value === "IMAGE" ? "图片" : outputType.value === "VIDEO" ? "视频" : "文本";
handles.value = [{ id: handleId, type: "source", dataType, label: `${outputLabel}输出` } satisfies NodeHandle];
const mediaUrl = info.value.resultUrl;
outputs.value = {
  [handleId]: (dataType === "STRING"
    ? { dataType: "STRING", value: prompt.value }
    : { dataType, value: { url: mediaUrl || "", mimeType: dataType === "IMAGE" ? "image/png" : "video/mp4" } }) as NodeOutput,
};
updateNodeInternals();

async function copyPrompt() {
  if (!prompt.value) return;
  try {
    await navigator.clipboard.writeText(prompt.value);
    ElMessage.success("提示词已复制");
  } catch {
    ElMessage.warning("复制失败，请手动选择文本");
  }
}
</script>

<style lang="scss" scoped>
.libtvBody {
  display: flex;
  width: 360px;
  flex-direction: column;
  gap: 8px;
  color: var(--el-text-color-primary);
  font-size: 12px;
}

/* ── 媒体 ─────────────────────────────────────────────── */
.libtvMedia {
  position: relative;
  overflow: hidden;
  border-radius: 10px;
  background: var(--el-fill-color-darker);

  &.empty {
    display: flex;
    aspect-ratio: 16 / 9;
    align-items: center;
    justify-content: center;
  }
}

.libtvImage {
  display: block;
  width: 100%;
  max-height: 260px;
  object-fit: contain;
}

.libtvMediaEmpty {
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  color: var(--el-text-color-placeholder);
  font-size: 11px;
}

.libtvKind {
  position: absolute;
  top: 8px;
  left: 8px;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--el-bg-color-overlay);
  color: var(--el-text-color-secondary);
  font-size: 10px;
  line-height: 14px;
  letter-spacing: 0.02em;
  pointer-events: none;
}

.libtvDownload {
  position: absolute;
  top: 7px;
  right: 7px;
  display: inline-flex;
  width: 24px;
  height: 24px;
  align-items: center;
  justify-content: center;
  border-radius: 7px;
  background: var(--el-bg-color-overlay);
  color: var(--el-text-color-secondary);
  opacity: 0;
  transition: opacity 0.15s ease;

  .libtvMedia:hover &,
  &:focus-visible {
    opacity: 1;
  }

  &:hover { color: var(--el-text-color-primary); }
}

/* ── 信息面板 ─────────────────────────────────────────── */
.libtvPanel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px 11px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 12px;
  background: var(--el-fill-color-lighter);
}

.libtvMeta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  color: var(--el-text-color-secondary);
  font-size: 11px;
  line-height: 16px;
  font-variant-numeric: tabular-nums;

  .isModel {
    color: var(--el-text-color-primary);
    font-weight: 500;
  }
}

.libtvDot {
  color: var(--el-text-color-placeholder);
}

.libtvMetaItem {
  white-space: nowrap;
}

/* ── 提示词 ───────────────────────────────────────────── */
.libtvPromptBlock {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.libtvPrompt {
  color: var(--el-text-color-primary);
  font-size: 12px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;

  &.clamped {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 4;
    line-clamp: 4;
  }

  &.expanded {
    max-height: 320px;
    overflow: auto;
  }
}

.libtvPromptEmpty {
  color: var(--el-text-color-placeholder);
  font-size: 11px;
}

.libtvPromptFoot {
  display: flex;
  align-items: center;
  gap: 10px;
}

.libtvLink {
  padding: 0;
  border: 0;
  background: none;
  color: var(--el-color-primary);
  font-size: 11px;
  line-height: 16px;
  cursor: pointer;

  &:hover { text-decoration: underline; }
  &:focus-visible { outline: 1px solid var(--el-color-primary); outline-offset: 2px; }
}

.libtvCount {
  color: var(--el-text-color-placeholder);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}

.libtvIconBtn {
  display: inline-flex;
  width: 20px;
  height: 20px;
  margin-left: auto;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--el-text-color-secondary);
  cursor: pointer;

  &:hover { background: var(--el-fill-color-dark); color: var(--el-text-color-primary); }
  &:focus-visible { outline: 1px solid var(--el-color-primary); }
}

/* ── 参考资料 ─────────────────────────────────────────── */
.libtvRefs {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding-bottom: 2px;
  scrollbar-width: thin;

  &::-webkit-scrollbar { height: 4px; }
  &::-webkit-scrollbar-thumb {
    border-radius: 2px;
    background: var(--el-border-color);
  }
}

.libtvRef {
  position: relative;
  flex: none;
  width: 56px;

  :deep(.mediaPreview.compact) {
    width: 56px;
    height: 56px;
    border-radius: 8px;
  }
}

.libtvRefAudio {
  display: flex;
  width: 56px;
  height: 56px;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  background: var(--el-fill-color-dark);
  color: var(--el-text-color-secondary);
}

.libtvRefIndex {
  position: absolute;
  top: 3px;
  left: 3px;
  min-width: 14px;
  padding: 0 3px;
  border-radius: 4px;
  background: var(--el-bg-color-overlay);
  color: var(--el-text-color-secondary);
  font-size: 9.5px;
  line-height: 14px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

/* ── 相机 / 底部 ──────────────────────────────────────── */
.libtvCamera {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--el-text-color-secondary);
  font-size: 11px;
  line-height: 16px;
}

.libtvFoot {
  display: flex;
  align-items: center;
  gap: 6px;
}

.libtvGroupTag {
  padding: 1px 7px;
  border-radius: 4px;
  background: var(--el-fill-color-dark);
  color: var(--el-text-color-secondary);
  font-size: 10.5px;
  line-height: 16px;
}
</style>
