/**
 * 右栏网页：独立分区的 <webview>（不带应用 preload，主进程 web-dock-guest 强制沙箱与 http(s)）。
 * 每个栈项一个实例：放大 / 收回只换外框尺寸，被盖住时保持挂载（数量与时长超限才收回），页内状态不丢；
 * 当前地址与标题回写栈项，被收回后再回来按它重建。
 * 栏头：返回栈里下面的视图、站内后退前进、标题与实际域名、在浏览器中打开、放大、关闭。
 */

import { useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Globe,
  Lock,
  Maximize2,
  Minimize2,
  RotateCw,
  WifiOff,
  X,
} from "lucide-react";
import { Button, IconButton, cn, toast } from "@tau/ui";
import type { AssistViewProps } from "@/app/assistViews";
import { useShellStore } from "@/app/shellStore";
import { openExternal } from "@/commands";
import { useOverlayDismiss, usePage } from "@/page/PageProvider";
import EmbeddedWebView, {
  type EmbeddedWebViewFailure,
  type EmbeddedWebViewHandle,
  type EmbeddedWebViewHistory,
} from "@/components/EmbeddedWebView";
import type { WebDockParams } from "../openInDock";

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function WebDock({ open, onClose, back, entry, update }: AssistViewProps) {
  const request = entry.params as WebDockParams | undefined;
  const expanded = useShellStore(s => s.assistExpanded);
  const setExpanded = useShellStore(s => s.setAssistExpanded);
  const webview = useRef<EmbeddedWebViewHandle | null>(null);
  const ready = useRef(false);
  const pendingUrl = useRef<string | null>(null);
  const [src] = useState(() => request?.url ?? "about:blank");
  const [url, setUrl] = useState(src);
  const [title, setTitle] = useState("");
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<EmbeddedWebViewFailure | null>(null);
  const [history, setHistory] = useState<EmbeddedWebViewHistory>({ back: false, forward: false });

  // 栏内再次打开链接：同一个网页实例换地址（首个地址由 src 装载）
  const loadedRevision = useRef(entry.revision);
  const nextUrl = request?.url;
  useEffect(() => {
    if (!nextUrl || entry.revision === loadedRevision.current) return;
    loadedRevision.current = entry.revision;
    setUrl(nextUrl);
    setTitle("");
    setFailure(null);
    if (ready.current) void webview.current?.loadURL(nextUrl).catch(() => undefined);
    else pendingUrl.current = nextUrl;
  }, [entry.revision, nextUrl]);

  // 当前地址与标题回写栈项：返回按钮显示网页标题，收回后重建回到这一页
  const updateEntry = useRef(update);
  updateEntry.current = update;
  useEffect(() => {
    updateEntry.current({ params: { url } satisfies WebDockParams, label: title || hostOf(url) });
  }, [url, title]);

  useOverlayDismiss(() => setExpanded(false), open && expanded);
  const { dismissTopOverlay } = usePage();

  const host = hostOf(url);
  const secure = url.startsWith("https:");
  const openInBrowser = () => void openExternal(url).catch(() => toast.error("打开链接失败"));
  const retry = () => {
    setFailure(null);
    if (ready.current) void webview.current?.loadURL(url).catch(() => undefined);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 flex-none items-center gap-0.5 pr-2 pl-2">
        {back && (
          <Button
            variant="ghost"
            size="sm"
            icon={ChevronLeft}
            title={`返回${back.label}`}
            onClick={back.go}
            className="mr-1 max-w-[9rem] flex-none px-2"
          >
            <span className="truncate">{back.label}</span>
          </Button>
        )}
        <IconButton
          title="网页后退"
          aria-label="网页后退"
          className="size-7"
          disabled={!history.back}
          onClick={() => webview.current?.goBack()}
        >
          <ChevronLeft size={16} strokeWidth={1.75} />
        </IconButton>
        <IconButton
          title="网页前进"
          aria-label="网页前进"
          className="size-7"
          disabled={!history.forward}
          onClick={() => webview.current?.goForward()}
        >
          <ChevronRight size={16} strokeWidth={1.75} />
        </IconButton>
        <div className="flex min-w-0 flex-1 flex-col px-1.5 leading-tight" title={url}>
          <span className="text-tau-sm text-ink-1 truncate font-medium">
            {title || (loading ? "正在打开…" : host)}
          </span>
          <span className="text-tau-tiny text-ink-3 flex min-w-0 items-center gap-1">
            {secure ? (
              <Lock size={10} strokeWidth={2} className="flex-none" />
            ) : (
              <Globe size={10} strokeWidth={2} className="flex-none" />
            )}
            <span className="truncate">{host}</span>
          </span>
        </div>
        <IconButton
          title="在浏览器中打开"
          aria-label="在浏览器中打开"
          className="size-7"
          onClick={openInBrowser}
        >
          <ExternalLink size={15} strokeWidth={1.75} />
        </IconButton>
        <IconButton
          title={expanded ? "收回右栏 (Esc)" : "放大"}
          aria-label={expanded ? "收回右栏" : "放大"}
          className="size-7"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? (
            <Minimize2 size={15} strokeWidth={1.75} />
          ) : (
            <Maximize2 size={15} strokeWidth={1.75} />
          )}
        </IconButton>
        <IconButton title="关闭右栏" aria-label="关闭右栏" className="size-7" onClick={onClose}>
          <X size={16} strokeWidth={1.75} />
        </IconButton>
      </div>
      <div className="rounded-tau-md relative mx-2 mb-2 min-h-0 flex-1 overflow-hidden">
        {loading && !failure && (
          <div className="absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden" aria-hidden>
            <i className="bg-accent animate-progress-flow absolute inset-y-0 block w-1/3 rounded-full" />
          </div>
        )}
        <EmbeddedWebView
          ref={webview}
          initialSrc={src}
          onLoadingChange={loading => {
            setLoading(loading);
            if (loading) setFailure(null);
          }}
          onFailure={setFailure}
          onTitleChange={setTitle}
          onURLChange={setUrl}
          onHistoryChange={setHistory}
          onReady={() => {
            ready.current = true;
            const pending = pendingUrl.current;
            pendingUrl.current = null;
            if (pending) void webview.current?.loadURL(pending).catch(() => undefined);
          }}
          onEscape={() => {
            if (open && expanded) dismissTopOverlay();
          }}
          className={cn("h-full w-full", failure && "invisible")}
        />
        {failure && (
          <div
            role="alert"
            className="bg-surface text-ink-2 absolute inset-0 flex flex-col items-center justify-center gap-2 px-6 text-center"
          >
            <span className="bg-hover text-ink-3 rounded-tau-md mb-1 grid size-10 place-items-center">
              <WifiOff size={18} strokeWidth={1.75} />
            </span>
            <span className="text-tau-body text-ink-1 font-medium">无法打开 {host}</span>
            <span className="text-tau-meta">{failure.message}</span>
            <div className="mt-2 flex gap-2">
              <Button size="sm" icon={RotateCw} onClick={retry}>
                重试
              </Button>
              <Button size="sm" variant="ghost" icon={ExternalLink} onClick={openInBrowser}>
                在浏览器中打开
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
