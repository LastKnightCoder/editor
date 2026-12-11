/**
 * 创作模式左栏白板重建。结构与类名摘自 features/compose/components（ComposeBoard / IntentCard / ComposeCardAccessory）、
 * shared/whiteboard/components/Document（DocumentCard / DocumentPaper）与 packages/whiteboard 的 frame 默认样式。
 * 白板内容用板坐标摆放，view 决定可见区域（view.x/y 对准栏中心）；各元素的出现与状态由外部传入的进度驱动。
 */
import { Loader2, Pencil, Sparkles, X } from "lucide-react";
import { Button } from "@tau/ui";
import { DocCard, type DocState } from "./DocCard";
import type { ComposeFrame } from "../../mock/compose";

export { DocCard, type DocState };

export type BoardView = { x: number; y: number; zoom: number };

export type GatherStatus = { kind: "running"; text: string } | { kind: "done"; count: number };

export type IntentState = { open: number; text: string; caret: boolean; press: number };

/** frame 默认样式（packages/whiteboard/src/types/frame.ts） */
const FRAME_STYLE = { background: "rgba(59, 130, 246, 0.1)", border: "#3b82f6", radius: 8 };
const FRAME_TITLE = { height: 40, gap: 10 };

const INTENT_KINDS = ["卡片", "文章", "项目文档", "日记"];

export function ComposeBoard({
  frame,
  view,
  frames,
  frameAppear,
  docs,
  placeholder = 0,
  intent,
  status,
  statusOpacity = 0,
  controls = 0,
}: {
  /** 当前帧，用于转圈与亮起脉动 */
  frame: number;
  view: BoardView;
  frames: ComposeFrame[];
  frameAppear: number[];
  docs: Record<string, DocState>;
  /** 还没有素材板时的点阵占位背景 */
  placeholder?: number;
  intent?: IntentState;
  status?: GatherStatus;
  statusOpacity?: number;
  /** 右上角「意图 / 再找一些」 */
  controls?: number;
}) {
  return (
    <div className="relative size-full overflow-hidden">
      {placeholder > 0 && <div className="bg-page absolute inset-0 bg-[radial-gradient(var(--tau-line-1)_1px,transparent_1.2px)] [background-size:20px_20px]" style={{ opacity: placeholder }} />}
      <div className="absolute top-1/2 left-1/2 origin-top-left" style={{ transform: `scale(${view.zoom}) translate(${-view.x}px, ${-view.y}px)` }}>
        {frames.map((group, i) => (
          <FrameBox key={group.name} group={group} appear={frameAppear[i] ?? 0} />
        ))}
        {frames.flatMap(group =>
          group.items.map(doc => {
            const state = docs[doc.id];
            if (!state || state.appear <= 0) return null;
            return <DocCard key={doc.id} doc={doc} state={state} frame={frame} />;
          })
        )}
      </div>

      {controls > 0 && (
        <div className="absolute top-3 right-3 z-[6] flex items-center gap-1.5" style={{ opacity: controls }}>
          <span className="bg-surface shadow-card text-ink-2 grid size-[30px] place-items-center rounded-full">
            <Pencil className="size-3.5" strokeWidth={1.75} />
          </span>
          <span className="bg-surface shadow-card text-tau-meta text-accent-text inline-flex h-[30px] items-center gap-1.5 rounded-full px-3">
            <Sparkles className="size-3.5" strokeWidth={1.75} />
            再找一些
          </span>
        </div>
      )}

      {status && statusOpacity > 0 && (
        <div
          className="bg-surface shadow-float text-tau-meta text-ink-2 absolute top-3 left-1/2 z-[6] flex items-center gap-2 rounded-full py-1.5 pr-2 pl-3 whitespace-nowrap"
          style={{ opacity: statusOpacity, transform: `translateX(-50%) translateY(${(1 - statusOpacity) * -8}px)` }}
        >
          {status.kind === "running" ? (
            <>
              <Loader2 className="text-accent size-3.5" strokeWidth={1.75} style={{ transform: `rotate(${frame * 8}deg)` }} />
              {status.text}
              <span className="text-ink-3 ml-1">
                <X className="size-3.5" strokeWidth={1.75} />
              </span>
            </>
          ) : (
            <>
              <span className="bg-ok size-2 rounded-full" />
              {status.count} 份资料已摆上白板 · 不要的直接移走
              <span className="text-accent-text">撤销全部</span>
            </>
          )}
        </div>
      )}

      {intent && intent.open > 0 && <IntentCard intent={intent} />}
    </div>
  );
}

function FrameBox({ group, appear }: { group: ComposeFrame; appear: number }) {
  if (appear <= 0) return null;
  return (
    <div
      className="absolute"
      style={{
        left: group.x,
        top: group.y,
        width: group.width,
        height: group.height,
        opacity: Math.min(1, appear * 1.4),
        transform: `scale(${0.96 + 0.04 * appear})`,
        transformOrigin: "top left",
      }}
    >
      <div className="absolute inset-0" style={{ background: FRAME_STYLE.background, border: `2px solid ${FRAME_STYLE.border}`, borderRadius: FRAME_STYLE.radius }} />
      <div className="absolute left-0 flex items-center" style={{ top: -(FRAME_TITLE.height + FRAME_TITLE.gap), height: FRAME_TITLE.height }}>
        <span
          className="flex h-full w-fit min-w-5 items-center rounded-lg px-2 py-1 text-center text-sm font-medium select-none"
          style={{ background: FRAME_STYLE.border, color: "#ffffff", textShadow: "0 1px 1px rgba(0,0,0,0.25)" }}
        >
          {group.name}
        </span>
      </div>
    </div>
  );
}

/** 意图卡：只遮住白板栏 */
function IntentCard({ intent }: { intent: IntentState }) {
  const open = Math.min(1, intent.open);
  return (
    <div className="bg-overlay absolute inset-0 z-20 grid place-items-center p-6" style={{ opacity: open }}>
      <div className="bg-surface shadow-float rounded-tau-lg w-full max-w-[520px] px-[22px] pt-5 pb-4" style={{ transform: `translateY(${(1 - open) * 14}px) scale(${0.97 + 0.03 * open})` }}>
        <h3 className="text-ink-1 text-[16px] font-semibold">这篇想写什么？</h3>
        <p className="text-ink-3 text-tau-meta mt-1 mb-3.5">说说主题、想表达的观点或想回答的问题。我会从你的笔记里挑出相关的，分好组放到左边白板上。</p>
        <div className="border-accent bg-surface rounded-tau-sm flex w-full items-start gap-2 border p-2 shadow-[var(--tau-focus-ring)]">
          <div className="text-ink-1 min-h-[86px] min-w-0 flex-1 text-[13px] leading-[1.65]">
            {intent.text}
            {intent.caret && <i className="bg-ink-1 ml-px inline-block h-[1.1em] w-[1.5px] translate-y-[0.2em]" />}
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {INTENT_KINDS.map(label => (
            <span key={label} className="text-tau-meta bg-accent-soft text-accent-text inline-flex h-[26px] items-center rounded-full border border-transparent px-2.5">
              {label}
            </span>
          ))}
        </div>
        <div className="mt-4 flex items-center gap-2">
          <Button variant="ghost" size="sm">
            跳过，空白白板
          </Button>
          <div className="flex-1" />
          <Button variant="primary" icon={Sparkles} style={intent.press > 0 ? { filter: `brightness(${1 - 0.1 * intent.press})` } : undefined}>
            开始找资料
          </Button>
        </div>
      </div>
    </div>
  );
}
