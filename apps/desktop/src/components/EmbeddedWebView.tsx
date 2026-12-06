import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from "react";
import { on, off } from "@/electron";
import { WEB_DOCK_ESCAPE, WEB_DOCK_PARTITION } from "../../shared/web-dock";

interface EmbeddedWebViewElement extends HTMLWebViewElement {
  loadURL(url: string): Promise<void>;
  getWebContentsId(): number;
  reload(): void;
  stop(): void;
  goBack(): void;
  goForward(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
}

type WebviewEvent = Event & {
  url?: string;
  title?: string;
  isMainFrame?: boolean;
  errorCode?: number;
  errorDescription?: string;
  validatedURL?: string;
};

export interface EmbeddedWebViewFailure {
  message: string;
  url: string;
  errorCode: number;
}

export interface EmbeddedWebViewHistory {
  back: boolean;
  forward: boolean;
}

export interface EmbeddedWebViewHandle {
  loadURL(url: string): Promise<void>;
  reload(): void;
  stop(): void;
  goBack(): void;
  goForward(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  getWebContentsId(): number | null;
  focus(): void;
}

export interface EmbeddedWebViewProps {
  initialSrc: string;
  className?: string;
  onLoadingChange?: (loading: boolean) => void;
  onFailure?: (failure: EmbeddedWebViewFailure | null) => void;
  onTitleChange?: (title: string) => void;
  onURLChange?: (url: string) => void;
  onHistoryChange?: (history: EmbeddedWebViewHistory) => void;
  onReady?: () => void;
  onEscape?: () => void;
}

const ERR_ABORTED = -3;
const popupAttribute: Record<string, string> = { allowpopups: "" };

export const EmbeddedWebView = forwardRef<EmbeddedWebViewHandle, EmbeddedWebViewProps>(
  function EmbeddedWebView(
    {
      initialSrc,
      className,
      onLoadingChange,
      onFailure,
      onTitleChange,
      onURLChange,
      onHistoryChange,
      onReady,
      onEscape,
    },
    ref
  ) {
    const webview = useRef<EmbeddedWebViewElement | null>(null);
    const guestId = useRef<number | null>(null);
    const callbacks = useRef({
      onLoadingChange,
      onFailure,
      onTitleChange,
      onURLChange,
      onHistoryChange,
      onReady,
      onEscape,
    });
    callbacks.current = {
      onLoadingChange,
      onFailure,
      onTitleChange,
      onURLChange,
      onHistoryChange,
      onReady,
      onEscape,
    };
    const setWebview = useCallback((element: EmbeddedWebViewElement | null) => {
      webview.current = element;
      guestId.current = null;
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        loadURL: async url => {
          const element = webview.current;
          if (!element) throw new Error("网页视图尚未挂载");
          await element.loadURL(url);
        },
        reload: () => webview.current?.reload(),
        stop: () => webview.current?.stop(),
        goBack: () => webview.current?.goBack(),
        goForward: () => webview.current?.goForward(),
        canGoBack: () => webview.current?.canGoBack() ?? false,
        canGoForward: () => webview.current?.canGoForward() ?? false,
        getWebContentsId: () => guestId.current,
        focus: () => webview.current?.focus(),
      }),
      []
    );

    useEffect(() => {
      const element = webview.current;
      if (!element) return;
      const syncHistory = () => {
        callbacks.current.onHistoryChange?.({
          back: element.canGoBack(),
          forward: element.canGoForward(),
        });
      };
      const listeners: [string, (event: WebviewEvent) => void][] = [
        [
          "did-attach",
          () => {
            guestId.current = element.getWebContentsId();
          },
        ],
        [
          "dom-ready",
          () => {
            guestId.current = element.getWebContentsId();
            callbacks.current.onReady?.();
          },
        ],
        ["did-start-loading", () => callbacks.current.onLoadingChange?.(true)],
        ["did-stop-loading", () => callbacks.current.onLoadingChange?.(false)],
        [
          "did-fail-load",
          event => {
            if (!event.isMainFrame || event.errorCode === ERR_ABORTED) return;
            if (event.validatedURL) callbacks.current.onURLChange?.(event.validatedURL);
            callbacks.current.onFailure?.({
              message: event.errorDescription || "网页没有响应",
              url: event.validatedURL || "",
              errorCode: event.errorCode ?? 0,
            });
          },
        ],
        ["page-title-updated", event => callbacks.current.onTitleChange?.(event.title ?? "")],
        [
          "did-navigate",
          event => {
            if (event.url) callbacks.current.onURLChange?.(event.url);
            syncHistory();
          },
        ],
        [
          "did-navigate-in-page",
          event => {
            if (event.isMainFrame !== false && event.url)
              callbacks.current.onURLChange?.(event.url);
            syncHistory();
          },
        ],
      ];
      for (const [name, listener] of listeners)
        element.addEventListener(name, listener as EventListener);
      return () => {
        for (const [name, listener] of listeners)
          element.removeEventListener(name, listener as EventListener);
      };
    }, []);

    useEffect(() => {
      const handleEscape = (_event: unknown, sourceId: number) => {
        if (sourceId === guestId.current) callbacks.current.onEscape?.();
      };
      on(WEB_DOCK_ESCAPE, handleEscape);
      return () => off(WEB_DOCK_ESCAPE, handleEscape);
    }, []);

    return (
      <webview
        ref={setWebview}
        src={initialSrc}
        partition={WEB_DOCK_PARTITION}
        {...popupAttribute}
        className={className}
      />
    );
  }
);

export default EmbeddedWebView;
