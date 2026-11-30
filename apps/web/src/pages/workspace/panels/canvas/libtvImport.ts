import { reactive } from "vue";
import axios from "axios";

/**
 * libtv 画布导入的共享状态。
 *
 * 为什么要有它：导入有两个入口（顶部按钮、拖入画布），各自维护 loading 时
 * 互不可见——用户点完按钮没看到任何反馈，转头再拖一次，就会导入两遍。
 * 这里做两件事：
 * 1. 全局互斥锁（active）：导入中再触发直接忽略；
 * 2. 给画布遮罩提供状态（active + 阶段文案），让用户知道正在发生什么。
 */
export const libtvImport = reactive({
  active: false,
  /** 当前阶段文案（解析 / 写入）。 */
  message: "",
  /** 开始时间，用于遮罩上显示已耗时。 */
  startedAt: 0,
});

export interface LibtvImportResult {
  id: string;
  name: string;
  nodes: number;
  edges: number;
  assets: number;
}

/**
 * 调导入接口。导入本身只解析 manifest 并建节点，素材不复制，
 * 所以正常情况下几百毫秒内返回；zip 包会先解压（慢一些，属正常）。
 */
export async function requestLibtvImport(
  directory: string,
  sourcePath: string,
  name?: string,
): Promise<LibtvImportResult | null> {
  if (libtvImport.active) return null;
  libtvImport.active = true;
  libtvImport.message = /\.zip$/i.test(sourcePath) ? "正在解压并解析画布…" : "正在解析画布…";
  libtvImport.startedAt = Date.now();
  try {
    const { data } = await axios.post<{ code: number; data: LibtvImportResult }>(
      "/api/workspaces/importLibtv",
      { directory, sourcePath, name },
      { headers: { "x-toonflow-workspace": "1" }, timeout: 600000 },
    );
    return data.data;
  } finally {
    libtvImport.active = false;
    libtvImport.message = "";
  }
}
