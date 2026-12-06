/**
 * ShortcutsOverlay —— 就地快捷键速查浮层（壳层浮层，不进 Page 栈）。
 *
 * 唤起：⌘?（Mod+Shift+/，写作输入时也可用）或在非输入态且无其他浮层时按 ?。
 * 上下文感知：自动识别当前页面，把当前页快捷键与全局通用并排置顶。
 * 退场：Esc 经 useOverlayDismiss 仲裁，关闭后归还焦点到原触发元素。
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Keyboard, Search, X } from "lucide-react";
import clsx from "clsx";
import { FadeScroll, IconButton, isEditableTarget } from "@tau/ui";
import { isMac } from "@/platform";
import { useOverlayDismiss, usePage } from "@/page/PageProvider";
import { useFindOwner } from "@/components/GlobalFindBar/findOwner";
import { useShortcutsStore } from "@/app/shortcutsStore";
import { useSettingsStore } from "@/app/settingsStore";
import { useFeatures } from "@/app/featureQueries";
import { useShortcutScopes } from "@/features/shortcuts/queries";
import { useShortcutsI18n } from "./i18n";
import {
  entryMatchesCombo,
  isShortcutsOverlayTrigger,
  scopeEntries,
  scopeForPageKey,
  type ShortcutScopeDef,
  type ShortcutScopeId,
} from "./registry";
import { PressedLookupBanner, ShortcutKeys, ShortcutRow } from "./components/ShortcutParts";
import { entryMatchesSearch, useKeyPressLookup } from "./lookup";

type OverlayTab = "context" | "all" | ShortcutScopeId;

const CONTEXT_PREVIEW_LIMIT = 12;

function hasOtherBlockingOverlay(): boolean {
  if (useSettingsStore.getState().open) return true;
  return (
    document.querySelector(
      '[role="dialog"]:not([inert]):not([data-shortcuts-overlay]), [aria-modal="true"]:not([inert]):not([data-shortcuts-overlay])'
    ) !== null
  );
}

export function ShortcutsOverlay() {
  const { t } = useShortcutsI18n();
  const open = useShortcutsStore(s => s.open);
  const closeShortcuts = useShortcutsStore(s => s.closeShortcuts);
  const { state: pageState } = usePage();
  const { isEnabled } = useFeatures();

  const currentPageKey = pageState.back[pageState.back.length - 1]?.key;
  const visibleScopes = useShortcutScopes(isEnabled);

  const contextScope = useMemo(() => {
    const scopeId = scopeForPageKey(currentPageKey);
    if (!scopeId || scopeId === "global") return null;
    return visibleScopes.find(scope => scope.id === scopeId) ?? null;
  }, [currentPageKey, visibleScopes]);

  const globalScope = useMemo(
    () => visibleScopes.find(scope => scope.id === "global") ?? visibleScopes[0],
    [visibleScopes]
  );

  const [tab, setTab] = useState<OverlayTab>("context");
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useOverlayDismiss(closeShortcuts, open);
  useFindOwner(() => searchInputRef.current?.focus(), open);

  // 全局热键监听：Mod+Shift+/ 随时开关；非输入态无其他模态浮层时按 ? 打开
  useEffect(() => {
    const onKeydown = (event: KeyboardEvent) => {
      if (!isShortcutsOverlayTrigger(event, isMac, isEditableTarget(event.target))) return;
      const store = useShortcutsStore.getState();
      if (store.open) {
        // 已打开时，Mod+Shift+/ 关闭；单键 ? 在速查内也交由关闭或忽略
        if (event.metaKey || event.ctrlKey) {
          event.preventDefault();
          store.closeShortcuts();
        }
        return;
      }
      if (hasOtherBlockingOverlay()) return;
      event.preventDefault();
      store.openShortcuts();
    };
    window.addEventListener("keydown", onKeydown);
    return () => window.removeEventListener("keydown", onKeydown);
  }, []);

  // 打开时重置到上下文页签、移入焦点；关闭时还焦给原触发元素
  useEffect(() => {
    if (!open) return;
    setTab("context");
    setQuery("");
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    rootRef.current?.focus({ preventScroll: true });
    return () => {
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [open]);

  const { pressedCombo, clearPressed, hits } = useKeyPressLookup({
    active: open,
    scopes: visibleScopes,
    containerRef: scrollContainerRef,
    onMatch: (_combo, matched) => {
      setQuery("");
      const inCurrentPair = matched.some(
        hit => hit.scope.id === "global" || (contextScope && hit.scope.id === contextScope.id)
      );
      setTab(inCurrentPair && matched.length <= 2 ? "context" : "all");
    },
  });

  const trimmedQuery = query.trim();

  const searchMatches = useMemo(() => {
    if (!trimmedQuery) return [];
    const results: Array<{ entry: ReturnType<typeof scopeEntries>[number]; scopeLabel: string }> =
      [];
    for (const scope of visibleScopes) {
      const scopeLabel = t(scope.labelKey);
      for (const entry of scopeEntries(scope)) {
        if (entryMatchesSearch(entry, trimmedQuery, t, scopeLabel)) {
          results.push({ entry, scopeLabel });
        }
      }
    }
    return results;
  }, [trimmedQuery, visibleScopes, t]);

  const openInSettings = () => {
    closeShortcuts();
    useSettingsStore.getState().openSettings("shortcuts");
  };

  const renderScopeList = (scope: ShortcutScopeDef) => {
    if (scope.subgroups) {
      return (
        <div className="space-y-5">
          {scope.subgroups.map(subgroup => (
            <div key={subgroup.id}>
              <div className="text-tau-meta text-ink-2 px-2.5 pb-1.5 font-semibold">
                {t(subgroup.titleKey)}
              </div>
              <div className="border-line-2 rounded-[12px] border p-1">
                {subgroup.items.map(entry => (
                  <ShortcutRow
                    key={entry.id}
                    entry={entry}
                    compact
                    highlighted={Boolean(pressedCombo && entryMatchesCombo(entry, pressedCombo))}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      );
    }
    return (
      <div className="border-line-2 rounded-[12px] border p-1">
        {(scope.items ?? []).map(entry => (
          <ShortcutRow
            key={entry.id}
            entry={entry}
            compact
            highlighted={Boolean(pressedCombo && entryMatchesCombo(entry, pressedCombo))}
          />
        ))}
      </div>
    );
  };

  const fallbackSecondaryScope = useMemo(
    () => contextScope ?? visibleScopes.find(scope => scope.id === "editor") ?? null,
    [contextScope, visibleScopes]
  );

  const activeScope = useMemo(
    () => visibleScopes.find(scope => scope.id === tab) ?? null,
    [visibleScopes, tab]
  );

  return (
    <div
      ref={rootRef}
      data-shortcuts-overlay=""
      role="dialog"
      aria-modal="true"
      aria-label={t("overlay.title")}
      tabIndex={-1}
      inert={!open}
      aria-hidden={!open}
      onClick={closeShortcuts}
      className={clsx(
        // z 位于设置页 (90) 与命令面板 (100) 之间
        "bg-overlay fixed inset-0 z-[95] flex items-center justify-center p-4 outline-none md:p-6",
        "ease-tau-out transition-opacity duration-[160ms]",
        open ? "opacity-100" : "pointer-events-none opacity-0"
      )}
    >
      <div
        onClick={event => event.stopPropagation()}
        className="bg-surface shadow-paper flex max-h-[min(640px,calc(100vh-48px))] w-full max-w-[820px] flex-col overflow-hidden rounded-[16px]"
      >
        {/* 顶部标题、搜索框与作用域切换 */}
        <div className="border-line-2 space-y-3 border-b px-5 pt-4 pb-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="bg-accent-soft text-accent-text grid size-7 shrink-0 place-items-center rounded-[8px]">
                <Keyboard size={15} strokeWidth={1.75} />
              </span>
              <div className="min-w-0">
                <h2 className="text-tau-title text-ink-1 leading-tight font-semibold">
                  {t("overlay.title")}
                </h2>
                <p className="text-tau-sm text-ink-3 truncate">
                  {contextScope
                    ? t("overlay.subtitleContext", { scope: t(contextScope.labelKey) })
                    : t("overlay.subtitleGlobal")}
                </p>
              </div>
            </div>

            <div className="ml-auto flex items-center gap-2">
              <label className="bg-surface border-line-1 focus-within:border-accent flex h-8 w-[210px] items-center gap-2 rounded-full border px-3 transition-[border-color,box-shadow] duration-[160ms] focus-within:shadow-[0_0_0_3px_var(--tau-accent-soft)]">
                <Search className="text-ink-3 size-3.5 shrink-0" strokeWidth={1.75} />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                  placeholder={t("overlay.searchPlaceholder")}
                  aria-label={t("overlay.searchAria")}
                  className="text-tau-meta text-ink-1 placeholder:text-ink-3 min-w-0 flex-1 bg-transparent outline-none select-text"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery("");
                      searchInputRef.current?.focus();
                    }}
                    className="text-ink-3 hover:text-ink-1 grid size-4 place-items-center rounded"
                    aria-label={t("settings.searchClear")}
                  >
                    <X size={12} strokeWidth={1.75} />
                  </button>
                )}
              </label>
              <IconButton
                onClick={closeShortcuts}
                aria-label={t("overlay.close")}
                title={`${t("overlay.close")} (Esc)`}
              >
                <X size={16} strokeWidth={1.75} />
              </IconButton>
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <ScopePill
              active={tab === "context" && !trimmedQuery}
              onClick={() => {
                setTab("context");
                setQuery("");
              }}
            >
              {t("overlay.tabContext")}
            </ScopePill>
            <ScopePill
              active={tab === "all" && !trimmedQuery}
              onClick={() => {
                setTab("all");
                setQuery("");
              }}
            >
              {t("overlay.tabAll")}
            </ScopePill>
            <span aria-hidden="true" className="bg-line-1 mx-0.5 h-3.5 w-px shrink-0" />
            {visibleScopes
              .filter(scope => scope.id !== "global")
              .map(scope => (
                <ScopePill
                  key={scope.id}
                  active={tab === scope.id && !trimmedQuery}
                  onClick={() => {
                    setTab(scope.id);
                    setQuery("");
                  }}
                >
                  {t(scope.labelKey)}
                </ScopePill>
              ))}
          </div>

          <PressedLookupBanner combo={pressedCombo} hits={hits} onClear={clearPressed} />
        </div>

        {/* 主体列表：直接铺在纸白表面上，靠留白与 line-2 细边分层 */}
        <FadeScroll className="min-h-0 flex-1 overscroll-y-contain">
          <div ref={scrollContainerRef} className="px-5 py-4">
            {trimmedQuery ? (
              searchMatches.length > 0 ? (
                <div className="border-line-2 rounded-[12px] border p-1">
                  {searchMatches.map(({ entry, scopeLabel }) => (
                    <ShortcutRow
                      key={entry.id}
                      entry={entry}
                      compact
                      scopeTag={scopeLabel}
                      highlighted={Boolean(pressedCombo && entryMatchesCombo(entry, pressedCombo))}
                    />
                  ))}
                </div>
              ) : (
                <div className="text-tau-body text-ink-3 py-12 text-center">
                  {t("overlay.empty", { query: trimmedQuery })}
                </div>
              )
            ) : tab === "context" && fallbackSecondaryScope && globalScope ? (
              <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-2">
                <div>
                  <div className="flex items-center justify-between px-2.5 pb-2">
                    <div className="flex items-center gap-1.5">
                      {contextScope && (
                        <span aria-hidden="true" className="bg-accent size-1.5 rounded-full" />
                      )}
                      <span className="text-tau-body text-ink-1 font-semibold">
                        {contextScope
                          ? t("overlay.currentPage", { scope: t(contextScope.labelKey) })
                          : t(fallbackSecondaryScope.labelKey)}
                      </span>
                    </div>
                    <span className="text-tau-tiny text-ink-3">
                      {t("overlay.count", { count: scopeEntries(fallbackSecondaryScope).length })}
                    </span>
                  </div>
                  <div className="border-line-2 rounded-[12px] border p-1">
                    {scopeEntries(fallbackSecondaryScope)
                      .slice(0, CONTEXT_PREVIEW_LIMIT)
                      .map(entry => (
                        <ShortcutRow
                          key={entry.id}
                          entry={entry}
                          compact
                          highlighted={Boolean(
                            pressedCombo && entryMatchesCombo(entry, pressedCombo)
                          )}
                        />
                      ))}
                    {scopeEntries(fallbackSecondaryScope).length > CONTEXT_PREVIEW_LIMIT && (
                      <button
                        type="button"
                        onClick={() => setTab(fallbackSecondaryScope.id)}
                        className="text-tau-sm text-accent-text w-full py-2 text-center font-medium hover:underline"
                      >
                        {t("overlay.expandAll", {
                          count: scopeEntries(fallbackSecondaryScope).length,
                        })}{" "}
                        →
                      </button>
                    )}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between px-2.5 pb-2">
                    <span className="text-tau-body text-ink-1 font-semibold">
                      {t("overlay.globalTitle")}
                    </span>
                    <span className="text-tau-tiny text-ink-3">{t("overlay.globalHint")}</span>
                  </div>
                  <div className="border-line-2 rounded-[12px] border p-1">
                    {scopeEntries(globalScope).map(entry => (
                      <ShortcutRow
                        key={entry.id}
                        entry={entry}
                        compact
                        highlighted={Boolean(
                          pressedCombo && entryMatchesCombo(entry, pressedCombo)
                        )}
                      />
                    ))}
                  </div>
                </div>
              </div>
            ) : tab === "all" ? (
              <div className="space-y-5">
                {visibleScopes.map(scope => {
                  const entries = scopeEntries(scope);
                  return (
                    <div key={scope.id}>
                      <div className="flex items-center justify-between px-2.5 pb-1.5">
                        <span className="text-tau-body text-ink-1 font-semibold">
                          {t(scope.labelKey)}
                        </span>
                        <span className="text-tau-tiny text-ink-3">
                          {t("overlay.count", { count: entries.length })}
                        </span>
                      </div>
                      <div className="border-line-2 rounded-[12px] border p-1">
                        {entries.map(entry => (
                          <ShortcutRow
                            key={entry.id}
                            entry={entry}
                            compact
                            highlighted={Boolean(
                              pressedCombo && entryMatchesCombo(entry, pressedCombo)
                            )}
                          />
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : activeScope ? (
              renderScopeList(activeScope)
            ) : null}
          </div>
        </FadeScroll>

        {/* 底栏：Esc 提示 + 跳转设置页完整浏览 */}
        <div className="border-line-2 bg-surface text-tau-sm text-ink-3 flex flex-wrap items-center justify-between gap-2 border-t px-5 py-2.5 select-none">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5">
              {t("overlay.footerEscPrefix")} <ShortcutKeys combo="Esc" size="sm" />{" "}
              {t("overlay.footerEscSuffix")}
            </span>
            <span className="hidden items-center gap-1.5 sm:inline-flex">
              · {t("overlay.footerPalettePrefix")} <ShortcutKeys combo="Mod+K" size="sm" />{" "}
              {t("overlay.footerPaletteSuffix")}
            </span>
          </div>
          <button
            type="button"
            onClick={openInSettings}
            className="text-accent-text inline-flex items-center gap-1 font-medium hover:underline"
          >
            {t("overlay.openInSettings")}
            <ArrowRight size={13} strokeWidth={1.75} />
          </button>
        </div>
      </div>
    </div>
  );
}

function ScopePill({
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
        "text-tau-sm ease-tau-out h-[27px] shrink-0 rounded-full px-3 transition-colors duration-[160ms]",
        active
          ? "bg-accent-soft text-accent-text font-medium"
          : "text-ink-2 hover:bg-hover hover:text-ink-1"
      )}
    >
      {children}
    </button>
  );
}
