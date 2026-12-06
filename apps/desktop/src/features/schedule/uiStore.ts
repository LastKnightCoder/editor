import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { CalendarEvent, CalendarViewType } from "@/types";
import useSettingStore from "@/stores/useSettingStore";
import { usePeekStore } from "./peekStore";

export const TODO_PANEL_DEFAULT_WIDTH = 248;
export const TODO_PANEL_MIN_WIDTH = 220;
export const TODO_PANEL_MAX_WIDTH = 480;

const clampTodoPanelWidth = (width: number) =>
  Number.isFinite(width)
    ? Math.min(TODO_PANEL_MAX_WIDTH, Math.max(TODO_PANEL_MIN_WIDTH, Math.round(width)))
    : TODO_PANEL_DEFAULT_WIDTH;

/** 新建弹窗建的是普通日程还是待办（记住上次的选择） */
export type NewEntryKind = "event" | "todo";

/** 「地图」按钮打开地点用的地图；null = 按平台默认 */
export type MapProvider = "apple" | "amap" | "baidu";

interface SchedulePreferences {
  currentView: CalendarViewType;
  showSystemSection: boolean;
  showMyCalendarSection: boolean;
  showArchivedSection: boolean;
  showDayPanel: boolean;
  /** 「待安排」面板（纸内右侧常驻栏） */
  showTodoPanel: boolean;
  todoPanelWidth: number;
  newEntryKind: NewEntryKind;
  /** 日程页上次新建待办用的项目 */
  lastTodoGroupId: number | null;
  /** 顶部快速添加上次落到的日历 */
  lastQuickAddCalendarId: number | null;
  mapProvider: MapProvider | null;
  /** 法定节假日角标（休/班）：null = 按语言默认（中文开、英文关） */
  showHolidayBadges: boolean | null;
}

const defaults: SchedulePreferences = {
  currentView: "month",
  showSystemSection: true,
  showMyCalendarSection: true,
  showArchivedSection: false,
  showDayPanel: false,
  showTodoPanel: false,
  todoPanelWidth: TODO_PANEL_DEFAULT_WIDTH,
  newEntryKind: "event",
  lastTodoGroupId: null,
  lastQuickAddCalendarId: null,
  mapProvider: null,
  showHolidayBadges: null,
};

export function sanitizeSchedulePreferences(value: unknown): SchedulePreferences {
  const source = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    currentView:
      source.currentView === "week" || source.currentView === "agenda"
        ? source.currentView
        : "month",
    showSystemSection:
      typeof source.showSystemSection === "boolean"
        ? source.showSystemSection
        : defaults.showSystemSection,
    showMyCalendarSection:
      typeof source.showMyCalendarSection === "boolean"
        ? source.showMyCalendarSection
        : defaults.showMyCalendarSection,
    showArchivedSection:
      typeof source.showArchivedSection === "boolean"
        ? source.showArchivedSection
        : defaults.showArchivedSection,
    showDayPanel:
      typeof source.showDayPanel === "boolean" ? source.showDayPanel : defaults.showDayPanel,
    showTodoPanel:
      typeof source.showTodoPanel === "boolean" ? source.showTodoPanel : defaults.showTodoPanel,
    todoPanelWidth:
      typeof source.todoPanelWidth === "number"
        ? clampTodoPanelWidth(source.todoPanelWidth)
        : defaults.todoPanelWidth,
    newEntryKind: source.newEntryKind === "todo" ? "todo" : "event",
    lastTodoGroupId:
      typeof source.lastTodoGroupId === "number" && Number.isInteger(source.lastTodoGroupId)
        ? source.lastTodoGroupId
        : null,
    lastQuickAddCalendarId:
      typeof source.lastQuickAddCalendarId === "number" &&
      Number.isInteger(source.lastQuickAddCalendarId)
        ? source.lastQuickAddCalendarId
        : null,
    mapProvider:
      source.mapProvider === "apple" ||
      source.mapProvider === "amap" ||
      source.mapProvider === "baidu"
        ? source.mapProvider
        : null,
    showHolidayBadges:
      typeof source.showHolidayBadges === "boolean" ? source.showHolidayBadges : null,
  };
}

interface ScheduleState extends SchedulePreferences {
  sessionRevision: number;
  /** 显式「今天」跳转计数器：仅在挂载与 goToToday 时滚回当前时刻，避免同周切换日期重滚 */
  todayJumpToken: number;
  currentDate: number;
  editingEvent: CalendarEvent | null;
  mergeModeEnabled: boolean;
  selectedCalendarsForMerge: number[];
  setCurrentView(view: CalendarViewType): void;
  setCurrentDate(date: number): void;
  goToToday(): void;
  goToPrevious(): void;
  goToNext(): void;
  setEditingEvent(event: CalendarEvent | null): void;
  setShowSystemSection(show: boolean): void;
  setShowMyCalendarSection(show: boolean): void;
  setShowArchivedSection(show: boolean): void;
  setShowDayPanel(show: boolean): void;
  setShowTodoPanel(show: boolean): void;
  setTodoPanelWidth(width: number): void;
  setNewEntryKind(kind: NewEntryKind): void;
  setLastTodoGroupId(id: number): void;
  setLastQuickAddCalendarId(id: number): void;
  setMapProvider(provider: MapProvider): void;
  setShowHolidayBadges(show: boolean): void;
  toggleMergeMode(): void;
  toggleCalendarForMerge(id: number): void;
  resetSession(): void;
}

export const useScheduleStore = create<ScheduleState>()(
  persist<ScheduleState, [], [], SchedulePreferences>(
    (set, get) => {
      const shiftDate = (direction: number) => {
        const { currentDate, currentView } = get();
        const date = new Date(currentDate);
        if (currentView === "week") date.setDate(date.getDate() + 7 * direction);
        else date.setMonth(date.getMonth() + direction);
        set({ currentDate: date.getTime() });
      };
      return {
        ...defaults,
        sessionRevision: 0,
        todayJumpToken: 0,
        currentDate: Date.now(),
        editingEvent: null,
        mergeModeEnabled: false,
        selectedCalendarsForMerge: [],
        setCurrentView: currentView =>
          set({ currentView: currentView === "day" ? "month" : currentView }),
        setCurrentDate: currentDate => set({ currentDate }),
        goToToday: () =>
          set(state => ({ currentDate: Date.now(), todayJumpToken: state.todayJumpToken + 1 })),
        goToPrevious: () => shiftDate(-1),
        goToNext: () => shiftDate(1),
        setEditingEvent: editingEvent => set({ editingEvent }),
        setShowSystemSection: showSystemSection => set({ showSystemSection }),
        setShowMyCalendarSection: showMyCalendarSection => set({ showMyCalendarSection }),
        setShowArchivedSection: showArchivedSection => set({ showArchivedSection }),
        setShowDayPanel: showDayPanel => set({ showDayPanel }),
        setShowTodoPanel: showTodoPanel => set({ showTodoPanel }),
        setTodoPanelWidth: width => set({ todoPanelWidth: clampTodoPanelWidth(width) }),
        setNewEntryKind: newEntryKind => set({ newEntryKind }),
        setLastTodoGroupId: lastTodoGroupId => set({ lastTodoGroupId }),
        setLastQuickAddCalendarId: lastQuickAddCalendarId => set({ lastQuickAddCalendarId }),
        setMapProvider: mapProvider => set({ mapProvider }),
        setShowHolidayBadges: showHolidayBadges => set({ showHolidayBadges }),
        toggleMergeMode: () =>
          set(state => ({
            mergeModeEnabled: !state.mergeModeEnabled,
            selectedCalendarsForMerge: [],
          })),
        toggleCalendarForMerge: id =>
          set(state => ({
            selectedCalendarsForMerge: state.selectedCalendarsForMerge.includes(id)
              ? state.selectedCalendarsForMerge.filter(selected => selected !== id)
              : [...state.selectedCalendarsForMerge, id],
          })),
        resetSession: () =>
          set(state => ({
            sessionRevision: state.sessionRevision + 1,
            todayJumpToken: state.todayJumpToken + 1,
            currentDate: Date.now(),
            editingEvent: null,
            mergeModeEnabled: false,
            selectedCalendarsForMerge: [],
          })),
      };
    },
    {
      name: "tau-schedule-preferences",
      version: 1,
      partialize: sanitizeSchedulePreferences,
      merge: (persisted, current) => ({ ...current, ...sanitizeSchedulePreferences(persisted) }),
    }
  )
);

useSettingStore.subscribe((state, previous) => {
  if (state.setting.database.active !== previous.setting.database.active) {
    useScheduleStore.getState().resetSession();
    useScheduleStore.setState({ lastTodoGroupId: null, lastQuickAddCalendarId: null });
    usePeekStore.getState().close();
  }
});
