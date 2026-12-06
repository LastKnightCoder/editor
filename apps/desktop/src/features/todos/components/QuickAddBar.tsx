/**
 * 自然语言快速添加：一行输入实时解析（quickAdd.ts），识别结果以 chips 回显，回车创建。
 * 支持自然语言与 `#`/`@` 补全设置日期、项目、优先级（!高/p1）与标签（@标签），也在输入行右侧提供轻点入口；
 * 没写 #项目 且未手选项目时落到当前项目，全部视图下落到第一个项目。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from "react";
import { Calendar, Clock, Flag, Folder, Inbox, List, Repeat, Sparkles, Tag, X } from "lucide-react";
import { DatePickerPanel, Menu, Popover, cn, mergeRefs, type DatePickerPreset } from "@tau/ui";
import { TagPickerPanel } from "@/components/AddTag/TagPickerPanel";
import type { TodoGroup, TodoPriority } from "@/types";
import type { TagCount } from "@/utils/tags";
import { DAY_MS, startOfDay } from "@/utils/dayWords";
import { dayWord } from "@/utils/date-format";
import { parseQuickAdd, quickAddKind, type QuickAddResult } from "../quickAdd";
import { useQuickAddI18n } from "@/features/shared/quick-add/i18n";
import { describeTodoQuickAdd } from "@/features/shared/quick-add/format";
import {
  QuickAddAutocompleteMenu,
  useQuickAddAutocomplete,
  type QuickAddAutocompleteOption,
  type QuickAddTrigger,
} from "@/features/shared/quick-add/QuickAddAutocomplete";
import { todosTranslator, useTodosI18n } from "../i18n";
import { TODO_PRIORITIES } from "../model";
import { GroupDot, PRIORITY_TONE, PriorityBadge, PriorityIcon, TodoTagChip } from "./TodoBits";

const tt = todosTranslator.t;

const TOKEN_CLASS = {
  normal: "bg-hover text-ink-1",
  deadline: "bg-warn-soft text-ink-1 [&_svg]:text-warn",
  scheduled: "bg-info-soft text-ink-1 [&_svg]:text-info",
  recurring: "bg-ok-soft text-ink-1 [&_svg]:text-ok",
} as const;

const TOOLBAR_BTN =
  "ease-tau-out inline-flex h-7 cursor-pointer items-center gap-1 rounded-[8px] px-2 text-[12px] outline-none transition-[background-color,color] duration-150 focus-visible:shadow-[var(--tau-focus-ring)]";

function tsToIsoDate(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function isoDateToTs(value: string): number {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
}

export function QuickAddBar({
  groups,
  fallbackGroupId,
  now,
  tagSuggestions = [],
  onSubmit,
  onExpandedChange,
  inputRef,
}: {
  groups: TodoGroup[];
  fallbackGroupId: number | null;
  now: number;
  tagSuggestions?: TagCount[];
  onSubmit(
    parsed: QuickAddResult,
    groupId: number,
    options?: { keepOpen?: boolean }
  ): Promise<void>;
  onExpandedChange?: (expanded: boolean) => void;
  inputRef?: Ref<HTMLInputElement>;
}) {
  useTodosI18n();
  const { t, locale } = useQuickAddI18n();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [manualPriority, setManualPriority] = useState<TodoPriority>("none");
  const [manualTags, setManualTags] = useState<string[]>([]);
  const [manualDueAt, setManualDueAt] = useState<number | null>(null);
  const [manualGroupId, setManualGroupId] = useState<number | null>(null);
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const [tagPickerOpen, setTagPickerOpen] = useState(false);
  const [priorityMenuOpen, setPriorityMenuOpen] = useState(false);
  const [groupMenuOpen, setGroupMenuOpen] = useState(false);
  const [anchorEl, setAnchorEl] = useState<HTMLDivElement | null>(null);
  const localInputRef = useRef<HTMLInputElement | null>(null);

  const getAutocompleteOptions = useCallback(
    (trigger: QuickAddTrigger, query: string): QuickAddAutocompleteOption[] => {
      const kw = query.toLowerCase();
      if (trigger === "#") {
        return groups
          .filter(g => {
            const display = g.systemType === "inbox" ? tt("nav.inbox") : g.title;
            return !kw || g.title.toLowerCase().includes(kw) || display.toLowerCase().includes(kw);
          })
          .slice(0, 8)
          .map(g => {
            const display = g.systemType === "inbox" ? tt("nav.inbox") : g.title;
            return {
              key: `group-${g.id}`,
              label: display,
              insertValue: g.title,
              onSelect: () => setManualGroupId(g.id),
              icon:
                g.systemType === "inbox" ? (
                  <Inbox className="text-accent-text size-3.5" strokeWidth={1.75} />
                ) : (
                  <GroupDot color={g.color} className="size-2" />
                ),
            };
          });
      }
      return tagSuggestions
        .filter(item => !kw || item.tag.toLowerCase().includes(kw))
        .slice(0, 8)
        .map(item => ({
          key: `tag-${item.tag}`,
          label: item.tag,
          insertValue: item.tag,
          onSelect: () => setManualTags(prev => [...new Set([...prev, item.tag])]),
          icon: <Tag className="text-ink-3 size-3" strokeWidth={1.75} />,
          meta: item.count > 0 ? String(item.count) : undefined,
        }));
    },
    [groups, tagSuggestions]
  );

  const ac = useQuickAddAutocomplete({
    inputRef: localInputRef,
    value: text,
    onChange: setText,
    getOptions: getAutocompleteOptions,
  });

  const rawParsed = useMemo(
    () => (text.trim() ? parseQuickAdd(text, { now, groups }) : null),
    [text, now, groups]
  );

  const parsed = useMemo<QuickAddResult | null>(() => {
    if (!rawParsed) return null;
    const priority = rawParsed.priority !== "none" ? rawParsed.priority : manualPriority;
    const tags = [...new Set([...manualTags, ...rawParsed.tags])];
    const withDate =
      manualDueAt !== null && rawParsed.type !== "recurring"
        ? rawParsed.schedule
          ? { ...rawParsed, schedule: { ...rawParsed.schedule, startDate: manualDueAt } }
          : {
              ...rawParsed,
              type: "deadline" as const,
              dueAt:
                rawParsed.dueAt == null
                  ? manualDueAt
                  : manualDueAt + (rawParsed.dueAt - startOfDay(rawParsed.dueAt)),
            }
        : rawParsed;
    const groupId = manualGroupId ?? withDate.groupId;
    return { ...withDate, groupId, priority, tags };
  }, [rawParsed, manualPriority, manualTags, manualDueAt, manualGroupId]);

  const groupId = parsed?.groupId ?? manualGroupId ?? fallbackGroupId;
  const group = groups.find(g => g.id === groupId);
  const manualGroup = manualGroupId != null ? groups.find(g => g.id === manualGroupId) : null;
  const disabled = groups.length === 0;
  const activePriority = parsed?.priority ?? manualPriority;
  const activeTags = parsed?.tags ?? manualTags;

  const datePresets = useMemo<DatePickerPreset[]>(() => {
    const today = startOfDay(now);
    const dow = new Date(today).getDay();
    const daysToNextMon = dow === 0 ? 1 : 8 - dow;
    return [
      { label: tt("action.today"), value: () => tsToIsoDate(today) },
      { label: tt("action.tomorrow"), value: () => tsToIsoDate(today + DAY_MS) },
      { label: tt("action.nextMonday"), value: () => tsToIsoDate(today + daysToNextMon * DAY_MS) },
    ];
  }, [now]);

  const hasPreview = Boolean(
    parsed ||
    manualPriority !== "none" ||
    manualTags.length > 0 ||
    manualDueAt !== null ||
    manualGroupId !== null
  );
  const expanded =
    ac.open || datePickerOpen || tagPickerOpen || priorityMenuOpen || groupMenuOpen || hasPreview;

  useEffect(() => {
    onExpandedChange?.(expanded);
  }, [expanded, onExpandedChange]);

  const submit = async (keepOpen = false) => {
    if (!parsed?.title || groupId == null || busy) return;
    setBusy(true);
    try {
      if (keepOpen) await onSubmit(parsed, groupId, { keepOpen: true });
      else await onSubmit(parsed, groupId);
      setText("");
      setManualPriority("none");
      setManualTags([]);
      setManualDueAt(null);
      setManualGroupId(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      ref={setAnchorEl}
      className="border-line-1 focus-within:shadow-lift ease-tau-out mb-3 flex flex-none flex-col rounded-[14px] border transition-[box-shadow,border-color] duration-150 focus-within:border-transparent"
    >
      <div className="flex h-11 items-center gap-2 pr-2 pl-3.5">
        <Sparkles className="text-accent size-4 shrink-0" strokeWidth={1.75} />
        <input
          ref={mergeRefs(inputRef, localInputRef)}
          value={text}
          disabled={disabled}
          aria-expanded={ac.open}
          aria-controls={ac.open ? ac.listId : undefined}
          aria-activedescendant={ac.open ? `${ac.listId}-${ac.activeIndex}` : undefined}
          onFocus={e => ac.onFocus(e.currentTarget)}
          onBlur={ac.onBlur}
          onSelect={e => ac.syncCaret(e.currentTarget)}
          onClick={e => ac.syncCaret(e.currentTarget)}
          onKeyUp={e => ac.syncCaret(e.currentTarget)}
          onChange={e => {
            setText(e.target.value);
            ac.syncCaret(e.currentTarget);
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (ac.handleKeyDown(e)) return;
            if (e.key === "Enter") {
              e.preventDefault();
              void submit(e.shiftKey);
            } else if (e.key === "Escape" && text) {
              e.preventDefault();
              e.stopPropagation();
              setText("");
            }
          }}
          placeholder={disabled ? t("todo.noGroup") : t("todo.placeholder")}
          className="text-tau-body-lg placeholder:text-ink-3 min-w-0 flex-1 bg-transparent outline-none"
        />

        {!disabled && (
          <div className="flex shrink-0 items-center gap-0.5">
            <Popover
              open={datePickerOpen}
              onOpenChange={setDatePickerOpen}
              placement="bottom-end"
              arrow={false}
              trigger={
                <button
                  type="button"
                  aria-label={tt("quickAdd.dateHint")}
                  title={tt("quickAdd.dateHint")}
                  className={cn(
                    TOOLBAR_BTN,
                    manualDueAt !== null
                      ? "bg-warn-soft text-warn font-medium"
                      : "text-ink-3 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  <Calendar className="size-[13px]" strokeWidth={1.75} />
                  {manualDueAt !== null && (
                    <span className="max-w-[68px] truncate text-[11.5px]">
                      {dayWord(manualDueAt, now, locale)}
                    </span>
                  )}
                </button>
              }
            >
              {datePickerOpen && (
                <DatePickerPanel
                  value={manualDueAt !== null ? tsToIsoDate(manualDueAt) : null}
                  presets={datePresets}
                  clearable
                  onCommit={val => {
                    setManualDueAt(val ? isoDateToTs(val) : null);
                    setDatePickerOpen(false);
                  }}
                />
              )}
            </Popover>

            <Menu
              align="end"
              onOpenChange={setGroupMenuOpen}
              trigger={
                <button
                  type="button"
                  aria-label={tt("quickAdd.groupHint")}
                  title={tt("quickAdd.groupHint")}
                  className={cn(
                    TOOLBAR_BTN,
                    manualGroup
                      ? "bg-hover text-ink-1 font-medium"
                      : "text-ink-3 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  {manualGroup ? (
                    manualGroup.systemType === "inbox" ? (
                      <Inbox className="text-accent-text size-[13px]" strokeWidth={1.75} />
                    ) : (
                      <GroupDot color={manualGroup.color} className="size-[7px]" />
                    )
                  ) : (
                    <Folder className="size-[13px]" strokeWidth={1.75} />
                  )}
                  {manualGroup && (
                    <span className="max-w-[72px] truncate text-[11.5px]">
                      {manualGroup.systemType === "inbox" ? tt("nav.inbox") : manualGroup.title}
                    </span>
                  )}
                </button>
              }
            >
              <Menu.Group>{tt("doc.group")}</Menu.Group>
              <Menu.RadioGroup
                value={groupId != null ? String(groupId) : ""}
                onValueChange={value => setManualGroupId(Number(value))}
              >
                {groups.map(item => {
                  const label = item.systemType === "inbox" ? tt("nav.inbox") : item.title;
                  return (
                    <Menu.RadioItem
                      key={item.id}
                      value={String(item.id)}
                      icon={
                        item.systemType === "inbox" ? (
                          <Inbox className="text-accent-text size-3.5" strokeWidth={1.75} />
                        ) : (
                          <GroupDot color={item.color} className="size-2" />
                        )
                      }
                    >
                      {label}
                    </Menu.RadioItem>
                  );
                })}
              </Menu.RadioGroup>
            </Menu>

            <Menu
              align="end"
              onOpenChange={setPriorityMenuOpen}
              trigger={
                <button
                  type="button"
                  aria-label={tt("quickAdd.priorityHint")}
                  title={tt("quickAdd.priorityHint")}
                  className={cn(
                    TOOLBAR_BTN,
                    activePriority !== "none"
                      ? cn("font-medium", PRIORITY_TONE[activePriority].badge)
                      : "text-ink-3 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  <PriorityIcon
                    priority={activePriority === "none" ? "high" : activePriority}
                    className="size-3"
                  />
                  {activePriority !== "none" && <span>{tt(`priority.${activePriority}`)}</span>}
                </button>
              }
            >
              <Menu.Group>{tt("priority.label")}</Menu.Group>
              <Menu.RadioGroup
                value={manualPriority}
                onValueChange={value => setManualPriority(value as TodoPriority)}
              >
                {TODO_PRIORITIES.map(priority => (
                  <Menu.RadioItem
                    key={priority}
                    value={priority}
                    icon={
                      <PriorityIcon
                        priority={priority}
                        className={cn("size-3", PRIORITY_TONE[priority].text)}
                      />
                    }
                  >
                    {tt(`priority.full.${priority}`)}
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </Menu>

            <Popover
              open={tagPickerOpen}
              onOpenChange={setTagPickerOpen}
              placement="bottom-end"
              arrow={false}
              className="w-[260px]"
              trigger={
                <button
                  type="button"
                  aria-label={tt("quickAdd.tagHint")}
                  title={tt("quickAdd.tagHint")}
                  className={cn(
                    TOOLBAR_BTN,
                    activeTags.length > 0
                      ? "bg-accent-soft text-accent-text font-medium"
                      : "text-ink-3 hover:bg-hover hover:text-ink-1"
                  )}
                >
                  <Tag className="size-[13px]" strokeWidth={1.75} />
                  {activeTags.length > 0 && (
                    <span className="text-[11px] tabular-nums">{activeTags.length}</span>
                  )}
                </button>
              }
            >
              {tagPickerOpen && (
                <TagPickerPanel
                  selected={activeTags}
                  suggestions={tagSuggestions}
                  onPick={tag =>
                    setManualTags(prev => (prev.includes(tag) ? prev : [...prev, tag]))
                  }
                />
              )}
            </Popover>
          </div>
        )}

        <span className="text-ink-3 flex shrink-0 items-center gap-1.5 pl-0.5 text-[11px]">
          {parsed ? (
            <>
              {t("todo.enter")}
              <kbd className="bg-hover text-ink-2 rounded-[5px] px-[5px] py-0.5 font-mono text-[11px]">
                ⏎
              </kbd>
            </>
          ) : (
            <kbd className="bg-hover text-ink-2 rounded-[5px] px-[5px] py-0.5 font-mono text-[11px]">
              ⌘/
            </kbd>
          )}
        </span>
      </div>

      <QuickAddAutocompleteMenu
        anchor={anchorEl}
        open={ac.open}
        listId={ac.listId}
        options={ac.options}
        activeIndex={ac.activeIndex}
        onSelect={ac.selectOption}
      />

      {hasPreview && (
        <div className="text-ink-3 flex flex-wrap items-center gap-1.5 pr-3.5 pb-2.5 pl-10 text-[11.5px]">
          {t("todo.parsed")}
          {parsed ? (
            <ParsedToken parsed={parsed} now={now} />
          ) : (
            manualDueAt !== null && (
              <button
                type="button"
                onClick={() => setManualDueAt(null)}
                className={cn(
                  TOKEN_CLASS.deadline,
                  "inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-[6px] px-2"
                )}
              >
                <Flag className="size-3" strokeWidth={1.75} />
                <span>{dayWord(manualDueAt, now, locale)}</span>
                <X className="size-2.5 opacity-70" strokeWidth={2} />
              </button>
            )
          )}
          {activePriority !== "none" && <PriorityBadge priority={activePriority} />}
          {activeTags.map(tag =>
            manualTags.includes(tag) ? (
              <button
                key={tag}
                type="button"
                onClick={() => setManualTags(prev => prev.filter(x => x !== tag))}
                className="border-line-1 bg-surface text-ink-2 hover:text-ink-1 inline-flex h-[19px] cursor-pointer items-center gap-1 rounded-full border px-[7px] text-[11px] leading-none"
              >
                <span>#{tag}</span>
                <X className="size-2.5 opacity-70" strokeWidth={2} />
              </button>
            ) : (
              <TodoTagChip key={tag} tag={tag} />
            )
          )}
          {(parsed || manualGroupId !== null) && group && (
            <span
              className={cn(
                TOKEN_CLASS.normal,
                "inline-flex h-[22px] items-center gap-1.5 rounded-[6px] px-2"
              )}
            >
              <GroupDot color={group.color} className="size-[7px]" />
              {group.systemType === "inbox" ? tt("nav.inbox") : group.title}
            </span>
          )}
          {parsed && (
            <span className="ml-1.5">
              {t("todo.title", { title: "\uFFFC" })
                .split("\uFFFC")
                .map((part, index) => (
                  <span key={index}>
                    {index > 0 && (
                      <b className="text-ink-1 font-medium">{parsed.title || t("todo.empty")}</b>
                    )}
                    {part}
                  </span>
                ))}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

const TOKEN_ICON = { normal: List, deadline: Flag, scheduled: Clock, recurring: Repeat } as const;

function ParsedToken({ parsed, now }: { parsed: QuickAddResult; now: number }) {
  const language = useQuickAddI18n();
  const kind = quickAddKind(parsed);
  const Icon = TOKEN_ICON[kind];
  return (
    <span
      className={cn(
        "inline-flex h-[22px] items-center gap-1.5 rounded-[6px] px-2 [&_svg]:size-3",
        TOKEN_CLASS[kind]
      )}
    >
      <Icon strokeWidth={1.75} />
      {describeTodoQuickAdd(parsed, now, language)}
    </span>
  );
}
