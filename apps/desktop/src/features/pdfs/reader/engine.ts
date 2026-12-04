/**
 * 桌面端共享的 EmbedPDF v3 本地引擎单例：
 * - 构造同步且惰性启动，首个 Viewer 挂载时才启动 worker 与加载 WASM；
 * - 走 `@embedpdf/engine/portable` 内联 worker 与 WASM，兼容 Vite dev 与 Electron 打包后的 `file://` 协议；
 * - 传入 `<Viewer engine={getPdfEngine()} />` 为借用模式，页面切换或白板内多处预览共享同一实例、不重复销毁重建。
 */

import { localEngine, type LocalEngine } from "@embedpdf/engine/portable";

let sharedEngine: LocalEngine | null = null;

export function getPdfEngine(): LocalEngine {
  if (!sharedEngine) {
    sharedEngine = localEngine();
  }
  return sharedEngine;
}
