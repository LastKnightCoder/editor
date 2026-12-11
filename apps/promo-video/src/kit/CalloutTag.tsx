/**
 * 悬浮手绘大花字批注（无卡片底框、坚决单行、大字号 34px+）：
 * 靠厚实白纸外轮廓保证在任何界面上清晰锐利，配彩色荧光笔刷底 + 手绘波浪下划线、
 * 左右手绘星芒与小花边笔触，以及加粗的逐帧手绘曲线箭头，直接指向当前操作焦点。
 */
import type { CSSProperties, ReactNode } from "react";
import { ease, progress } from "../brand/motion";

export type CalloutTone = "blue" | "orange" | "green" | "purple";
export type CalloutVariant = "bold" | "airy";
export type ArrowDir = "left" | "right" | "up" | "down" | "up-left" | "up-right" | "down-left" | "down-right" | "none";

type ToneSpec = {
  ink: string;
  hlBg: string;
  hlText: string;
  hlLine: string;
  arrow: string;
  ornament: string;
};

const TONES: Record<CalloutTone, ToneSpec> = {
  blue: {
    ink: "#152538",
    hlBg: "rgba(56, 136, 220, 0.24)",
    hlText: "#125294",
    hlLine: "#2874c5",
    arrow: "#1e63ad",
    ornament: "#3888dc",
  },
  orange: {
    ink: "#231914",
    hlBg: "rgba(238, 130, 62, 0.26)",
    hlText: "#b84312",
    hlLine: "#dd682a",
    arrow: "#c6551e",
    ornament: "#e57a38",
  },
  green: {
    ink: "#13261d",
    hlBg: "rgba(42, 174, 114, 0.24)",
    hlText: "#106c44",
    hlLine: "#239d67",
    arrow: "#1b8455",
    ornament: "#2eae72",
  },
  purple: {
    ink: "#1f172c",
    hlBg: "rgba(140, 96, 206, 0.24)",
    hlText: "#562c96",
    hlLine: "#7c4ec2",
    arrow: "#6a3db0",
    ornament: "#8c60ce",
  },
};

/** 轻亮色板（白板等高信息密度画布用）：字色明度更高、荧光底更通透、不压画布自身笔触 */
const AIRY_TONES: Record<CalloutTone, ToneSpec> = {
  blue: {
    ink: "#263c54",
    hlBg: "rgba(74, 160, 242, 0.17)",
    hlText: "#1b6ec2",
    hlLine: "#4a9ae8",
    arrow: "#3c86d4",
    ornament: "#64aef2",
  },
  orange: {
    ink: "#382820",
    hlBg: "rgba(246, 148, 82, 0.19)",
    hlText: "#cf561f",
    hlLine: "#ea7f3f",
    arrow: "#dc6b2c",
    ornament: "#f29658",
  },
  green: {
    ink: "#203b2e",
    hlBg: "rgba(56, 194, 134, 0.17)",
    hlText: "#158454",
    hlLine: "#36b57c",
    arrow: "#29a06b",
    ornament: "#52c792",
  },
  purple: {
    ink: "#302544",
    hlBg: "rgba(158, 116, 226, 0.17)",
    hlText: "#6f42ba",
    hlLine: "#966ed8",
    arrow: "#845ac8",
    ornament: "#a882e4",
  },
};

/** 轻盈弹性入场（0 → 1.05 → 1） */
function springPop(t: number) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return 1 + Math.sin(t * Math.PI) * 0.06 * (1 - t) - (1 - ease.out(t)) * 0.18;
}

/** 贴纸级厚白描边文字阴影：无卡片框也能在任意复杂表格上瞬间跳出来 */
const STICKER_SHADOW =
  "0 0 0 #fff, -2px -2px 0 rgba(255,255,255,0.96), 2px -2px 0 rgba(255,255,255,0.96), -2px 2px 0 rgba(255,255,255,0.96), 2px 2px 0 rgba(255,255,255,0.96), 0 -3px 0 rgba(255,255,255,0.92), 0 3px 0 rgba(255,255,255,0.92), -3px 0 0 rgba(255,255,255,0.92), 3px 0 0 rgba(255,255,255,0.92), 0 6px 18px rgba(18,34,56,0.2)";

/** 轻亮薄描边阴影：保留在纸面与图形上的清晰分离感，同时更通透轻盈 */
const AIRY_SHADOW =
  "0 0 0 #fff, -1.5px -1.5px 0 rgba(255,255,255,0.95), 1.5px -1.5px 0 rgba(255,255,255,0.95), -1.5px 1.5px 0 rgba(255,255,255,0.95), 1.5px 1.5px 0 rgba(255,255,255,0.95), 0 -2px 0 rgba(255,255,255,0.9), 0 2px 0 rgba(255,255,255,0.9), -2px 0 0 rgba(255,255,255,0.9), 2px 0 0 rgba(255,255,255,0.9), 0 3px 10px rgba(30,58,92,0.1)";

/** 单行富文本：**词** 染高亮色 + 从左往右刷出荧光笔色块 + 手绘波浪下划线 */
function RichLine({ text, tone, sweep, airy }: { text: string; tone: ToneSpec; sweep: number; airy: boolean }) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return (
    <>
      {parts.map((part, i) => {
        if (!part.startsWith("**") || !part.endsWith("**")) return <span key={i}>{part}</span>;
        const word = part.slice(2, -2);
        return (
          <span key={i} className={`relative mx-[3px] inline-block px-[6px] ${airy ? "font-bold" : "font-extrabold"}`} style={{ color: tone.hlText }}>
            {/* 荧光笔扫底 */}
            <span
              className="pointer-events-none absolute inset-x-0 top-[5px] bottom-[2px] -z-[1] rounded-[7px]"
              style={{
                background: tone.hlBg,
                transformOrigin: "left center",
                transform: `scaleX(${sweep})`,
              }}
            />
            {word}
            {/* 手绘微弯下划线 */}
            <svg className="pointer-events-none absolute right-0 -bottom-[5px] left-0 h-[9px] w-full overflow-visible" viewBox="0 0 120 10" preserveAspectRatio="none">
              <path d="M 2 6 Q 60 1.5 118 5.5" fill="none" stroke={tone.hlLine} strokeWidth={airy ? "2.4" : "3.6"} strokeLinecap="round" strokeDasharray="128" strokeDashoffset={128 * (1 - sweep)} />
            </svg>
          </span>
        );
      })}
    </>
  );
}

/** 左侧四角星芒 + 右侧手绘小放射花边（airy 版只留一枚清透小星芒） */
function Flourishes({ color, enter, frame, airy }: { color: string; enter: number; frame: number; airy: boolean }) {
  const pulse = 1 + Math.sin(frame * 0.1) * (airy ? 0.05 : 0.08);
  const s = ease.out(enter);
  if (airy) {
    return (
      <svg
        width={18}
        height={18}
        viewBox="0 0 28 28"
        className="pointer-events-none absolute -top-2 -left-4.5 overflow-visible"
        style={{ opacity: 0.88 * s, transform: `scale(${s * pulse}) rotate(${(1 - s) * -35}deg)` }}
      >
        <path d="M13 2 L15.6 10.4 L24 13 L15.6 15.6 L13 24 L10.4 15.6 L2 13 L10.4 10.4 Z" fill={color} stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
    );
  }
  return (
    <>
      {/* 左上星芒花边 */}
      <svg width={26} height={26} viewBox="0 0 28 28" className="pointer-events-none absolute -top-3 -left-6 overflow-visible" style={{ transform: `scale(${s * pulse}) rotate(${(1 - s) * -50}deg)` }}>
        <path d="M13 2 L15.6 10.4 L24 13 L15.6 15.6 L13 24 L10.4 15.6 L2 13 L10.4 10.4 Z" fill={color} stroke="#fff" strokeWidth="1.6" strokeLinejoin="round" />
        <circle cx="24" cy="5" r="2.3" fill={color} stroke="#fff" strokeWidth="1.2" />
      </svg>

      {/* 右上三条手绘小放射线 */}
      <svg width={24} height={24} viewBox="0 0 24 24" className="pointer-events-none absolute -top-2.5 -right-6 overflow-visible" style={{ opacity: s, transform: `scale(${s})` }}>
        <path d="M 4 14 L 11 7 M 9 18 L 19 14 M 2 7 L 6 2" fill="none" stroke="#fff" strokeWidth="5.2" strokeLinecap="round" />
        <path d="M 4 14 L 11 7 M 9 18 L 19 14 M 2 7 L 6 2" fill="none" stroke={color} strokeWidth="2.8" strokeLinecap="round" />
      </svg>
    </>
  );
}

/** 带白描边的逐帧手绘曲线箭头 */
function HandArrow({ dir, color, draw, airy }: { dir: ArrowDir; color: string; draw: number; airy: boolean }) {
  if (dir === "none" || draw <= 0.01) return null;
  const specs: Record<Exclude<ArrowDir, "none">, { style: CSSProperties; w: number; h: number; body: string; head: string }> = {
    right: { style: { left: "100%", top: "50%", marginTop: -22, marginLeft: 12 }, w: 64, h: 44, body: "M 4 22 Q 32 9 58 22", head: "M 47 14 L 59 22 L 47 29" },
    left: { style: { right: "100%", top: "50%", marginTop: -22, marginRight: 12 }, w: 64, h: 44, body: "M 60 22 Q 32 9 6 22", head: "M 17 14 L 5 22 L 17 29" },
    up: { style: { bottom: "100%", left: "50%", marginLeft: -22, marginBottom: 8 }, w: 44, h: 54, body: "M 22 50 Q 13 26 22 6", head: "M 14 17 L 22 5 L 30 17" },
    down: { style: { top: "100%", left: "50%", marginLeft: -22, marginTop: 10 }, w: 44, h: 54, body: "M 22 4 Q 31 26 22 48", head: "M 14 37 L 22 49 L 30 37" },
    "up-right": { style: { bottom: "85%", left: "90%" }, w: 60, h: 50, body: "M 6 44 Q 26 16 52 8", head: "M 40 6 L 53 8 L 46 19" },
    "up-left": { style: { bottom: "85%", right: "90%" }, w: 60, h: 50, body: "M 54 44 Q 34 16 8 8", head: "M 20 6 L 7 8 L 14 19" },
    "down-right": { style: { top: "88%", left: "88%" }, w: 60, h: 50, body: "M 6 6 Q 26 34 52 42", head: "M 46 31 L 53 42 L 40 44" },
    "down-left": { style: { top: "88%", right: "88%" }, w: 60, h: 50, body: "M 54 6 Q 34 34 8 42", head: "M 14 31 L 7 42 L 20 44" },
  };
  const s = specs[dir];
  const bodyLen = 92;
  const headLen = 38;
  const bodyDraw = Math.min(1, draw * 1.35);
  const headDraw = Math.max(0, Math.min(1, (draw - 0.55) / 0.45));
  const haloW = airy ? "5.2" : "7.5";
  const lineW = airy ? "2.6" : "3.8";
  return (
    <svg width={s.w} height={s.h} viewBox={`0 0 ${s.w} ${s.h}`} className="pointer-events-none absolute overflow-visible" style={s.style}>
      {/* 白底描边，压在文字或格子上依然清晰 */}
      <path d={s.body} fill="none" stroke="rgba(255,255,255,0.94)" strokeWidth={haloW} strokeLinecap="round" strokeDasharray={bodyLen} strokeDashoffset={bodyLen * (1 - bodyDraw)} />
      <path d={s.body} fill="none" stroke={color} strokeWidth={lineW} strokeLinecap="round" strokeDasharray={bodyLen} strokeDashoffset={bodyLen * (1 - bodyDraw)} />
      {headDraw > 0 && (
        <>
          <path
            d={s.head}
            fill="none"
            stroke="rgba(255,255,255,0.94)"
            strokeWidth={haloW}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={headLen}
            strokeDashoffset={headLen * (1 - headDraw)}
          />
          <path d={s.head} fill="none" stroke={color} strokeWidth={lineW} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={headLen} strokeDashoffset={headLen * (1 - headDraw)} />
        </>
      )}
    </svg>
  );
}

export type CalloutProps = {
  frame: number;
  from: number;
  to: number;
  /** 窗口内坐标（1760×990） */
  x: number;
  y: number;
  align?: "left" | "center" | "right";
  /** 极短单行文案，用 **词** 标出高亮关键词 */
  text: string;
  tone?: CalloutTone;
  arrow?: ArrowDir;
  /** bold = 数据库片默认粗重贴纸；airy = 轻亮版（更小字号、更清透配色与细笔触） */
  variant?: CalloutVariant;
};

export function CalloutTag({ frame, from, to, x, y, align = "left", text, tone = "blue", arrow = "none", variant = "bold" }: CalloutProps): ReactNode {
  if (frame < from || frame > to) return null;
  const enter = progress(frame, from, 14);
  const exit = progress(frame, to - 10, 10);
  const alpha = Math.min(1, enter * 1.6) * (1 - exit);
  if (alpha <= 0.01) return null;

  const airy = variant === "airy";
  const spec = (airy ? AIRY_TONES : TONES)[tone];
  const scale = springPop(enter);
  const tilt = (1 - ease.out(enter)) * (airy ? -2.2 : -3.5) - (airy ? 0.6 : 1.2);
  const lift = (1 - ease.out(enter)) * (airy ? 10 : 14) - exit * (airy ? 7 : 10);
  const arrowDraw = ease.out(progress(frame, from + 3, 16));
  const sweep = ease.out(progress(frame, from + 7, 16));
  const tx = align === "center" ? "-50%" : align === "right" ? "-100%" : "0%";

  return (
    <div
      className="pointer-events-none absolute z-[850]"
      style={{
        left: x,
        top: y,
        opacity: alpha,
        transform: `translate(${tx}, ${lift}px) scale(${scale}) rotate(${tilt}deg)`,
        transformOrigin: align === "right" ? "right center" : align === "center" ? "center center" : "left center",
      }}
    >
      <div className="relative inline-flex items-center px-1 py-0.5">
        <Flourishes color={spec.ornament} enter={enter} frame={frame} airy={airy} />
        <div
          className={`relative z-[1] leading-none whitespace-nowrap ${airy ? "text-[28px] font-semibold tracking-[-0.01em]" : "text-[34px] font-bold tracking-[-0.02em]"}`}
          style={{ color: spec.ink, textShadow: airy ? AIRY_SHADOW : STICKER_SHADOW }}
        >
          <RichLine text={text} tone={spec} sweep={sweep} airy={airy} />
        </div>
        <HandArrow dir={arrow} color={spec.arrow} draw={arrowDraw} airy={airy} />
      </div>
    </div>
  );
}
