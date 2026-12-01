import { createThemeRuntime } from "@tau/themes/react";
import { SHARE_THEME_CONFIG } from "./theme-config";

const runtime = createThemeRuntime({
  themeStorageKey: SHARE_THEME_CONFIG.themeStorageKey,
  appearanceStorageKey: SHARE_THEME_CONFIG.appearanceStorageKey,
});

export const useShareTheme = runtime.useThemeStore;
export const initShareTheme = () => runtime.init();
