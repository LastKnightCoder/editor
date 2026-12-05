import { useAppI18n } from "./i18n/react";
/**
 * 右侧辅助栏：位于标题栏之下、正文右侧，承载 assistViews 登记的视图（对话、网页……），
 * 同一时刻只显示一个：shellStore.assistStack 的栈顶，栏头「返回」回到下面最近一个在本页可见的项。
 *
 * 空间裁决见 assistLayout.ts：并排 → 正文不足时自动收起侧栏（关闭时还原）→
 * 仍不足则覆盖在正文之上（Esc 退场）。视图可声明在某些页面让位（对话页上不再显示对话栏）。
 * keepAlive 视图首次显示才挂载、之后保活（滚动位置与流式中的回答不丢）；keepCovered 视图被盖住时仍挂载，
 * 按数量与时长收回（useCoveredDormancy）；其余视图被盖住即卸载，回到栈顶时按栈里的参数重建。
 * 挂载顺序固定（保活视图在前，栈项按 key 升序），切换视图不移动 DOM 节点，webview 不因换位重载。
 * 开合从右缘滑入滑出；放大（assistExpanded）时同一个节点盖住正文区，内容不重挂载，
 * 正文页只隐藏不卸载（滚动位置保留）。
 */

import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { ResizeHandle, cn } from "@tau/ui";
import { usePage, useOverlayDismiss } from "@/page/PageProvider";
import { useShellStore } from "./shellStore";
import { resolveAssistLayout, resolveAssistWidth } from "./assistLayout";
import { ASSIST_MORPH_CLASS } from "./assistMorph";
import { getAssistView, type AssistViewDefinition } from "./assistViews";
import { type AssistEntry } from "./assistStack";
import { useCoveredDormancy } from "./useCoveredDormancy";
import { useShownOnPage, useVisibleAssist } from "./useVisibleAssist";
import { ErrorState, RecoverableBoundary } from "@/components/ErrorState";
import "../assist-views";

/** 滑入滑出时长，与侧栏宽度过渡同档 */
const SLIDE_MS = 220;

export function AssistDock() {
  const { t } = useAppI18n();
  const { state } = usePage();
  const topId = state.back[state.back.length - 1]?.id;
  const { view, expanded } = useVisibleAssist();
  const shownOnPage = useShownOnPage();
  const visible = !!view;
  const assistWidth = useShellStore(s => s.assistWidth);
  const wideAssistWidth = useShellStore(s => s.wideAssistWidth);
  const setWidth = useShellStore(s => s.setAssistWidth);
  const setWideWidth = useShellStore(s => s.setWideAssistWidth);
  const [resizing, setResizing] = useState(false);
  const sidebarWidth = useShellStore(s => s.sidebarWidth);
  const sidebarCollapsed = useShellStore(s => s.sidebarCollapsed);
  const stack = useShellStore(s => s.assistStack);
  const closeAssist = useShellStore(s => s.closeAssist);
  const backAssist = useShellStore(s => s.backAssist);
  const hideAssist = useShellStore(s => s.hideAssist);
  const dormant = useCoveredDormancy(stack);

  // 渲染期派生而非 effect：形变过渡在 flushSync 内一次提交就要拿到停靠栏。
  // shownEntry 在退场滑动期间仍指向刚关闭的项，内容不闪空
  const top = stack.at(-1);
  const [shownEntry, setShownEntry] = useState<AssistEntry | undefined>(view ? top : undefined);
  const [alive, setAlive] = useState<readonly AssistViewDefinition[]>(() =>
    view?.keepAlive ? [view] : []
  );
  if (view && top && shownEntry !== top) setShownEntry(top);
  if (view?.keepAlive && !alive.includes(view)) setAlive([...alive, view]);
  // 保活视图离开栈后仍挂载，沿用它最后一次的栈项
  const lastEntries = useRef(new Map<string, AssistEntry>());
  for (const entry of stack) lastEntries.current.set(entry.view, entry);
  useEffect(() => {
    if (visible) return;
    const timer = setTimeout(() => setShownEntry(undefined), SLIDE_MS);
    return () => clearTimeout(timer);
  }, [visible]);
  const shown = getAssistView(shownEntry?.view);
  const activeDef = view ?? shown;

  const windowWidth = useWindowWidth();
  const resolvedWidth = resolveAssistWidth({
    windowWidth,
    assistWidth,
    wideAssistWidth,
    defaultWidthRatio: activeDef?.defaultWidthRatio,
    maxWidthRatio: activeDef?.maxWidthRatio,
  });
  const width = resolvedWidth.width;
  const layout = resolveAssistLayout({
    windowWidth,
    sidebarWidth,
    sidebarCollapsed,
    assistWidth: width,
    isWide: resolvedWidth.isWide,
  });

  // 自动收起 / 还原侧栏只在「打开、关闭、窗口或栏宽变化」时裁决：
  // 不随侧栏状态重跑——用户打开辅助栏后手动展开侧栏，尊重用户选择
  useEffect(() => {
    const shell = useShellStore.getState();
    if (visible) {
      const next = resolveAssistLayout({
        windowWidth,
        sidebarWidth: shell.sidebarWidth,
        sidebarCollapsed: shell.sidebarCollapsed,
        assistWidth: width,
        isWide: resolvedWidth.isWide,
      });
      if (next.collapseSidebar)
        useShellStore.setState({
          sidebarCollapsed: true,
          sidebarAutoCollapsed: true,
        });
    } else if (shell.sidebarAutoCollapsed) {
      useShellStore.setState({
        sidebarCollapsed: false,
        sidebarAutoCollapsed: false,
      });
    }
  }, [visible, windowWidth, width, resolvedWidth.isWide]);

  // 放大只覆盖当前页：换页即收回右栏
  useEffect(() => {
    if (useShellStore.getState().assistExpanded) useShellStore.getState().setAssistExpanded(false);
  }, [topId]);

  // 定位按布局模式、Esc 按可见：退场滑动期间保持原定位，不在覆盖 / 并排间跳变
  const overlay = layout.mode === "overlay" && !expanded;
  useOverlayDismiss(() => closeAssist(), visible && overlay);

  if (!shown && alive.length === 0) return null;

  const mounted = mountedItems(stack, alive, shownEntry, dormant, lastEntries.current);
  const shownMountKey = shown && shownEntry && mountKeyOf(shown, shownEntry);
  const back = visible ? backTarget(stack, entry => !!shownOnPage(entry.view)) : undefined;

  return (
    <aside
      aria-label={shownEntry?.label ?? shown?.label ?? t("assist.fallback")}
      aria-hidden={!visible}
      inert={!visible}
      style={
        (expanded ? undefined : { width, ["--assist-w" as string]: `${width}px` }) as CSSProperties
      }
      className={cn(
        "bg-surface rounded-tau-lg flex min-h-0 flex-col",
        "ease-tau-out transition-[margin,opacity,visibility] duration-[220ms]",
        // 首帧从收起态起滑；形变过渡期间一步到位
        "starting:mr-[calc(var(--assist-w)*-1)] starting:opacity-0",
        "[[data-morph]_&]:transition-none [[data-page-restoring]_&]:transition-none",
        expanded
          ? "shadow-card absolute inset-x-4 top-0 bottom-4 z-30"
          : overlay
            ? "shadow-float absolute right-[18px] bottom-[18px] top-0 z-30 mr-0 flex-none"
            : "shadow-card relative mr-[18px] mb-[18px] flex-none",
        // 收起：右外边距抵掉自身宽度，并排时不再占位，整体滑出右缘
        visible
          ? shown?.id === "chat" && ASSIST_MORPH_CLASS
          : "invisible mr-[calc(var(--assist-w)*-1)] opacity-0"
      )}
    >
      {!expanded && (
        <ResizeHandle
          value={width}
          min={resolvedWidth.minWidth}
          max={resolvedWidth.maxWidth}
          onChange={next =>
            resolvedWidth.isWide ? setWideWidth(next, resolvedWidth.maxWidth) : setWidth(next)
          }
          onActiveChange={setResizing}
          side="right"
          label={t("assist.width")}
          className="absolute top-4 bottom-4 -left-2 z-10"
        />
      )}
      {mounted.map(({ definition: item, entry, mountKey }) => {
        const active = mountKey === shownMountKey;
        const Component = item.component;
        return (
          <div
            key={mountKey}
            inert={resizing || !active}
            className={
              active
                ? "flex min-h-0 flex-1 flex-col"
                : // 被盖住的 webview 保留尺寸不进 display:none，回到栈顶不重排
                  item.keepCovered
                  ? "invisible absolute inset-0 flex flex-col"
                  : "hidden"
            }
          >
            {/* 视图崩溃只替换栏内，不连带正文页 */}
            <RecoverableBoundary
              fallback={({ error, reset }) => (
                <ErrorState
                  error={error}
                  title={t("assist.failed", { name: item.label })}
                  description={t("assist.failureDescription")}
                  actions={[
                    { label: t("assist.retry"), onClick: reset },
                    { label: t("shell.close"), onClick: () => closeAssist(item.id) },
                  ]}
                />
              )}
            >
              <Component
                open={active && visible}
                entry={entry}
                onClose={hideAssist}
                back={
                  active && back
                    ? {
                        label: back.label ?? getAssistView(back.view)?.label ?? item.label,
                        go: () => backAssist(back.key),
                      }
                    : undefined
                }
                update={patch => useShellStore.getState().updateAssistEntry(entry.key, patch)}
              />
            </RecoverableBoundary>
          </div>
        );
      })}
    </aside>
  );
}

interface MountedItem {
  definition: AssistViewDefinition;
  entry: AssistEntry;
  mountKey: string;
}

const mountKeyOf = (definition: AssistViewDefinition, entry: AssistEntry) =>
  definition.keepAlive ? definition.id : `entry:${entry.key}`;

/** 要挂载的视图：保活视图在前（按首次显示顺序），其后是栈项按 key 升序 */
function mountedItems(
  stack: readonly AssistEntry[],
  alive: readonly AssistViewDefinition[],
  shownEntry: AssistEntry | undefined,
  dormant: ReadonlySet<number>,
  lastEntries: ReadonlyMap<string, AssistEntry>
): MountedItem[] {
  const items: MountedItem[] = [];
  for (const definition of alive) {
    const entry =
      stack.findLast(item => item.view === definition.id) ??
      (shownEntry?.view === definition.id ? shownEntry : lastEntries.get(definition.id));
    if (entry) items.push({ definition, entry, mountKey: definition.id });
  }
  const entries = new Map<number, MountedItem>();
  const top = stack.at(-1);
  const add = (entry: AssistEntry, keep: (definition: AssistViewDefinition) => boolean) => {
    const definition = getAssistView(entry.view);
    if (definition && !definition.keepAlive && keep(definition))
      entries.set(entry.key, { definition, entry, mountKey: mountKeyOf(definition, entry) });
  };
  for (const entry of stack)
    add(
      entry,
      definition => entry === top || (!!definition.keepCovered && !dormant.has(entry.key))
    );
  // 退场滑动期间刚离开栈的项
  if (shownEntry && !entries.has(shownEntry.key)) add(shownEntry, () => true);
  return [...items, ...[...entries.values()].sort((a, b) => a.entry.key - b.entry.key)];
}

/** 栈顶之下最近一个能回去的项（被当前页让位的视图、已换页的页面对话占位跳过） */
function backTarget(stack: readonly AssistEntry[], returnable: (entry: AssistEntry) => boolean) {
  for (let index = stack.length - 2; index >= 0; index--)
    if (returnable(stack[index])) return stack[index];
  return undefined;
}

function useWindowWidth() {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return width;
}
