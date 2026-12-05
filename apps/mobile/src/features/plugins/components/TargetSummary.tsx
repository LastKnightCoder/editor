import { pluginTranslator, usePluginI18n } from "../i18n";
import { comparePluginVersions } from "@tau/plugins/package";
import type { CenterTargets } from "@tau/plugins/center";
import { PORTABLE_PLATFORMS, type PortablePlatform } from "@tau/plugins/portable";
import { cn } from "@tau/ui";
import { PLATFORM_LABELS } from "./centerDisplay";
const t = pluginTranslator.t;

/** 各平台的目标声明列表：当前平台置前并标注，清晰呈现支持状态与最低 Tau 版本。 */
export function TargetSummary({
  targets,
  platform,
  appVersion,
}: {
  targets: CenterTargets;
  platform: PortablePlatform | null;
  appVersion?: string | null;
}) {
  usePluginI18n();
  const ordered = platform
    ? [platform, ...PORTABLE_PLATFORMS.filter(item => item !== platform)]
    : [...PORTABLE_PLATFORMS];
  return (
    <section
      aria-label={t("target.label")}
      className="bg-page divide-line-1 divide-y rounded-[12px] px-3.5"
    >
      {ordered.map(item => {
        const target = targets[item];
        const isCurrent = item === platform;
        const unmet = Boolean(
          isCurrent &&
          target &&
          appVersion &&
          comparePluginVersions(appVersion, target.minAppVersion) < 0
        );
        return (
          <div key={item} className="flex items-center justify-between gap-3 py-2.5 text-[13px]">
            <div className="flex items-center gap-2">
              <span className="text-ink-1 font-medium">{PLATFORM_LABELS[item]}</span>
              {isCurrent && (
                <span className="bg-surface text-ink-3 rounded px-1.5 py-0.5 text-[11px]">
                  {t("target.currentDevice")}
                </span>
              )}
            </div>
            <span
              className={cn(
                "text-[12.5px] font-medium tabular-nums",
                !target ? "text-ink-3" : unmet ? "text-warn" : "text-ok"
              )}
            >
              {!target
                ? t("target.notDeclared")
                : unmet
                  ? t("target.needVersion", { version: target.minAppVersion })
                  : t("target.supported", { version: target.minAppVersion })}
            </span>
          </div>
        );
      })}
    </section>
  );
}
