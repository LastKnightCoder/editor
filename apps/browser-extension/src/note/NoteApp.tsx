/**
 * 页面笔记页：伴读面板「笔记」页签里的 iframe（扩展自己的页面，编辑器在独立文档里运行，
 * 选区、浮层与样式都不受网页影响）。草稿是编辑器原生节点，按页面存在本机；
 * 「保存为卡片」把节点交给 Tau 新建一张带来源链接的卡片，草稿随即清空。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { Editor as SlateEditor, Transforms, type Descendant } from "slate";
import { Editor } from "@tau/editor";
import { Button, ToastHost, toast } from "@tau/ui";
import { COMPANION_METHODS, type NoteSaveResult } from "@tau/shared/browser-companion";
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
import { getNoteKit, markdownToNodes } from "./kit";
import { useNoteI18n, noteTranslator, noteErrorText } from "./i18n";

const SAVE_DEBOUNCE_MS = 400;

const params = new URLSearchParams(location.search);
const pageUrl = params.get("url") ?? "";
const pageTitle = params.get("title") ?? "";

/** 伴读库的笔记汇总据此显示页面标题与时间 */
const touchMeta = () =>
  extensionStorage.set(noteMetaKey(pageUrl), {
    title: pageTitle,
    updatedAt: Date.now(),
  } satisfies NoteMeta);

export function NoteApp() {
  const { t } = useNoteI18n();
  const [loadError, setLoadError] = useState<{ cause: unknown }>();
  const [initial, setInitial] = useState<Descendant[] | null>(null);
  const [empty, setEmpty] = useState(true);
  const status = useCompanionStatus();
  const [saved, setSaved] = useState<SavedNote[]>([]);
  const [saving, setSaving] = useState(false);
  const [editorKey, setEditorKey] = useState(0);
  const editorRef = useRef<SlateEditor | null>(null);
  const valueRef = useRef<Descendant[]>(EMPTY_NOTE);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const savingRef = useRef(false);
  const kit = useMemo(() => getNoteKit(), []);
  useEffect(() => {
    document.title = t("title");
  }, [t]);

  const persist = useCallback((value: Descendant[]) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      void extensionStorage.set(noteDraftKey(pageUrl), value);
      void touchMeta();
    }, SAVE_DEBOUNCE_MS);
  }, []);

  const drainPending = useCallback(async () => {
    if (!editorRef.current || savingRef.current) return;
    try {
      const pending = await extensionStorage.get<PendingExcerpt[]>(notePendingKey(pageUrl));
      const editor = editorRef.current;
      if (!pending?.length || !editor || savingRef.current) return;
      const draft = appendPending(editor.children, pending, markdownToNodes);
      await callBackground("note.commitPending", {
        url: pageUrl,
        expected: pending,
        title: pageTitle,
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
      if (updated) {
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
            const length = editor.children.length;
            const appendOnly =
              JSON.stringify(editor.children) === JSON.stringify(merged.slice(0, length));
            SlateEditor.withoutNormalizing(editor, () => {
              if (appendOnly) {
                Transforms.insertNodes(editor, merged.slice(length), { at: [length] });
              } else {
                for (let i = length - 1; i >= 0; i--) Transforms.removeNodes(editor, { at: [i] });
                Transforms.insertNodes(editor, merged, { at: [0] });
              }
            });
            valueRef.current = editor.children;
            if (merged !== updated) persist(editor.children);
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
      editorRef.current = null;
      chrome.storage.onChanged.removeListener(onChanged);
    };
  }, [drainPending, persist]);

  const ready = status.state === "ready";

  const save = async () => {
    const content = valueRef.current;
    if (isEmptyNote(content) || !ready || saving) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const result = await callBackground<NoteSaveResult>(COMPANION_METHODS.noteSave, {
        url: pageUrl,
        title: pageTitle,
        content,
      });
      const next = [
        { cardId: result.cardId, savedAt: Date.now(), preview: notePreview(content) },
        ...saved,
      ].slice(0, 20);
      await extensionStorage.set(noteSavedKey(pageUrl), next);
      await touchMeta();
      setSaved(next);
      const current = editorRef.current?.children ?? valueRef.current;
      const savedPrefix =
        JSON.stringify(current.slice(0, content.length)) === JSON.stringify(content);
      const rest = savedPrefix ? current.slice(content.length) : current;
      const draft = rest.length ? rest : EMPTY_NOTE;
      clearTimeout(timer.current);
      timer.current = undefined;
      await extensionStorage.set(noteDraftKey(pageUrl), draft);
      valueRef.current = draft;
      setEmpty(isEmptyNote(draft));
      setInitial(draft);
      editorRef.current = null;
      setEditorKey(key => key + 1);
      toast.success(noteTranslator.t("saved"));
    } catch (error) {
      toast.error(noteErrorText(error, "saveFailed"));
    } finally {
      savingRef.current = false;
      setSaving(false);
      void drainPending();
    }
  };

  const openCard = (cardId: number) =>
    void callBackground(COMPANION_METHODS.noteOpen, { cardId })
      .then(() => toast.success(noteTranslator.t("opened")))
      .catch(() => toast.error(noteTranslator.t("disconnected")));

  return (
    <div className="bg-surface text-ink-1 flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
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
        {t("autoSaved")}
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
