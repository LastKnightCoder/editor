import { todosTranslator, useTodosI18n } from "@/features/todos/i18n";
import { dayWord, monthDay } from "@/utils/date-format";
/**
 * 抽屉详情（B3：非模态 Drawer，恰好盖住右板；不压暗议程，Esc 经页面浮层仲裁逐层关闭）。
 * 内容：标题（即改即存）→ 项目 / 父任务路径 → 属性 → 打卡 → 子任务 → 关联材料 → 描述 → 时间脚注。
 */

import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronRight, CornerUpLeft, Trash2 } from "lucide-react";
import { Drawer, IconButton, useRetainedValue } from "@tau/ui";
import { useOverlayDismiss } from "@/page/PageProvider";
import type { TodoGroup } from "@/types";
import { countTags } from "@/utils/tags";
import { doneToday, hm, isOverdue, tagsOf } from "../model";
import type { TodoMutations } from "../queries";
import type { TodoEntry, TodoSnapshot } from "../types";
import { DetailFields } from "./DetailFields";
import { FocusStartButton } from "@/features/pomodoro/components/FocusStartButton";
import {
  DescriptionSection,
  HabitSection,
  NoteLinksSection,
  SubtaskSection,
} from "./DetailSections";
import { GroupDot, TodoCheck } from "./TodoBits";
const t = todosTranslator.t;

export function TodoDrawer({
  entry,
  snapshot,
  groups,
  now,
  mutations,
  onClose,
  onOpen,
  onToggle,
  onDelete,
  occurrenceDay,
  headerActions,
  children,
}: {
  entry: TodoEntry | null;
  snapshot: TodoSnapshot;
  groups: TodoGroup[];
  now: number;
  mutations: TodoMutations;
  onClose(): void;
  onOpen(entry: TodoEntry): void;
  onToggle(entry: TodoEntry): void;
  onDelete(entry: TodoEntry): void;
  /** 周期任务的具体某一次（当天 0 点）：勾选与完成态都只针对这一天，缺省为今天 */
  occurrenceDay?: number;
  /** 头部操作区前追加的宿主控件（如查询结果的上一条 / 下一条） */
  headerActions?: ReactNode;
  /** 正文末尾追加的宿主区块 */
  children?: ReactNode;
}) {
  const { locale } = useTodosI18n();
  const open = entry !== null;
  useOverlayDismiss(onClose, open);
  /* 关闭时保留最后一条内容做退场动画 */
  const current = useRetainedValue(entry);

  const group = current ? groups.find(g => g.id === current.groupId) : undefined;
  const parent = current?.parentId != null ? snapshot.byId.get(current.parentId) : undefined;
  const recurring = current?.type === "recurring";
  const checkDay = occurrenceDay ?? now;
  const checked = current
    ? recurring
      ? doneToday(current, checkDay)
      : current.isCompleted
    : false;
  const occurrenceLabel =
    recurring && occurrenceDay !== undefined ? monthDay(occurrenceDay, locale) : undefined;
  const tagSuggestions = useMemo(
    () =>
      countTags(
        snapshot.entries.map(item => ({
          tags: tagsOf(item),
          usedAt: item.updateTime,
        }))
      ),
    [snapshot.entries]
  );

  return (
    <Drawer
      modal={false}
      open={open}
      onOpenChange={next => !next && onClose()}
      size="sm"
      label={t("drawer.title")}
      className="top-0"
      icon={
        current && (
          <div className="flex items-start gap-1">
            {/* 子任务详情：返回上级父任务（与正文的父任务路径链接互补，这里给显眼入口） */}
            {parent && (
              <IconButton title={t("drawer.parent")} onClick={() => onOpen(parent)}>
                <CornerUpLeft className="size-[15px]" strokeWidth={1.75} />
              </IconButton>
            )}
            <TodoCheck
              size="lg"
              className="mt-1"
              checked={checked}
              recurring={recurring}
              overdue={isOverdue(current, now)}
              label={
                occurrenceLabel
                  ? t("drawer.occurrenceCheck", { date: occurrenceLabel })
                  : recurring
                    ? t("habit.today")
                    : checked
                      ? t("common.uncheck")
                      : t("common.complete")
              }
              onToggle={() => onToggle(current)}
            />
          </div>
        )
      }
      title={current && <TitleField key={current.id} entry={current} mutations={mutations} />}
      subtitle={
        <span className="flex min-w-0 items-center gap-1.5 text-[11.5px]">
          <GroupDot color={group?.color} className="size-[7px] shrink-0" />
          <span className="text-ink-2 truncate">{group?.title ?? t("drawer.ungrouped")}</span>
          {parent && (
            <>
              <ChevronRight className="size-3 shrink-0" strokeWidth={1.75} />
              <button
                type="button"
                onClick={() => onOpen(parent)}
                className="text-ink-2 hover:text-accent-text min-w-0 truncate"
              >
                {parent.title}
              </button>
            </>
          )}
        </span>
      }
      meta={occurrenceLabel && t("drawer.occurrence", { date: occurrenceLabel })}
      actions={
        current && (
          <>
            {headerActions}
            {!current.isCompleted && (
              <FocusStartButton
                target={{ kind: "todo", todoId: current.id }}
                title={current.title}
                label={t("drawer.focus")}
              />
            )}
            <IconButton title={t("drawer.delete")} onClick={() => onDelete(current)}>
              <Trash2 className="size-[15px]" strokeWidth={1.75} />
            </IconButton>
          </>
        )
      }
    >
      {current && (
        // 按任务 id 重挂：描述编辑器等非受控区块切换任务时必须重置
        <Fragment key={current.id}>
          <DetailFields
            entry={current}
            groups={groups}
            mutations={mutations}
            tagSuggestions={tagSuggestions}
          />
          <HabitSection entry={current} now={now} mutations={mutations} />
          <SubtaskSection
            entry={current}
            snapshot={snapshot}
            mutations={mutations}
            onOpen={onOpen}
          />
          <NoteLinksSection entry={current} mutations={mutations} />
          <DescriptionSection
            key={current.id}
            entry={current}
            mutations={mutations}
            active={open}
          />
          <p className="text-ink-3 mt-5 text-[11.5px] tabular-nums">
            {t("drawer.created", {
              date: monthDay(current.createTime, locale),
              time: hm(current.createTime),
            })}
            {current.isCompleted &&
              current.completedAt != null &&
              t("drawer.completed", {
                date: dayWord(current.completedAt, now, locale),
                time: hm(current.completedAt),
              })}
          </p>
          {children}
        </Fragment>
      )}
    </Drawer>
  );
}

/** 标题即改即存：失焦或回车提交，清空则回退原值；按任务 id 挂 key，切换任务时重置草稿 */
function TitleField({ entry, mutations }: { entry: TodoEntry; mutations: TodoMutations }) {
  useTodosI18n();
  const [title, setTitle] = useState(entry.title);
  const observedTitle = useRef(entry.title);
  useEffect(() => {
    const previous = observedTitle.current;
    observedTitle.current = entry.title;
    setTitle(current => (current === previous ? entry.title : current));
  }, [entry.title]);

  const commitTitle = () => {
    const next = title.trim();
    if (!next) setTitle(entry.title);
    else if (next !== entry.title) void mutations.updateItem(entry, { title: next });
  };

  return (
    <textarea
      aria-label={t("drawer.taskTitle")}
      rows={1}
      value={title}
      onChange={e => setTitle(e.target.value)}
      onBlur={commitTitle}
      onKeyDown={e => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      className="field-sizing-content min-w-0 flex-1 resize-none bg-transparent text-[16px] leading-[1.5] font-semibold tracking-[-0.005em] outline-none"
    />
  );
}
