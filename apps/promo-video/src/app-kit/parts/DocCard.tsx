/**
 * 文档卡：按版宽排好的纸面整体缩小，底部渐隐，叠加召集理由 / 亮起操作条 / 已引用签。
 * 支持标题与正文中的行内 `$...$` KaTeX 公式混排（不含 `$` 时原样输出）。
 */
import type { CSSProperties, ReactNode } from "react";
import clsx from "clsx";
import { Check } from "lucide-react";
import { COVER_GRADIENTS } from "../cover";
import { InlineMathText } from "../doc/LiveDoc";
import { KIND_LABEL, PAPER_WIDTH, type ComposeDoc } from "../../mock/compose";

export type DocState = {
  /** 飞入落位 0→1 */
  appear: number;
  /** 写作时亮起 0→1（亮起时底部换成「连到此段」操作条） */
  glow?: number;
  /** 「连到此段」按钮被按下 0→1 */
  press?: number;
  /** 已引用签 0→1 */
  cited?: number;
};

export function DocCard({ doc, state, frame }: { doc: ComposeDoc; state: DocState; frame: number }) {
  const { appear, glow = 0, press = 0, cited = 0 } = state;
  // 亮起脉动：同 Tailwind animate-pulse（2s，透明度 1 → 0.5 → 1）
  const pulse = 0.75 + 0.25 * Math.cos(((frame % 120) / 120) * Math.PI * 2);
  const style: CSSProperties = {
    left: doc.x,
    top: doc.y,
    width: doc.width,
    height: doc.height,
    opacity: Math.min(1, appear * 1.5),
    transform: `translateY(${(1 - appear) * 36}px) scale(${0.92 + 0.08 * appear})`,
  };
  return (
    <div className="absolute" style={style}>
      <div className="bg-surface shadow-paper relative size-full overflow-hidden" style={{ borderRadius: 16 }}>
        <div className="pointer-events-none absolute top-0 left-0 origin-top-left" style={{ transform: `scale(${doc.width / PAPER_WIDTH[doc.kind]})` }}>
          <DocPaper doc={doc} />
        </div>
        <div className="to-surface pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-b from-transparent" />
        {glow > 0 && <div className="ring-accent pointer-events-none absolute inset-0 rounded-[inherit] ring-2 ring-inset" style={{ opacity: glow * pulse }} />}
        {glow > 0 ? (
          <div className="bg-surface border-line-2 absolute inset-x-0 bottom-0 flex items-center gap-2 border-t px-3 py-1.5" style={{ opacity: glow }}>
            <span className="text-ink-2 min-w-0 flex-1 truncate text-[11.5px]">与正在写的这段相关</span>
            <span className="bg-accent text-surface shrink-0 rounded-[6px] px-2 text-[11.5px] leading-[22px]" style={{ filter: press > 0 ? `brightness(${1 - 0.12 * press})` : undefined }}>
              连到此段
            </span>
          </div>
        ) : (
          doc.why && <div className="text-accent-text bg-surface border-line-2 pointer-events-none absolute inset-x-0 bottom-0 truncate border-t px-3 py-1.5 text-[11.5px]">{doc.why}</div>
        )}
        {cited > 0 && (
          <span
            className="bg-ok-soft text-ok absolute top-2 right-2 inline-flex h-5 items-center gap-0.5 rounded-full px-1.5 text-[11px] leading-5"
            style={{ opacity: cited, transform: `scale(${0.8 + 0.2 * cited})` }}
          >
            <Check className="size-3" strokeWidth={2} />
            已引用
          </span>
        )}
      </div>
    </div>
  );
}

/** 纸面：卡片 / 日记只有标签（日记另有日期时刻），元信息在正文后；文章有封面与标题，元信息在标题下 */
function DocPaper({ doc }: { doc: ComposeDoc }) {
  const compact = doc.kind !== "article";
  const meta = (
    <div className={clsx("text-ink-3 text-[13px]", compact ? "mt-4" : "-mt-3 mb-6")}>
      {KIND_LABEL[doc.kind]} · 更新于 {doc.updated}
    </div>
  );
  return (
    <div className={clsx("text-ink-1 text-[16px] leading-[1.65]", compact ? "px-9 pt-[30px] pb-12" : "px-[52px] pt-10 pb-[72px]")} style={{ width: PAPER_WIDTH[doc.kind] }}>
      {doc.moment && (
        <div className="text-ink-3 mb-3 flex items-center gap-2 text-[13px] tabular-nums">
          <span>{doc.moment.day}</span>
          <span>{doc.moment.time}</span>
        </div>
      )}
      {compact ? (
        <Tags tags={doc.tags} />
      ) : (
        <header className="mb-6">
          <div className="relative -mx-[52px] -mt-10 mb-[30px] h-[190px] overflow-hidden" style={{ backgroundImage: COVER_GRADIENTS[doc.cover ?? 0] }} />
          <h1 className="text-ink-1 text-[30px] leading-[1.32] font-semibold tracking-[-0.01em] [&_.katex]:!font-semibold">{doc.title && <InlineMathText text={doc.title} />}</h1>
        </header>
      )}
      {!compact && meta}
      <Body doc={doc} />
      {compact && meta}
    </div>
  );
}

function Tags({ tags }: { tags: string[] }) {
  if (!tags.length) return null;
  return (
    <div className="mb-3.5 flex flex-wrap gap-1.5">
      {tags.map(tag => (
        <span key={tag} className="bg-hover text-ink-2 rounded-[6px] px-2 text-[12px] leading-5">
          #{tag}
        </span>
      ))}
    </div>
  );
}

function Body({ doc }: { doc: ComposeDoc }) {
  const blocks: ReactNode[] = [];
  if (doc.heading)
    blocks.push(
      <h2 key="h" className="mb-[0.6em] text-[1.75em] leading-[1.5] font-bold [&_.katex]:!font-bold">
        <InlineMathText text={doc.heading} />
      </h2>
    );
  doc.body.forEach((text, i) =>
    blocks.push(
      <p key={i} className="mb-[1.25em]">
        <InlineMathText text={text} />
      </p>
    )
  );
  return <div className="py-0.5">{blocks}</div>;
}
