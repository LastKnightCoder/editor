import type { ToolDisplayContext } from "../tools.messages";
import { useToolsI18n } from "../tools.i18n";
// 写入结果卡：新建 / 修改 / 完成 / 删除待办与日程成功后，卡片就是那条待办或日程本身。
// 修改只列变了的字段（旧值划掉）；删除整条划掉，没有「查看」。

import type { ReactNode } from "react";
import {
  CalendarClock,
  ChevronRight,
  CircleCheck,
  Hash,
  Layers,
  Play,
  Sparkles,
  Trash2,
} from "lucide-react";
import type { ToolCallExecutionState } from "@tau/shared/chat-renderers";
import { cn } from "@tau/ui";
import { toast } from "../../../components/toast";
import { registerCustomReviewSession } from "../../flashcard/customStudyStore";
import { getNavigator } from "../../../router";
import { formatDue, formatEventRange, parseObject, str } from "./format";
import { Chip, TodoMark } from "./parts";
import { presentTool } from "./presenters";

type Data = Record<string, unknown>;

/** 改动前后：before 缺失（老会话）或字段没变时只显示新值 */
function Changed(props: { before?: string | null; after: string | null; icon?: ReactNode }) {
  if (!props.after) return null;
  if (props.before === undefined || props.before === props.after)
    return <Chip icon={props.icon}>{props.after}</Chip>;
  return (
    <>
      {props.before && <Chip old>{props.before}</Chip>}
      <Chip icon={props.icon} changed>
        {props.after}
      </Chip>
    </>
  );
}

function Card(props: {
  done: string;
  danger?: boolean;
  onView?: () => void;
  mark: ReactNode;
  title: string;
  gone?: boolean;
  muted?: boolean;
  oldTitle?: string;
  chips: ReactNode;
}) {
  const { t } = useToolsI18n();
  return (
    <div className="bg-surface my-1.5 rounded-[18px] px-3.5 py-3">
      <div className="text-tau-sm text-ink-3 flex items-center gap-1.5">
        {props.danger ? (
          <Trash2 size={15} aria-hidden className="text-danger" />
        ) : (
          <CircleCheck size={15} aria-hidden className="text-ok" />
        )}
        <span className="flex-1">{props.done}</span>
        {props.onView && (
          <button
            type="button"
            onClick={props.onView}
            className="text-accent-text -my-2 -mr-1.5 flex h-9 items-center px-1.5 font-semibold"
          >
            {t("action.view")}
            <ChevronRight size={14} aria-hidden />
          </button>
        )}
      </div>
      <div className="mt-2 flex items-start gap-2.5">
        <span className="mt-[3px] flex">{props.mark}</span>
        <div className="min-w-0 flex-1">
          {props.oldTitle && (
            <div className="text-tau-sm text-ink-3 truncate line-through">{props.oldTitle}</div>
          )}
          <div
            className={cn(
              "text-tau-body leading-[1.45] break-words",
              props.gone
                ? "text-ink-3 font-medium line-through"
                : props.muted
                  ? "text-ink-3 font-semibold"
                  : "text-ink-1 font-semibold"
            )}
          >
            {props.title}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 empty:hidden">
            {props.chips}
          </div>
        </div>
      </div>
    </div>
  );
}

function TodoCard(props: { toolName: string; item: Data; before?: Data; done: string }) {
  const context = useToolsI18n();
  const { t } = context;
  const { item, before } = props;
  const id = Number(str(item.taskRef));
  const gone = props.toolName === "delete_todo";
  const completed = item.completed === true;
  const reopened = props.toolName === "set_todo_completed" && !completed;
  const title = str(item.title) || t("detail.untitledTodo");
  const beforeTitle = before ? str(before.title) : undefined;
  return (
    <Card
      done={reopened ? t("result.reopened") : props.done}
      danger={gone}
      onView={
        !gone && Number.isSafeInteger(id)
          ? () => getNavigator().push("todoDetail", { todoId: id })
          : undefined
      }
      mark={<TodoMark completed={completed} gone={gone} />}
      title={title}
      gone={gone}
      muted={completed}
      oldTitle={beforeTitle && beforeTitle !== title ? beforeTitle : undefined}
      chips={
        gone ? null : (
          <>
            <Changed
              icon={<CalendarClock aria-hidden />}
              before={before ? formatDue(before.dueAt, context) : undefined}
              after={formatDue(item.dueAt, context)}
            />
            {str(item.group) && <Chip icon={<Hash aria-hidden />}>{str(item.group)}</Chip>}
          </>
        )
      }
    />
  );
}

const eventRange = (event: Data, context: ToolDisplayContext) =>
  formatEventRange(event.start, event.end, event.allDay === true, context);

function EventCard(props: { toolName: string; event: Data; before?: Data; done: string }) {
  const context = useToolsI18n();
  const { t } = context;
  const { event, before } = props;
  const id = Number(str(event.eventId));
  const gone = props.toolName === "delete_calendar_event";
  const title = str(event.title) || t("detail.untitledEvent");
  const beforeTitle = before ? str(before.title) : undefined;
  const range = eventRange(event, context);
  return (
    <Card
      done={props.done}
      danger={gone}
      onView={
        !gone && Number.isSafeInteger(id)
          ? () => getNavigator().push("calendarEventDetail", { eventId: id })
          : undefined
      }
      mark={
        <span
          aria-hidden
          className={cn("h-[22px] w-1 rounded-full", gone ? "bg-line-2" : "bg-tag-2")}
        />
      }
      title={title}
      gone={gone}
      oldTitle={beforeTitle && beforeTitle !== title ? beforeTitle : undefined}
      chips={
        gone ? (
          range && <Chip old>{range}</Chip>
        ) : (
          <>
            <Changed
              icon={<CalendarClock aria-hidden />}
              before={before ? eventRange(before, context) : undefined}
              after={range}
            />
            {str(event.calendar) && <Chip>{str(event.calendar)}</Chip>}
          </>
        )
      }
    />
  );
}

function FlashcardPracticeCard(props: { output: Data }) {
  const { t } = useToolsI18n();
  const title = str(props.output.title)?.trim() || t("tool.flashcard_prepare_practice");
  const reason = str(props.output.reason)?.trim();
  const cardIds = Array.isArray(props.output.cardIds)
    ? props.output.cardIds.filter((id): id is number => typeof id === "number" && id > 0)
    : [];
  if (cardIds.length === 0) return null;

  const startPractice = () => {
    const sessionId = registerCustomReviewSession({
      cardIds,
      practiceOnly: true,
      title,
    });
    toast.info(t("flashcard.practiceLaunchedToast", { count: cardIds.length }));
    getNavigator().push("flashcardReview", { deckId: -2, sessionId });
  };

  return (
    <div className="bg-surface border-line-1 my-1.5 rounded-[18px] border px-3.5 py-3">
      <div className="flex items-start gap-2.5">
        <span className="bg-accent-soft text-accent-text mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-[10px]">
          <Sparkles size={14} strokeWidth={1.85} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-ink-1 text-tau-body leading-[1.4] font-semibold">{title}</div>
          {reason ? (
            <div className="text-ink-3 text-tau-sm mt-0.5 line-clamp-2">{reason}</div>
          ) : null}
          <div className="text-ink-3 text-tau-sm mt-1 tabular-nums">
            {t("flashcard.practiceCardMeta", { count: cardIds.length })}
          </div>
        </div>
      </div>
      <button
        type="button"
        onClick={startPractice}
        className="bg-accent text-ink-inverse mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-[12px] py-2 text-[13px] font-bold active:opacity-90"
      >
        <Play size={13} fill="currentColor" />
        <span>{t("flashcard.startPractice")}</span>
      </button>
    </div>
  );
}

function FlashcardManageCard(props: { output: Data }) {
  const { t } = useToolsI18n();
  const { output } = props;
  const action = str(output.action) ?? "";
  const deckId = typeof output.deckId === "number" && output.deckId > 0 ? output.deckId : undefined;
  const deckName = str(output.deckName);
  const items = Array.isArray(output.items)
    ? (output.items as Array<{ id?: number; promptText?: string }>)
    : [];
  const createdCount = typeof output.createdCount === "number" ? output.createdCount : items.length;
  const danger = action === "delete_card";

  const heading =
    action === "create_cards"
      ? t("flashcard.opCreateCards", { count: createdCount })
      : action === "update_card"
        ? t("flashcard.opUpdateCard")
        : action === "set_suspended"
          ? output.suspended === false
            ? t("flashcard.opResumeCard")
            : t("flashcard.opSuspendCard")
          : action === "delete_card"
            ? t("flashcard.opDeleteCard")
            : action === "create_deck"
              ? t("flashcard.opCreateDeck")
              : t("done.flashcardManage");

  return (
    <Card
      done={heading}
      danger={danger}
      onView={
        deckId && !danger ? () => getNavigator().push("flashcardDeck", { deckId }) : undefined
      }
      mark={<Layers size={16} className="text-accent-text" />}
      title={items[0]?.promptText || deckName || heading}
      gone={danger}
      chips={
        <>
          {deckName ? <Chip>{deckName}</Chip> : null}
          {items.slice(1, 4).map((item, idx) => (
            <Chip key={`${item.id ?? idx}`}>{item.promptText || `#${item.id ?? ""}`}</Chip>
          ))}
        </>
      }
    />
  );
}

/** 输出里没有可展示的结果卡数据时返回 null，由调用方回落为时间线行 */
export function ResultCard(props: { execution: ToolCallExecutionState }) {
  const context = useToolsI18n();
  const { t } = context;
  const { execution } = props;
  const output = parseObject(execution.output);
  if (output && execution.toolName === "flashcard_prepare_practice") {
    return <FlashcardPracticeCard output={output} />;
  }
  if (output && execution.toolName === "flashcard_manage") {
    return <FlashcardManageCard output={output} />;
  }
  const done = presentTool(execution, context).write?.done ?? t("action.done");
  const before = execution.metadata?.before as Data | undefined;
  const item = output?.item as Data | undefined;
  const event = output?.event as Data | undefined;
  if (item)
    return <TodoCard toolName={execution.toolName} item={item} before={before} done={done} />;
  if (event)
    return <EventCard toolName={execution.toolName} event={event} before={before} done={done} />;
  return null;
}
