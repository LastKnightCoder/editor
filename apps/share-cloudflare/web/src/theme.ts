import { createThemeRuntime } from "@tau/themes/react";
import { SHARE_THEME_CONFIG } from "./theme-config";

export function initShareTheme() {
  const runtime = createThemeRuntime({
    themeStorageKey: SHARE_THEME_CONFIG.themeStorageKey,
    appearanceStorageKey: SHARE_THEME_CONFIG.appearanceStorageKey,
    storage: () => ({
      getItem: key => (key === SHARE_THEME_CONFIG.appearanceStorageKey ? "system" : null),
      setItem: () => undefined,
    }),
  });
  return runtime.init();
}
