// AI 相关页面注册入口：关闭编译期 AI 开关时由 vite.config.ts 别名替换为 pages.ai.disabled.ts。
import.meta.glob(
  [
    "/src/features/aiChat/pages/*.page.{ts,tsx}",
    "/src/features/aiCapabilities/pages/*.page.{ts,tsx}",
    "/src/features/settings/pages/aiProvider.page.tsx",
    "/src/features/settings/pages/imageAccount.page.tsx",
    "/src/features/settings/tts/pages/*.page.{ts,tsx}",
  ],
  { eager: true }
);

export {};
