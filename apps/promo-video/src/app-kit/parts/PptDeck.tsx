/**
 * Notebook 阅读区里打开的 PPT（NoteEditorView 的 isPPT 分支）：标题栏「生成过程」「AI 编辑」「⋯」，正文黑底上居中一页 16:9 幻灯片。
 * 幻灯片是代码画的「极简中性」风格（白底、黑白灰、留白与尺度对比），字号按幻灯片宽度算（cqw）。
 */
import type { CSSProperties } from "react";
import { History, MoreHorizontal, Sparkles } from "lucide-react";
import { Button } from "@tau/ui";
import { fonts } from "../../brand/tokens";
import { ease } from "../../brand/motion";
import { Pressed } from "./Dialog";
import { OUTPUT_ICON, StageHeader } from "./NotebookStage";
import type { PptPage } from "../../mock/notebook";

const INK = "#111111";
const MUTED = "#8c8c8c";
const LINE = "#e4e4e4";

/** 页内第 step 个元素在 build（0→n）时的出现进度 */
const part = (build: number, step: number) => Math.max(0, Math.min(1, build - step));
const rise = (t: number): CSSProperties => ({ opacity: t, transform: `translateY(${(1 - ease.out(t)) * 1.2}cqw)` });

function Arrow({ x1, x2, y }: { x1: number; x2: number; y: number }) {
  return (
    <g stroke={INK} strokeWidth={2.5} fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d={`M${x1} ${y} H${x2}`} />
      <path d={`M${x2 - 9} ${y - 7} L${x2} ${y} L${x2 - 9} ${y + 7}`} />
    </g>
  );
}

/** 流程图：几个步骤横排，箭头连起来，最后一条弧线回到第一步；build 0→steps+1 逐个画出 */
function Flow({ steps, loop, build }: { steps: string[]; loop: string; build: number }) {
  const w = 190;
  const gap = 56;
  const total = steps.length * w + (steps.length - 1) * gap;
  const left = (1000 - total) / 2;
  const back = part(build, steps.length);
  return (
    <div className="flex flex-col items-center">
      <svg viewBox="0 0 1000 300" className="w-full overflow-visible">
        {steps.map((step, i) => {
          const x = left + i * (w + gap);
          const t = part(build, i);
          return (
            <g key={step} opacity={t} transform={`translate(0 ${(1 - ease.out(t)) * 14})`}>
              <rect x={x} y={70} width={w} height={96} rx={14} fill={i === 0 ? INK : "#fff"} stroke={INK} strokeWidth={2.5} />
              <text x={x + w / 2} y={127} textAnchor="middle" fontSize={27} fontWeight={600} fill={i === 0 ? "#fff" : INK}>
                {step}
              </text>
              {i > 0 && <Arrow x1={x - gap + 8} x2={x - 8} y={118} />}
            </g>
          );
        })}
        <g opacity={back}>
          <path
            d={`M${left + total - w / 2} 172 C ${left + total - w / 2} 262, ${left + w / 2} 262, ${left + w / 2} 180`}
            fill="none"
            stroke={MUTED}
            strokeWidth={2.5}
            strokeDasharray="8 8"
            strokeDashoffset={(1 - back) * 40}
          />
          <path d={`M${left + w / 2 - 8} 188 L${left + w / 2} 176 L${left + w / 2 + 8} 188`} fill="none" stroke={MUTED} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
        </g>
      </svg>
      <div style={{ ...rise(back), fontSize: "1.9cqw", color: MUTED, marginTop: "-1cqw" }}>{loop}</div>
    </div>
  );
}

/** 一页幻灯片；build 是页内元素的出现进度（缺省全部出齐） */
export function PptSlide({ page, index, total, build = 99 }: { page: PptPage; index: number; total: number; build?: number }) {
  const head = (
    <div style={{ fontSize: "3.4cqw", fontWeight: 700, letterSpacing: "-0.01em" }} className="shrink-0">
      {page.title}
    </div>
  );
  let body;
  if (page.layout === "cover") {
    body = (
      <div className="flex flex-1 flex-col justify-center">
        <div style={{ width: "6cqw", height: "0.5cqw", background: INK, marginBottom: "3cqw" }} />
        <div style={{ fontSize: "6.4cqw", fontWeight: 700, letterSpacing: "-0.02em", lineHeight: 1.15 }}>{page.title}</div>
        <div style={{ fontSize: "2.3cqw", color: MUTED, marginTop: "1.6cqw" }}>{page.sub}</div>
      </div>
    );
  } else if (page.layout === "stat") {
    body = (
      <>
        {head}
        <div className="flex flex-1 items-center" style={{ gap: "5cqw" }}>
          <div className="flex items-baseline" style={{ gap: "1cqw" }}>
            <span style={{ fontSize: "17cqw", fontWeight: 700, letterSpacing: "-0.04em", lineHeight: 1 }}>{page.value}</span>
            <span style={{ fontSize: "3cqw", color: MUTED }}>{page.caption}</span>
          </div>
          <div style={{ fontSize: "2.2cqw", color: MUTED, lineHeight: 1.6, maxWidth: "34cqw", borderLeft: `2px solid ${LINE}`, paddingLeft: "3cqw" }}>{page.note}</div>
        </div>
      </>
    );
  } else if (page.layout === "columns") {
    body = (
      <>
        {head}
        <div className="grid flex-1 grid-cols-3 content-center" style={{ gap: "3.5cqw" }}>
          {page.items.map((item, i) => (
            <div key={item.head} style={{ borderTop: `2px solid ${INK}`, paddingTop: "2cqw" }}>
              <div style={{ fontSize: "1.6cqw", color: MUTED, letterSpacing: "0.1em" }}>0{i + 1}</div>
              <div style={{ fontSize: "2.6cqw", fontWeight: 650, marginTop: "1cqw" }}>{item.head}</div>
              <div style={{ fontSize: "1.8cqw", color: MUTED, marginTop: "0.6cqw" }}>{item.body}</div>
            </div>
          ))}
        </div>
      </>
    );
  } else if (page.layout === "flow") {
    body = (
      <>
        {head}
        <div className="flex flex-1 flex-col justify-center">
          <Flow steps={page.steps} loop={page.loop} build={build} />
        </div>
      </>
    );
  } else {
    body = (
      <>
        {head}
        <div className="flex flex-1 flex-col justify-center" style={{ gap: "2.2cqw" }}>
          {page.items.map((item, i) => (
            <div key={item} className="flex items-baseline" style={{ gap: "2.4cqw", fontSize: "2.6cqw" }}>
              <span style={{ fontSize: "1.7cqw", color: MUTED, letterSpacing: "0.1em" }}>0{i + 1}</span>
              <span>{item}</span>
            </div>
          ))}
        </div>
      </>
    );
  }
  return (
    <div className="absolute inset-0 flex flex-col overflow-hidden" style={{ background: "#fff", color: INK, fontFamily: fonts.caption, padding: "6cqw 7cqw 4.5cqw", containerType: "size" }}>
      {body}
      <div className="flex shrink-0 items-center justify-between" style={{ fontSize: "1.3cqw", color: MUTED }}>
        <span>专注与深度工作</span>
        <span className="tabular-nums">
          {index + 1} / {total}
        </span>
      </div>
    </div>
  );
}

export type PptShown = { page: PptPage; index: number; build?: number };

/**
 * 打开的 PPT。current 是此刻这一页；previous + t 是换页过程：slide 横向翻到下一页，fade 是同一页原地换成新版本（AI 编辑后）。
 */
export function PptView({
  title,
  total,
  current,
  previous,
  t = 1,
  mode = "slide",
  editPressed,
  chatOpen,
}: {
  title: string;
  total: number;
  current: PptShown;
  previous?: PptShown;
  t?: number;
  mode?: "slide" | "fade";
  editPressed?: boolean;
  chatOpen?: boolean;
}) {
  const k = ease.inOut(Math.max(0, Math.min(1, t)));
  const turning = previous && t < 1;
  const slide = (shown: PptShown, style: CSSProperties) => (
    <div className="absolute inset-0" style={style}>
      <PptSlide page={shown.page} index={shown.index} total={total} build={shown.build} />
    </div>
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <StageHeader
        icon={OUTPUT_ICON.ppt}
        title={title}
        chatOpen={chatOpen}
        actions={
          <>
            <Button variant="ghost" size="sm" icon={History}>
              生成过程
            </Button>
            <span data-hit="ai-edit">
              <Pressed on={!!editPressed}>
                <Button variant="ghost" size="sm" icon={Sparkles} className={editPressed ? "bg-hover text-ink-1" : undefined}>
                  AI 编辑
                </Button>
              </Pressed>
            </span>
            <span className="text-ink-2 grid size-[30px] place-items-center">
              <MoreHorizontal className="size-4" strokeWidth={1.75} />
            </span>
          </>
        }
      />
      <div className="rounded-tau-md mx-4 mb-4 flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black px-6">
        <div data-hit="ppt-slide" className="relative aspect-video w-full overflow-hidden shadow-[0_10px_40px_rgba(0,0,0,0.5)]">
          {turning && previous ? (
            mode === "slide" ? (
              <>
                {slide(previous, { transform: `translateX(${-k * 100}%)` })}
                {slide(current, { transform: `translateX(${(1 - k) * 100}%)` })}
              </>
            ) : (
              <>
                {slide(previous, {})}
                {slide(current, { opacity: k })}
              </>
            )
          ) : (
            slide(current, {})
          )}
        </div>
      </div>
    </div>
  );
}
