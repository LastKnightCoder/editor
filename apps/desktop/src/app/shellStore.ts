/**
 * 壳层状态 —— 侧边栏折叠与宽度、右侧辅助栏视图与宽度（zustand + persist，记忆用户偏好）。
 * 唯一可变壳层状态收口在此；导航状态在 page/ 栈机，不混放。
 */

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { normalizeSidebarOrder, type SidebarOrder } from "./sidebarOrder";

import { backTo, pushEntries, type AssistEntry, type AssistEntryInput } from "./assistStack";
import { getAssistView } from "./assistViews";
import {
  PLUGIN_DOCK_ID,
  hasPluginDockGuards,
  mayLeavePluginDock,
  type PluginDockTarget,
} from "./pluginDock";

const SIDEBAR_MIN_W = 130;
const SIDEBAR_MAX_W = 340;
/** 收起图标列宽度，与 tokens.css 的 --tau-sidebar-w-collapsed 同源 */
export const SIDEBAR_COLLAPSED_W = 58;
/** 拖拽跨阈值切换：拉宽 ≥ 展开阈值即展开（宽度即时跟随鼠标）；拖窄 ≤ 收起阈值收起。中间 20px 迟滞防边界抖动 */
export const SIDEBAR_EXPAND_W = SIDEBAR_MIN_W;
export const SIDEBAR_COLLAPSE_W = SIDEBAR_MIN_W - 20;

/** 右侧辅助栏宽度范围与默认值 */
export const ASSIST_MIN_W = 360;
export const ASSIST_MAX_W = 560;
const ASSIST_DEFAULT_W = 400;

interface ShellState {
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  /** 导航组折叠态（key = 组 label；空对象 = 全展开） */
  navSectionCollapsed: Record<string, boolean>;
  /** 桌面端本机排序，所有资料库共用。 */
  sidebarOrder: SidebarOrder | null;
  setSidebarOrder(order: SidebarOrder | null): void;
  toggleSidebar(): void;
  setSidebarCollapsed(collapsed: boolean): void;
  setSidebarWidth(w: number): void;
  toggleNavSection(label: string): void;
  /** 右侧辅助栏的历史栈：栈顶是当前视图，其下是被盖住、可返回的视图；空栈 = 收起 */
  assistStack: readonly AssistEntry[];
  /** 栈顶视图 id（assistStack 的派生值，便于订阅）；null = 收起 */
  assistView: string | null;
  /** 栈里插件页面项的目标（派生值）；插件页面在栈里至多一项 */
  pluginDock: PluginDockTarget | null;
  openPluginDock(target: PluginDockTarget, available: () => boolean): Promise<boolean>;
  releasePluginDock(mountId?: number): void;
  assistWidth: number;
  /** 宽分屏视图（如白板）独立记忆的用户拖拽宽度，切回常规视图不覆盖 assistWidth */
  wideAssistWidth: number | null;
  /** 侧栏是否因辅助栏空间不足被自动收起：关闭辅助栏时据此还原 */
  sidebarAutoCollapsed: boolean;
  /** 开合 AI 对话（Ctrl+J / 标题栏按钮）：辅助栏不是对话时切到对话 */
  toggleAssist(): void;
  /** 让辅助栏只显示这一个视图（清空历史） */
  showAssist(view: string, entry?: AssistEntryInput): void;
  /**
   * 盖住当前视图依次压入 entries（可带页面对话占位等返回目标）；压入的视图与栈顶相同且不可叠放时
   * 原地替换它的参数。replace 时先清空历史（当前视图在本页让位、不该成为返回目标）。
   */
  pushAssist(
    entries: readonly AssistEntryInput[],
    options?: { available?: () => boolean; replace?: boolean }
  ): Promise<boolean>;
  /** 返回到栈里的 key 那一项，其上的视图全部放下；返回目标是页面对话占位时交还给页面 */
  backAssist(key: number): void;
  /** 关闭栈顶视图（传 view 时仅栈顶是它才关），回到下面一项 */
  closeAssist(view?: string): void;
  /** 从栈中移除满足条件的项（切库释放网页、页面对话接管右栏等） */
  removeAssist(match: (entry: AssistEntry) => boolean): void;
  /** 视图回写自己的参数与名称（网页的当前地址与标题），不改变栈结构 */
  updateAssistEntry(key: number, patch: Omit<AssistEntryInput, "view">): void;
  /** 收起整个辅助栏，历史一并放下 */
  hideAssist(): void;
  /** 当前视图铺满正文区（不换宿主节点，网页不重载）；切换视图或关闭时复位 */
  assistExpanded: boolean;
  setAssistExpanded(expanded: boolean): void;
  setAssistWidth(w: number): void;
  setWideAssistWidth(w: number, maxWidth: number): void;
  setSidebarAutoCollapsed(auto: boolean): void;
}

const isPluginTarget = (value: unknown): value is PluginDockTarget =>
  !!value && typeof value === "object" && "mountId" in value && "instanceId" in value;

const samePluginTarget = (a: unknown, b: unknown) =>
  isPluginTarget(a) &&
  isPluginTarget(b) &&
  a.mountId === b.mountId &&
  a.instanceId === b.instanceId;

let nextEntryKey = 0;
const createEntry = (entry: AssistEntryInput): AssistEntry => ({
  ...entry,
  key: ++nextEntryKey,
  revision: 0,
});
const stackable = (view: string) => !!getAssistView(view)?.stackable;

type StackDerived = Pick<ShellState, "assistStack" | "assistView" | "pluginDock">;
function derive(stack: readonly AssistEntry[]): StackDerived {
  const plugin = stack.find(entry => entry.view === PLUGIN_DOCK_ID)?.params;
  return {
    assistStack: stack,
    assistView: stack.at(-1)?.view ?? null,
    pluginDock: isPluginTarget(plugin) ? plugin : null,
  };
}

export const useShellStore = create<ShellState>()(
  persist(
    (set, get) => {
      type Next = (stack: readonly AssistEntry[]) => readonly AssistEntry[];
      let revision = 0;
      /** 栈的变化都经这里：栈顶离开插件页面前过它的守卫；栈顶换了就收回放大 */
      const commit = async (next: Next, available = () => true) => {
        const request = ++revision;
        const previousTop = get().assistStack.at(-1);
        const planned = next(get().assistStack).at(-1);
        const leaving =
          previousTop?.view === PLUGIN_DOCK_ID &&
          !(
            planned?.key === previousTop.key && samePluginTarget(planned.params, previousTop.params)
          );
        if (leaving && hasPluginDockGuards() && !(await mayLeavePluginDock())) return false;
        if (request !== revision || !available()) return false;
        const { assistStack, assistExpanded } = get();
        const stack = next(assistStack);
        set({
          ...derive(stack),
          assistExpanded: assistExpanded && stack.at(-1)?.key === assistStack.at(-1)?.key,
        });
        return true;
      };
      const fromUi = (next: Next) => {
        void commit(next).catch(error => console.error("右栏离开守卫失败", error));
      };
      return {
        sidebarCollapsed: false,
        sidebarWidth: 218,
        navSectionCollapsed: {},
        sidebarOrder: null,
        setSidebarOrder: order =>
          set({ sidebarOrder: order === null ? null : normalizeSidebarOrder(order) }),
        ...derive([]),
        assistExpanded: false,
        assistWidth: ASSIST_DEFAULT_W,
        wideAssistWidth: null,
        sidebarAutoCollapsed: false,
        // 手动切换侧栏即接管：不再在关闭辅助栏时自动还原
        toggleSidebar: () =>
          set(s => ({
            sidebarCollapsed: !s.sidebarCollapsed,
            sidebarAutoCollapsed: false,
          })),
        setSidebarCollapsed: collapsed =>
          set({ sidebarCollapsed: collapsed, sidebarAutoCollapsed: false }),
        setSidebarWidth: w =>
          set({
            sidebarWidth: Math.min(SIDEBAR_MAX_W, Math.max(SIDEBAR_MIN_W, Math.round(w))),
          }),
        toggleNavSection: label =>
          set(s => ({
            navSectionCollapsed: {
              ...s.navSectionCollapsed,
              [label]: !(s.navSectionCollapsed[label] ?? false),
            },
          })),
        toggleAssist: () =>
          get().assistView === "chat" ? get().hideAssist() : get().showAssist("chat"),
        showAssist: (view, entry) =>
          fromUi(stack => {
            const top = stack.at(-1);
            return top?.view === view
              ? [{ ...top, ...entry, view, revision: top.revision + (entry ? 1 : 0) }]
              : [createEntry({ ...entry, view })];
          }),
        pushAssist: (entries, options = {}) =>
          commit(
            stack =>
              pushEntries(options.replace ? [] : stack, entries, {
                stackable,
                nextKey: () => ++nextEntryKey,
              }),
            options.available
          ),
        openPluginDock: (target, available) =>
          commit(stack => {
            const top = stack.at(-1);
            const entry = { view: PLUGIN_DOCK_ID, params: target, label: target.title };
            return top?.view === PLUGIN_DOCK_ID
              ? [...stack.slice(0, -1), { ...top, ...entry, revision: top.revision + 1 }]
              : [createEntry(entry)];
          }, available),
        releasePluginDock: mountId => {
          const { pluginDock, assistStack, assistExpanded } = get();
          if (mountId !== undefined && pluginDock?.mountId !== mountId) return;
          ++revision;
          if (!pluginDock) return;
          const stack = assistStack.filter(entry => entry.view !== PLUGIN_DOCK_ID);
          set({
            ...derive(stack),
            assistExpanded: assistExpanded && stack.at(-1)?.key === assistStack.at(-1)?.key,
          });
        },
        backAssist: key => fromUi(stack => backTo(stack, key)),
        closeAssist: view =>
          fromUi(stack => {
            const top = stack.at(-1);
            return top && (view === undefined || top.view === view) ? stack.slice(0, -1) : stack;
          }),
        removeAssist: match => fromUi(stack => stack.filter(entry => !match(entry))),
        updateAssistEntry: (key, patch) => {
          const { assistStack } = get();
          const entry = assistStack.find(entry => entry.key === key);
          if (!entry) return;
          const updated = { ...entry, ...patch };
          if (updated.label === entry.label && Object.is(updated.params, entry.params)) return;
          set(derive(assistStack.map(item => (item.key === key ? updated : item))));
        },
        hideAssist: () => fromUi(() => []),
        setAssistExpanded: expanded => set({ assistExpanded: expanded }),
        setAssistWidth: w =>
          set({
            assistWidth: Math.min(ASSIST_MAX_W, Math.max(ASSIST_MIN_W, Math.round(w))),
          }),
        setWideAssistWidth: (w, maxWidth) =>
          set({
            wideAssistWidth: Math.min(
              Math.max(ASSIST_MAX_W, Math.round(maxWidth)),
              Math.max(ASSIST_MIN_W, Math.round(w))
            ),
          }),
        setSidebarAutoCollapsed: auto => set({ sidebarAutoCollapsed: auto }),
      };
    },
    {
      name: "tau-shell",
      version: 1,
      // 临时视图（网页等）不跨重启：只记住对话是否开着
      partialize: state => ({
        sidebarCollapsed: state.sidebarCollapsed,
        sidebarWidth: state.sidebarWidth,
        navSectionCollapsed: state.navSectionCollapsed,
        ...(state.sidebarOrder ? { sidebarOrder: state.sidebarOrder } : {}),
        sidebarAutoCollapsed: state.sidebarAutoCollapsed,
        assistWidth: state.assistWidth,
        assistView: state.assistStack.some(entry => entry.view === "chat") ? "chat" : null,
      }),
      // 持久化只记对话是否开着，恢复时重建成只有对话的栈
      merge: (persisted, current) => {
        const restored = (persisted ?? {}) as Partial<ShellState>;
        let sidebarOrder: SidebarOrder | null = null;
        if (restored.sidebarOrder != null) {
          try {
            sidebarOrder = normalizeSidebarOrder(restored.sidebarOrder);
          } catch (error) {
            console.warn("[shell] 本机侧栏顺序无效，已使用默认顺序", error);
          }
        }
        return {
          ...current,
          sidebarCollapsed: restored.sidebarCollapsed ?? current.sidebarCollapsed,
          sidebarWidth: restored.sidebarWidth ?? current.sidebarWidth,
          navSectionCollapsed: restored.navSectionCollapsed ?? current.navSectionCollapsed,
          sidebarOrder,
          sidebarAutoCollapsed: restored.sidebarAutoCollapsed ?? current.sidebarAutoCollapsed,
          assistWidth: restored.assistWidth ?? current.assistWidth,
          ...derive(restored.assistView === "chat" ? [createEntry({ view: "chat" })] : []),
        };
      },
      migrate: (persisted, version) => {
        const state = (persisted ?? {}) as Record<string, unknown>;
        if (version < 1) {
          const { assistOpen, ...rest } = state;
          return { ...rest, assistView: assistOpen ? "chat" : null };
        }
        return state;
      },
    }
  )
);
