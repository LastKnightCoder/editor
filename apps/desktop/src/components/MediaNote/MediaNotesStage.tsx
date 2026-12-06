/**
 * 音视频笔记 · 笔记栏：一条音视频可有多篇笔记，栏头胶囊切换 / 新建，正文默认使用协同编辑器。
 * 时间点相关的扩展与工具按钮由宿主给出；对外暴露 insertQuotes（转录摘录插到光标处），
 * 并汇报全部笔记里的时间点（播放器刻度）。
 */

import { useMediaNoteI18n } from "./i18n";
import { mediaNoteT, mediaNoteTitle } from "./binding";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { useLocalStorageState, useMemoizedFn, useThrottleFn } from "ahooks";
import type { Descendant } from "slate";
import type { EditorRef } from "@tau/editor";
import { Button, ConfirmDialog, IconButton, Loading, Menu, Tooltip, cn, toast } from "@tau/ui";
import Editor from "@/components/ContentEditor";
import { EditorBottomSpace } from "@/components/EditorBottomSpace";
import { prepareContentContracts } from "@/services/editorKit";
import { PAGE_MARGIN_INLINE_STYLE } from "@/utils/pageMargin";
import { createContent, getContentById } from "@/commands";
import {
  insertTranscriptQuote,
  transcriptQuoteNode,
} from "@/components/VideoNotePanel/extensions/VideoTimestamp";
import { reportVideoNoteInsertionError } from "@/components/VideoNotePanel/extensions/insertion";
import type { VideoRefStamp } from "@/editor-extensions/video-ref/types";
import { useShareMenu } from "@/features/video-note-share/components/ShareMenuItems";
import { sharedHoldersText, useNoteSharing } from "@/features/video-note-share/useNoteSharing";
import { extractNoteMarkers, type NoteMarker } from "./noteMarkers";
import type { MediaNoteKind } from "./types";

export interface MediaNoteItem {
  id: number;
  contentId: number;
  title: string;
}

/** 笔记条目的读写，由各媒体按自己的表实现；对象须在模块级定义（含 hook） */
export interface MediaNoteItemsApi<Item extends MediaNoteItem> {
  list(ownerId: number): Promise<Item[]>;
  create(ownerId: number, contentId: number): Promise<Item>;
  rename(id: number, title: string): Promise<Item>;
  remove(id: number): Promise<unknown>;
  /** 其他窗口或入口改了条目（如标题）时回调 */
  useUpdates(ownerId: number, update: (item: Item) => void): void;
}

type EditorInstance = NonNullable<ReturnType<EditorRef["getEditor"]>>;
/** 工具按钮用：在当前笔记光标处执行插入，笔记未就绪时提示 */
export type InsertAtCursor = (insert: (editor: EditorInstance) => unknown) => void;

const noStamp = (): VideoRefStamp => ({});

const emptyContent = (): Descendant[] => [
  { type: "paragraph", children: [{ type: "formatted", text: "" }] } as Descendant,
];

interface MediaNotesStageProps<Item extends MediaNoteItem> {
  media: MediaNoteKind;
  ownerId: number;
  api: MediaNoteItemsApi<Item>;
  /** 记住当前笔记的本机存储键 */
  storageKey: string;
  /** 时间戳等编辑器扩展（快捷键） */
  extensions: ComponentProps<typeof Editor>["extensions"];
  /** 栏头工具按钮 */
  tools: (insertAtCursor: InsertAtCursor, context: MediaNoteToolContext<Item>) => ReactNode;
  /** 用外部编辑器替换当前笔记正文；未提供时始终使用原生编辑器 */
  renderBody?: (context: MediaNoteBodyRenderContext<Item>) => MediaNoteBodyRenderResult;
  /** 新插入的时间点带上的来源 */
  stamp?: () => VideoRefStamp;
  /** 媒体名：未命名笔记添加为文章时预填标题 */
  mediaTitle?: string;
  noteItemId?: number;
  /** 全部笔记里的时间点变化（按时间升序） */
  onMarkersChange?: (markers: NoteMarker[]) => void;
}

export interface MediaNotesStageHandle {
  selectNote: (id: number) => void;
  /** 转录摘录插到当前笔记光标处；还没有笔记时新建一篇 */
  insertQuotes: (quotes: Array<{ text: string; timeSec: number }>) => void;
}

export type MediaNoteBodyMode = "native" | "external";

export interface MediaNoteBodyRenderContext<Item extends MediaNoteItem> {
  active: Item;
  nativeBody: ReactNode;
}

export interface MediaNoteBodyRenderResult {
  content: ReactNode;
  mode: MediaNoteBodyMode;
  focus?: () => void;
}

export interface MediaNoteToolContext<Item extends MediaNoteItem> {
  active: Item;
  mode: MediaNoteBodyMode;
}

const quoteContent = (
  quotes: Array<{ text: string; timeSec: number }>,
  stamp: VideoRefStamp
): Descendant[] => [
  ...quotes.map(quote => transcriptQuoteNode(quote.text, quote.timeSec, stamp) as Descendant),
  ...emptyContent(),
];

function MediaNotesStageInner<Item extends MediaNoteItem>(
  {
    media,
    ownerId,
    api,
    storageKey,
    extensions,
    tools,
    renderBody,
    stamp = noStamp,
    mediaTitle = "",
    noteItemId,
    onMarkersChange,
  }: MediaNotesStageProps<Item>,
  ref: React.ForwardedRef<MediaNotesStageHandle>
) {
  const { t } = useMediaNoteI18n();
  const editorRef = useRef<EditorRef>(null);

  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeId, setActiveId] = useLocalStorageState<number | null>(storageKey, {
    defaultValue: null,
  });
  const [initValue, setInitValue] = useState<Descendant[] | null>(null);
  const [titleDraft, setTitleDraft] = useState("");
  const [pendingDelete, setPendingDelete] = useState<Item | null>(null);

  const activeIndex = items.findIndex(item => item.id === activeId);
  const active = activeIndex >= 0 ? items[activeIndex] : null;
  const nativeBody = active ? (
    initValue ? (
      <>
        <Editor
          key={`media-note-item-${active.id}`}
          contentId={active.contentId}
          ref={editorRef}
          initValue={initValue}
          extensions={extensions}
          readonly={false}
          editingContext={{ entityType: "project-item", entityId: ownerId }}
          onChange={value => {
            contentsRef.current.set(active.id, value);
            reportMarkersSoon();
          }}
          placeHolder={t(`note.placeholder.${media}`)}
        />
        <EditorBottomSpace editorRef={editorRef} grow />
      </>
    ) : (
      <Loading minHeight={120} />
    )
  ) : null;
  const body =
    active && renderBody
      ? renderBody({ active, nativeBody })
      : { content: nativeBody, mode: "native" as const };
  const bodyRef = useRef({ itemId: active?.id, mode: body.mode });
  bodyRef.current = { itemId: active?.id, mode: body.mode };
  const externalBody = body.mode === "external";
  api.useUpdates(ownerId, updated =>
    setItems(items => items.map(item => (item.id === updated.id ? updated : item)))
  );
  useEffect(() => {
    if (noteItemId !== undefined) setActiveId(noteItemId);
  }, [noteItemId, setActiveId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .list(ownerId)
      .then(list => {
        if (cancelled) return;
        setItems(list);
        setActiveId(current =>
          current != null && list.some(item => item.id === current)
            ? current
            : (list[0]?.id ?? null)
        );
      })
      .catch(error => {
        console.error("Failed to load note items:", error);
        toast.error(mediaNoteT("error.notesLoad"));
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerId]);

  // 切换笔记：取正文作编辑器初值，标题草稿同步
  const activeContentId = active?.contentId;
  useEffect(() => {
    setInitValue(null);
    if (activeContentId == null) return;
    let cancelled = false;
    getContentById(activeContentId)
      .then(content => !cancelled && setInitValue(content?.content || emptyContent()))
      .catch(() => !cancelled && setInitValue(emptyContent()));
    return () => {
      cancelled = true;
    };
  }, [activeContentId]);

  const displayedTitle = useRef({ id: active?.id, title: active?.title });
  useEffect(() => {
    const previous = displayedTitle.current;
    displayedTitle.current = { id: active?.id, title: active?.title };
    setTitleDraft(draft =>
      previous.id !== active?.id || draft === previous.title ? (active?.title ?? "") : draft
    );
  }, [active?.id, active?.title]);

  // 全部笔记的正文快照（当前笔记随编辑更新，其余取加载时内容），用于汇报时间点
  const contentsRef = useRef(new Map<number, Descendant[]>());
  const reportMarkers = useMemoizedFn(() => {
    onMarkersChange?.(
      items
        .flatMap((item, index) => {
          if (bodyRef.current.itemId === item.id && bodyRef.current.mode === "external") return [];
          return extractNoteMarkers(contentsRef.current.get(item.id), {
            id: item.id,
            title: item.title,
            index,
          });
        })
        .sort((a, b) => a.time - b.time)
    );
  });
  const { run: reportMarkersSoon } = useThrottleFn(reportMarkers, { wait: 500 });

  useEffect(() => {
    reportMarkers();
  }, [active?.id, body.mode, reportMarkers]);

  useEffect(() => {
    let cancelled = false;
    const missing = items.filter(item => !contentsRef.current.has(item.id));
    void Promise.all(
      missing.map(item =>
        getContentById(item.contentId)
          .then(content => contentsRef.current.set(item.id, content?.content || []))
          .catch(() => contentsRef.current.set(item.id, []))
      )
    ).then(() => !cancelled && reportMarkers());
    return () => {
      cancelled = true;
    };
  }, [items, reportMarkers]);

  const createNote = useMemoizedFn(async (initial?: Descendant[]) => {
    try {
      const content = initial ?? emptyContent();
      const prepared = await (await prepareContentContracts()).createDocument(content);
      const contentId = await createContent(prepared.content, 0, prepared.contracts);
      if (!contentId) throw new Error("Failed to create content");
      const item = await api.create(ownerId, contentId);
      contentsRef.current.set(item.id, content);
      setItems(prev => [...prev, item]);
      setActiveId(item.id);
    } catch (error) {
      console.error("Failed to create note item:", error);
      toast.error(mediaNoteT("error.noteCreate"));
    }
  });

  useImperativeHandle(ref, () => ({
    selectNote: setActiveId,
    insertQuotes: quotes => {
      if (!quotes.length) return;
      if (bodyRef.current.mode === "external") {
        toast.info(mediaNoteT("error.externalNoteUnsupported"));
        return;
      }
      const editor = active && initValue ? editorRef.current?.getEditor() : null;
      if (editor) {
        try {
          const reference = stamp();
          for (const quote of quotes)
            insertTranscriptQuote(editor, quote.text, quote.timeSec, reference);
        } catch (error) {
          reportVideoNoteInsertionError(error);
        }
      } else if (!active) void createNote(quoteContent(quotes, stamp()));
      else toast.info(mediaNoteT("error.noteLoading"));
    },
  }));

  const saveTitle = useMemoizedFn(async (next?: string) => {
    if (!active) return;
    const title = (next ?? titleDraft).trim();
    if (title === active.title) return;
    if (next !== undefined) setTitleDraft(title);
    try {
      const updated = await api.rename(active.id, title);
      setItems(prev => prev.map(item => (item.id === updated.id ? updated : item)));
    } catch (error) {
      console.error("Failed to update note title:", error);
      toast.error(mediaNoteT("error.titleSave"));
      throw error;
    }
  });

  const confirmDelete = useMemoizedFn(async () => {
    const target = pendingDelete;
    setPendingDelete(null);
    if (!target) return;
    try {
      await api.remove(target.id);
      contentsRef.current.delete(target.id);
      setItems(prev => {
        const next = prev.filter(item => item.id !== target.id);
        if (activeId === target.id) setActiveId(next[0]?.id ?? null);
        return next;
      });
    } catch (error) {
      console.error("Failed to delete note item:", error);
      toast.error(mediaNoteT("error.noteDelete"));
    }
  });

  const insertAtCursor = useMemoizedFn<InsertAtCursor>(insert => {
    if (bodyRef.current.mode === "external") {
      toast.info(mediaNoteT("error.externalNoteUnsupported"));
      return;
    }
    const editor = editorRef.current?.getEditor();
    if (!editor) {
      toast.info(mediaNoteT("error.noteLoading"));
      return;
    }
    void (async () => {
      try {
        await insert(editor);
      } catch (error) {
        reportVideoNoteInsertionError(error);
      }
    })();
  });

  const share = useShareMenu(
    active ? { contentId: active.contentId, title: titleDraft || active.title } : null,
    { videoTitle: mediaTitle, onTitleChange: title => saveTitle(title) }
  );
  const {
    data: pendingSharing,
    isFetching: checkingSharing,
    isError: sharingFailed,
  } = useNoteSharing(pendingDelete?.contentId);
  const sharedDelete = pendingDelete ? sharedHoldersText(pendingSharing) : null;

  if (loading) return <Loading minHeight={0} />;

  if (!active) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
        <p className="text-tau-title text-ink-1 font-semibold">{t("note.empty")}</p>
        <p className="text-tau-meta text-ink-3">{t(`note.emptyHint.${media}`)}</p>
        <Button size="sm" variant="primary" icon={Plus} onClick={() => void createNote()}>
          {t("note.create")}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-[52px] shrink-0 items-center gap-1 pr-3 pl-4">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]">
          {items.map((item, index) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={item.id === active.id}
              onClick={() => setActiveId(item.id)}
              title={mediaNoteTitle(item.title, index)}
              className={cn(
                "text-tau-sm ease-tau-out h-[26px] max-w-[180px] shrink-0 cursor-pointer truncate rounded-full px-2.5 transition-colors duration-[160ms]",
                item.id === active.id
                  ? "bg-selected text-ink-1 font-medium"
                  : "text-ink-2 hover:bg-hover hover:text-ink-1"
              )}
            >
              {mediaNoteTitle(item.title, index)}
            </button>
          ))}
          <Tooltip content={t("note.create")} placement="bottom">
            <IconButton
              aria-label={t("note.create")}
              className="size-[26px] shrink-0"
              onClick={() => void createNote()}
            >
              <Plus className="size-3.5" strokeWidth={1.75} />
            </IconButton>
          </Tooltip>
        </div>
        {tools(insertAtCursor, { active, mode: body.mode })}
        <Menu
          align="end"
          trigger={
            <button
              type="button"
              title={t("note.actions")}
              aria-label={t("note.actions")}
              className="text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm grid size-[30px] cursor-pointer place-items-center transition-colors"
            >
              <MoreHorizontal className="size-4" strokeWidth={1.75} />
            </button>
          }
          className="w-[300px]"
        >
          {share.items}
          <Menu.Separator />
          <Menu.Item
            danger
            icon={<Trash2 className="size-4" strokeWidth={1.75} />}
            onSelect={() => setPendingDelete(active)}
          >
            {t("note.delete")}
          </Menu.Item>
        </Menu>
        {share.dialogs}
      </div>

      <div
        className={cn(
          "@container min-h-0 flex-1",
          externalBody ? "flex flex-col overflow-hidden" : "overflow-auto"
        )}
      >
        <div
          className={cn(
            "flex w-full flex-col pt-2",
            externalBody ? "min-h-0 flex-1" : "min-h-full"
          )}
          style={externalBody ? undefined : PAGE_MARGIN_INLINE_STYLE}
        >
          {!externalBody && (
            <input
              type="text"
              value={titleDraft}
              onChange={e => setTitleDraft(e.target.value)}
              onBlur={() => void saveTitle().catch(() => undefined)}
              onKeyDown={e => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  editorRef.current?.focus();
                }
              }}
              placeholder={t("note.untitled")}
              className="text-tau-title-lg text-ink-1 placeholder:text-ink-3 mb-3 w-full border-none bg-transparent p-0 font-semibold outline-none"
            />
          )}
          {body.content}
        </div>
      </div>

      <ConfirmDialog
        open={pendingDelete != null}
        onOpenChange={open => !open && setPendingDelete(null)}
        danger
        title={t("note.delete")}
        description={
          sharedDelete ??
          t("note.deleteConfirm", {
            title: pendingDelete
              ? mediaNoteTitle(pendingDelete.title, items.indexOf(pendingDelete))
              : "",
          })
        }
        confirmText={sharedDelete ? t(`note.removeFrom.${media}`) : t("note.deleteAction")}
        confirmDisabled={!!pendingDelete && (checkingSharing || sharingFailed || !pendingSharing)}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}

export const MediaNotesStage = forwardRef(MediaNotesStageInner) as <Item extends MediaNoteItem>(
  props: MediaNotesStageProps<Item> & { ref?: React.Ref<MediaNotesStageHandle> }
) => ReturnType<typeof MediaNotesStageInner>;
