import type { LucideIcon } from "lucide-react";
import { Button } from "@tau/ui";

export interface UnavailableAction {
  label: string;
  onClick(): void;
  primary?: boolean;
  busy?: boolean;
}

/** 画面位置的不可用说明：纸色面板替换画面，只给真实可用的恢复动作 */
export function VideoUnavailable({
  icon: Icon,
  title,
  description,
  actions = [],
  spinning,
}: {
  icon: LucideIcon;
  title: string;
  description?: string;
  actions?: UnavailableAction[];
  spinning?: boolean;
}) {
  return (
    <div
      role="status"
      className="bg-hover rounded-tau-md flex aspect-video w-full flex-col items-center justify-center gap-2 px-6 text-center"
    >
      <Icon
        className={spinning ? "text-ink-3 size-5 animate-spin" : "text-ink-3 size-5"}
        strokeWidth={1.75}
      />
      <div className="text-tau-sm text-ink-1 font-medium">{title}</div>
      {description && (
        <div className="text-tau-meta text-ink-3 max-w-[300px] leading-[1.6]">{description}</div>
      )}
      {actions.length > 0 && (
        <div className="mt-1.5 flex flex-wrap justify-center gap-2">
          {actions.map((action, index) => (
            <Button
              key={action.label}
              size="sm"
              variant={(action.primary ?? index === 0) ? "primary" : "secondary"}
              loading={action.busy}
              data-autofocus={index === 0 ? "" : undefined}
              onClick={action.onClick}
            >
              {action.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
