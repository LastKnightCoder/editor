import type { ReactNode } from "react";
import clsx from "clsx";
import { Check, CircleAlert, Info, TriangleAlert, type LucideIcon } from "lucide-react";
import { Spinner } from "@tau/ui";
import { MacTrafficLights, WindowControls } from "@/app/WindowControls";
import { isMac } from "@/platform";

/** 路径最后一段加粗：长路径断行后仍能看出最终落在哪个文件夹。 */
export function PathText({ path, className }: { path: string; className?: string }) {
  const index = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return (
    <span className={clsx("font-tau-mono text-tau-sm text-ink-1 break-all", className)}>
      <span className="text-ink-2">{path.slice(0, index + 1)}</span>
      <span className="font-semibold">{path.slice(index + 1)}</span>
    </span>
  );
}

export interface RouteRow {
  label: string;
  accent?: boolean;
  path?: string;
  placeholder?: string;
  note?: ReactNode;
  trailing?: ReactNode;
}

/** 「现在 → 迁到」这类路径对照：一张面板，每行一个标签加一条路径。 */
export function Route({ rows }: { rows: RouteRow[] }) {
  return (
    <div className="rounded-tau-md bg-surface shadow-card px-3.5 py-0.5">
      {rows.map(row => (
        <div
          key={row.label}
          className="border-line-1 grid grid-cols-[44px_minmax(0,1fr)] items-baseline gap-2.5 py-2.5 [&+&]:border-t"
        >
          <span className={clsx("text-tau-meta", row.accent ? "text-accent-text" : "text-ink-3")}>
            {row.label}
          </span>
          <div className="flex min-w-0 items-start gap-2.5">
            <div className="min-w-0 flex-1">
              {row.path ? (
                <PathText path={row.path} />
              ) : (
                <span className="text-tau-sm text-ink-3">{row.placeholder}</span>
              )}
              {row.note && <div className="text-tau-meta text-ink-2 mt-0.5">{row.note}</div>}
            </div>
            {row.trailing && (
              <div className="flex flex-none items-center gap-1.5">{row.trailing}</div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

const BANNER_ICON: Record<BannerTone, LucideIcon> = {
  danger: CircleAlert,
  warn: TriangleAlert,
  info: Info,
  plain: Info,
};
type BannerTone = "danger" | "warn" | "info" | "plain";

export function Banner({
  tone,
  icon,
  actions,
  children,
  className,
}: {
  tone: BannerTone;
  icon?: LucideIcon;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const Icon = icon ?? BANNER_ICON[tone];
  return (
    <div
      role={tone === "danger" ? "alert" : undefined}
      className={clsx(
        "rounded-tau-md text-tau-sm text-ink-1 flex items-start gap-2.5 px-3.5 py-3",
        tone === "danger" && "bg-danger-soft",
        tone === "warn" && "bg-warn-soft",
        tone === "info" && "bg-info-soft",
        tone === "plain" && "border-line-1 border",
        className
      )}
    >
      <Icon
        size={15}
        strokeWidth={1.75}
        className={clsx(
          "mt-[3px] flex-none",
          tone === "danger" && "text-danger",
          tone === "warn" && "text-warn",
          tone === "info" && "text-info",
          tone === "plain" && "text-ink-3"
        )}
      />
      <div className="min-w-0 flex-1 [&_b]:font-semibold">{children}</div>
      {actions && <div className="flex flex-none flex-wrap items-center gap-1.5">{actions}</div>}
    </div>
  );
}

/** 主进程给出的原始原因，等宽小字，放在说明下方备查。 */
export function RawError({ children }: { children: ReactNode }) {
  return <p className="font-tau-mono text-ink-3 mt-1 text-[11.5px] break-all">{children}</p>;
}

export function Block({ heading, children }: { heading?: string; children: ReactNode }) {
  return (
    <section className="mt-4 first:mt-0">
      {heading && <h3 className="text-tau-meta text-ink-2 mb-1.5 font-semibold">{heading}</h3>}
      {children}
    </section>
  );
}

export interface Fact {
  icon?: LucideIcon;
  muted?: boolean;
  title?: string;
  text: ReactNode;
}

export function Facts({ items }: { items: Fact[] }) {
  return (
    <ul className="text-tau-sm text-ink-2 grid gap-1.5">
      {items.map((item, index) => {
        const Icon = item.icon ?? (item.muted ? Info : Check);
        return (
          <li key={index} className={clsx("flex gap-2", item.muted && "text-ink-3")}>
            <Icon
              size={14}
              strokeWidth={1.75}
              className={clsx("mt-[3px] flex-none", item.muted ? "text-ink-3" : "text-ok")}
            />
            <span className="min-w-0">
              {item.title && <b className="text-ink-1 font-semibold">{item.title}</b>}
              {item.text}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** 一条可选的处理方式：图标、标题与说明、右侧一个按钮。 */
export function OptionRow({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: LucideIcon;
  title: string;
  description: ReactNode;
  action: ReactNode;
}) {
  return (
    <div className="border-line-1 grid grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-3 px-3.5 py-3 [&+&]:border-t">
      <span className="rounded-tau-sm bg-hover text-ink-2 grid size-8 place-items-center">
        <Icon size={15} strokeWidth={1.75} />
      </span>
      <div className="min-w-0">
        <div className="text-tau-body text-ink-1 font-medium">{title}</div>
        <div className="text-tau-meta text-ink-2">{description}</div>
      </div>
      <div className="flex items-center gap-1.5">{action}</div>
    </div>
  );
}

export function Options({ children }: { children: ReactNode }) {
  return <div className="rounded-tau-md bg-surface shadow-card">{children}</div>;
}

export function StepList({
  labels,
  current,
  note,
}: {
  labels: string[];
  current: number;
  note?: string;
}) {
  return (
    <ol className="grid gap-0.5">
      {labels.map((label, index) => {
        const state = index < current ? "done" : index === current ? "current" : "todo";
        return (
          <li
            key={label}
            className={clsx(
              "text-tau-body grid grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2.5 py-1",
              state === "todo" && "text-ink-3",
              state === "done" && "text-ink-2",
              state === "current" && "text-ink-1 font-medium"
            )}
          >
            <span
              className={clsx(
                "text-ink-inverse grid size-[18px] place-items-center rounded-full text-[11px]",
                state === "todo" && "border-track text-ink-3 border-[1.5px]",
                state === "done" && "bg-ok"
              )}
            >
              {state === "done" ? (
                <Check size={11} strokeWidth={2.5} />
              ) : state === "current" ? (
                <Spinner className="size-[14px]" />
              ) : (
                index + 1
              )}
            </span>
            <span>{label}</span>
            <span className="text-tau-meta text-ink-2 font-normal tabular-nums">
              {state === "current" ? note : ""}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** 不知道总量时的进度：一段色块循环扫过轨道，不显示百分比。 */
export function FlowTrack({ label }: { label: string }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      className="bg-track relative h-2 w-full overflow-hidden rounded-full"
    >
      <i className="bg-accent animate-progress-flow absolute inset-y-0 block w-1/3 rounded-full" />
    </div>
  );
}

/** 业务数据库打开之前的全窗口页：只有可拖动的标题栏和居中的一栏内容。 */
export function GateFrame({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <main className="app bg-page text-ink-1 text-tau-body grid h-screen min-w-0 grid-rows-[var(--tau-titlebar-h)_1fr_auto] overflow-auto">
      <header className="app-region-drag flex items-center justify-between px-3.5">
        {isMac ? <MacTrafficLights collapsed={false} /> : <span />}
        {!isMac && (
          <div className="app-region-no-drag">
            <WindowControls />
          </div>
        )}
      </header>
      <div className="m-auto w-full max-w-[588px] px-6 pt-6 pb-12">{children}</div>
      {footer}
    </main>
  );
}

export function GateHeading({ title, lead }: { title: string; lead?: ReactNode }) {
  return (
    <div className="mb-5">
      <h1 className="text-tau-title-lg font-semibold">{title}</h1>
      {lead && <p className="text-ink-2 mt-1">{lead}</p>}
    </div>
  );
}
