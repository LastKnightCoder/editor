import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  BellOff,
  BookmarkCheck,
  BookmarkPlus,
  Check,
  EyeOff,
  FileText,
  Library,
  Link2Off,
  MoreHorizontal,
  MousePointerClick,
  Pin,
  Play,
  RotateCcw,
  X,
} from "lucide-react";
import { COMPANION_METHODS, inspectWebPageUrl } from "@tau/shared/browser-companion";
import { cn, IconButton } from "@tau/ui";
import { hostSupportsMethod } from "../../shared/compat";
import { detectVideoPlatform } from "../../shared/media";
import { findAcademicPdfMeta } from "../page/media";
import { useCompanion, type PanelTab } from "../state/store";
import { useController, useEscLayer } from "./context";
import { ChatTab } from "./ChatTab";
import { AnnotationsTab } from "./AnnotationsTab";
import { NoteTab } from "./NoteTab";
import { ClipView } from "./ClipView";
import { PdfHandoffView, VideoHandoffView } from "./HandoffViews";
import { SessionNav } from "./SessionNav";
import { useConnectionI18n } from "../i18n";
import { useActionsI18n } from "../actions.i18n";

const DEFAULT_WIDTH = 400;
const MIN_WIDTH = 340;
const MAX_WIDTH = 720;
const MIN_HEIGHT = 420;

interface Frame {
  left: number;
  top: number;
  width: number;
  height: number;
}

const STATUS_DOT: Record<string, string> = {
  ready: "bg-ok",
  pairing: "bg-warn",
  connecting: "bg-warn",
  launching: "bg-warn",
};
const TABS: PanelTab[] = ["chat", "annotations", "note"];

/** 默认位置：贴着悬浮球那一侧，底边与球对齐 */
const defaultFrame = (side: "left" | "right", orbRatio: number): Frame => {
  const height = Math.min(640, innerHeight - 96);
  const top = Math.max(
    16,
    Math.min(innerHeight - height - 16, orbRatio * innerHeight + 18 - height)
  );
  const width = Math.min(DEFAULT_WIDTH, innerWidth - 96);
  return { left: side === "right" ? innerWidth - width - 64 : 64, top, width, height };
};

/** 浮窗面板：可拖可缩放，页签 对话 / 标注 / 笔记；Esc 关闭 */
export function Panel() {
  const { t, locale } = useConnectionI18n();
  const { t: ta } = useActionsI18n();
  const controller = useController();
  const open = useCompanion(state => state.panelOpen);
  const clipOpen = useCompanion(state => state.clip.open);
  const handoffView = useCompanion(state => state.handoffView);
  const archived = useCompanion(state =>
    Boolean(state.clip.lastArchive || state.clip.targets?.archives.length)
  );
  const tab = useCompanion(state => state.tab);
  const side = useCompanion(state => state.side);
  const orbRatio = useCompanion(state => state.orbRatio);
  const statusObj = useCompanion(state => state.status);
  const status = statusObj.state;
  const canPdfHandoff =
    status !== "ready" || hostSupportsMethod(statusObj, COMPANION_METHODS.pdfInspect);
  const canVideoHandoff =
    status !== "ready" || hostSupportsMethod(statusObj, COMPANION_METHODS.videoInspect);
  const count = useCompanion(state => state.annotations.length);
  const pageUrl = useCompanion(state => state.pageUrl);
  const hiddenOnSite = useCompanion(state => state.hiddenOnSite);
  const muteSelection = useCompanion(state => state.muteSelection);
  useCompanion(state => state.layoutVersion);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [menu, setMenu] = useState(false);
  const [urlDetailOpen, setUrlDetailOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const urlInfo = useMemo(() => inspectWebPageUrl(pageUrl || location.href), [pageUrl]);
  const strippedCount = urlInfo?.stripped.length ?? 0;
  const academicPdf = findAcademicPdfMeta(document);
  const videoPlatform = useMemo(() => detectVideoPlatform(pageUrl || location.href), [pageUrl]);
  const showPdfStrip = Boolean(academicPdf && canPdfHandoff);
  const showVideoStrip = !showPdfStrip && videoPlatform !== null && canVideoHandoff;
  const videoBannerText =
    videoPlatform === "bilibili"
      ? ta("handoff.videoPlatformBanner", { platform: "Bilibili" })
      : videoPlatform === "youtube"
        ? ta("handoff.videoPlatformBanner", { platform: "YouTube" })
        : ta("handoff.videoBanner");

  useEffect(() => {
    setUrlDetailOpen(false);
  }, [pageUrl]);

  useEscLayer(open && !clipOpen && !handoffView, () =>
    menu ? setMenu(false) : urlDetailOpen ? setUrlDetailOpen(false) : controller.closePanel()
  );

  // 未固定时切到别的标签页就收起
  useEffect(() => {
    if (!open || pinned) return;
    const onHidden = () => document.visibilityState === "hidden" && controller.closePanel();
    document.addEventListener("visibilitychange", onHidden);
    return () => document.removeEventListener("visibilitychange", onHidden);
  }, [open, pinned, controller]);

  if (!open) return null;
  const current = frame ?? defaultFrame(side, orbRatio);
  const statusInfo = {
    label:
      status === "ready" ||
      status === "pairing" ||
      status === "connecting" ||
      status === "launching"
        ? t(`status.${status}`)
        : t("status.offline"),
    dot: STATUS_DOT[status] ?? "bg-ink-3",
  };

  const startDrag = (event: React.PointerEvent) => {
    if ((event.target as Element).closest("button")) return;
    const origin = { x: event.clientX, y: event.clientY, frame: current };
    const move = (moveEvent: PointerEvent) =>
      setFrame({
        ...origin.frame,
        left: Math.max(
          8,
          Math.min(
            innerWidth - origin.frame.width - 8,
            origin.frame.left + moveEvent.clientX - origin.x
          )
        ),
        top: Math.max(
          8,
          Math.min(innerHeight - 60, origin.frame.top + moveEvent.clientY - origin.y)
        ),
      });
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };

  const startResize = (event: React.PointerEvent) => {
    event.preventDefault();
    const origin = { x: event.clientX, y: event.clientY, frame: current };
    const right = origin.frame.left + origin.frame.width;
    const move = (moveEvent: PointerEvent) => {
      const width = Math.max(
        MIN_WIDTH,
        Math.min(MAX_WIDTH, origin.frame.width - (moveEvent.clientX - origin.x))
      );
      const height = Math.max(
        MIN_HEIGHT,
        Math.min(
          innerHeight - origin.frame.top - 8,
          origin.frame.height + moveEvent.clientY - origin.y
        )
      );
      setFrame({ left: right - width, top: origin.frame.top, width, height });
    };
    const up = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  };

  return (
    <section
      ref={panelRef}
      aria-label={t("panel.name")}
      className="bg-surface shadow-paper animate-tau-panel rounded-tau-lg fixed z-[35] flex flex-col overflow-hidden"
      style={current}
    >
      {clipOpen ? (
        <ClipView onStartDrag={startDrag} />
      ) : handoffView === "pdf" ? (
        <PdfHandoffView key={pageUrl} onStartDrag={startDrag} />
      ) : handoffView === "video" ? (
        <VideoHandoffView key={pageUrl} onStartDrag={startDrag} />
      ) : (
        <>
          <header
            className="flex cursor-move items-center gap-2.5 pt-3 pr-2.5 pb-2.5 pl-3.5 select-none"
            onPointerDown={startDrag}
          >
            <SiteIcon statusDot={statusInfo.dot} statusLabel={statusInfo.label} />
            <div className="min-w-0 flex-1">
              <b className="text-tau-body-lg text-ink-1 block truncate leading-snug font-semibold">
                {document.title || location.hostname}
              </b>
              <small className="text-tau-micro text-ink-3 mt-0.5 flex min-w-0 items-center gap-1.5 overflow-hidden">
                <span className="min-w-0 truncate">{location.hostname}</span>
                {status !== "ready" && (
                  <>
                    <span aria-hidden className="flex-none">
                      ·
                    </span>
                    <span
                      className={cn(
                        "flex-none font-medium",
                        status === "pairing" || status === "connecting" || status === "launching"
                          ? "text-warn"
                          : "text-ink-2"
                      )}
                    >
                      {statusInfo.label}
                    </span>
                  </>
                )}
                {strippedCount > 0 && (
                  <button
                    type="button"
                    aria-expanded={urlDetailOpen}
                    title={t("url.stripped", { count: strippedCount })}
                    onClick={() => setUrlDetailOpen(value => !value)}
                    className={cn(
                      "text-tau-tiny inline-flex flex-none items-center gap-1 rounded-full px-1.5 py-px transition-colors",
                      urlDetailOpen
                        ? "bg-press text-ink-1"
                        : "bg-hover text-ink-2 hover:bg-press hover:text-ink-1"
                    )}
                  >
                    <Link2Off size={10.5} strokeWidth={2} className="flex-none" />
                    <span>{t("url.strippedShort", { count: strippedCount })}</span>
                  </button>
                )}
              </small>
            </div>
            <div className="flex flex-none items-center gap-0.5">
              <IconButton
                aria-label={archived ? ta("orb.clipped") : ta("orb.clip")}
                title={archived ? ta("orb.clipped") : ta("orb.clip")}
                className={cn("size-7", archived && "bg-ok-soft text-ok")}
                onClick={() => controller.openClip()}
              >
                {archived ? (
                  <BookmarkCheck size={15} strokeWidth={1.9} />
                ) : (
                  <BookmarkPlus size={15} strokeWidth={1.8} />
                )}
              </IconButton>
              <span aria-hidden className="bg-line-1 mx-1 h-3.5 w-px flex-none" />
              <IconButton
                aria-label={pinned ? t("panel.unpin") : t("panel.pinHint")}
                title={pinned ? t("panel.pinned") : t("panel.pin")}
                className={cn("size-7", pinned && "bg-accent-soft text-accent-text")}
                onClick={() => setPinned(value => !value)}
              >
                <Pin size={15} strokeWidth={1.8} />
              </IconButton>
              <div className="relative">
                <IconButton
                  aria-label={t("panel.more")}
                  className="size-7"
                  onClick={() => setMenu(value => !value)}
                >
                  <MoreHorizontal size={16} strokeWidth={1.8} />
                </IconButton>
                {menu && (
                  <div
                    role="menu"
                    className="bg-surface shadow-float rounded-tau-md absolute top-9 right-0 z-10 min-w-[228px] p-1"
                  >
                    <MenuItem
                      icon={Library}
                      onClick={() => {
                        setMenu(false);
                        controller.openLibrary();
                      }}
                    >
                      {t("panel.library")}
                    </MenuItem>
                    <div className="bg-line-1 my-1 h-px" />
                    <div className="text-tau-micro text-ink-3 truncate px-2 py-1">
                      {t("panel.siteSection", { site: location.hostname || "local" })}
                    </div>
                    <MenuItem
                      icon={EyeOff}
                      checked={hiddenOnSite}
                      onClick={() => {
                        void controller.setSitePref({ hideOrb: !hiddenOnSite });
                      }}
                    >
                      {t("panel.hideOrb")}
                    </MenuItem>
                    <MenuItem
                      icon={MousePointerClick}
                      checked={muteSelection}
                      onClick={() => {
                        void controller.setSitePref({ muteSelection: !muteSelection });
                      }}
                    >
                      {t("panel.muteSelection")}
                    </MenuItem>
                    <MenuItem
                      icon={BellOff}
                      onClick={() => {
                        setMenu(false);
                        void controller.toggleSiteDnd();
                      }}
                    >
                      {hiddenOnSite && muteSelection ? t("panel.restoreSite") : t("panel.siteDnd")}
                    </MenuItem>
                    <div className="bg-line-1 my-1 h-px" />
                    <MenuItem
                      icon={RotateCcw}
                      onClick={() => {
                        setMenu(false);
                        setFrame(null);
                      }}
                    >
                      {t("panel.reset")}
                    </MenuItem>
                  </div>
                )}
              </div>
              <IconButton
                aria-label={t("panel.close")}
                title={t("panel.closeEsc")}
                className="size-7"
                onClick={() => controller.closePanel()}
              >
                <X size={16} strokeWidth={1.8} />
              </IconButton>
            </div>
          </header>
          {urlDetailOpen && urlInfo && strippedCount > 0 && (
            <div className="bg-page border-line-1 rounded-tau-md mx-3.5 mb-2 border px-3 py-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-ink-1 font-medium">{t("url.normalizedTitle")}</span>
                <button
                  type="button"
                  onClick={() => setUrlDetailOpen(false)}
                  className="text-ink-3 hover:text-ink-1 text-[11px]"
                >
                  {t("url.collapse")}
                </button>
              </div>
              <p className="text-ink-2 mt-1 leading-relaxed">{t("url.normalizedHint")}</p>
              <div className="bg-surface text-ok mt-1.5 rounded px-2 py-1 font-mono text-[11px] break-all">
                {urlInfo.canonical}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1 font-mono text-[10px]">
                <span className="text-ink-3 font-sans">{t("url.ignoredParams")}</span>
                {urlInfo.stripped.map((param, index) => (
                  <span
                    key={`${param.key}-${index}`}
                    className="bg-danger-soft text-danger rounded px-1.5 py-0.5 line-through"
                  >
                    {param.key}
                    {param.value ? `=${param.value.slice(0, 24)}` : ""}
                  </span>
                ))}
              </div>
            </div>
          )}
          {(showPdfStrip || showVideoStrip) && (
            <div className="px-3.5 pb-2">
              <button
                type="button"
                title={showPdfStrip ? ta("handoff.pdfHint") : ta("handoff.videoHint")}
                onClick={() =>
                  showPdfStrip ? controller.openPdfHandoff() : controller.openVideoHandoff()
                }
                className="bg-accent-soft/65 border-accent/20 hover:bg-accent-soft text-tau-sm flex h-8 w-full items-center gap-2 rounded-[10px] border px-2.5 text-left transition-colors"
              >
                {showPdfStrip ? (
                  <FileText size={13} strokeWidth={1.9} className="text-accent-text flex-none" />
                ) : (
                  <Play size={13} strokeWidth={1.9} className="text-accent-text flex-none" />
                )}
                <span className="text-ink-2 min-w-0 flex-1 truncate">
                  {showPdfStrip ? ta("handoff.pdfBanner") : videoBannerText}
                </span>
                <span className="text-accent-text inline-flex flex-none items-center gap-0.5 font-medium">
                  <span>{showPdfStrip ? ta("handoff.pdfShort") : ta("handoff.videoShort")}</span>
                  <ArrowRight size={12} strokeWidth={2} />
                </span>
              </button>
            </div>
          )}
          <nav
            className="border-line-2 relative flex items-center gap-4 border-b px-4"
            aria-label={t("panel.tabs")}
          >
            {TABS.map(item => (
              <button
                key={item}
                type="button"
                aria-current={tab === item}
                onClick={() => controller.setTab(item)}
                className={cn(
                  "relative inline-flex h-[34px] flex-none items-center gap-1.5 whitespace-nowrap font-medium transition-colors",
                  tab === item ? "text-ink-1" : "text-ink-3 hover:text-ink-2"
                )}
              >
                <span>{t(`tab.${item}`)}</span>
                {item === "annotations" && count > 0 && (
                  <span className="bg-hover text-ink-2 text-tau-tiny rounded-full px-1.5 leading-[17px] tabular-nums">
                    {count.toLocaleString(locale)}
                  </span>
                )}
                {tab === item && (
                  <span className="bg-accent absolute inset-x-0 bottom-0 h-[2px] rounded-t-full" />
                )}
              </button>
            ))}
            {tab === "chat" && status === "ready" && <SessionNav />}
          </nav>
          <div className="flex min-h-0 flex-1 flex-col">
            {tab === "chat" && <ChatTab />}
            {tab === "annotations" && <AnnotationsTab />}
            {tab === "note" && <NoteTab />}
          </div>
        </>
      )}
      <div
        aria-hidden
        onPointerDown={startResize}
        className="after:border-ink-3 absolute bottom-0 left-0 size-[18px] cursor-nesw-resize after:absolute after:bottom-[5px] after:left-[5px] after:size-[7px] after:rounded-bl-[3px] after:border-b-[1.5px] after:border-l-[1.5px] after:opacity-60"
      />
    </section>
  );
}

function SiteIcon({ statusDot, statusLabel }: { statusDot: string; statusLabel: string }) {
  const [failed, setFailed] = useState(false);
  const icon = document.querySelector<HTMLLinkElement>("link[rel~='icon']")?.href;
  return (
    <div className="relative flex-none" title={statusLabel}>
      {icon && !failed ? (
        <img
          src={icon}
          alt=""
          onError={() => setFailed(true)}
          className="size-7 rounded-lg object-contain"
        />
      ) : (
        <span className="bg-ink-1 text-surface grid size-7 place-items-center rounded-lg font-serif text-sm font-bold">
          {(location.hostname[0] ?? "·").toUpperCase()}
        </span>
      )}
      <span
        aria-label={statusLabel}
        className={cn(
          "ring-surface absolute -right-0.5 -bottom-0.5 size-[9px] rounded-full ring-2",
          statusDot
        )}
      />
    </div>
  );
}

function MenuItem({
  icon: Icon,
  checked,
  onClick,
  children,
}: {
  icon: typeof X;
  checked?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
      aria-checked={checked}
      onClick={onClick}
      className="text-ink-1 hover:bg-hover rounded-tau-sm flex h-[30px] w-full items-center gap-2 px-2 text-left"
    >
      <Icon size={15} strokeWidth={1.8} className="text-ink-2 flex-none" />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {checked !== undefined && (
        <Check
          size={14}
          strokeWidth={2}
          className={cn("flex-none", checked ? "text-accent-text opacity-100" : "opacity-0")}
        />
      )}
    </button>
  );
}
