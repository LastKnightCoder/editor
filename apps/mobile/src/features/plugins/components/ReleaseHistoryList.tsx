import { pluginTranslator, usePluginI18n } from "../i18n";
import { cn } from "@tau/ui";
const t = pluginTranslator.t;

export interface ReleaseHistoryItem {
  releaseId: string;
  version: string;
  publishedAt: string;
  /** 该版本是否声明支持本平台。 */
  declared: boolean;
  /** 本机应用低于该版本对本平台的最低要求时给出要求的版本；满足或未声明时缺省。 */
  requiredAppVersion?: string;
  latest?: boolean;
  compatible?: boolean;
  installed?: boolean;
}

function Mark({ children, className }: { children: string; className: string }) {
  return (
    <span className={cn("rounded-full px-1.5 py-px text-[11px] font-semibold", className)}>
      {children}
    </span>
  );
}

function describe(item: ReleaseHistoryItem, platformLabel: string) {
  return [
    item.compatible && t("version.installable"),
    !item.declared && t("version.unsupported", { platform: platformLabel }),
    item.requiredAppVersion && t("version.requireTau", { version: item.requiredAppVersion }),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** 版本历史：只读时间线展示，不把历史列表当推荐版本；标记由逻辑层给出。 */
export function ReleaseHistoryList({
  platformLabel,
  items,
}: {
  platformLabel: string;
  items: readonly ReleaseHistoryItem[];
}) {
  const { locale } = usePluginI18n();
  if (!items.length)
    return <p className="text-ink-3 py-6 text-center text-[13px]">{t("version.empty")}</p>;
  return (
    <ol aria-label={t("version.history")} className="relative flex flex-col gap-4">
      {items.map((item, index) => (
        <li key={item.releaseId} className="relative pl-5">
          {index < items.length - 1 && (
            <span
              aria-hidden
              className="bg-line-1 absolute top-4 bottom-[-20px] left-[4.5px] w-[1.5px]"
            />
          )}
          <span
            aria-hidden
            className={cn(
              "absolute top-[6px] left-0 size-[10px] rounded-full",
              item.installed ? "bg-accent ring-accent-soft ring-[3px]" : "bg-line-1"
            )}
          />
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-ink-1 font-mono text-[14px] font-bold">v{item.version}</span>
              {item.latest && (
                <Mark className="bg-accent-soft text-accent-text">{t("version.latest")}</Mark>
              )}
              {item.installed && (
                <Mark className="bg-info-soft text-info">{t("version.current")}</Mark>
              )}
            </div>
            <time dateTime={item.publishedAt} className="text-ink-3 shrink-0 text-[12px]">
              {new Intl.DateTimeFormat(locale, {
                year: "numeric",
                month: "short",
                day: "numeric",
                timeZone: "UTC",
              }).format(new Date(item.publishedAt))}
            </time>
          </div>
          {describe(item, platformLabel) && (
            <p className="text-ink-3 mt-0.5 text-[12px]">{describe(item, platformLabel)}</p>
          )}
        </li>
      ))}
    </ol>
  );
}
