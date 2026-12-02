/** 分享页默认跟随访客系统；访客在页面上切换明暗后记在本站存储里，下次打开沿用。 */
export const SHARE_THEME_CONFIG = {
  defaultAppearance: "system",
  themeStorageKey: "tau-share-theme",
  appearanceStorageKey: "tau-share-appearance",
} as const;
