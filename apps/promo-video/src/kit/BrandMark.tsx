/**
 * 品牌字标的光点收尾，照产品片收尾（EndingChapter）的做法，给功能片共用：
 * - BrandEnding：画面里的窗口碎成光点，汇成「图标 + Tau」字标，再浮出 slogan 和「免费下载 | 网址」。
 * 时刻都是全片帧号，由影片按配乐的拍给。
 */
import { useMemo } from "react";
import { AbsoluteFill, random, useCurrentFrame } from "remotion";
import { ease, mix, mixColor, progress } from "../brand/motion";
import { fonts } from "../brand/tokens";
import { RevealText } from "./RevealText";
import { useStage } from "./Stage";
import { TauMark } from "./TauMark";
import { nearestPairs, useTextPoints, type GlyphText } from "./textPoints";

const SERIF = '"Noto Serif SC Variable", serif';

// —— 收尾：与产品片片尾同一套排版（图标 200 + 间距 48 + 「Tau」约 460 宽，整体水平居中）
const ICON = { size: 200, x: 606, y: 330 };
const END_GLYPH: GlyphText = { text: "Tau", font: SERIF, size: 260, width: 700, height: 320, baseline: 250 };
const END_ORIGIN = { x: 1084 - END_GLYPH.width / 2, y: 521 - END_GLYPH.baseline };
const MARK_SPAN = { from: ICON.x, to: END_ORIGIN.x + END_GLYPH.width / 2 + 230 };
const END_COUNT = 520;
const ICON_DOTS = 120;
/** 窗口碎成光点用的帧数（约 2.5 拍）：外壳按它把窗口缩小、淡出 */
export const ENDING_DISSOLVE = 70;

/** start 窗口开始碎、converge 光点开始汇聚、solid 字标落定、slogan 与 download 依次浮现 */
export type EndingMarks = { start: number; converge: number; solid: number; slogan: number; download: number };
export type Rect = { x: number; y: number; w: number; h: number };

type EndDot = { sx: number; sy: number; ox: number; oy: number; tx: number; ty: number; r: number; delay: number; phase: number };

/** 窗口碎开的进度 0→1：外壳用它把窗口缩小、淡出 */
export const endingDissolve = (frame: number, start: number) => progress(frame, start, ENDING_DISSOLVE, ease.inOut);

export function BrandEnding({ at, source, slogan, free, url }: { at: EndingMarks; source: Rect; slogan: string; free: string; url: string }) {
  const frame = useCurrentFrame();
  const stage = useStage();
  const glyphPoints = useTextPoints(END_GLYPH, END_COUNT - ICON_DOTS, 5);
  const dots = useMemo<EndDot[] | null>(
    () =>
      glyphPoints &&
      Array.from({ length: END_COUNT }, (_, n) => {
        const toIcon = n < ICON_DOTS;
        const g = toIcon ? null : glyphPoints[(n - ICON_DOTS) % glyphPoints.length];
        const sx = source.x + (0.04 + random(`be-x${n}`) * 0.92) * source.w;
        const sy = source.y + (0.04 + random(`be-y${n}`) * 0.92) * source.h;
        // 碎开后向四周散一点，中间留给字标
        const dx = sx - 960;
        const dy = sy - 540;
        const push = 1.12 + 0.22 * Math.max(0, 1 - Math.hypot(dx, dy) / 520);
        return {
          sx,
          sy,
          ox: 960 + dx * push,
          oy: 540 + dy * push,
          tx: g ? END_ORIGIN.x + g.x : ICON.x + 18 + random(`be-ix${n}`) * (ICON.size - 36),
          ty: g ? END_ORIGIN.y + g.y : ICON.y + 18 + random(`be-iy${n}`) * (ICON.size - 36),
          r: 1.8 + random(`be-r${n}`) * 2.4,
          delay: random(`be-d${n}`) * 0.35,
          phase: random(`be-p${n}`) * Math.PI * 2,
        };
      }),
    [glyphPoints, source.x, source.y, source.w, source.h]
  );
  const scatterLinks = useMemo(
    () =>
      dots
        ? nearestPairs(
            dots.map(d => ({ x: d.ox, y: d.oy })),
            2,
            120
          )
        : [],
    [dots]
  );
  const glyphLinks = useMemo(
    () =>
      dots
        ? nearestPairs(
            dots.map(d => ({ x: d.tx, y: d.ty })),
            2,
            20
          )
        : [],
    [dots]
  );
  if (!dots || frame < at.start - 10) return null;

  const emerge = progress(frame, at.start - 8, 60, ease.out);
  const spread = progress(frame, at.start + 16, 90, ease.inOut);
  const span = at.solid - at.converge;
  const solid = progress(frame, at.solid - 30, 50, ease.inOut);
  const t = frame / 60;
  const pos = dots.map(d => {
    const c = progress(frame, at.converge + d.delay * span * 0.6, span * 0.7, ease.inOut);
    const float = spread * (1 - c);
    return {
      x: mix(mix(d.sx, d.ox, spread) + Math.sin(t * 1.3 + d.phase) * 16 * float, d.tx, c),
      y: mix(mix(d.sy, d.oy, spread) + Math.cos(t * 1.1 + d.phase) * 11 * float, d.ty, c),
      c,
    };
  });
  const colorAt = (x: number, c: number) => mixColor(stage.brand[0], stage.brand[1], Math.min(1, Math.max(0, mix(x / 1920, (x - MARK_SPAN.from) / (MARK_SPAN.to - MARK_SPAN.from), c))));
  const linkAlpha = progress(frame, at.start + 40, 60) * (1 - progress(frame, at.converge, 24));
  const dotsAlpha = emerge * (1 - solid * 0.92);
  const icon = progress(frame, at.solid - 12, 30, ease.out);
  const glow = icon * (1 - progress(frame, at.solid + 30, 60));
  const download = progress(frame, at.download, 30, ease.out);
  // 字标落定后整体极缓地推近，画面不至于死停
  const settle = 1.03 - 0.03 * progress(frame, at.converge, 600, ease.out);

  return (
    <AbsoluteFill style={{ zIndex: 70, transform: `scale(${settle})`, transformOrigin: "960px 470px" }}>
      {dotsAlpha > 0 && (
        <svg width={1920} height={1080} style={{ position: "absolute", inset: 0 }}>
          <defs>
            <filter id="brand-end-glow" x="-100%" y="-100%" width="300%" height="300%">
              <feGaussianBlur stdDeviation="3" />
            </filter>
          </defs>
          <g opacity={dotsAlpha}>
            {linkAlpha > 0 &&
              scatterLinks.map(([a, b], i) => (
                <line key={`s${i}`} x1={pos[a].x} y1={pos[a].y} x2={pos[b].x} y2={pos[b].y} stroke={colorAt(pos[a].x, 0)} strokeOpacity={0.28 * linkAlpha} strokeWidth={1} />
              ))}
            {glyphLinks.map(([a, b], i) => (
              <line
                key={`g${i}`}
                x1={pos[a].x}
                y1={pos[a].y}
                x2={pos[b].x}
                y2={pos[b].y}
                stroke={colorAt(pos[a].x, 1)}
                strokeOpacity={0.5 * Math.max(0, pos[a].c * pos[b].c - 0.5) * 2}
                strokeWidth={1.2}
              />
            ))}
            <g filter="url(#brand-end-glow)" opacity={0.6}>
              {pos.map((p, i) => (
                <circle key={`h${i}`} cx={p.x} cy={p.y} r={dots[i].r * 1.8} fill={colorAt(p.x, p.c)} />
              ))}
            </g>
            {pos.map((p, i) => (
              <circle key={i} cx={p.x} cy={p.y} r={dots[i].r * (0.4 + 0.6 * emerge) * (1 - 0.3 * p.c)} fill={colorAt(p.x, p.c)} />
            ))}
          </g>
        </svg>
      )}
      {solid > 0 && (
        <svg width={1920} height={1080} style={{ position: "absolute", inset: 0, opacity: solid }}>
          <defs>
            <linearGradient id="brand-end-grad" x1={END_ORIGIN.x + 120} x2={END_ORIGIN.x + END_GLYPH.width - 120} y1="0" y2="0" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor={stage.brand[0]} />
              <stop offset="100%" stopColor={stage.brand[1]} />
            </linearGradient>
          </defs>
          <text x={END_ORIGIN.x + END_GLYPH.width / 2} y={END_ORIGIN.y + END_GLYPH.baseline} textAnchor="middle" fontFamily={END_GLYPH.font} fontSize={END_GLYPH.size} fill="url(#brand-end-grad)">
            {END_GLYPH.text}
          </text>
        </svg>
      )}
      {icon > 0 && (
        <div style={{ position: "absolute", left: ICON.x, top: ICON.y, opacity: icon, transform: `scale(${0.85 + 0.15 * icon})`, transformOrigin: "50% 50%" }}>
          <TauMark size={ICON.size} glow={glow} />
        </div>
      )}
      <div style={{ position: "absolute", left: 0, right: 0, top: 600, textAlign: "center", fontFamily: fonts.display, fontWeight: 600, fontSize: 54, letterSpacing: "0.18em", color: stage.ink }}>
        <RevealText text={slogan} startAt={at.slogan} stagger={3} />
      </div>
      {download > 0 && (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 738,
            display: "flex",
            justifyContent: "center",
            alignItems: "center",
            gap: 28,
            opacity: download,
            transform: `translateY(${(1 - download) * 14}px)`,
          }}
        >
          <span style={{ fontFamily: fonts.caption, fontSize: 28, letterSpacing: "0.2em", color: stage.ink2 }}>{free}</span>
          <span style={{ width: 1, height: 26, background: stage.ink3 }} />
          <span style={{ fontFamily: fonts.label, fontSize: 30, letterSpacing: "0.06em", color: stage.brand[0] }}>{url}</span>
        </div>
      )}
    </AbsoluteFill>
  );
}
