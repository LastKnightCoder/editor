// 放在独立模块作为 main.tsx 首个 import，确保所有模块与插件在旧 WebView（如 Huawei WebView 114 / Safari 16）中具备 AbortSignal.any
import { installAbortSignalAnyPolyfill } from "./abort-signal-any-polyfill";

installAbortSignalAnyPolyfill();
