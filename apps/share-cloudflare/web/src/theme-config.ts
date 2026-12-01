/** 分享页不提供明暗切换：始终跟随访客系统，且不读写访客在同源下可能留下的偏好。 */
export const SHARE_THEME_CONFIG = {
  defaultAppearance: "system",
  themeStorageKey: "tau-share-theme",
  appearanceStorageKey: "tau-share-appearance",
} as const;
