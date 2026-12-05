// 新建/编辑日程页（分区卡片表单）：标题/时间（全天开关）/归属与外观/数值/详情；
// 三类选择统一 BottomSheet（内置返回拦截）；未保存改动经 requestExit 确认，
// 顶栏取消与系统返回手势走同一入口（对齐闪卡 cardEdit 审查修复项）。

import { calendarColorLabel, formatDateTimeLine } from "./format";
import { useCalendarI18n, calendarTranslator } from "./i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { truncateEventLocation } from "@tau/shared/calendar-utils";
import { useMobileContentKit } from "../../services/editorKit";
import { EditorKitPending } from "../../components/EditorKitPending";
import { CalendarX2, MapPin, Trash2 } from "lucide-react";
import { Editor, type EditorRef } from "@tau/editor";
import type { Descendant } from "slate";
import {
  createEmptyEditorContent,
  normalizeEditorContent,
  getContentLength,
} from "../cards/editorContentUtils";
import { MobileEditorBottomToolbar } from "../cards/editorToolbar/MobileEditorBottomToolbar";
import { useMobileEditorToolbarController } from "../cards/editorToolbar/useMobileEditorToolbarController";
import { useContentMention } from "../cards/editorExtensions/useContentMention";
import { useOptionalPageInstanceContext } from "../../router/pageLifecycle";
import { useMobileEntityHostRevision } from "../../services/pluginEntities";
import { PageHeader, PageHeaderButton } from "../../components/PageHeader";
import { MobileConfirmDialog } from "../../components/MobileConfirmDialog";
import { DateTimePickerSheet } from "../../components/DateTimePickerSheet";
import { toast } from "../../components/toast";
import { promptAppUpgradeFromError } from "../../app/upgradePromptStore";
import { useBackHandler } from "../../router";
import { useThemeStore } from "@tau/themes/react";
import { useEdgeFade } from "../../hooks/useScrollState";
import { eventColorValue } from "./constants";
import { useCalendars, invalidateCalendarQueries } from "./queries";
import * as tauri from "../../services/tauri";
import { atLocalTime, dayStart } from "./utils";
import { CalendarPickerSheet } from "./components/CalendarPickerSheet";
import { ColorPickerSheet } from "./components/ColorPickerSheet";
import {
  EventRecurrenceSheet,
  summarizeMobileEventRecurrence,
} from "./components/EventRecurrenceSheet";
import { ActionSheet } from "../../components/ActionSheet";
import type { CalendarEvent, CalendarEventRecurrence, CalendarRecurrenceScope } from "./types";
import { summarizeReminders } from "@tau/shared/reminders";
import { ReminderSheet } from "../reminders/ReminderSheet";
import { readReminderSettings } from "../reminders/settings";

type CalendarEventEditPageProps = {
  /** 0 表示新建 */
  eventId: number;
  prefillDate: number | null;
  onBack: () => void;
  onSaved: () => void;
  onError: (error: unknown, fallback: string) => void;
};

interface EventDraft {
  title: string;
  calendarId: number | null;
  allDay: boolean;
  startDate: number;
  endDate: number | null;
  startTime: number | null;
  endTime: number | null;
  color: string | null;
  location: string;
  recurrence: CalendarEventRecurrence | null;
  detailContentId: number;
  detailContent: Descendant[];
  /** 开始前毫秒数（全天以当天零点为基准） */
  reminders: number[];
}

const DEFAULT_START_MINUTE = 9 * 60;
const DEFAULT_END_MINUTE = 10 * 60;

function minuteOf(timestamp: number): number {
  const date = new Date(timestamp);
  return date.getHours() * 60 + date.getMinutes();
}

export function CalendarEventEditPage({
  eventId,
  prefillDate,
  onBack,
  onSaved,
  onError,
}: CalendarEventEditPageProps) {
  const { t: translate, locale } = useCalendarI18n();
  const contentKit = useMobileContentKit("edit");
  const isDark = useThemeStore(s => s.mode === "dark");
  const editorRef = useRef<EditorRef | null>(null);
  const locationComposing = useRef(false);
  const [pageContainer, setPageContainer] = useState<HTMLDivElement | null>(null);
  const toolbarController = useMobileEditorToolbarController({ editorRef });
  const originalTimes = useRef<CalendarEvent | null>(null);
  const draftZone = useRef(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const initialDetail = useRef<string>(JSON.stringify(createEmptyEditorContent()));
  const { data: calendars = [] } = useCalendars();
  const isEdit = eventId !== 0;
  const scrollRef = useRef<HTMLDivElement>(null);
  useEdgeFade(scrollRef);

  const [draft, setDraft] = useState<EventDraft>(() => ({
    title: "",
    calendarId: null,
    allDay: false,
    startDate: prefillDate ? dayStart(prefillDate) : dayStart(Date.now()),
    endDate: null,
    startTime: DEFAULT_START_MINUTE,
    endTime: DEFAULT_END_MINUTE,
    color: null,
    location: "",
    recurrence: null,
    detailContentId: 0,
    detailContent: createEmptyEditorContent(),
    // 新建日程套用设置里的默认提醒（编辑态加载后被服务端数据覆盖）
    reminders: readReminderSettings().event,
  }));
  const [loaded, setLoaded] = useState(!isEdit);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [picker, setPicker] = useState<
    "none" | "calendar" | "color" | "start" | "end" | "reminder" | "recurrence"
  >("none");
  const [scopePrompt, setScopePrompt] = useState<"edit" | "delete" | null>(null);
  const page = useOptionalPageInstanceContext();
  const hostRevision = useMobileEntityHostRevision();
  const mentionDocument = useMemo(
    () => ({ eventId, loaded, hostRevision }),
    [eventId, loaded, hostRevision]
  );
  useContentMention({
    editorRef,
    documentKey: mentionDocument,
    enabled: Boolean(contentKit) && loaded && !loadFailed && !saving && page?.phase !== "paused",
    onRequest: toolbarController.openContentMention,
  });

  // 编辑态回填：以服务端数据为初始快照
  useEffect(() => {
    if (!isEdit || loaded) {
      return;
    }
    let cancelled = false;
    tauri
      .calendarEventGetById(eventId)
      .then(
        async event =>
          [
            event,
            await tauri.reminderList(
              "event",
              event.isRecurringOverride ? event.id : (event.recurringMasterId ?? event.id)
            ),
          ] as const
      )
      .then(([event, reminders]) => {
        if (cancelled) {
          return;
        }
        const detailContent = structuredClone(normalizeEditorContent(event.detailContent));
        initialDetail.current = JSON.stringify(detailContent);
        originalTimes.current = event;
        draftZone.current = Intl.DateTimeFormat().resolvedOptions().timeZone;
        setDraft({
          title: event.title,
          calendarId: event.calendarId,
          allDay: event.allDay,
          startDate: dayStart(event.startDate),
          endDate: event.endDate !== null ? dayStart(event.endDate) : null,
          startTime: event.startTime,
          endTime: event.endTime,
          color: event.color,
          location: event.location ?? "",
          recurrence: event.recurrence ?? null,
          detailContentId: event.detailContentId,
          detailContent,
          reminders,
        });
        setLoaded(true);
      })
      .catch(error => {
        if (!cancelled) {
          setLoadFailed(true);
          onError(error, calendarTranslator.t("error.eventMissing"));
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId, isEdit, loaded]);

  // 新建默认日历：第一个非系统日历（对齐桌面 EventDialog 初始化）；
  // 无用户日历时保持 null——兜底系统日历会让保存必然撞写保护，引导先去管理页新建
  useEffect(() => {
    if (isEdit || draft.calendarId !== null || calendars.length === 0) {
      return;
    }
    const fallback = calendars.find(calendar => !calendar.isInSystemGroup && !calendar.archived);
    if (fallback) {
      setDraft(previous => ({ ...previous, calendarId: fallback.id }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calendars, isEdit]);

  const initialSnapshot = useRef<string | null>(null);
  useEffect(() => {
    if (loaded && initialSnapshot.current === null) {
      initialSnapshot.current = JSON.stringify(draft);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, draft]);
  const dirty =
    loaded && initialSnapshot.current !== null && JSON.stringify(draft) !== initialSnapshot.current;

  const requestExit = useCallback(() => {
    if (dirty) {
      setConfirmExit(true);
    } else {
      onBack();
    }
  }, [dirty, onBack]);

  // 系统返回/边缘侧滑：干净直接放行弹栈，有未保存改动则先确认
  useBackHandler(() => {
    if (!dirty) {
      return false;
    }
    setConfirmExit(true);
    return true;
  });

  const selectedCalendar = useMemo(
    () => calendars.find(calendar => calendar.id === draft.calendarId) ?? null,
    [calendars, draft.calendarId]
  );
  const displayColor = eventColorValue(draft.color, selectedCalendar?.color, isDark);

  const setValue = (patch: Partial<EventDraft>) =>
    setDraft(previous => ({ ...previous, ...patch }));

  const handleSave = async (scopeArg?: CalendarRecurrenceScope) => {
    if (!draft.title.trim() || draft.calendarId === null || saving) {
      return;
    }
    if (!draft.allDay && draftZone.current !== Intl.DateTimeFormat().resolvedOptions().timeZone) {
      onError(null, translate("error.zoneChanged"));
      return;
    }
    setSaving(true);
    try {
      // 同日 endDate 规范化为 null（桌面数据形态：仅跨天事件有 endDate）
      const endDate =
        draft.endDate !== null && draft.endDate !== draft.startDate ? draft.endDate : null;
      const payload = {
        calendarId: draft.calendarId,
        title: draft.title.trim(),
        detailContentId: draft.detailContentId,
        ...(JSON.stringify(draft.detailContent) !== initialDetail.current
          ? {
              detailContent: draft.detailContent,
              detailContentCount: getContentLength(draft.detailContent),
            }
          : {}),
        startDate: draft.startDate,
        endDate,
        startTime: draft.allDay ? null : draft.startTime,
        endTime: draft.allDay ? null : draft.endTime,
        color: draft.color,
        allDay: draft.allDay,
        location: draft.location.trim() || null,
        recurrence: draft.recurrence,
      };
      const existingMaster = originalTimes.current;
      const isRecurringSeries = Boolean(
        isEdit &&
        existingMaster &&
        !existingMaster.isRecurringOverride &&
        (existingMaster.recurrence != null || existingMaster.recurringMasterId != null)
      );
      if (isRecurringSeries && !scopeArg) {
        setSaving(false);
        setScopePrompt("edit");
        return;
      }
      const saved =
        isRecurringSeries && existingMaster && scopeArg
          ? await tauri.calendarUpdateRecurringEvent({
              masterId: existingMaster.recurringMasterId ?? eventId,
              occurrenceDate: existingMaster.occurrenceDate ?? existingMaster.startDate,
              scope: scopeArg,
              event: {
                id: existingMaster.recurringMasterId ?? eventId,
                ...payload,
                expectedUpdateTime: existingMaster.updateTime,
              },
              recurrence: draft.recurrence,
              reminders: draft.reminders,
            })
          : isEdit
            ? await tauri.calendarEventUpdate({ id: eventId, ...payload })
            : await tauri.calendarEventCreate(payload);
      if (!isRecurringSeries) {
        await tauri.reminderSet("event", saved.id, draft.reminders);
      }
      invalidateCalendarQueries();
      onSaved();
    } catch (error) {
      const savedTimes = originalTimes.current;
      const revertTime =
        isEdit && savedTimes
          ? () => {
              setDraft(previous => ({
                ...previous,
                allDay: savedTimes.allDay,
                startDate: dayStart(savedTimes.startDate),
                endDate: savedTimes.endDate !== null ? dayStart(savedTimes.endDate) : null,
                startTime: savedTimes.startTime,
                endTime: savedTimes.endTime,
              }));
              toast({ type: "info", text: translate("feedback.timeReverted") });
            }
          : undefined;
      if (
        promptAppUpgradeFromError(error, {
          reason: "calendar-timezone-write",
          context: draft.title.trim() || undefined,
          secondaryAction: revertTime
            ? { label: translate("action.revertTime"), onClick: revertTime }
            : undefined,
        })
      ) {
        return;
      }
      const message = typeof error === "string" ? error : "";
      onError(
        error,
        message.includes("SYSTEM_READONLY")
          ? calendarTranslator.t("error.systemEdit")
          : calendarTranslator.t("error.saveEvent")
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (scopeArg?: CalendarRecurrenceScope) => {
    const existingMaster = originalTimes.current;
    const isRecurringSeries = Boolean(
      isEdit &&
      existingMaster &&
      !existingMaster.isRecurringOverride &&
      (existingMaster.recurrence != null || existingMaster.recurringMasterId != null)
    );
    if (isRecurringSeries && !scopeArg) {
      setConfirmDelete(false);
      setScopePrompt("delete");
      return;
    }
    setConfirmDelete(false);
    try {
      if (isRecurringSeries && existingMaster && scopeArg) {
        await tauri.calendarDeleteRecurringEvent({
          masterId: existingMaster.recurringMasterId ?? eventId,
          occurrenceDate: existingMaster.occurrenceDate ?? existingMaster.startDate,
          scope: scopeArg,
          expectedUpdateTime: existingMaster.updateTime,
        });
      } else {
        await tauri.calendarEventDelete(eventId);
      }
      invalidateCalendarQueries();
      onSaved();
    } catch (error) {
      onError(error, calendarTranslator.t("error.deleteEvent"));
    }
  };

  const sameDay = draft.endDate === null || draft.endDate === draft.startDate;
  const timeInvalid =
    !draft.allDay &&
    sameDay &&
    draft.startTime !== null &&
    draft.endTime !== null &&
    draft.endTime < draft.startTime &&
    !(
      originalTimes.current &&
      originalTimes.current.startDate === draft.startDate &&
      originalTimes.current.startTime === draft.startTime &&
      originalTimes.current.endDate === draft.endDate &&
      originalTimes.current.endTime === draft.endTime
    );
  const rangeInvalid = draft.endDate !== null && draft.endDate < draft.startDate;
  const error = timeInvalid || rangeInvalid;

  // 编辑态加载完成前只渲染骨架：表单可交互但数据未回填时，加载完成会整体覆盖用户输入；
  // 删除或同步替换导致加载失败时给明确出口。
  if (isEdit && !loaded) {
    return (
      <div className="mobile-kb-screen bg-page fixed inset-0 z-50 flex flex-col">
        <PageHeader title={translate("event.edit")} onBack={requestExit} />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 px-8">
          {loadFailed ? (
            <>
              <CalendarX2 size={34} className="text-ink-3" aria-hidden />
              <div className="text-ink-1 text-[14px] font-extrabold">
                {translate("event.missing")}
              </div>
              <div className="text-ink-3 text-center text-[12px] leading-[1.6]">
                {translate("event.reopen")}
              </div>
            </>
          ) : (
            <div className="text-ink-3 text-[13px] font-semibold">
              {translate("common.loading")}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      ref={setPageContainer}
      className="mobile-kb-screen bg-page fixed inset-0 z-50 flex flex-col"
    >
      <PageHeader>
        <button
          type="button"
          onClick={requestExit}
          className="text-ink-3 px-1 py-2 text-[14.5px] font-extrabold"
        >
          {translate("common.cancel")}
        </button>
        <h1 className="text-ink-1 absolute left-1/2 -translate-x-1/2 text-center text-[18px] font-extrabold">
          {isEdit ? translate("event.edit") : translate("event.new")}
        </h1>
        <div className="ml-auto flex shrink-0 justify-end gap-2">
          {isEdit ? (
            <PageHeaderButton
              icon={<Trash2 size={22} strokeWidth={2.4} />}
              aria-label={translate("event.delete")}
              onClick={() => setConfirmDelete(true)}
            />
          ) : (
            <span className="h-10 w-10" />
          )}
        </div>
      </PageHeader>

      <div className="flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          className="edge-fade-scroll mobile-page-scroll flex-1 overflow-y-auto overscroll-contain"
        >
          <div className="bg-surface shadow-card mx-[18px] mt-3 rounded-[20px] p-[18px]">
            <input
              value={draft.title}
              onChange={event => setValue({ title: event.target.value })}
              placeholder={translate("event.title")}
              className="text-ink-1 placeholder:text-ink-3 w-full border-none bg-transparent text-[18px] font-extrabold outline-none"
            />
          </div>

          <div className="bg-surface shadow-card mx-[18px] mt-3 rounded-[20px] p-[18px]">
            <div className="text-ink-3 mb-2.5 text-[11.5px] font-extrabold tracking-[1px]">
              {translate("event.time")}
            </div>
            <div className="flex items-center gap-3 border-b border-[var(--tau-line-2)] py-[13px]">
              <span className="text-ink-2 w-[62px] flex-none text-[14px] font-bold">
                {translate("event.allDay")}
              </span>
              <span className="flex-1" />
              <button
                type="button"
                role="switch"
                aria-checked={draft.allDay}
                aria-label={translate("event.allDay")}
                // 全天与定时的提醒基准不同：关闭全天时补齐默认时段避免写出空时间，按原提醒状态套用对应默认提醒
                onClick={() => {
                  const allDay = !draft.allDay;
                  const defaults = readReminderSettings();
                  const hadReminders = draft.reminders.length > 0;
                  setValue({
                    allDay,
                    ...(!allDay
                      ? {
                          startTime: draft.startTime ?? DEFAULT_START_MINUTE,
                          endTime: draft.endTime ?? DEFAULT_END_MINUTE,
                        }
                      : {}),
                    reminders: isEdit
                      ? hadReminders
                        ? allDay
                          ? defaults.allDay
                          : defaults.event
                        : []
                      : allDay
                        ? defaults.allDay
                        : defaults.event,
                  });
                }}
                className={`relative h-[30px] w-[50px] flex-none rounded-full transition-colors ${
                  draft.allDay ? "bg-[var(--tau-accent)]" : "bg-[var(--ring-track)]"
                }`}
              >
                <span
                  className="bg-surface absolute top-[3px] left-[3px] h-6 w-6 rounded-full shadow-[0_2px_6px_rgba(0,0,0,0.18)] transition-transform"
                  style={{
                    transform: draft.allDay ? "translateX(20px)" : "translateX(0)",
                    transition: "transform 0.25s cubic-bezier(0.34, 1.56, 0.5, 1)",
                  }}
                />
              </button>
            </div>
            <FormRow
              label={translate("event.start")}
              value={formatDateTimeLine(draft.startDate, draft.startTime, draft.allDay, {
                locale,
                t: translate,
              })}
              onClick={() => setPicker("start")}
            />
            <FormRow
              label={translate("event.end")}
              value={
                draft.endDate !== null && draft.endDate !== draft.startDate
                  ? formatDateTimeLine(
                      draft.endDate,
                      draft.endTime,
                      draft.allDay,
                      { locale, t: translate },
                      "omit"
                    )
                  : formatDateTimeLine(draft.startDate, draft.endTime, draft.allDay, {
                      locale,
                      t: translate,
                    })
              }
              onClick={() => setPicker("end")}
              danger={error}
            />
            <FormRow
              label={translate("event.reminder")}
              value={summarizeReminders(draft.reminders, draft.allDay, { locale })}
              placeholder={!draft.reminders.length}
              onClick={() => setPicker("reminder")}
            />
            {error ? (
              <div className="pt-2 text-[11.5px] font-semibold text-[var(--tau-tag-5)]">
                {translate("event.invalidTime")}
              </div>
            ) : null}
          </div>

          <div className="bg-surface shadow-card mx-[18px] mt-3 flex items-center gap-3 rounded-[20px] px-[18px] py-[15px]">
            <MapPin size={17} strokeWidth={2} className="text-ink-3 flex-none" aria-hidden />
            <input
              value={draft.location}
              onCompositionStart={() => {
                locationComposing.current = true;
              }}
              onCompositionEnd={event => {
                locationComposing.current = false;
                setValue({ location: truncateEventLocation(event.currentTarget.value) });
              }}
              onChange={event =>
                setValue({
                  location: locationComposing.current
                    ? event.target.value
                    : truncateEventLocation(event.target.value),
                })
              }
              placeholder={translate("event.locationPlaceholder")}
              aria-label={translate("event.location")}
              enterKeyHint="done"
              className="text-ink-1 placeholder:text-ink-3 min-w-0 flex-1 border-none bg-transparent text-[14px] font-bold outline-none"
            />
          </div>

          <div className="bg-surface shadow-card mx-[18px] mt-3 rounded-[20px] p-[18px]">
            <div className="text-ink-3 mb-2.5 text-[11.5px] font-extrabold tracking-[1px]">
              {translate("event.ownerAppearance")}
            </div>
            <FormRow
              label={translate("event.recurrence")}
              value={summarizeMobileEventRecurrence(draft.recurrence)}
              placeholder={!draft.recurrence}
              onClick={() => setPicker("recurrence")}
            />
            <FormRow
              label={translate("calendar")}
              value={selectedCalendar?.title ?? translate("event.chooseCalendar")}
              dotColor={
                selectedCalendar ? eventColorValue(null, selectedCalendar.color, isDark) : undefined
              }
              onClick={() => setPicker("calendar")}
            />
            {calendars.length > 0 &&
            !calendars.some(calendar => !calendar.isInSystemGroup && !calendar.archived) ? (
              <p className="text-ink-3 pt-2 text-[11.5px] leading-[1.6]">
                {translate("event.userCalendarRequired")}
              </p>
            ) : null}
            <FormRow
              label={translate("event.color")}
              value={
                draft.color
                  ? translate("color.custom", {
                      color: calendarColorLabel(draft.color, { t: translate }),
                    })
                  : translate("event.inheritColor")
              }
              dotColor={draft.color ? displayColor : undefined}
              placeholder={!draft.color}
              onClick={() => setPicker("color")}
            />
          </div>

          <div className="bg-surface shadow-card mx-[18px] mt-3 mb-1 rounded-[20px] p-[18px]">
            <div className="text-ink-3 mb-2.5 text-[11.5px] font-extrabold tracking-[1px]">
              {translate("event.description")}
            </div>
            {contentKit ? (
              <Editor
                kit={contentKit}
                ref={editorRef}
                initValue={draft.detailContent}
                readonly={saving}
                placeHolder={translate("event.notePlaceholder")}
                className="mobile-card-editor-content min-h-[180px] outline-none"
                onFocus={toolbarController.handleEditorFocus}
                onBlur={toolbarController.handleEditorBlur}
                onSelectionChange={toolbarController.syncSelection}
                onChange={detailContent => {
                  setValue({ detailContent });
                  toolbarController.syncSelection();
                }}
              />
            ) : (
              <EditorKitPending className="min-h-[180px]" />
            )}
          </div>
          <div className="h-6" />
        </div>

        <div
          className="flex-none px-[18px] pt-3"
          style={{ background: "linear-gradient(to top, var(--tau-bg-page) 62%, transparent)" }}
        >
          <button
            type="button"
            disabled={!draft.title.trim() || draft.calendarId === null || saving || error}
            onClick={() => void handleSave()}
            className="shadow-lift text-ink-inverse h-[50px] w-full rounded-[17px] text-[15.5px] font-extrabold disabled:opacity-50"
            style={{ background: "var(--tau-accent)" }}
          >
            {saving
              ? translate("common.saving")
              : isEdit
                ? translate("event.saveChanges")
                : translate("event.save")}
          </button>
        </div>
      </div>

      <CalendarPickerSheet
        open={picker === "calendar"}
        calendars={calendars}
        selectedId={draft.calendarId}
        onSelect={calendarId => setValue({ calendarId })}
        onClose={() => setPicker("none")}
      />
      <ColorPickerSheet
        open={picker === "color"}
        selected={draft.color}
        calendarColor={selectedCalendar?.color ?? null}
        onSelect={color => setValue({ color })}
        onClose={() => setPicker("none")}
      />
      <EventRecurrenceSheet
        open={picker === "recurrence"}
        value={draft.recurrence}
        anchorDate={draft.startDate}
        onChange={recurrence => setValue({ recurrence })}
        onClose={() => setPicker("none")}
      />
      <ActionSheet
        open={scopePrompt !== null}
        title={translate("recurrence.scopeTitle")}
        items={[
          {
            label: translate("recurrence.scopeThis"),
            onClick: () => {
              const mode = scopePrompt;
              setScopePrompt(null);
              if (mode === "edit") void handleSave("this");
              else if (mode === "delete") void handleDelete("this");
            },
          },
          {
            label: translate("recurrence.scopeFollowing"),
            onClick: () => {
              const mode = scopePrompt;
              setScopePrompt(null);
              if (mode === "edit") void handleSave("following");
              else if (mode === "delete") void handleDelete("following");
            },
          },
          {
            label: translate("recurrence.scopeAll"),
            onClick: () => {
              const mode = scopePrompt;
              setScopePrompt(null);
              if (mode === "edit") void handleSave("all");
              else if (mode === "delete") void handleDelete("all");
            },
          },
        ]}
        onClose={() => setScopePrompt(null)}
      />
      <ReminderSheet
        open={picker === "reminder"}
        value={draft.reminders}
        allDay={draft.allDay}
        anchor={draft.allDay ? draft.startDate : atLocalTime(draft.startDate, draft.startTime)}
        onChange={reminders => setValue({ reminders })}
        onClose={() => setPicker("none")}
      />
      <DateTimePickerSheet
        open={picker === "start"}
        title={translate("event.startTime")}
        value={atLocalTime(draft.startDate, draft.startTime ?? DEFAULT_START_MINUTE)}
        dateOnly={draft.allDay}
        onConfirm={timestamp => {
          setValue({
            startDate: dayStart(timestamp),
            ...(draft.allDay ? {} : { startTime: minuteOf(timestamp) }),
          });
          setPicker("none");
        }}
        onClose={() => setPicker("none")}
      />
      <DateTimePickerSheet
        open={picker === "end"}
        title={translate("event.endTime")}
        value={atLocalTime(draft.endDate ?? draft.startDate, draft.endTime ?? DEFAULT_END_MINUTE)}
        dateOnly={draft.allDay}
        onConfirm={timestamp => {
          setValue({
            endDate: dayStart(timestamp),
            ...(draft.allDay ? {} : { endTime: minuteOf(timestamp) }),
          });
          setPicker("none");
        }}
        onClose={() => setPicker("none")}
      />

      <MobileEditorBottomToolbar
        controller={toolbarController}
        portalContainer={pageContainer}
        readonly={saving}
      />
      <MobileConfirmDialog
        open={confirmExit}
        title={translate("event.discardTitle")}
        description={translate("event.unsaved")}
        cancelText={translate("event.continueEditing")}
        confirmText={translate("event.discard")}
        danger={true}
        onCancel={() => setConfirmExit(false)}
        onConfirm={() => {
          setConfirmExit(false);
          window.setTimeout(onBack, 200);
        }}
      />
      <MobileConfirmDialog
        open={confirmDelete}
        title={translate("event.confirmDelete")}
        description={translate("common.irreversible")}
        cancelText={translate("common.cancel")}
        confirmText={translate("common.delete")}
        danger={true}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={handleDelete}
      />
    </div>
  );
}

function FormRow({
  label,
  value,
  dotColor,
  placeholder = false,
  danger = false,
  onClick,
}: {
  label: string;
  value: string;
  dotColor?: string;
  placeholder?: boolean;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-3 border-b border-[var(--tau-line-2)] py-[13px] text-left last:border-none"
    >
      <span className="text-ink-2 w-[62px] flex-none text-[14px] font-bold">{label}</span>
      <span
        className={`min-w-0 flex-1 text-[14px] font-bold ${
          placeholder
            ? "text-ink-3 font-semibold"
            : danger
              ? "text-[var(--tau-tag-5)]"
              : "text-ink-1"
        }`}
      >
        {dotColor ? (
          <i
            className="mr-2 inline-block h-2.5 w-2.5 rounded-full align-[-1px]"
            style={{ background: dotColor }}
          />
        ) : null}
        {value}
      </span>
      <span className="text-ink-3 text-[13px]">›</span>
    </button>
  );
}
