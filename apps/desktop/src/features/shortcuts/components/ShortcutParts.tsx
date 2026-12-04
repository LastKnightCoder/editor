import { Fragment } from "react";
import clsx from "clsx";
import { ROW_DIVIDER } from "@tau/ui";
import { isMac } from "@/platform";
import { useShortcutsI18n } from "../i18n";
import { formatKeyToken, splitKeyGroups, type ShortcutEntry } from "../registry";
import type { ShortcutLookupHit } from "../lookup";

export function ShortcutKeys({
  combo,
  mac = isMac,
  size = "md",
  highlighted = false,
}: {
  combo: string;
  mac?: boolean;
  size?: "sm" | "md";
  highlighted?: boolean;
}) {
  const { t } = useShortcutsI18n();
  const labels = {
    space: t("key.space"),
    drag: t("key.drag"),
    anyLetter: t("key.anyLetter"),
  };
  const groups = splitKeyGroups(combo);
  const kbdClass = clsx(
    "font-tau-mono inline-flex items-center justify-center border leading-none whitespace-nowrap",
    "ease-tau-out transition-[background,border-color,color] duration-[160ms]",
    size === "sm"
      ? "h-5 min-w-5 rounded-[5px] px-1.5 text-[11px]"
      : "h-6 min-w-6 rounded-[6px] px-1.5 text-[12px]",
    highlighted
      ? "bg-accent border-accent text-ink-inverse shadow-none"
      : "bg-surface border-line-1 text-ink-2 shadow-[0_1px_0_var(--tau-line-1)]"
  );

  return (
    <span className="inline-flex items-center gap-1">
      {groups.map((tokens, groupIndex) => (
        <Fragment key={groupIndex}>
          {groupIndex > 0 && <span className="text-ink-3 text-[11px]">/</span>}
          {tokens.map((token, tokenIndex) => (
            <kbd key={tokenIndex} className={kbdClass}>
              {formatKeyToken(token, mac, labels)}
            </kbd>
          ))}
        </Fragment>
      ))}
    </span>
  );
}

export function ShortcutRow({
  entry,
  compact = false,
  highlighted = false,
  scopeTag,
}: {
  entry: ShortcutEntry;
  compact?: boolean;
  highlighted?: boolean;
  scopeTag?: string;
}) {
  const { t } = useShortcutsI18n();
  return (
    <div
      data-shortcut-id={entry.id}
      data-shortcut-hit={highlighted ? "true" : undefined}
      className={clsx(
        ROW_DIVIDER,
        "flex items-center justify-between gap-4 rounded-[9px]",
        "ease-tau-out transition-colors duration-[160ms]",
        compact ? "min-h-10 px-2.5 py-2" : "min-h-12 px-3 py-2.5",
        highlighted ? "bg-accent-soft" : "hover:bg-hover"
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={clsx(
              "text-ink-1 font-medium",
              compact ? "text-tau-body" : "text-tau-body-lg"
            )}
          >
            {t(entry.actionKey)}
          </span>
          {entry.noteKey && (
            <span className="bg-ok-soft text-ok text-tau-tiny rounded-md px-1.5 py-0.5 font-medium">
              {t(entry.noteKey)}
            </span>
          )}
          {scopeTag && (
            <span className="bg-hover text-ink-3 text-tau-tiny rounded-md px-1.5 py-0.5">
              {scopeTag}
            </span>
          )}
        </div>
        {entry.hintKey && (
          <div className="text-tau-sm text-ink-3 mt-0.5 leading-normal">{t(entry.hintKey)}</div>
        )}
      </div>
      <div className="flex flex-none items-center gap-1.5">
        <ShortcutKeys combo={entry.keys} size={compact ? "sm" : "md"} highlighted={highlighted} />
        {entry.alt && (
          <>
            <span className="text-ink-3 text-[11px]">/</span>
            <ShortcutKeys
              combo={entry.alt}
              size={compact ? "sm" : "md"}
              highlighted={highlighted}
            />
          </>
        )}
      </div>
    </div>
  );
}

export function PressedLookupBanner({
  combo,
  hits,
  onClear,
}: {
  combo: string | null;
  hits: ShortcutLookupHit[];
  onClear: () => void;
}) {
  const { t } = useShortcutsI18n();
  if (!combo) return null;

  const uniqueScopeLabels = [...new Set(hits.map(hit => t(hit.scope.labelKey)))];

  return (
    <div
      role="status"
      className="bg-accent-soft text-accent-text text-tau-sm flex flex-wrap items-center gap-2 rounded-[10px] px-3 py-2"
    >
      <span className="font-medium">{t("lookup.label")}</span>
      <ShortcutKeys combo={combo} size="sm" />
      {hits.length === 1 ? (
        <span>
          {t("lookup.singleHit", {
            scope: t(hits[0].scope.labelKey),
            action: t(hits[0].entry.actionKey),
          })}
        </span>
      ) : hits.length > 1 ? (
        <span>
          {t("lookup.multiHit", {
            count: hits.length,
            scopes: uniqueScopeLabels.join(" / "),
          })}
        </span>
      ) : (
        <span className="text-ink-2">{t("lookup.noHit")}</span>
      )}
      <button
        type="button"
        onClick={onClear}
        className="ml-auto cursor-pointer underline opacity-80 hover:opacity-100"
      >
        {t("lookup.clear")}
      </button>
    </div>
  );
}
