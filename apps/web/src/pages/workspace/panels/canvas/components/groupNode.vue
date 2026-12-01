<template>
  <div
    class="groupNode"
    :class="{ selected, resizing: !!resize }"
    :style="{ '--groupHue': groupHue }">
    <input
      v-if="editingLabel && !readOnly"
      ref="labelInput"
      v-model="labelDraft"
      class="groupLabelInput nodrag nopan"
      :style="labelScaleStyle"
      aria-label="分组名称"
      @pointerdown.stop
      @mousedown.stop
      @click.stop
      @dblclick.stop
      @keydown.stop
      @keydown.enter="confirmLabel"
      @keydown.esc.prevent="editingLabel = false"
      @blur="saveLabel" />
    <span
      v-else
      class="groupLabel nodrag nopan"
      :class="{ readonly: readOnly }"
      :style="labelScaleStyle"
      :tabindex="readOnly ? undefined : 0"
      :title="readOnly ? data.label || '分组' : `${data.label || '分组'}（双击编辑名称）`"
      @dblclick.stop="editLabel"
      @keydown.enter.stop.prevent="editLabel">
      {{ data.label || "分组" }}
    </span>
    <button
      v-for="corner in readOnly ? [] : resizeCorners"
      :key="corner.name"
      class="resizeCorner nodrag nopan"
      :class="corner.name"
      type="button"
      :aria-label="`调整分组${corner.label}`"
      @pointerdown.stop.prevent="startResize($event, corner)"
      @pointermove.stop="moveResize"
      @pointerup.stop="finishResize"
      @pointercancel="finishResize"
      @lostpointercapture="finishResize"
      @mousedown.stop
      @click.stop
      @dblclick.stop />
  </div>
</template>

<script setup lang="ts">
import { inject, nextTick, onBeforeUnmount, computed, ref, shallowRef, watch } from "vue";
import { useVueFlow, type GraphNode, type NodeProps } from "@vue-flow/core";
import { ElMessage } from "element-plus";

const props = withDefaults(defineProps<NodeProps & { readOnly?: boolean }>(), { readOnly: false });
const flow = useVueFlow();

/**
 * 分组色相：同一分组名恒定，不同分组尽量分散。
 * 用固定色板而不是直接 `hash % 360`——相邻色相在暗色画布上区分度很差，
 * 拉开间隔才能一眼分辨哪几个节点属于哪一组。
 */
const GROUP_HUES = [12, 32, 48, 92, 150, 188, 214, 268, 318];
const groupHue = computed(() => {
  const label = String(props.data?.label ?? "分组");
  let hash = 0;
  for (let index = 0; index < label.length; index += 1) {
    hash = (hash * 31 + label.charCodeAt(index)) >>> 0;
  }
  return GROUP_HUES[hash % GROUP_HUES.length];
});

/**
 * 标题的**反向缩放**：VueFlow 缩放的是整个画布坐标系，节点里的 12px 会跟着一起缩。
 * 缩到 10% 时标题只剩 1.2px，等于消失。这里按当前 zoom 反向补偿，
 * 让标题在屏幕上始终是 12px——与 libtv 画布的行为一致（缩到 10% 仍能读组名）。
 * 下限 0.08 防止极端缩放把标题放大到离谱的尺寸。
 */
const labelScaleStyle = computed(() => {
  const zoom = flow.viewport.value?.zoom ?? 1;
  const scale = 1 / Math.max(zoom, 0.08);
  return { transform: `scale(${scale})` };
});

const batchHistory = inject<((action: () => Promise<void>) => Promise<void>) | undefined>("batchCanvasHistory", undefined);
const editingLabel = ref(false);
const labelDraft = ref("");
const labelInput = ref<HTMLInputElement>();
const resizeCorners = [
  { name: "topLeft", label: "左上角", x: -1, y: -1 },
  { name: "topRight", label: "右上角", x: 1, y: -1 },
  { name: "bottomLeft", label: "左下角", x: -1, y: 1 },
  { name: "bottomRight", label: "右下角", x: 1, y: 1 },
] as const;
type ResizeCorner = typeof resizeCorners[number];
const resize = shallowRef<{
  node: GraphNode;
  corner: ResizeCorner;
  element: HTMLElement;
  pointerId: number;
  point: { x: number; y: number };
  position: { x: number; y: number };
  width: number;
  height: number;
  resolve: () => void;
}>();

async function editLabel() {
  if (props.readOnly) return;
  labelDraft.value = props.data.label || "分组";
  editingLabel.value = true;
  await nextTick();
  labelInput.value?.select();
}

function saveLabel() {
  if (props.readOnly || !editingLabel.value) return;
  const label = labelDraft.value.trim();
  if (label) flow.updateNodeData(props.id, { label });
  editingLabel.value = false;
}

function confirmLabel(event: KeyboardEvent) {
  if (props.readOnly || event.isComposing) return;
  event.preventDefault();
  saveLabel();
}

function startResize(event: PointerEvent, corner: ResizeCorner) {
  if (props.readOnly || event.button !== 0 || resize.value) return;
  const node = flow.findNode(props.id);
  if (!node) return;
  const action = () => new Promise<void>(resolve => {
    if (props.readOnly) return resolve();
    const element = event.currentTarget as HTMLElement;
    resize.value = {
      node, corner, element, pointerId: event.pointerId,
      point: flow.screenToFlowCoordinate({ x: event.clientX, y: event.clientY }),
      position: { ...node.position }, width: node.dimensions.width, height: node.dimensions.height, resolve,
    };
    node.resizing = true;
    element.setPointerCapture(event.pointerId);
  });
  void (batchHistory ? batchHistory(action) : action()).catch(error => {
    finishResize();
    ElMessage.error(error instanceof Error ? error.message : "分组缩放失败");
  });
}

function moveResize(event: PointerEvent) {
  if (props.readOnly) return finishResize();
  const state = resize.value;
  if (!state || event.pointerId !== state.pointerId) return;
  if (flow.findNode(props.id) !== state.node) return finishResize();
  const point = flow.screenToFlowCoordinate({ x: event.clientX, y: event.clientY });
  const width = Math.max(120, state.width + (point.x - state.point.x) * state.corner.x);
  const height = Math.max(80, state.height + (point.y - state.point.y) * state.corner.y);
  const position = {
    x: state.position.x + (state.corner.x < 0 ? state.width - width : 0),
    y: state.position.y + (state.corner.y < 0 ? state.height - height : 0),
  };
  const dx = position.x - state.node.position.x;
  const dy = position.y - state.node.position.y;
  for (const child of flow.getNodes.value) {
    if (child.parentNode === props.id) flow.updateNode(child.id, { position: { x: child.position.x - dx, y: child.position.y - dy } });
  }
  flow.updateNode(props.id, {
    position,
    style: { ...(typeof state.node.style === "object" ? state.node.style : {}), width: `${width}px`, height: `${height}px` },
  });
  state.node.dimensions = { width, height };
}

function finishResize(event?: PointerEvent) {
  const state = resize.value;
  if (!state || (event && event.pointerId !== state.pointerId)) return;
  resize.value = undefined;
  state.node.resizing = false;
  if (state.element.hasPointerCapture(state.pointerId)) state.element.releasePointerCapture(state.pointerId);
  state.resolve();
}

onBeforeUnmount(() => finishResize());
watch(() => props.readOnly, readOnly => {
  if (!readOnly) return;
  editingLabel.value = false;
  finishResize();
});

watch(
  () => props.readOnly ? [] : flow.getNodes.value.filter(node => node.parentNode === props.id),
  children => {
    if (props.readOnly) return;
    // ACT: 拖动期间保持分组框不变，松手后由画布统一贴合内容。
    children.forEach(node => { node.expandParent = false; });
  },
  { immediate: true },
);
</script>

<style lang="scss" scoped>
.groupNode {
  position: relative;
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  /*
   * 分组用「低透明度彩色底 + 同色描边」区分：颜色由 --groupHue 决定，
   * 同一分组名恒定、不同分组分散。透明度足够低，不压住里面的节点内容；
   * 又能让用户在缩小时一眼看出边界（libtv 画布也是这个思路）。
   */
  border: 1px solid hsl(var(--groupHue, 220) 45% 55% / 42%);
  border-radius: var(--el-border-radius-base);
  background: hsl(var(--groupHue, 220) 55% 50% / 13%);

  &.selected {
    border-color: hsl(var(--groupHue, 220) 60% 60% / 78%);
    background: hsl(var(--groupHue, 220) 55% 50% / 19%);
  }

  &:hover,
  &.selected,
  &.resizing {
    .resizeCorner { opacity: 1; }
  }

  /*
   * 标题做成实心色块徽章贴在分组左上角：缩略图状态下彩色块比纯文字更容易定位，
   * 也符合 libtv 分组头的观感。transform-origin 定在左下，缩放补偿时不会跑位。
   */
  .groupLabel,
  .groupLabelInput {
    position: absolute;
    left: -1px;
    bottom: calc(100% + 6px);
    transform-origin: left bottom;
    white-space: nowrap;
  }

  .groupLabel {
    display: inline-block;
    /* 逻辑像素宽度：标题已用反向 scale 抵消画布缩放，这里不需要再跟视口关联 */
    max-width: 320px;
    padding: 3px 9px;
    overflow: hidden;
    border-radius: var(--el-border-radius-small);
    background: hsl(var(--groupHue, 220) 52% 42%);
    color: #fff;
    font-size: 12px;
    font-weight: 500;
    line-height: 16px;
    letter-spacing: 0.01em;
    text-overflow: ellipsis;
    user-select: none;
    cursor: default;

    &.readonly { cursor: inherit; }
  }

  .groupLabelInput {
    box-sizing: border-box;
    min-width: 96px;
    padding: 3px 8px;
    border: 1px solid var(--el-color-primary);
    border-radius: var(--el-border-radius-small);
    outline: none;
    background: var(--el-bg-color);
    color: var(--el-text-color-primary);
    font-family: inherit;
    font-size: 12px;
    font-weight: 500;
    line-height: 16px;
  }

  .resizeCorner {
    position: absolute;
    width: 9px;
    height: 9px;
    padding: 0;
    border: 1px solid var(--el-color-primary);
    border-radius: 2px;
    background: var(--el-bg-color);
    opacity: 0;
    touch-action: none;

    &:focus-visible { opacity: 1; }
    &.topLeft { top: -5px; left: -5px; cursor: nwse-resize; }
    &.topRight { top: -5px; right: -5px; cursor: nesw-resize; }
    &.bottomLeft { bottom: -5px; left: -5px; cursor: nesw-resize; }
    &.bottomRight { bottom: -5px; right: -5px; cursor: nwse-resize; }
  }
}
</style>
