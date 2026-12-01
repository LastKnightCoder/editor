import { createThemeRuntime } from "@tau/themes/react";
import { SHARE_THEME_CONFIG } from "./theme-config";

const { appearanceStorageKey } = SHARE_THEME_CONFIG;

const runtime = createThemeRuntime({
  themeStorageKey: SHARE_THEME_CONFIG.themeStorageKey,
  appearanceStorageKey,
  // 运行时的默认明暗是浅色；访客没选过时按「跟随系统」读出，与首帧脚本一致
  storage: () => {
    try {
      return {
        getItem: key =>
          localStorage.getItem(key) ??
          (key === appearanceStorageKey ? SHARE_THEME_CONFIG.defaultAppearance : null),
        setItem: (key, value) => localStorage.setItem(key, value),
      };
    } catch {
      return null;
    }
  },
});

export const useShareTheme = runtime.useThemeStore;
export const initShareTheme = () => runtime.init();
