/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "true" 时用本地模拟数据代替分享服务，仅 dev:web 可用 */
  readonly VITE_MOCK_API?: string;
}
