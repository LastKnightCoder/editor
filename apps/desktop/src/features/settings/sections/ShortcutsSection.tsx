/**
 * 快捷键设置分区 —— 展示电脑版快捷键，快速待办支持改绑。
 *
 * 与「就地速查浮层」共用 features/shortcuts/registry.ts 单一事实源；
 * 支持按场景筛选、搜索操作/按键以及直接按下键盘组合键反查。
 */

import { useMemo, useRef, useState } from "react";
import { Info, Keyboard, Search, X } from "lucide-react";
import clsx from "clsx";
import { Panel } from "@tau/ui";
import { isMac } from "@/platform";
import { useFeatures } from "@/app/featureQueries";
import { useSettingsStore } from "@/app/settingsStore";
import { useShortcutsStore } from "@/app/shortcutsStore";
import { useFindOwner } from "@/components/GlobalFindBar/findOwner";
import { useShortcutScopes } from "@/features/shortcuts/queries";
import { useShortcutsI18n } from "@/features/shortcuts/i18n";
import {
  entryMatchesCombo,
  formatShortcutLabel,
  scopeEntries,
  type ShortcutScopeId,
} from "@/features/shortcuts/registry";
import { PressedLookupBanner, ShortcutRow } from "@/features/shortcuts/components/ShortcutParts";
import { entryMatchesSearch, useKeyPressLookup } from "@/features/shortcuts/lookup";
import { QuickTodoShortcutSetting } from "@/features/shortcuts/components/QuickTodoShortcutSetting";
import { SettingsGroup, SettingsNote } from "../components/SettingsGroup";

export function ShortcutsSection() {
  const { t } = useShortcutsI18n();
  const { isEnabled } = useFeatures();
  const settingsOpen = useSettingsStore(s => s.open);
  const closeSettings = useSettingsStore(s => s.closeSettings);
  const openShortcuts = useShortcutsStore(s => s.openShortcuts);

  const visibleScopes = useShortcutScopes(isEnabled);
  const totalCount = useMemo(
    () => visibleScopes.reduce((sum, scope) => sum + scopeEntries(scope).length, 0),
    [visibleScopes]
  );

  const [scopeFilter, setScopeFilter] = useState<"all" | ShortcutScopeId>("all");
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // 设置页打开且处于本分区时，Ctrl/⌘+F 直接聚焦本页搜索框
  useFindOwner(() => searchInputRef.current?.focus(), settingsOpen);

  const { pressedCombo, clearPressed, hits } = useKeyPressLookup({
    active: settingsOpen,
    scopes: visibleScopes,
    containerRef,
    onMatch: (_combo, matched) => {
      setQuery("");
      if (matched.length > 1) {
        setScopeFilter("all");
      } else if (scopeFilter !== "all" && matched[0].scope.id !== scopeFilter) {
        setScopeFilter(matched[0].scope.id);
      }
    },
  });

  const activeScopes = useMemo(() => {
    const base =
      scopeFilter === "all"
        ? visibleScopes
        : visibleScopes.filter(scope => scope.id === scopeFilter);
    const trimmed = query.trim();
    if (!trimmed) return base;

    return base
      .map(scope => {
        const scopeLabel = t(scope.labelKey);
        if (scope.subgroups) {
          const subgroups = scope.subgroups
            .map(subgroup => ({
              ...subgroup,
              items: subgroup.items.filter(entry =>
                entryMatchesSearch(entry, trimmed, t, `${scopeLabel} ${t(subgroup.titleKey)}`)
              ),
            }))
            .filter(subgroup => subgroup.items.length > 0);
          return subgroups.length > 0 ? { ...scope, subgroups } : null;
        }
        const items = (scope.items ?? []).filter(entry =>
          entryMatchesSearch(entry, trimmed, t, scopeLabel)
        );
        return items.length > 0 ? { ...scope, items } : null;
      })
      .filter((scope): scope is NonNullable<typeof scope> => scope !== null);
  }, [visibleScopes, scopeFilter, query, t]);

  const openQuickOverlay = () => {
    closeSettings();
    openShortcuts();
  };

  return (
    <div ref={containerRef}>
      {isEnabled("todos") && <QuickTodoShortcutSetting />}
      {/* 搜索 + 作用域 chips + 快捷提示 */}
      <div className="mb-6 space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <label className="bg-surface border-line-1 focus-within:border-accent flex h-9 min-w-[220px] flex-1 items-center gap-2 rounded-[11px] border px-3 transition-[border-color,box-shadow] duration-[160ms] focus-within:shadow-[0_0_0_3px_var(--tau-accent-soft)]">
            <Search className="text-ink-3 size-3.5 shrink-0" strokeWidth={1.75} />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder={t("settings.searchPlaceholder")}
              aria-label={t("overlay.searchAria")}
              className="text-tau-body text-ink-1 placeholder:text-ink-3 min-w-0 flex-1 bg-transparent outline-none select-text"
            />
            {query && (
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  searchInputRef.current?.focus();
                }}
                className="text-ink-3 hover:text-ink-1 grid size-5 place-items-center rounded"
                aria-label={t("settings.searchClear")}
              >
                <X size={13} strokeWidth={1.75} />
              </button>
            )}
          </label>

          <button
            type="button"
            onClick={openQuickOverlay}
            className="bg-surface shadow-card text-tau-sm text-ink-2 hover:text-ink-1 ease-tau-out inline-flex h-9 shrink-0 items-center gap-1.5 rounded-[11px] px-3 font-medium transition-colors duration-[160ms]"
          >
            <Keyboard size={14} strokeWidth={1.75} />
            <span>
              {t("settings.quickTip", { key: formatShortcutLabel("Mod+Shift+/", isMac) })}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <ScopeChip active={scopeFilter === "all"} onClick={() => setScopeFilter("all")}>
            {t("settings.scopeAll", { count: totalCount })}
          </ScopeChip>
          {visibleScopes.map(scope => (
            <ScopeChip
              key={scope.id}
              active={scopeFilter === scope.id}
              onClick={() => setScopeFilter(scope.id)}
            >
              {t(scope.labelKey)}
            </ScopeChip>
          ))}
        </div>

        <PressedLookupBanner combo={pressedCombo} hits={hits} onClear={clearPressed} />
      </div>

      {activeScopes.length === 0 ? (
        <Panel pad="none" className="text-tau-body text-ink-3 rounded-[14px] py-12 text-center">
          {t("settings.empty", { query: query.trim() })}
        </Panel>
      ) : (
        activeScopes.map(scope => (
          <SettingsGroup
            key={scope.id}
            title={t(scope.labelKey)}
            description={t(scope.descKey)}
            bare={Boolean(scope.subgroups)}
            action={
              <span className="text-tau-tiny text-ink-3">
                {t("overlay.count", { count: scopeEntries(scope).length })}
              </span>
            }
          >
            {scope.subgroups ? (
              <div className="space-y-3">
                {scope.subgroups.map(subgroup => (
                  <Panel key={subgroup.id} pad="none" className="rounded-[14px] p-1.5">
                    <div className="text-tau-micro text-ink-3 px-3 pt-2 pb-1 font-medium">
                      {t(subgroup.titleKey)}
                    </div>
                    {subgroup.items.map(entry => (
                      <ShortcutRow
                        key={entry.id}
                        entry={entry}
                        highlighted={Boolean(
                          pressedCombo && entryMatchesCombo(entry, pressedCombo)
                        )}
                      />
                    ))}
                  </Panel>
                ))}
              </div>
            ) : (
              (scope.items ?? []).map(entry => (
                <ShortcutRow
                  key={entry.id}
                  entry={entry}
                  highlighted={Boolean(pressedCombo && entryMatchesCombo(entry, pressedCombo))}
                />
              ))
            )}
          </SettingsGroup>
        ))
      )}

      <SettingsNote icon={<Info size={14} strokeWidth={1.75} />}>{t("settings.note")}</SettingsNote>
    </div>
  );
}

function ScopeChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={clsx(
        "text-tau-sm ease-tau-out h-7 rounded-full px-3 transition-colors duration-[160ms]",
        active
          ? "bg-accent-soft text-accent-text font-medium"
          : "bg-surface text-ink-2 hover:bg-hover hover:text-ink-1"
      )}
    >
      {children}
    </button>
  );
}
