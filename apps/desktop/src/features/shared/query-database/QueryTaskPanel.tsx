import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, ChevronUp, ExternalLink, Lock } from "lucide-react";
import type { RowDetailPanelProps } from "@tau/database";
import { IconButton, Tooltip, isEditableTarget, toast } from "@tau/ui";
import { parseTaskKey } from "@tau/shared/task-assistant";
import { TodoDrawer } from "@/features/todos/components/TodoDrawer";
import { DocTaskDrawer } from "@/features/todos/components/DocTaskDrawer";
import { doneToday, scheduledToday, startOfDay } from "@/features/todos/model";
import { useNow, useTodoMutations, useTodoSnapshot } from "@/features/todos/queries";
import { todosTranslator } from "@/features/todos/i18n";
import type { TodoEntry } from "@/features/todos/types";
import {
  useDocTaskSnapshot,
  useDocTasksOf,
  usePromoteDocTask,
  useSetDocTasksExcluded,
  useToggleDocTask,
} from "@/hooks/useDocTasks";
import { openPage } from "@/services/page-navigation";
import { QueryDetailContext } from "./detailContext";
import { useQueryUiI18n } from "./ui.i18n";

const tt = todosTranslator.t;

/** 抽屉头部的上一条 / 下一条与位置，跟正文详情同一套归属 */
function Navigation({ index, total, onPrev, onNext }: RowDetailPanelProps) {
  const { t } = useQueryUiI18n();
  const latest = useRef({ onPrev, onNext });
  latest.current = { onPrev, onNext };
  // 抽屉非模态、不抢焦点：J / K 在页面上任意非输入位置都可切换
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.defaultPrevented || isEditableTarget(event.target)) return;
      const go =
        event.key === "j"
          ? latest.current.onNext
          : event.key === "k"
            ? latest.current.onPrev
            : undefined;
      if (!go) return;
      event.preventDefault();
      go();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);
  return (
    <>
      {index >= 0 ? (
        <span className="text-ink-3 text-tau-micro mr-0.5 self-center font-mono tabular-nums">
          {index + 1} / {total}
        </span>
      ) : (
        <span className="bg-warn-soft text-warn text-tau-micro self-center rounded-[6px] px-1.5 py-px">
          {t("detail.notInResults")}
        </span>
      )}
      <Tooltip content={t("detail.prev")} disabled={!onPrev}>
        <IconButton aria-label={t("detail.prev")} disabled={!onPrev} onClick={onPrev}>
          <ChevronUp className="size-[15px]" strokeWidth={1.75} />
        </IconButton>
      </Tooltip>
      <Tooltip content={t("detail.next")} disabled={!onNext}>
        <IconButton aria-label={t("detail.next")} disabled={!onNext} onClick={onNext}>
          <ChevronDown className="size-[15px]" strokeWidth={1.75} />
        </IconButton>
      </Tooltip>
    </>
  );
}

/** 查询算出的字段只读、默认收起，和任务自己的可改属性分开 */
function QueryFields({ count, children }: { count: number; children: ReactNode }) {
  const { t } = useQueryUiI18n();
  const [open, setOpen] = useState(false);
  if (!count) return null;
  return (
    <section className="border-line-2 mt-6 border-t pt-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
        className="text-ink-3 hover:text-ink-2 flex items-center gap-1.5 text-[12px]"
      >
        {open ? (
          <ChevronDown className="size-3" strokeWidth={2} />
        ) : (
          <ChevronRight className="size-3" strokeWidth={2} />
        )}
        <Lock className="size-3" strokeWidth={2} />
        {t("detail.queryFields", { count })}
      </button>
      {open && <div className="bg-page mt-2 rounded-[10px] px-1 py-1">{children}</div>}
    </section>
  );
}

function Missing({ onClose }: { onClose(): void }) {
  const { t } = useQueryUiI18n();
  return (
    <div className="bg-surface border-line-1 absolute top-3 right-3 z-10 flex w-[440px] max-w-[calc(100%-24px)] flex-col items-start gap-2 rounded-[14px] border p-5 shadow-[var(--tau-shadow-float)]">
      <p className="text-ink-1 text-[15px] font-semibold">{t("detail.taskGone")}</p>
      <p className="text-ink-2 text-tau-body">{t("detail.taskGoneHint")}</p>
      <button
        type="button"
        onClick={onClose}
        className="text-accent-text text-tau-meta mt-1 hover:underline"
      >
        {t("close")}
      </button>
    </div>
  );
}

const parseDay = (date: string) => {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year, month - 1, day).getTime();
};

/** 任务结果的详情：在查询页原位打开待办抽屉，独立待办与正文勾选项分别复用各自的业务抽屉 */
export function QueryTaskPanel(props: RowDetailPanelProps) {
  const result = useContext(QueryDetailContext);
  const live = result?.rows.find(item => item.id === props.row.id)?.detail;
  // 身份在首次打开时定格；行离开结果后仍指向同一任务与同一次发生
  const [target] = useState(() => (live?.kind === "task" ? parseTaskKey(live.ref.key) : null));
  if (!target) return <Missing onClose={props.onClose} />;
  if (target.taskRef.kind === "todo")
    return (
      <TodoPanel
        {...props}
        todoId={target.taskRef.todoId}
        createdAt={target.taskRef.createdAt}
        occurrenceDay={target.occurrenceDate ? parseDay(target.occurrenceDate) : undefined}
      />
    );
  return (
    <DocPanel {...props} contentId={target.taskRef.contentId} taskId={target.taskRef.taskId} />
  );
}

function TodoPanel({
  todoId,
  createdAt,
  occurrenceDay,
  ...props
}: RowDetailPanelProps & { todoId: number; createdAt: number; occurrenceDay?: number }) {
  const { t } = useQueryUiI18n();
  const { snapshot, loading } = useTodoSnapshot();
  const mutations = useTodoMutations();
  const now = useNow();
  // 子任务 / 父任务链接在抽屉内切换，不离开查询页
  const [focusId, setFocusId] = useState(todoId);
  const entry = snapshot?.byId.get(focusId);
  const valid = entry && (focusId !== todoId || entry.createTime === createdAt) ? entry : null;
  if (loading || !snapshot) return null;
  if (!valid) return <Missing onClose={props.onClose} />;
  const day = focusId === todoId ? occurrenceDay : undefined;

  const toggle = (item: TodoEntry) => {
    if (item.type === "recurring") {
      const at = day ?? now;
      if (day === undefined && !scheduledToday(item, now)) {
        toast.info(tt("habit.notScheduled"));
        return;
      }
      void mutations.setOccurrence(item, at, doneToday(item, at) ? null : "done");
      return;
    }
    void mutations.setCompleted(item, !item.isCompleted);
  };
  const remove = (item: TodoEntry) => {
    let undone = false;
    props.onClose();
    toast.info(tt("toast.deleted", { title: item.title }), {
      onClose: () => {
        if (!undone) mutations.remove(item.id).catch(() => toast.error(tt("common.deleteFailed")));
      },
      action: {
        label: tt("common.undo"),
        onClick: () => {
          undone = true;
        },
      },
    });
  };
  return (
    <TodoDrawer
      entry={valid}
      snapshot={snapshot}
      groups={snapshot.groups}
      now={now}
      mutations={mutations}
      occurrenceDay={day === undefined ? undefined : startOfDay(day)}
      onClose={props.onClose}
      onOpen={item => setFocusId(item.id)}
      onToggle={toggle}
      onDelete={remove}
      headerActions={
        <>
          <Navigation {...props} />
          <Tooltip content={t("detail.openInTodos")}>
            <IconButton
              aria-label={t("detail.openInTodos")}
              onClick={() => {
                props.onClose();
                openPage("todos", { selectedId: valid.id });
              }}
            >
              <ExternalLink className="size-[15px]" strokeWidth={1.75} />
            </IconButton>
          </Tooltip>
        </>
      }
    >
      <QueryFields count={props.propertyCount}>{props.properties}</QueryFields>
    </TodoDrawer>
  );
}

function DocPanel({
  contentId,
  taskId,
  ...props
}: RowDetailPanelProps & { contentId: number; taskId: string }) {
  const { snapshot } = useDocTaskSnapshot();
  const items = useDocTasksOf(contentId);
  const toggleDocTask = useToggleDocTask();
  const promote = usePromoteDocTask();
  const setExcluded = useSetDocTasksExcluded();
  const now = useNow();
  const task = items.data?.find(item => item.taskId === taskId && !item.promoted) ?? null;
  const source = snapshot?.sources.find(item => item.contentId === contentId);
  const groups = useTodoSnapshot().snapshot?.groups ?? [];
  if (items.isPending) return null;
  if (!task) return <Missing onClose={props.onClose} />;
  return (
    <DocTaskDrawer
      task={task}
      source={source}
      groupTitle={task.groupId != null ? groups.find(g => g.id === task.groupId)?.title : undefined}
      now={now}
      onClose={props.onClose}
      onToggle={item =>
        void toggleDocTask(item, !item.checked, source?.title ?? tt("common.source"))
      }
      onPromote={async item => {
        const todoId = await promote(item, groups[0]?.id ?? null);
        if (todoId == null) return;
        props.onClose();
        toast.success(tt("toast.promoted", { title: item.title }));
      }}
      onExclude={async item => {
        if (!(await setExcluded(item.contentId, true))) return;
        props.onClose();
        toast.info(tt("toast.excluded", { title: item.title }), {
          action: {
            label: tt("common.undo"),
            onClick: () => void setExcluded(item.contentId, false),
          },
        });
      }}
      headerActions={<Navigation {...props} />}
    >
      <QueryFields count={props.propertyCount}>{props.properties}</QueryFields>
    </DocTaskDrawer>
  );
}
