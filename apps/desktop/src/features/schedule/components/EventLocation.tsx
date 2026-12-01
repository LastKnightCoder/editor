/** 日程块 / 列表里的地点小字：图标 + 单行截断；会议链接只显示主机名与路径。 */

import { MapPin, Video } from "lucide-react";
import { cn } from "@tau/ui";
import type { CalendarEvent } from "@/types";
import { displayLocation, isLocationLink } from "../location";

export function EventLocation({ event, className }: { event: CalendarEvent; className?: string }) {
  const location = event.location?.trim();
  if (!location) return null;
  const Icon = isLocationLink(location) ? Video : MapPin;
  return (
    <div className={cn("flex min-w-0 items-center gap-1", className)} title={location}>
      <Icon className="size-[11px] shrink-0" strokeWidth={2} />
      <span className="truncate">{displayLocation(location)}</span>
    </div>
  );
}
