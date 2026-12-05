import type { ReactNode } from "react";

/** 插件自绘设置的承载容器：默认卡片态，嵌入连续纸面时使用 plain 避免双层套框 */
export function PluginSettingsCard({
  plain = false,
  children,
}: {
  plain?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={
        plain ? "text-ink-1 min-w-0" : "bg-surface text-ink-1 min-w-0 rounded-2xl px-3.5 py-3"
      }
    >
      {children}
    </div>
  );
}
