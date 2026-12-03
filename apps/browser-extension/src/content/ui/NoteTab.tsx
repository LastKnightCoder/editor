import { useEffect, useRef } from "react";
import { useActionsI18n } from "../actions.i18n";
import { getPrimaryVideoSnapshot, seekPrimaryVideo } from "../page/media";
import { useCompanion } from "../state/store";
import { useController } from "./context";

/**
 * 页面笔记页签：嵌入扩展自己的笔记页（iframe）。Tau 编辑器在那个独立文档里运行——
 * 编辑器的选区读取与浮层都按普通页面工作，不受网页与 Shadow DOM 影响，也只在打开本页签时加载。
 * 在视频网页上同步当前主播放器的秒数给笔记页（用于一键插入时间戳），并响应笔记内点击时间戳就地 seek。
 */
export function NoteTab() {
  const { t } = useActionsI18n();
  const controller = useController();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  // 换页（SPA 路由）时地址随之变化，笔记页按新页面重新载入草稿
  const pageUrl = useCompanion(state => state.pageUrl);
  const src = controller.noteUrl(pageUrl);

  useEffect(() => {
    let targetOrigin = "";
    try {
      targetOrigin = new URL(src).origin;
    } catch {
      return;
    }
    if (
      !targetOrigin.startsWith("chrome-extension://") &&
      !targetOrigin.startsWith("moz-extension://")
    ) {
      return;
    }

    const flushes = new Map<
      string,
      { resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
    >();
    const unregisterFlusher = controller.registerNoteFlusher(
      () =>
        new Promise<void>((resolve, reject) => {
          const id = crypto.randomUUID();
          const target = iframeRef.current?.contentWindow;
          if (!target) return resolve();
          const timer = setTimeout(() => {
            flushes.delete(id);
            reject(new Error("页面笔记保存尚未完成，请重试"));
          }, 5000);
          flushes.set(id, { resolve, reject, timer });
          target.postMessage({ type: "tau:note-flush", id }, targetOrigin);
        })
    );

    const pushState = () => {
      const targetWindow = iframeRef.current?.contentWindow;
      if (!targetWindow) return;
      const snap = getPrimaryVideoSnapshot(document);
      targetWindow.postMessage(
        {
          type: "tau:video-state",
          present: snap.present,
          currentTime: snap.currentTime,
          duration: snap.duration,
        },
        targetOrigin
      );
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== targetOrigin || event.source !== iframeRef.current?.contentWindow)
        return;
      const data = event.data as {
        type?: string;
        seconds?: unknown;
        id?: string;
        error?: string;
      } | null;
      if (data?.type === "tau:note-flushed" && data.id) {
        const pending = flushes.get(data.id);
        if (!pending) return;
        flushes.delete(data.id);
        clearTimeout(pending.timer);
        if (data.error) pending.reject(new Error(data.error));
        else pending.resolve();
        return;
      }
      if (data?.type === "tau:video-seek" && typeof data.seconds === "number") {
        seekPrimaryVideo(document, data.seconds);
        pushState();
      } else if (data?.type === "tau:video-ping") {
        pushState();
      }
    };

    window.addEventListener("message", onMessage);
    pushState();
    const timer = setInterval(pushState, 1000);
    return () => {
      unregisterFlusher();
      for (const pending of flushes.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error("页面已切换，请重新操作"));
      }
      flushes.clear();
      clearInterval(timer);
      window.removeEventListener("message", onMessage);
    };
  }, [src, controller]);

  return (
    <iframe
      ref={iframeRef}
      title={t("note.page")}
      src={src}
      className="min-h-0 w-full flex-1 border-0 bg-transparent"
    />
  );
}
