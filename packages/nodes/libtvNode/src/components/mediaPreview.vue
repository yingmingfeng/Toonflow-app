<template>
  <div class="mediaPreview" :class="{ compact }">
    <img v-if="kind === 'image'" class="imagePreview" :src="thumbnailUrl || imageSrc" :alt="label" draggable="false" />
    <div
      v-else
      class="videoStage"
      @pointerenter="onEnter"
      @pointerleave="onLeave"
      @click.stop="pin">
      <!--
        缩略图与播放器叠在同一块舞台上：
        - 未播放：只显示封面（轻量，不请求视频）；
        - hover 预览：静音循环自动播放，方便快速浏览素材；
        - 点击后：进入「固定播放」，显示自定义控件。
        hover 预览受画布缩放门限约束——画得很小时鼠标划过大片节点会同时起一堆播放器。
      -->
      <img
        v-if="!videoVisible"
        class="videoCover"
        :class="{ dimmed: hovering }"
        :src="thumbnailUrl && !thumbnailFailed ? thumbnailUrl : ''"
        :alt="label"
        draggable="false"
        @error="thumbnailFailed = true" />
      <div v-if="!videoVisible && (!thumbnailUrl || thumbnailFailed)" class="videoFallback">
        <icon-video :size="28" aria-hidden="true" />
        <span>视频</span>
      </div>
      <video
        v-if="videoVisible"
        ref="videoEl"
        class="videoPlayer"
        :src="videoSrc"
        :muted="!pinned"
        :loop="!pinned"
        playsinline
        preload="none"
        @timeupdate="onTimeUpdate"
        @loadedmetadata="onLoadedMetadata"
        @play="playing = true"
        @pause="playing = false" />
      <!-- 封面态：底部只给一个轻量提示，不占控制权 -->
      <span v-if="!pinned" class="playHint">
        <icon-player-play :size="14" aria-hidden="true" />
        点击播放
      </span>
      <!-- 固定播放：自定义控件（不用浏览器原生控件，和画布视觉统一） -->
      <div v-if="pinned && videoVisible" class="controls" @pointerdown.stop @click.stop>
        <button class="ctrlBtn" type="button" :aria-label="playing ? '暂停' : '播放'" @click="togglePlay">
          <icon-player-pause v-if="playing" :size="16" aria-hidden="true" />
          <icon-player-play v-else :size="16" aria-hidden="true" />
        </button>
        <span class="ctrlTime">{{ formattedTime }}</span>
        <input
          class="ctrlSeek"
          type="range"
          min="0"
          :max="duration || 0"
          step="0.01"
          :value="currentTime"
          aria-label="播放进度"
          @input="seekTo" />
        <button class="ctrlBtn" type="button" :aria-label="muted ? '取消静音' : '静音'" @click="toggleMute">
          <icon-volume-off v-if="muted" :size="15" aria-hidden="true" />
          <icon-volume v-else :size="15" aria-hidden="true" />
        </button>
      </div>
      <span v-else-if="!pinned" class="videoBadge">视频</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useVueFlow } from "@vue-flow/core";
import {
  IconPlayerPause,
  IconPlayerPlay,
  IconVideo,
  IconVolume,
  IconVolumeOff,
} from "@tabler/icons-vue";
import { useNodeFiles, type NodeMediaValue } from "@toonflow/nodes-scaffold/runtime";

const props = withDefaults(defineProps<{
  media: NodeMediaValue;
  kind: "image" | "video";
  thumbnailUrl?: string;
  active?: boolean;
  compact?: boolean;
  label?: string;
}>(), {
  thumbnailUrl: "",
  active: false,
  compact: false,
  label: "",
});
const emit = defineEmits<{ "update:active": [value: boolean] }>();
const { getWorkspaceFiles } = useNodeFiles();
const workspaceFiles = getWorkspaceFiles();

/*
 * hover 预览的缩放门限：画布缩到 40% 以下时，一屏能放下几十个节点，
 * 鼠标划过会同时起一堆播放器（解码开销直接打满）。此时只保留点击播放。
 */
const HOVER_MIN_ZOOM = 0.4;
const HOVER_DELAY = 260;
const flow = useVueFlow();
/** 拿不到 viewport（脱离画布上下文）时按 100% 处理，不阻断 hover 预览。 */
const canHoverPlay = computed(
  () => (flow?.viewport?.value?.zoom ?? 1) >= HOVER_MIN_ZOOM,
);

const thumbnailFailed = ref(false);
const hovering = ref(false);
const pinned = ref(false);
const playing = ref(false);
const muted = ref(false);
const currentTime = ref(0);
const duration = ref(0);
const videoEl = ref<HTMLVideoElement>();

/**
 * media.url 可能已经是完整接口地址（libtv 素材直读导出包），
 * 也可能还是工作区相对路径（旧画布）。只有后者才需要再包一层 read。
 */
function resolveMediaUrl(url: string): string {
  if (!url) return "";
  return /^(?:https?:)?\/\//i.test(url) || url.startsWith("/api/") ? url : workspaceFiles.readUrl(url);
}

const imageSrc = computed(() => (props.kind === "image" ? resolveMediaUrl(props.media.url) : ""));
const videoSrc = computed(() => (props.kind === "video" ? resolveMediaUrl(props.media.url) : ""));
/** 播放器是否该挂载：固定播放，或正在 hover 预览。 */
const videoVisible = computed(() => props.kind === "video" && (pinned.value || hovering.value));

let hoverTimer: number | undefined;
function clearHoverTimer(): void {
  if (hoverTimer !== undefined) {
    window.clearTimeout(hoverTimer);
    hoverTimer = undefined;
  }
}

function onEnter(): void {
  if (props.kind !== "video" || pinned.value) return;
  hovering.value = true;
  if (!canHoverPlay.value) return;
  clearHoverTimer();
  hoverTimer = window.setTimeout(() => {
    // 延迟后再确认一次：鼠标可能已经划走，缩放也可能变了
    if (!hovering.value || !canHoverPlay.value) return;
    void nextTick(() => void videoEl.value?.play().catch(() => undefined));
  }, HOVER_DELAY);
}

function onLeave(): void {
  if (props.kind !== "video") return;
  clearHoverTimer();
  hovering.value = false;
  if (pinned.value) return;
  // 离开即释放：暂停并把当前时间归零，避免留下解码资源
  const el = videoEl.value;
  if (el) {
    el.pause();
    el.removeAttribute("src");
    el.load();
  }
}

function togglePlay(): void {
  const el = videoEl.value;
  if (!el) return;
  if (el.paused) void el.play().catch(() => undefined);
  else el.pause();
}

function toggleMute(): void {
  const el = videoEl.value;
  if (!el) return;
  el.muted = !el.muted;
  muted.value = el.muted;
}

function seekTo(event: Event): void {
  const el = videoEl.value;
  if (!el) return;
  el.currentTime = Number((event.target as HTMLInputElement).value);
}

function onTimeUpdate(): void {
  const el = videoEl.value;
  if (!el) return;
  currentTime.value = el.currentTime;
}

function onLoadedMetadata(): void {
  const el = videoEl.value;
  if (!el) return;
  duration.value = Number.isFinite(el.duration) ? el.duration : 0;
}

const formattedTime = computed(() => {
  const fmt = (value: number): string =>
    `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
  return `${fmt(currentTime.value)} / ${fmt(duration.value)}`;
});

function pin(): void {
  if (props.kind !== "video") return;
  pinned.value = true;
  hovering.value = true;
  emit("update:active", true);
  void nextTick(() => void videoEl.value?.play().catch(() => undefined));
}

/** 外部把 active 置回 false（同一节点另开了播放器）时释放自己。 */
watch(
  () => props.active,
  (active) => {
    if (active || !pinned.value) return;
    pinned.value = false;
    currentTime.value = 0;
    const el = videoEl.value;
    if (el) {
      el.pause();
      el.removeAttribute("src");
      el.load();
    }
  },
);

watch(() => props.thumbnailUrl, () => {
  thumbnailFailed.value = false;
});

onBeforeUnmount(() => {
  clearHoverTimer();
  const el = videoEl.value;
  if (el) {
    el.pause();
    el.removeAttribute("src");
  }
});

defineExpose({ pin });
</script>

<style scoped lang="scss">
.mediaPreview {
  width: 100%;
  min-width: 0;
  overflow: hidden;
  border-radius: var(--el-border-radius-base);
  background: var(--el-fill-color-darker);

  &.compact {
    width: 72px;
    height: 72px;
    border-radius: var(--el-border-radius-small);
  }
}

.imagePreview {
  display: block;
  width: 100%;
  max-height: 220px;
  object-fit: contain;

  .compact & {
    height: 100%;
    max-height: none;
    object-fit: cover;
  }
}

.videoStage {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  background: var(--el-fill-color-darker);

  .compact & {
    height: 100%;
    aspect-ratio: auto;
  }
}

.videoCover {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: opacity 0.16s ease;

  &.dimmed {
    opacity: 0.82;
  }
}

.videoPlayer {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: var(--el-fill-color-darker);
}

.videoFallback {
  display: flex;
  width: 100%;
  height: 100%;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

/*
 * 封面态的「点击播放」提示与角标：只在悬停时暗示可交互，
 * 平时尽量干净，让缩略图本身承担信息。
 */
.playHint {
  position: absolute;
  right: 8px;
  bottom: 8px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-radius: var(--el-border-radius-base);
  background: var(--el-bg-color-overlay);
  color: var(--el-text-color-primary);
  font-size: 11px;
  line-height: 16px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.16s ease;

  .videoStage:hover & {
    opacity: 1;
  }

  .compact & {
    right: 4px;
    bottom: 4px;
    padding: 3px 5px;
    font-size: 0;

    svg { width: 12px; height: 12px; }
  }
}

.videoBadge {
  position: absolute;
  top: 6px;
  left: 6px;
  padding: 1px 6px;
  border-radius: var(--el-border-radius-small);
  background: var(--el-bg-color-overlay);
  color: var(--el-text-color-secondary);
  font-size: 10px;
  line-height: 16px;
  pointer-events: none;

  .compact & { display: none; }
}

/* 自定义控件条：半透明压在视频底部，不抢画面 */
.controls {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  background: linear-gradient(to top, rgb(0 0 0 / 62%), rgb(0 0 0 / 0%));
  color: #fff;
  opacity: 0;
  transition: opacity 0.16s ease;

  .videoStage:hover &,
  &:focus-within {
    opacity: 1;
  }

  .compact & {
    padding: 4px;
    gap: 4px;
  }
}

.ctrlBtn {
  display: inline-flex;
  flex: none;
  width: 22px;
  height: 22px;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: var(--el-border-radius-small);
  background: transparent;
  color: inherit;
  cursor: pointer;

  &:hover { background: rgb(255 255 255 / 18%); }
  &:focus-visible { outline: 1px solid currentcolor; }
}

.ctrlTime {
  flex: none;
  font-size: 10px;
  line-height: 1;
  font-variant-numeric: tabular-nums;

  .compact & { display: none; }
}

.ctrlSeek {
  flex: 1 1 auto;
  min-width: 0;
  height: 3px;
  margin: 0;
  appearance: none;
  border-radius: 2px;
  background: rgb(255 255 255 / 30%);
  cursor: pointer;

  &::-webkit-slider-thumb {
    width: 9px;
    height: 9px;
    appearance: none;
    border-radius: 50%;
    background: #fff;
  }
}
</style>
