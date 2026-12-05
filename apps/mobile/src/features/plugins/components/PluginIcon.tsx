import type { ReactNode } from "react";
import { cn } from "@tau/ui";
import { pluginTone } from "@tau/plugins/center";

const TONES = [
  "bg-tag-1-soft text-tag-1",
  "bg-tag-2-soft text-tag-2",
  "bg-tag-3-soft text-tag-3",
  "bg-tag-4-soft text-tag-4",
  "bg-tag-5-soft text-tag-5",
];
const SIZES = {
  rail: "size-[24px] rounded-[8px] text-[12px]",
  md: "size-11 rounded-[13px] text-[17px]",
  grid: "size-[46px] rounded-[17px] text-[18px]",
  lg: "size-14 rounded-[16px] text-[24px]",
  xl: "size-[68px] rounded-[19px] text-[28px]",
};

/** manifest 尚无图标字段，使用名称首字；功能入口带图标时 children 为图标。配色按 ID 稳定散列，与桌面端一致。 */
export function PluginIcon({
  id,
  name,
  size = "md",
  children,
}: {
  id: string;
  name: string;
  size?: keyof typeof SIZES;
  children?: ReactNode;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid flex-none place-items-center font-extrabold",
        SIZES[size],
        TONES[pluginTone(id) - 1]
      )}
    >
      {children ?? name.slice(0, 1)}
    </span>
  );
}
