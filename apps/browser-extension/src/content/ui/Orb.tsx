import { useActionsI18n } from "../actions.i18n";
import { useRef, useState } from "react";
import {
  BookmarkCheck,
  BookmarkPlus,
  Highlighter,
  NotebookPen,
  Play,
  Sparkles,
} from "lucide-react";
import { COMPANION_METHODS } from "@tau/shared/browser-companion";
import { cn } from "@tau/ui";
import { hostSupportsMethod } from "../../shared/compat";
import { detectVideoPlatform } from "../../shared/media";
import { useCompanion } from "../state/store";
import { useController } from "./context";

const ORB = 36;
const DRAG_THRESHOLD = 4;

const STATUS_DOT: Record<string, string> = {
  ready: "bg-ok",
  pairing: "bg-warn",
  connecting: "bg-warn",
  launching: "bg-warn",
};

/**
 * 悬浮球：贴在视口边缘的半圆把手（不是右下角圆钮），常态一半藏在视口外。
 * 悬停整颗滑出并竖向展开快捷动作；单击开关面板；沿边上下拖动，拖过视口中线换边，位置按站点记住。
 */
export function Orb() {
  const { t } = useActionsI18n();
  const controller = useController();
  const side = useCompanion(state => state.side);
  const ratio = useCompanion(state => state.orbRatio);
  const panelOpen = useCompanion(state => state.panelOpen);
  const statusObj = useCompanion(state => state.status);
  const status = statusObj.state;
  const count = useCompanion(state => state.annotations.length);
  const pageUrl = useCompanion(state => state.pageUrl);
  const isVideoPage =
    detectVideoPlatform(pageUrl || location.href) !== null &&
    (status !== "ready" || hostSupportsMethod(statusObj, COMPANION_METHODS.videoInspect));
  const archived = useCompanion(state =>
    Boolean(state.clip.lastArchive || state.clip.targets?.archives.length)
  );
  const [drag, setDrag] = useState<{ top: number; side: "left" | "right" } | null>(null);
  const start = useRef<{ x: number; y: number; top: number; moved: boolean } | null>(null);
  const actionCount = isVideoPage ? 5 : 4;
  const menuHeight = actionCount * 30 + (actionCount - 1) * 2 + 8;
  const actionsBelow = innerHeight < menuHeight + ORB + 44;
  const clampTop = (value: number) =>
    Math.max(
      actionsBelow ? ORB : menuHeight + 36,
      Math.min(actionsBelow ? innerHeight - menuHeight - 36 : innerHeight - ORB, value)
    );
  const top = clampTop(drag?.top ?? ratio * innerHeight);
  const edge = drag?.side ?? side;

  return (
    // 悬停判定挂在不动的外层：外层只盖住收起时露出的半颗球，滑出的位移只作用在内层，
    // 否则球滑走后指针落在它与视口边缘之间，悬停失效又滑回，来回抖动
    <div
      className={cn("group fixed z-30 h-9 w-[18px]", edge === "right" ? "right-0" : "left-0")}
      style={{ top: top - ORB / 2 }}
    >
      {/* 悬停热区：从视口边缘一直盖到滑出后的球外侧，并向上覆盖快捷动作列 */}
      <div
        className={cn(
          "absolute hidden w-14 group-hover:block",
          actionsBelow ? "top-0" : "bottom-0",
          edge === "right" ? "right-0" : "left-0"
        )}
        style={{ height: menuHeight + 46 }}
      />
      <div
        className={cn(
          "absolute top-0 size-9 transition-transform duration-300 ease-tau-out",
          edge === "right" ? "right-0" : "left-0",
          drag ? "transition-none" : "",
          panelOpen
            ? edge === "right"
              ? "-translate-x-3"
              : "translate-x-3"
            : edge === "right"
              ? "translate-x-1/2 group-hover:-translate-x-3"
              : "-translate-x-1/2 group-hover:translate-x-3"
        )}
      >
        {!drag && (
          <div
            className={cn(
              "bg-surface shadow-float pointer-events-none absolute left-1/2 flex -translate-x-1/2 flex-col gap-0.5 rounded-full p-1 opacity-0 transition-opacity duration-150 group-hover:pointer-events-auto group-hover:opacity-100",
              actionsBelow ? "top-[46px]" : "bottom-[46px]"
            )}
            style={{
              maxHeight: Math.max(30, innerHeight - ORB - 28),
              overflowY: actionsBelow ? "auto" : undefined,
            }}
          >
            {isVideoPage && (
              <QuickAction
                label={t("handoff.videoShort")}
                side={edge}
                onClick={() => controller.openVideoHandoff()}
              >
                <Play size={15} strokeWidth={1.8} className="text-accent-text" />
              </QuickAction>
            )}
            <QuickAction
              label={archived ? t("orb.clipped") : t("orb.clip")}
              side={edge}
              onClick={() => controller.openClip()}
            >
              {archived ? (
                <BookmarkCheck size={15} strokeWidth={1.9} className="text-ok" />
              ) : (
                <BookmarkPlus size={15} strokeWidth={1.8} />
              )}
            </QuickAction>
            <QuickAction
              label={t("orb.ask")}
              hint="⌥J"
              side={edge}
              onClick={() => controller.openPanel("chat")}
            >
              <Sparkles size={15} strokeWidth={1.8} />
            </QuickAction>
            <QuickAction
              label={t("orb.annotations")}
              side={edge}
              onClick={() => controller.openPanel("annotations")}
            >
              <Highlighter size={15} strokeWidth={1.8} />
            </QuickAction>
            <QuickAction
              label={t("note.page")}
              side={edge}
              onClick={() => controller.openPanel("note")}
            >
              <NotebookPen size={15} strokeWidth={1.8} />
            </QuickAction>
          </div>
        )}
        <button
          type="button"
          aria-label={panelOpen ? t("orb.close") : t("orb.open")}
          className={cn(
            "bg-surface shadow-lift text-accent-text relative grid size-9 cursor-grab place-items-center rounded-full font-serif text-[19px] font-semibold italic leading-none touch-none",
            panelOpen ? "ring-accent ring-[1.5px]" : "ring-line-1 ring-1",
            drag && "cursor-grabbing"
          )}
          onPointerDown={event => {
            start.current = { x: event.clientX, y: event.clientY, top, moved: false };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            const origin = start.current;
            if (!origin) return;
            if (
              !origin.moved &&
              Math.hypot(event.clientX - origin.x, event.clientY - origin.y) < DRAG_THRESHOLD
            )
              return;
            origin.moved = true;
            setDrag({
              top: clampTop(origin.top + event.clientY - origin.y),
              side: event.clientX < innerWidth / 2 ? "left" : "right",
            });
          }}
          onPointerUp={() => {
            const origin = start.current;
            start.current = null;
            if (origin?.moved && drag) {
              controller.saveOrbPosition(drag.side, drag.top / innerHeight);
              setDrag(null);
              return;
            }
            setDrag(null);
            controller.togglePanel();
          }}
        >
          τ
          <span
            className={cn(
              "ring-surface absolute -bottom-px -right-px size-2.5 rounded-full ring-2",
              STATUS_DOT[status] ?? "bg-ink-3"
            )}
          />
          {count > 0 && (
            <span className="bg-accent text-ink-inverse absolute -top-1.5 -left-1.5 h-4 min-w-4 rounded-full px-1 text-center font-sans text-[10px] leading-4 font-semibold not-italic">
              {count}
            </span>
          )}
        </button>
      </div>
    </div>
  );
}

function QuickAction({
  label,
  hint,
  side,
  onClick,
  children,
}: {
  label: string;
  hint?: string;
  side: "left" | "right";
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="text-ink-2 hover:bg-hover hover:text-ink-1 group/action relative grid size-[30px] place-items-center rounded-full"
    >
      {children}
      <span
        className={cn(
          "bg-ink-1 text-surface text-tau-sm pointer-events-none absolute top-1/2 -translate-y-1/2 whitespace-nowrap rounded-md px-2 py-1 opacity-0 transition-opacity duration-100 group-hover/action:opacity-100",
          side === "right" ? "right-10" : "left-10"
        )}
      >
        {label}
        {hint && <span className="ml-1.5 font-mono text-[11px] opacity-60">{hint}</span>}
      </span>
    </button>
  );
}
