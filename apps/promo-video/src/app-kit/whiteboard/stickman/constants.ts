/** 火柴人墨色与填充（plugins/tau-plugin-stickman/src/constants.ts 的副本）：只取主题 token */
export const STICK_INK = "var(--tau-ink-1)";
export const STICK_PAPER = "var(--tau-bg-surface)";
export const STICK_MONO_FILL = "color-mix(in srgb, var(--tau-ink-1) 9%, var(--tau-bg-surface))";
export const STICK_WARN_FILL = "color-mix(in srgb, var(--tau-warn) 42%, var(--tau-bg-surface))";
export const STICK_TINTS = ["accent", "tag-2", "tag-1", "tag-3", "tag-4"].map(token => `color-mix(in srgb, var(--tau-${token}) 32%, var(--tau-bg-surface))`);
/** 姿态画布四周的留白 */
export const STICK_PADDING = 6;
