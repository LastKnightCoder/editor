/**
 * 页面笔记页：伴读面板「笔记」页签里的 iframe（扩展自己的页面，编辑器在独立文档里运行，
 * 选区、浮层与样式都不受网页影响）。草稿是编辑器原生节点，按页面存在本机；
 * 「保存为卡片」把节点交给 Tau 新建一张带来源链接的卡片，草稿随即清空。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Clock } from "lucide-react";
import { Editor as SlateEditor, Transforms, type Descendant } from "slate";
import { Editor } from "@tau/editor";
import { Button, ToastHost, toast } from "@tau/ui";
import { COMPANION_METHODS, type NoteSaveResult } from "@tau/shared/browser-companion";
import { formatTimestamp, parseTimestampFromUrl } from "../shared/media";
import { pageKeyOf } from "../shared/messages";
import {
  noteDraftKey,
  noteMetaKey,
  notePendingKey,
  noteSavedKey,
  type NoteMeta,
  type SavedNote,
  type PendingExcerpt,
} from "../shared/note-storage";
import { callBackground, extensionStorage, useCompanionStatus } from "../shared/extension-page";
import { EMPTY_NOTE, isEmptyNote, loadDraft, notePreview, appendPending } from "./draft";
import { getNoteKit } from "./kit";
import { markdownToNodes } from "./markdown";
import { insertVideoTimestamp } from "./timestamps";
import { useNoteI18n, noteTranslator, noteErrorText } from "./i18n";

const SAVE_DEBOUNCE_MS = 400;

const params = new URLSearchParams(location.search);
const pageUrl = pageKeyOf(params.get("url") ?? "");
const pageTitle = params.get("title") ?? "";

export function NoteApp() {
  const { t } = useNoteI18n();
  const [loadError, setLoadError] = useState<{ cause: unknown }>();
  const [initial, setInitial] = useState<Descendant[] | null>(null);
  const [empty, setEmpty] = useState(true);
  const status = useCompanionStatus();
  const [saved, setSaved] = useState<SavedNote[]>([]);
  const [videoState, setVideoState] = useState<{
    present: boolean;
    currentTime: number;
    duration: number;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [editorKey, setEditorKey] = useState(0);
  const editorRef = useRef<SlateEditor | null>(null);
  const valueRef = useRef<Descendant[]>(EMPTY_NOTE);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const savingRef = useRef(false);
  const revision = useRef(0);
  const persistedRevision = useRef(0);
  const ownDraftWrites = useRef(new Map<string, number>());
  const kit = useMemo(() => getNoteKit(), []);
  useEffect(() => {
    document.title = t("title");
  }, [t]);

  const touchMeta = useCallback(
    () =>
      extensionStorage.set(noteMetaKey(pageUrl), {
        title: pageTitle,
        updatedAt: Date.now(),
      } satisfies NoteMeta),
    []
  );

  const writeDraft = useCallback(
    async (value: Descendant[], savedRevision = revision.current) => {
      const snapshot = structuredClone(value);
      const signature = JSON.stringify(snapshot);
      ownDraftWrites.current.set(signature, (ownDraftWrites.current.get(signature) ?? 0) + 1);
      try {
        await extensionStorage.set(noteDraftKey(pageUrl), snapshot);
        persistedRevision.current = savedRevision;
        await touchMeta();
      } finally {
        const remaining = (ownDraftWrites.current.get(signature) ?? 1) - 1;
        if (remaining) ownDraftWrites.current.set(signature, remaining);
        else ownDraftWrites.current.delete(signature);
      }
    },
    [touchMeta]
  );

  const flushDraft = useCallback(async () => {
    if (!editorRef.current || (revision.current === persistedRevision.current && !timer.current))
      return;
    let savedRevision: number;
    do {
      savedRevision = revision.current;
      clearTimeout(timer.current);
      timer.current = undefined;
      await writeDraft(editorRef.current?.children ?? valueRef.current, savedRevision);
    } while (savedRevision !== revision.current && editorRef.current);
  }, [writeDraft]);

  const persist = useCallback(
    (value: Descendant[]) => {
      const savedRevision = revision.current;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = undefined;
        void writeDraft(value, savedRevision).catch(cause =>
          toast.error(noteErrorText(cause, "saveFailed"))
        );
      }, SAVE_DEBOUNCE_MS);
    },
    [writeDraft]
  );

  const drainPending = useCallback(async () => {
    if (!editorRef.current || savingRef.current) return;
    try {
      const pending = await extensionStorage.get<PendingExcerpt[]>(notePendingKey(pageUrl));
      const editor = editorRef.current;
      if (!pending?.length || !editor || savingRef.current) return;
      const draft = appendPending(editor.children, pending, markdownToNodes);
      await callBackground("note.commitPending", {
        url: pageUrl,
        title: pageTitle,
        expected: pending,
        draft,
      });
    } catch (cause) {
      toast.error(noteErrorText(cause, "readFailed"));
    }
  }, []);

  useEffect(() => {
    let observedDraft: Descendant[] | undefined;
    let disposed = false;
    void (async () => {
      const [draft, savedNotes] = await Promise.all([
        loadDraft(extensionStorage, pageUrl),
        extensionStorage.get<SavedNote[]>(noteSavedKey(pageUrl)),
      ]);
      if (disposed) return;
      const value = observedDraft ?? draft;
      valueRef.current = value;
      setEmpty(isEmptyNote(value));
      setInitial(value);
      setSaved(savedNotes ?? []);
    })().catch(cause => setLoadError({ cause }));
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== "local") return;
      const queue = changes[notePendingKey(pageUrl)];
      const updated = changes[noteDraftKey(pageUrl)]?.newValue as Descendant[] | undefined;
      if (
        updated &&
        !ownDraftWrites.current.has(JSON.stringify(updated)) &&
        !(savingRef.current && isEmptyNote(updated))
      ) {
        observedDraft = updated;
        const editor = editorRef.current;
        if (editor && JSON.stringify(editor.children) !== JSON.stringify(updated)) {
          const oldQueue = queue?.oldValue as PendingExcerpt[] | undefined;
          const remaining = queue?.newValue as PendingExcerpt[] | undefined;
          const consumed =
            oldQueue && remaining ? oldQueue.slice(0, oldQueue.length - remaining.length) : [];
          // 另一笔记窗口提交汇总时，保住本窗口尚未落盘的键入。
          const merged =
            timer.current && consumed.length
              ? appendPending(editor.children, consumed, markdownToNodes)
              : updated;
          if (consumed.length || !timer.current) {
            clearTimeout(timer.current);
            timer.current = undefined;
            revision.current++;
            valueRef.current = merged;
            SlateEditor.withoutNormalizing(editor, () => {
              for (let i = editor.children.length - 1; i >= 0; i--)
                Transforms.removeNodes(editor, { at: [i] });
              Transforms.insertNodes(editor, merged, { at: [0] });
            });
            setEmpty(isEmptyNote(merged));
          }
        } else if (!editor) setInitial(updated);
      }
      if (Array.isArray(queue?.newValue) && queue.newValue.length) void drainPending();
      const nextSaved = changes[noteSavedKey(pageUrl)];
      if (nextSaved) setSaved((nextSaved.newValue as SavedNote[] | undefined) ?? []);
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => {
      disposed = true;
      void flushDraft().catch(cause =>
        console.warn("[browser-companion] 离开笔记页时保存失败", cause)
      );
      editorRef.current = null;
      clearTimeout(timer.current);
      timer.current = undefined;
      chrome.storage.onChanged.removeListener(onChanged);
    };
  }, [drainPending, flushDraft]);

  const ready = status.state === "ready";

  const openCard = (cardId: number) =>
    void callBackground(COMPANION_METHODS.noteOpen, { cardId })
      .then(() => toast.success(noteTranslator.t("opened")))
      .catch(() => toast.error(noteTranslator.t("disconnected")));

  const save = async () => {
    const content = structuredClone(editorRef.current?.children ?? valueRef.current);
    if (isEmptyNote(content) || !ready || savingRef.current) return;
    const submittedRevision = revision.current;
    savingRef.current = true;
    setSaving(true);
    try {
      await flushDraft();
      const result = await callBackground<NoteSaveResult>(COMPANION_METHODS.noteSave, {
        url: pageUrl,
        title: pageTitle,
        content,
      });
      const created: SavedNote = {
        cardId: result.cardId,
        savedAt: Date.now(),
        preview: notePreview(content),
      };
      const next = [created, ...saved.filter(item => item.cardId !== created.cardId)].slice(0, 20);
      await extensionStorage.set(noteSavedKey(pageUrl), next);
      await touchMeta();
      setSaved(next);
      const cleared = await callBackground<boolean>("note.clearSavedDraft", {
        url: pageUrl,
        expected: content,
      });
      if (cleared && revision.current === submittedRevision) {
        clearTimeout(timer.current);
        timer.current = undefined;
        valueRef.current = EMPTY_NOTE;
        setEmpty(true);
        setInitial(EMPTY_NOTE);
        editorRef.current = null;
        setEditorKey(key => key + 1);
      } else {
        await flushDraft();
      }
      toast.success(noteTranslator.t("saved"));
    } catch (error) {
      toast.error(noteErrorText(error, "saveFailed"));
    } finally {
      savingRef.current = false;
      setSaving(false);
      void drainPending();
    }
  };

  const parentOrigin = useMemo(() => {
    try {
      const referrer = document.referrer ? new URL(document.referrer) : new URL(pageUrl);
      return referrer.origin;
    } catch {
      return "";
    }
  }, []);

  useEffect(() => {
    if (window.parent === window || !parentOrigin || parentOrigin === "null") return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== parentOrigin) return;
      const data = event.data as {
        type?: string;
        id?: string;
        present?: unknown;
        currentTime?: unknown;
        duration?: unknown;
      } | null;
      if (data?.type === "tau:note-flush" && typeof data.id === "string") {
        void (async () => {
          await flushDraft();
          await drainPending();
          await flushDraft();
        })()
          .then(() =>
            window.parent.postMessage({ type: "tau:note-flushed", id: data.id }, parentOrigin)
          )
          .catch(error =>
            window.parent.postMessage(
              { type: "tau:note-flushed", id: data.id, error: noteErrorText(error, "saveFailed") },
              parentOrigin
            )
          );
      }
      if (data?.type !== "tau:video-state") return;
      setVideoState(
        data.present === true &&
          typeof data.currentTime === "number" &&
          Number.isFinite(data.currentTime) &&
          data.currentTime >= 0
          ? {
              present: true,
              currentTime: data.currentTime,
              duration:
                typeof data.duration === "number" && Number.isFinite(data.duration)
                  ? Math.max(0, data.duration)
                  : 0,
            }
          : null
      );
    };
    window.addEventListener("message", onMessage);
    window.parent.postMessage({ type: "tau:video-ping" }, parentOrigin);
    return () => window.removeEventListener("message", onMessage);
  }, [parentOrigin, flushDraft, drainPending]);

  const insertTimestamp = useCallback(() => {
    const editor = editorRef.current;
    if (editor && videoState?.present)
      insertVideoTimestamp(editor, pageUrl, videoState.currentTime);
  }, [videoState]);

  // 快捷键 Alt+T 插入当前视频播放时间戳
  useEffect(() => {
    if (!videoState?.present) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !event.isComposing &&
        event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        event.code === "KeyT"
      ) {
        event.preventDefault();
        event.stopPropagation();
        insertTimestamp();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [videoState?.present, insertTimestamp]);

  return (
    <div className="bg-surface text-ink-1 flex h-full flex-col">
      <div
        className="min-h-0 flex-1 overflow-y-auto"
        onClickCapture={event => {
          if (
            window.parent === window ||
            !videoState?.present ||
            !parentOrigin ||
            event.metaKey ||
            event.ctrlKey ||
            event.altKey ||
            event.shiftKey ||
            event.button !== 0
          )
            return;
          const anchor = (event.target as Element | null)?.closest?.(
            "a[href]"
          ) as HTMLAnchorElement | null;
          if (!anchor) return;
          const seconds = parseTimestampFromUrl(anchor.href, pageUrl);
          if (seconds === null) return;
          event.preventDefault();
          event.stopPropagation();
          window.parent.postMessage({ type: "tau:video-seek", seconds }, parentOrigin);
        }}
      >
        {loadError && (
          <p role="alert" className="text-danger p-4">
            {noteErrorText(loadError.cause, "readFailed")}
          </p>
        )}
        {initial && (
          <Editor
            key={editorKey}
            kit={kit}
            initValue={initial}
            readonly={false}
            onInit={editor => {
              editorRef.current = editor;
              void drainPending();
            }}
            onChange={value => {
              // 只移动光标时正文引用不变，不写草稿也不刷新笔记时间
              if (value === valueRef.current) return;
              revision.current++;
              valueRef.current = value;
              setEmpty(isEmptyNote(value));
              persist(value);
            }}
            placeHolder={t("placeholder")}
            style={{ minHeight: "100%", padding: "10px 18px 24px", fontSize: "14px" }}
          />
        )}
      </div>

      {saved.length > 0 && (
        <div className="mx-4 pt-2">
          <p className="text-tau-sm text-ink-3 mb-1">{t("savedCards")}</p>
          <ul className="max-h-[96px] overflow-y-auto">
            {saved.map(item => (
              <li key={item.cardId}>
                <button
                  type="button"
                  onClick={() => openCard(item.cardId)}
                  className="text-tau-meta text-ink-2 hover:bg-hover hover:text-ink-1 rounded-tau-sm flex w-full items-center gap-1.5 px-1.5 py-1 text-left"
                >
                  <span className="min-w-0 flex-1 truncate">{item.preview || t("noText")}</span>
                  <ArrowUpRight size={13} strokeWidth={1.8} className="flex-none" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="text-tau-sm text-ink-3 flex items-center gap-2 px-4 pt-2 pb-3">
        {videoState?.present && (
          <button
            type="button"
            title={t("insertTimestampHint")}
            onMouseDown={event => event.preventDefault()}
            onClick={insertTimestamp}
            className="border-accent bg-accent-soft text-accent-text rounded-tau-sm inline-flex h-7 flex-none items-center gap-1 border px-2 font-mono text-xs font-medium hover:opacity-85"
          >
            <Clock size={12} strokeWidth={2} />
            <span>{formatTimestamp(videoState.currentTime)}</span>
          </button>
        )}
        <span className="truncate">{t("autoSaved")}</span>
        <span className="flex-1" />
        <Button
          size="sm"
          variant="primary"
          loading={saving}
          disabled={empty || !ready}
          title={ready ? undefined : t("needsConnection")}
          onClick={() => void save()}
        >
          {t("saveCard")}
        </Button>
      </div>
      <ToastHost />
    </div>
  );
}
