import { pluginTranslator, usePluginI18n } from "../i18n";
import { CircleCheck, Info } from "lucide-react";
import type { CenterCompatibility } from "@tau/plugins/center";
import { cn } from "@tau/ui";
import { reasonLabel } from "./pluginStatus";
const t = pluginTranslator.t;

/**
 * 非默认兼容状态的显性提示：与最新版完全兼容时静默不占位，
 * 仅在不可安装或只能安装旧版时提醒。
 */
export function CompatibilityNote({
  latestVersion,
  compatibleVersion,
  compatibility,
}: {
  latestVersion: string;
  compatibleVersion: string | null;
  compatibility: CenterCompatibility;
}) {
  usePluginI18n();
  if (compatibility.status === "unchecked") return null;
  if (compatibleVersion && compatibleVersion === latestVersion) return null;
  const warn = !compatibleVersion;
  const lines = !compatibleVersion
    ? compatibility.reasons.map(reasonLabel)
    : [t("compatibility.full"), t("compatibility.version", { version: compatibleVersion })];
  if (!lines.length) return null;
  const Icon = warn ? Info : CircleCheck;
  return (
    <div
      aria-label={!compatibleVersion ? t("compatibility.blockers") : t("compatibility.label")}
      className={cn(
        "flex items-start gap-2 rounded-[12px] px-3.5 py-2.5 text-[12.5px] leading-relaxed",
        warn ? "bg-warn-soft text-ink-1" : "bg-surface border-line-1 text-ink-2 border"
      )}
    >
      <Icon
        size={15}
        className={cn("mt-0.5 shrink-0", warn ? "text-warn" : "text-ok")}
        aria-hidden
      />
      <ul className="flex min-w-0 flex-col">
        {lines.map(line => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}
