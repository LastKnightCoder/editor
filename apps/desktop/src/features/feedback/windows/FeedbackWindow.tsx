/**
 * 反馈窗口（路由 /feedback，首次请求时创建的单例置顶小窗）：
 * 「发送反馈」写反馈、截取任一 Tau 窗口、标注打码、选择附带的日志后提交；
 * 「我的反馈」看自己发过的反馈与开发者的回复，可以接着补充。
 * 不阻塞其它窗口，用户可以一边复现问题一边截图；关窗时有内容先确认是否放弃。
 */

import { feedbackTranslator, useFeedbackI18n, feedbackText, feedbackIssueText } from "../i18n";
import { FeedbackHostError, type FeedbackIssue } from "../errors";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, CircleAlert, Pin, PinOff } from "lucide-react";
import { Button, IconButton, Segmented, ToastHost, Tooltip, initScrollbarAutoHide } from "@tau/ui";
import { useThemeStore } from "@tau/themes/react";
import { AuxWindowTitlebar } from "@/app/AuxWindowTitlebar";
import { useThemeRuntime } from "@/app/useThemeRuntime";
import { platform } from "@/platform";
import {
  captureWindow,
  hideFeedbackWindow,
  listCaptureSources,
  markFeedbackSeen,
  onFeedbackCloseRequested,
  onOpenFeedbackThread,
  onPendingCaptures,
  setFeedbackAnnotating,
  submitFeedback,
  syncFeedbackInbox,
  takePendingCaptures,
  takePendingThread,
} from "@/commands/feedback";
import {
  APP_FEEDBACK_LIMITS,
  type FeedbackCapture,
  type FeedbackCaptureSource,
} from "@/types/app-feedback";
import { AnnotateView } from "../AnnotateView";
import { FeedbackForm } from "../FeedbackForm";
import { FeedbackInbox } from "../FeedbackInbox";
import { FeedbackThread } from "../FeedbackThread";
import { openRequests } from "../format";
import { loadFeedbackInbox, useFeedbackInboxStore, useFeedbackUnread } from "../inboxStore";
import { useFeedbackDraft, type FeedbackDraft } from "../useFeedbackDraft";

const rootClass =
  "app flex h-screen flex-col overflow-hidden bg-surface font-tau text-tau-body text-ink-1 antialiased";

type View =
  | { name: "form" }
  | { name: "done" }
  | { name: "inbox" }
  | { name: "thread"; id: string }
  /** 标注完成后回到发起标注的视图（表单或对话） */
  | { name: "annotate"; id: string; back: View };

/** 回到「我的反馈」列表不必每次都请求：一分钟内同步过就直接用缓存 */
const RESYNC_INTERVAL_MS = 60_000;

const pngBlob = (capture: FeedbackCapture) =>
  new Blob([new Uint8Array(capture.png)], { type: "image/png" });

/** 正在编辑的是否为回复草稿（对话里，或从对话进入的标注） */
const inThread = (view: View) =>
  view.name === "thread" || (view.name === "annotate" && view.back.name === "thread");

const itemOf = (id: string) => useFeedbackInboxStore.getState().items.find(item => item.id === id);

export default function FeedbackWindow() {
  const { locale } = useFeedbackI18n();
  useThemeRuntime();
  useEffect(() => initScrollbarAutoHide(), []);
  const unread = useFeedbackUnread();
  const lastSyncedAt = useFeedbackInboxStore(state => state.lastSyncedAt);
  const [view, setView] = useState<View>({ name: "form" });
  // 事件回调里读当前视图，不必随视图变化重新订阅
  const viewRef = useRef(view);
  viewRef.current = view;
  const tab = inThread(view) || view.name === "inbox" ? "mine" : "compose";
  useEffect(() => {
    document.title = feedbackTranslator.t(tab === "mine" ? "tab.mine" : "window.title");
  }, [locale, tab]);

  const draft = useFeedbackDraft();
  const reply = useFeedbackDraft();
  const { reset, addImage: addFormImage } = draft;
  const { reset: clearReply, update: patchReply, addImage: addReplyImage } = reply;
  const [pinned, setPinned] = useState(true);
  const [sending, setSending] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [issue, setError] = useState<FeedbackIssue | null>(null);
  const error = issue ? feedbackIssueText(issue) : null;
  const [confirm, setConfirm] = useState<"close" | "back" | "switch" | null>(null);
  /** 确认放弃当前回复后要打开的对话 */
  const [nextThread, setNextThread] = useState<string | null>(null);
  /** 回复框的附件区是否展开：进标注再回来也不丢 */
  const [replyAttachOpen, setReplyAttachOpen] = useState(false);
  const submission = useRef(0);
  /** 回复草稿所属的对话；离开对话时清空，关窗前未发送要确认 */
  const replyTo = useRef<string | null>(null);
  const discardCompose = draft.dirty;
  const discardReply = reply.dirty && replyTo.current !== null;
  const dirty = useRef(false);
  dirty.current = discardCompose || discardReply;
  const replyDirty = useRef(false);
  replyDirty.current = reply.dirty;

  const threadId = view.name === "thread" ? view.id : null;
  const thread = useFeedbackInboxStore(state =>
    threadId ? state.items.find(item => item.id === threadId) : undefined
  );

  const addCaptures = useCallback(
    async (captures: FeedbackCapture[], add: FeedbackDraft["addImage"]) => {
      for (const capture of captures)
        if (!(await add(pngBlob(capture), capture.source)))
          setError({
            kind: "message",
            key: "error.extraImages",
            values: { count: APP_FEEDBACK_LIMITS.images },
          });
    },
    []
  );

  const showThread = useCallback(
    (id: string) => {
      setError(null);
      // 换一条对话就是另一份回复草稿；开发者请求了附件时回复框默认展开并勾上请求的日志
      if (replyTo.current !== id) {
        clearReply();
        const item = itemOf(id);
        const requests = item ? openRequests(item) : [];
        patchReply({ logs: { app: requests.includes("log"), perf: requests.includes("perf") } });
        setReplyAttachOpen(requests.length > 0);
      }
      replyTo.current = id;
      setView({ name: "thread", id });
    },
    [clearReply, patchReply]
  );

  const openThread = useCallback(
    (id: string) => {
      // 另一条对话里还有没发的回复：先确认再离开
      if (replyDirty.current && replyTo.current !== id) {
        setNextThread(id);
        setConfirm("switch");
        return;
      }
      showThread(id);
    },
    [showThread]
  );

  // 打开对话、以及正看着的对话来了新回复，都算看过
  const threadUpdatedAt = thread?.publicUpdatedAt;
  useEffect(() => {
    if (threadId) void markFeedbackSeen(threadId).catch(() => undefined);
  }, [threadId, threadUpdatedAt]);

  // 「截取当前窗口并反馈」：主进程暂存截图，挂载时与收到通知时拉取
  useEffect(() => {
    const pull = () =>
      void takePendingCaptures().then(captures => {
        if (!captures.length) return;
        // 截图属于反馈草稿：窗口停在别处时回到表单，不然看不到刚截的图
        const current = viewRef.current;
        if (current.name !== "form" && current.name !== "annotate") setView({ name: "form" });
        void addCaptures(captures, addFormImage);
      });
    pull();
    return onPendingCaptures(pull);
  }, [addCaptures, addFormImage]);

  // 系统通知打开的对话：窗口挂载时取走暂存的请求（先等本机快照，才能按请求初始化回复框），之后靠事件
  useEffect(() => {
    const pull = () =>
      void takePendingThread()
        .then(id => (id ? loadFeedbackInbox().then(() => openThread(id)) : undefined))
        .catch(() => undefined);
    const unsubscribe = onOpenFeedbackThread(pull);
    pull();
    return unsubscribe;
  }, [openThread]);

  useEffect(() => {
    if (view.name !== "inbox" || Date.now() - (lastSyncedAt ?? 0) < RESYNC_INTERVAL_MS) return;
    setSyncing(true);
    syncFeedbackInbox()
      .catch(() => undefined)
      .finally(() => setSyncing(false));
  }, [view.name, lastSyncedAt]);

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const files = [...(event.clipboardData?.files ?? [])].filter(file =>
        file.type.startsWith("image/")
      );
      if (!files.length) return;
      event.preventDefault();
      const inReply = inThread(view);
      // 标注中途粘贴回到发起标注的视图，其余回到能看见截图的表单或对话
      if (view.name === "annotate") setView(view.back);
      else if (!inReply) setView({ name: "form" });
      for (const file of files)
        void (inReply ? addReplyImage : addFormImage)(file, "剪贴板", "origin.clipboard").then(
          ok =>
            ok ||
            setError({
              kind: "message",
              key: "error.maxImages",
              values: { count: APP_FEEDBACK_LIMITS.images },
            })
        );
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [addFormImage, addReplyImage, view]);

  const closeWindow = useCallback(() => {
    submission.current++;
    reset();
    clearReply();
    replyTo.current = null;
    setSending(false);
    setConfirm(null);
    setNextThread(null);
    setError(null);
    setView({ name: "form" });
    void hideFeedbackWindow();
  }, [reset, clearReply]);

  const requestClose = useCallback(() => {
    if (dirty.current) setConfirm("close");
    else closeWindow();
  }, [closeWindow]);

  useEffect(() => onFeedbackCloseRequested(requestClose), [requestClose]);

  const resetCompose = () => {
    submission.current++;
    draft.reset();
    setSending(false);
    setError(null);
  };
  const resetReply = () => {
    clearReply();
    replyTo.current = null;
  };

  // 关窗时两份草稿一起确认放弃；返回列表或切到别的对话只针对回复草稿
  const discardAnd = (next: () => void) => {
    const scope = confirm;
    setConfirm(null);
    setNextThread(null);
    if (scope === "close") {
      if (discardCompose) resetCompose();
      if (discardReply) resetReply();
    } else resetReply();
    next();
  };

  const back = () => {
    if (discardReply) setConfirm("back");
    else discardAnd(() => setView({ name: "inbox" }));
  };

  const capture = async (source?: FeedbackCaptureSource) => {
    setError(null);
    try {
      const target = source ?? (await listCaptureSources())[0];
      if (!target) throw new FeedbackHostError("FEEDBACK_NO_CAPTURE_SOURCE", "没有可截取的窗口");
      await addCaptures(
        [await captureWindow(target.id)],
        inThread(view) ? addReplyImage : addFormImage
      );
    } catch (cause) {
      setError({ kind: "cause", cause, fallback: "error.captureFallback" });
    }
  };

  const annotate = (id: string) => {
    setView(current => ({ name: "annotate", id, back: current }));
    void setFeedbackAnnotating(true);
  };
  const leaveAnnotate = () => {
    setView(current => (current.name === "annotate" ? current.back : { name: "form" }));
    void setFeedbackAnnotating(false);
  };

  const submit = async () => {
    const current = ++submission.current;
    setSending(true);
    setError(null);
    try {
      const { theme, mode } = useThemeStore.getState();
      const input = draft.toInput(`${theme} · ${mode}`);
      const result = await submitFeedback(input);
      if (current !== submission.current) return;
      // 发出去的内容不再留在草稿里：从「已发送」切去别的视图也不会把它带回来
      if (result.ok) {
        if (draft.resetSubmitted(input.clientRequestId) && viewRef.current.name === "form")
          setView({ name: "done" });
      } else setError({ kind: "response", response: result });
    } catch (cause) {
      if (current === submission.current)
        setError({ kind: "cause", cause, fallback: "error.send" });
    } finally {
      if (current === submission.current) setSending(false);
    }
  };

  const togglePin = () => {
    const next = !pinned;
    setPinned(next);
    void platform.window.setAlwaysOnTop(next);
  };

  const annotatingDraft = view.name === "annotate" && view.back.name === "thread" ? reply : draft;
  const annotating =
    view.name === "annotate"
      ? annotatingDraft.screenshots.find(shot => shot.id === view.id)
      : undefined;
  // 当前确认只针对回复草稿（返回列表、切到别的对话），还是也包含反馈草稿（关窗）
  const aboutReply = confirm === "back" || confirm === "switch" || !discardCompose;

  return (
    <div className={rootClass}>
      <AuxWindowTitlebar
        leading={
          annotating ? (
            <span className="text-tau-body text-ink-1 font-semibold">
              {feedbackTranslator.t("annotate.title")}
            </span>
          ) : (
            <Segmented
              className="app-region-no-drag"
              label={feedbackTranslator.t("window.switcher")}
              value={tab}
              onValueChange={next =>
                setView(next === "mine" ? { name: "inbox" } : { name: "form" })
              }
            >
              <Segmented.Item value="compose" label={feedbackTranslator.t("tab.compose")} />
              <Segmented.Item
                value="mine"
                label={
                  <>
                    {feedbackTranslator.t("tab.mine")}
                    {unread > 0 && (
                      <span
                        aria-label={feedbackText("inbox.unreadCount", { count: unread })}
                        className="bg-accent text-ink-inverse ml-1 grid h-4 min-w-[16px] place-items-center rounded-full px-[5px] text-[10.5px] leading-none font-semibold tabular-nums"
                      >
                        {unread.toLocaleString(locale)}
                      </span>
                    )}
                  </>
                }
              />
            </Segmented>
          )
        }
        actions={
          <Tooltip
            content={
              pinned ? feedbackTranslator.t("window.unpin") : feedbackTranslator.t("window.pin")
            }
          >
            <IconButton
              aria-label={
                pinned ? feedbackTranslator.t("window.unpin") : feedbackTranslator.t("window.pin")
              }
              onClick={togglePin}
            >
              {pinned ? <Pin size={15} className="text-accent-text" /> : <PinOff size={15} />}
            </IconButton>
          </Tooltip>
        }
      />
      {confirm && (
        <div
          role="alertdialog"
          className="border-line-1 shadow-card rounded-tau-md mx-5 mb-3 flex items-start gap-2.5 border px-3.5 py-3"
        >
          <CircleAlert size={16} className="text-warn mt-0.5 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="text-tau-body text-ink-1">
              {feedbackTranslator.t(aboutReply ? "reply.discardTitle" : "discard.title")}
            </p>
            <p className="text-tau-sm text-ink-2">
              {feedbackTranslator.t("discard.description", {
                images: feedbackText("discard.images", {
                  count: (aboutReply ? reply : draft).screenshots.length,
                }),
              })}
            </p>
          </div>
          <Button
            size="sm"
            onClick={() => {
              setConfirm(null);
              setNextThread(null);
            }}
          >
            {feedbackTranslator.t("discard.continue")}
          </Button>
          <Button
            size="sm"
            variant="danger-soft"
            onClick={() =>
              discardAnd(() => {
                if (confirm === "close") closeWindow();
                else if (confirm === "back") setView({ name: "inbox" });
                else if (nextThread) showThread(nextThread);
              })
            }
          >
            {feedbackTranslator.t("discard.action")}
          </Button>
        </div>
      )}
      {view.name === "done" ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-8 text-center">
          <span className="bg-ok-soft text-ok grid size-11 place-items-center rounded-full">
            <Check size={22} />
          </span>
          <h1 className="text-tau-title text-ink-1 font-semibold">
            {feedbackTranslator.t("done.title")}
          </h1>
          <p className="text-tau-sm text-ink-2">{feedbackTranslator.t("done.description")}</p>
          <div className="mt-3 flex gap-2">
            <Button onClick={() => setView({ name: "form" })}>
              {feedbackTranslator.t("done.another")}
            </Button>
            <Button variant="primary" onClick={requestClose}>
              {feedbackTranslator.t("action.close")}
            </Button>
          </div>
        </div>
      ) : annotating ? (
        <AnnotateView
          shot={annotating}
          onCancel={leaveAnnotate}
          onDone={annotations => {
            annotatingDraft.setAnnotations(annotating.id, annotations);
            leaveAnnotate();
          }}
        />
      ) : view.name === "inbox" ? (
        <FeedbackInbox syncing={syncing} onOpen={openThread} />
      ) : view.name === "thread" ? (
        thread ? (
          <FeedbackThread
            key={thread.id}
            item={thread}
            draft={reply}
            attachOpen={replyAttachOpen}
            onAttachOpenChange={setReplyAttachOpen}
            onBack={back}
            onCapture={source => void capture(source)}
            onAnnotate={annotate}
            onError={setError}
            issue={issue}
          />
        ) : (
          <div className="flex flex-1 flex-col">
            <div className="border-line-1 flex shrink-0 items-center gap-1.5 border-b py-1.5 pr-3.5 pl-2">
              <IconButton aria-label={feedbackTranslator.t("thread.back")} onClick={back}>
                <ChevronLeft size={15} />
              </IconButton>
            </div>
            <p className="text-tau-sm text-ink-3 grid flex-1 place-items-center px-8 text-center">
              {feedbackTranslator.t("thread.missing")}
            </p>
          </div>
        )
      ) : (
        <FeedbackForm
          draft={draft}
          sending={sending}
          error={error}
          onCapture={source => void capture(source)}
          onAnnotate={annotate}
          onError={setError}
          onSubmit={() => void submit()}
        />
      )}
      <ToastHost />
    </div>
  );
}
