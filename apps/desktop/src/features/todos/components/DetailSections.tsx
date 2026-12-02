import { todosTranslator, todosNumber, todosCount, useTodosI18n } from "@/features/todos/i18n";
import { monthDay, dayWord } from "@/utils/date-format";
/**
 * 抽屉详情 · 内容区：打卡（周期任务）/ 子任务 / 关联材料 / 描述。
 * 写卡片复用 CreateCardDialog、关联已有走公共 EntityPicker，材料正文在 ContentEditDialog 里就地编辑；描述用 ContentEditor。
 */

import { useRef, useState, type ReactNode } from "react";
import { Editor, Transforms, type Descendant } from "slate";
import { ReactEditor } from "slate-react";
import {
  ChevronDown,
  ExternalLink,
  FileText,
  Layers,
  Lightbulb,
  Link2,
  NotebookPen,
  PenLine,
  Plus,
  SkipForward,
  Undo2,
  Unlink,
  Check,
  type LucideIcon,
} from "lucide-react";
import { Button, IconButton, Menu, cn, toast, useRetainedValue } from "@tau/ui";
import ContentEditor from "@/components/ContentEditor";
import { ContentEditDialog } from "@/components/ContentEditDialog";
import { EntityPicker } from "@/components/EntityPicker";
import { ENTITY_KIND_META } from "@/components/EntityPicker/meta";
import { ErrorBoundary } from "@tau/ui";
import { createArticle } from "@/commands/article";
import { locateEntity } from "@/commands/entity";
import { DEFAULT_ARTICLE_CONTENT } from "@/constants";
import { CreateCardDialog } from "@/features/cards/components/CreateCardDialog";
import { usePage } from "@/page/PageProvider";
import { clampText, richTextPlainText } from "@tau/shared/rich-text-text";
import { type EntityCandidate, type EntityKind, type TodoNoteLink } from "@/types";
import {
  doneToday,
  habitCells,
  habitStats,
  nextOccurrence,
  scheduledToday,
  startOfDay,
  streakOf,
} from "../model";
import type { TodoMutations } from "../queries";
import type { TodoEntry, TodoSnapshot } from "../types";
import { CELL_CLASS, CELL_TITLE } from "./habitCellStyle";
import { TodoCheck } from "./TodoBits";
const t = todosTranslator.t;

export function SectionTitle({
  title,
  count,
  children,
}: {
  title: string;
  count?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="text-ink-2 mt-[18px] mb-2 flex min-h-6 items-center gap-2 text-[12px] font-semibold">
      {title}
      {count != null && <span className="text-ink-3 font-normal tabular-nums">{count}</span>}
      <span className="flex-1" />
      {children}
    </div>
  );
}

/* ---------- 打卡 ---------- */

export function HabitSection({
  entry,
  now,
  mutations,
}: {
  entry: TodoEntry;
  now: number;
  mutations: TodoMutations;
}) {
  const { locale } = useTodosI18n();
  if (entry.type !== "recurring" || !entry.recurrence) return null;
  const cells = habitCells(entry, now);
  const stats = habitStats(entry, now);
  const isToday = scheduledToday(entry, now);
  const checked = doneToday(entry, now);
  const skipped = entry.occurrences.get(startOfDay(now)) === "skip";
  const next = nextOccurrence(entry.recurrence, now, 1);

  return (
    <>
      <SectionTitle title={t("agenda.checkIn")} />
      <div className="bg-page flex flex-col gap-3 rounded-[12px] px-3.5 py-3">
        <div className="flex gap-[22px]">
          <Stat value={streakOf(entry, now)} label={t("habit.streak")} />
          <Stat value={`${stats.rate}%`} label={t("habit.rate")} />
          <Stat value={todosNumber(stats.total)} label={t("habit.year")} />
        </div>
        <div
          className="grid grid-flow-col grid-rows-[repeat(7,11px)] justify-start gap-[3px]"
          aria-label={t("habit.grid")}
        >
          {cells.map(cell => {
            // 过去的计划日可补打卡 / 撤销（legacy 热力格同款能力）
            const editable =
              cell.state === "done" || cell.state === "miss" || cell.state === "skip";
            return (
              <button
                key={cell.day}
                type="button"
                disabled={!editable}
                title={t(editable ? "habit.cellEditable" : "habit.cell", {
                  date: monthDay(cell.day, locale),
                  state: CELL_TITLE[cell.state],
                })}
                onClick={() =>
                  void mutations.setOccurrence(
                    entry,
                    cell.day,
                    cell.state === "done" ? null : "done"
                  )
                }
                className={cn(
                  "block size-[11px] rounded-[3px] disabled:cursor-default",
                  CELL_CLASS[cell.state],
                  editable && "hover:brightness-95"
                )}
              />
            );
          })}
        </div>
        <div className="flex items-center gap-1.5">
          {isToday ? (
            <>
              <Button
                size="sm"
                variant={checked ? "secondary" : "primary"}
                icon={checked ? Undo2 : Check}
                onClick={() => void mutations.setOccurrence(entry, now, checked ? null : "done")}
              >
                {checked ? t("habit.undoToday") : t("habit.today")}
              </Button>
              {!checked && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={skipped ? Undo2 : SkipForward}
                  onClick={() => void mutations.setOccurrence(entry, now, skipped ? null : "skip")}
                >
                  {skipped ? t("habit.undoSkip") : t("habit.skip")}
                </Button>
              )}
            </>
          ) : (
            <span className="text-ink-3 text-[12px]">
              {next != null
                ? t("habit.next", { date: dayWord(next, now, locale) })
                : t("habit.noPlan")}
            </span>
          )}
        </div>
      </div>
    </>
  );
}

function Stat({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="flex flex-col">
      <b className="text-[19px] leading-[1.2] font-semibold tabular-nums">{value}</b>
      <span className="text-ink-3 text-[11.5px]">{label}</span>
    </div>
  );
}

/* ---------- 子任务 ---------- */

export function SubtaskSection({
  entry,
  snapshot,
  mutations,
  onOpen,
}: {
  entry: TodoEntry;
  snapshot: TodoSnapshot;
  mutations: TodoMutations;
  onOpen(entry: TodoEntry): void;
}) {
  useTodosI18n();
  const [draft, setDraft] = useState("");
  const children = entry.childIds
    .map(id => snapshot.byId.get(id))
    .filter((c): c is TodoEntry => Boolean(c));
  const done = children.filter(c => c.isCompleted).length;

  return (
    <>
      <SectionTitle
        title={t("subtasks.title")}
        count={children.length > 0 ? `${done}/${children.length}` : undefined}
      />
      {children.map(child => (
        <div
          key={child.id}
          className="hover:bg-hover -mx-1.5 flex min-h-[30px] items-center gap-2.5 rounded-[8px] px-1.5"
        >
          <TodoCheck
            size="sm"
            checked={child.isCompleted}
            label={child.isCompleted ? t("common.uncheck") : t("common.complete")}
            onToggle={() => void mutations.setCompleted(child, !child.isCompleted)}
          />
          <button
            type="button"
            onClick={() => onOpen(child)}
            className={cn(
              "text-tau-meta min-w-0 flex-1 truncate text-left",
              child.isCompleted && "text-ink-3 line-through"
            )}
          >
            {child.title || t("common.untitled")}
          </button>
        </div>
      ))}
      <label className="text-ink-3 hover:bg-hover hover:text-ink-2 -mx-1.5 flex min-h-[30px] items-center gap-2.5 rounded-[8px] px-1.5">
        <Plus className="size-3.5 shrink-0" strokeWidth={1.75} />
        <input
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => {
            if (e.key !== "Enter" || e.nativeEvent.isComposing || !draft.trim()) return;
            const title = draft.trim();
            setDraft("");
            mutations.addSubtask(entry, title).catch(() => toast.error(t("subtasks.failed")));
          }}
          placeholder={t("subtasks.placeholder")}
          className="text-tau-meta text-ink-1 placeholder:text-ink-3 min-w-0 flex-1 bg-transparent outline-none"
        />
      </label>
    </>
  );
}

/* ---------- 关联笔记 ---------- */

/** 可关联的类型 → todo_note_link.type（沿用全局搜索 IndexType 口径） */
const NOTE_KINDS = ["card", "article", "project_item", "diary-moment"] satisfies EntityKind[];
const LINK_TYPE: Partial<Record<EntityKind, string>> = {
  card: "card",
  article: "article",
  project_item: "project-item",
  "diary-moment": "diary-moment",
};

const NOTE_KIND: Record<string, { label: string; icon: LucideIcon }> = {
  card: ENTITY_KIND_META.card,
  article: ENTITY_KIND_META.article,
  "project-item": ENTITY_KIND_META.project_item,
  "diary-moment": ENTITY_KIND_META["diary-moment"],
};
const LINK_KIND: Record<string, EntityKind> = {
  card: "card",
  article: "article",
  "project-item": "project_item",
  "diary-moment": "diary-moment",
};
/** 卡片与无主笔记在弹窗里就地编辑，其余打开所在页面 */
const editsInPlace = (link: TodoNoteLink) => link.type === "card" || isOwnNote(link);

/** legacy 从任务里新建的无主笔记（type = custom）：标题只存在关联上，可改 */
const OWN_NOTE = {
  get label() {
    return t("kind.note");
  },
  icon: NotebookPen,
};
const isOwnNote = (link: TodoNoteLink) => !link.type || link.type === "custom";
const noteKind = (link: TodoNoteLink | null) => (link && NOTE_KIND[link.type ?? ""]) || OWN_NOTE;
const noteTitle = (link: TodoNoteLink) =>
  link.title ||
  (link.type === "card"
    ? t("notes.untitledCard")
    : t("notes.untitled", { kind: noteKind(link).label }));

/** 卡片没有标题字段：取首个非空块作列表标题（与实体检索同口径） */
function cardTitle(content: Descendant[]): string {
  for (const block of content) {
    const text = richTextPlainText([block]);
    if (text) return clampText(text, 80);
  }
  return "";
}

export function NoteLinksSection({
  entry,
  mutations,
}: {
  entry: TodoEntry;
  mutations: TodoMutations;
}) {
  useTodosI18n();
  const { navigator } = usePage();
  const [selecting, setSelecting] = useState(false);
  const [cardOpen, setCardOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const editing = entry.noteLinks.find(link => link.id === editingId) ?? null;
  /* 关闭时保留最后一条内容做退场动画 */
  const shown = useRetainedValue(editing);

  const attach = async (picked: EntityCandidate[]) => {
    try {
      for (const c of picked) {
        if (c.contentId == null) continue;
        await mutations.attachNote(entry.id, c.contentId, c.title, LINK_TYPE[c.kind] ?? c.kind);
      }
      toast.success(todosCount("count.attach", picked.length));
    } catch {
      toast.error(t("notes.attachFailed"));
      throw new Error("attach failed");
    }
  };

  const openLink = async (link: TodoNoteLink) => {
    if (editsInPlace(link)) {
      setEditingId(link.id);
      return;
    }
    const target = await locateEntity({
      contentId: link.contentId,
      kind: LINK_KIND[link.type ?? ""],
    }).catch(() => null);
    if (target?.kind === "article") navigator.push("article-detail", { id: target.id });
    else if (target?.kind === "project_item" && target.projectId != null)
      navigator.push("project-detail", { id: target.projectId, itemId: target.id });
    else if (target?.kind === "diary-moment")
      navigator.push("diary", { date: target.date, moment: String(target.id) });
    else toast.info(t("notes.missing"));
  };

  const createArticleForTask = async () => {
    try {
      const title = entry.title.length > 40 ? `${entry.title.slice(0, 40)}…` : entry.title;
      const article = await createArticle({
        title,
        content: DEFAULT_ARTICLE_CONTENT,
        bannerBg: "",
        bannerPosition: "center",
        isTop: false,
        author: "",
        links: [],
        tags: [],
        isDelete: false,
        count: 0,
      });
      await mutations.attachNote(entry.id, article.contentId, article.title, "article");
      navigator.push("article-detail", { id: article.id });
    } catch {
      toast.error(t("notes.articleFailed"));
    }
  };

  return (
    <>
      <SectionTitle title={t("notes.title")} count={entry.noteLinks.length || undefined} />
      {entry.noteLinks.length === 0 ? (
        <div className="border-line-1 text-ink-3 flex items-start gap-2 rounded-[12px] border border-dashed px-3.5 py-3 text-[12.5px] leading-[1.7]">
          <Lightbulb className="mt-[3px] size-[14px] shrink-0" strokeWidth={1.75} />
          <span>{t("notes.help")}</span>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {entry.noteLinks.map(link => (
            <NoteRow
              key={link.id}
              link={link}
              onOpen={() => void openLink(link)}
              onDetach={() => void mutations.detachNote(entry.id, link.id)}
            />
          ))}
        </div>
      )}
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        <Menu
          trigger={
            <Button variant="secondary" size="sm" icon={Plus}>
              {t("common.new")}
              <ChevronDown className="size-3" strokeWidth={1.75} />
            </Button>
          }
        >
          <Menu.Group>{t("notes.createHint")}</Menu.Group>
          <Menu.Item
            icon={<Layers className="size-[15px]" strokeWidth={1.75} />}
            onSelect={() => setCardOpen(true)}
          >
            {t("kind.card")}
          </Menu.Item>
          <Menu.Item
            icon={<FileText className="size-[15px]" strokeWidth={1.75} />}
            onSelect={() => void createArticleForTask()}
          >
            {t("kind.article")}
          </Menu.Item>
        </Menu>
        <Button variant="secondary" size="sm" icon={Link2} onClick={() => setSelecting(true)}>
          {t("notes.linkExisting")}
        </Button>
      </div>

      <CreateCardDialog
        open={cardOpen}
        onClose={() => setCardOpen(false)}
        onCreated={card =>
          void mutations
            .attachNote(entry.id, card.contentId, cardTitle(card.content), "card")
            .catch(() => toast.error(t("notes.cardAttachFailed")))
        }
      />
      <EntityPicker
        open={selecting}
        onClose={() => setSelecting(false)}
        title={t("notes.picker")}
        subtitle={entry.title}
        kinds={NOTE_KINDS}
        isLinked={c => entry.noteLinks.some(link => link.contentId === c.contentId)}
        onConfirm={attach}
      />
      <ContentEditDialog
        open={editing !== null}
        contentId={shown?.contentId ?? null}
        heading={t("notes.editKind", { kind: noteKind(shown).label })}
        subtitle={t("notes.taskContext", { title: entry.title })}
        title={shown?.type === "card" ? undefined : shown ? noteTitle(shown) : ""}
        onTitleChange={
          shown && isOwnNote(shown)
            ? title => void mutations.renameNote(entry.id, shown.id, title)
            : undefined
        }
        onClose={() => setEditingId(null)}
      />
    </>
  );
}

/** 材料行：样式同问题页材料行——点行打开（卡片就地编辑，其余进所在页面），悬停右上角叠加「打开 / 取消关联」 */
function NoteRow({
  link,
  onOpen,
  onDetach,
}: {
  link: TodoNoteLink;
  onOpen(): void;
  onDetach(): void;
}) {
  const { locale } = useTodosI18n();
  const kind = noteKind(link);
  const Icon = kind.icon;
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={e => {
        if (e.key === "Enter") onOpen();
      }}
      className={cn(
        "bg-surface border-line-1 group/note hover:border-ink-3 relative flex cursor-pointer items-center gap-[11px] rounded-[12px] border px-3 py-[9px] outline-none",
        "ease-tau-out transition-[border-color] duration-150 focus-visible:shadow-[var(--tau-focus-ring)]"
      )}
    >
      <span className="text-ink-2 grid size-[26px] shrink-0 place-items-center rounded-[8px] shadow-[inset_0_0_0_1px_var(--tau-line-1)]">
        <Icon className="size-[14px]" strokeWidth={1.75} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] leading-normal font-medium">{noteTitle(link)}</div>
        <div className="text-ink-3 mt-0.5 text-[11.5px]">
          {t("notes.linkedAt", { kind: kind.label, date: monthDay(link.createTime, locale) })}
        </div>
      </div>
      <div className="bg-surface absolute top-2 right-2 flex gap-0.5 rounded-[8px] opacity-0 transition-opacity duration-150 group-focus-within/note:opacity-100 group-hover/note:opacity-100">
        <IconButton
          title={editsInPlace(link) ? t("common.edit") : t("notes.openKind", { kind: kind.label })}
          onClick={e => {
            e.stopPropagation();
            onOpen();
          }}
          className="size-[22px] rounded-[6px]"
        >
          {editsInPlace(link) ? (
            <PenLine className="size-[13px]" strokeWidth={1.75} />
          ) : (
            <ExternalLink className="size-[13px]" strokeWidth={1.75} />
          )}
        </IconButton>
        <IconButton
          title={t("notes.detach")}
          onClick={e => {
            e.stopPropagation();
            onDetach();
          }}
          className="size-[22px] rounded-[6px]"
        >
          <Unlink className="size-[13px]" strokeWidth={1.75} />
        </IconButton>
      </div>
    </div>
  );
}

/* ---------- 描述 ---------- */

const EMPTY_DESC: Descendant[] = [
  { type: "paragraph", children: [{ type: "formatted", text: "" }] } as Descendant,
];

export function DescriptionSection({
  entry,
  mutations,
  active = true,
}: {
  entry: TodoEntry;
  mutations: TodoMutations;
  active?: boolean;
}) {
  useTodosI18n();
  const creating = useRef(false);
  const focusAfterCreation = useRef(false);
  const [pending, setPending] = useState(false);

  const createDescription = async () => {
    if (entry.descriptionContentId || creating.current) return;
    creating.current = true;
    focusAfterCreation.current = true;
    setPending(true);
    try {
      // 先建立持久会话再开放输入，避免临时正文换源吞掉创建期间的键入。
      await mutations.attachDescription(entry, EMPTY_DESC);
    } catch {
      focusAfterCreation.current = false;
      toast.error(t("description.failed"));
    } finally {
      creating.current = false;
      setPending(false);
    }
  };

  return (
    <>
      <SectionTitle title={t("description.title")} />
      <div className="border-line-1 focus-within:border-ink-3 min-h-16 rounded-[10px] border px-3 py-1.5 transition-[border-color] duration-150">
        {entry.descriptionContentId ? (
          <ErrorBoundary>
            <ContentEditor
              contentId={entry.descriptionContentId}
              initValue={entry.descriptionContent?.length ? entry.descriptionContent : EMPTY_DESC}
              onReady={editor => {
                if (!active || !focusAfterCreation.current) return;
                focusAfterCreation.current = false;
                Transforms.select(editor, Editor.end(editor, []));
                ReactEditor.focus(editor);
              }}
              readonly={false}
              showDragHandle={false}
              placeHolder={t("description.placeholder")}
              className="text-tau-body min-h-12"
            />
          </ErrorBoundary>
        ) : (
          <button
            type="button"
            disabled={pending}
            aria-busy={pending}
            onClick={() => void createDescription()}
            className="text-ink-3 text-tau-body min-h-12 w-full cursor-text text-left"
          >
            {t("description.placeholder")}
          </button>
        )}
      </div>
    </>
  );
}
