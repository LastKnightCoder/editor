/**
 * 日记流与底部输入条共用的列宽与居中容器常数（保证输入条与条目左缘对齐）。
 * 右侧条目卡片向两侧外扩 14px（-mx-3.5），gap 留 28px 使卡片左缘与日期列保持 14px 间距；
 * 容器宽 896px = 112px(px-14) + 120px(日期列) + 28px(gap) + 636px(正文阅读宽)。
 */
export const DIARY_ROW_GRID = "grid grid-cols-[120px_minmax(0,1fr)] gap-x-7";
export const DIARY_STREAM_SHELL = "mx-auto max-w-[896px] px-14";
