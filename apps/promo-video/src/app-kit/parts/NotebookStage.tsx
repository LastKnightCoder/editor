/**
 * Notebook 阅读区的各种内容，结构摘自 features/vibe-learning/views/VibeLearningView/stage/
 * （ResourceStage + MarkdownReader、TaskStage 生成过程、NoteEditorView 笔记与思维导图）和 components/StageHeader。
 * 都是「标题栏 + 正文」，正文版心 760。出现进度由调用方给。
 */
import type { ReactNode } from "react";
import clsx from "clsx";
import { CircleHelp, ExternalLink, FileText, Highlighter, History, ListOrdered, MessageCircle, MoreHorizontal, Network, Podcast, Presentation, Square, X, type LucideIcon } from "lucide-react";
import { Button } from "@tau/ui";
import { progress, ease } from "../../brand/motion";
import { MindThemeUtil } from "../whiteboard/sketch";
import { Pressed } from "./Dialog";
import type { OutputKind, QuizQuestion } from "../../mock/notebook";

export const OUTPUT_ICON: Record<OutputKind, LucideIcon> = {
  outline: ListOrdered,
  highlights: Highlighter,
  article: FileText,
  mindmap: Network,
  ppt: Presentation,
  report: FileText,
  quiz: CircleHelp,
  note: FileText,
  podcast: Podcast,
};
export const OUTPUT_LABEL: Record<OutputKind, string> = {
  outline: "学习大纲",
  highlights: "重点提炼",
  article: "文章",
  mindmap: "思维导图",
  ppt: "PPT",
  report: "报告",
  quiz: "测验",
  note: "笔记",
  podcast: "播客",
};

const fade = (t: number) => ({ opacity: Math.min(1, t * 1.6), transform: `translateY(${(1 - Math.min(1, t)) * 6}px)` });

export function StageHeader({ icon: Icon, title, meta, actions, chatOpen = true }: { icon: LucideIcon; title: string; meta?: string; actions?: ReactNode; chatOpen?: boolean }) {
  return (
    <div className="flex h-[52px] shrink-0 items-center gap-2 pr-3 pl-5">
      <span className="text-ink-2 grid shrink-0 place-items-center">
        <Icon className="size-4" strokeWidth={1.75} />
      </span>
      <div className="text-tau-body text-ink-1 min-w-0 truncate font-semibold">{title}</div>
      {meta && <span className="text-tau-sm text-ink-3 shrink-0 whitespace-nowrap">{meta}</span>}
      <span className="flex-1" />
      {actions}
      <span className={clsx("grid size-[30px] place-items-center rounded-[8px]", chatOpen ? "bg-selected text-accent-text" : "text-ink-2")}>
        <MessageCircle className="size-4" strokeWidth={1.75} />
      </span>
      <span className="text-ink-2 grid size-[30px] place-items-center">
        <X className="size-4" strokeWidth={1.75} />
      </span>
    </div>
  );
}

const QUICK: OutputKind[] = ["outline", "highlights", "mindmap", "quiz"];

/** 资料底部「基于这份资料」一行；pressed 是正被点的那一项 */
export function QuickGenerate({ pressed }: { pressed?: OutputKind }) {
  return (
    <div className="flex shrink-0 items-center justify-center-safe gap-1 overflow-hidden px-4 pt-2 pb-3">
      <span className="text-tau-sm text-ink-3 mr-1 whitespace-nowrap">基于这份资料</span>
      {QUICK.map(kind => (
        <span key={kind} data-hit={`quick:${kind}`}>
          <Pressed on={pressed === kind}>
            <Button variant="ghost" size="sm" icon={OUTPUT_ICON[kind]} className={clsx(pressed === kind && "bg-hover text-ink-1")}>
              {OUTPUT_LABEL[kind]}
            </Button>
          </Pressed>
        </span>
      ))}
      <span className="text-ink-2 grid size-[28px] place-items-center">
        <MoreHorizontal className="size-4" strokeWidth={1.75} />
      </span>
    </div>
  );
}

/** PDF 等文档：转换后的文本（MarkdownReader）+ 底部快捷生成 */
export function ResourceReader({ title, heading, paragraphs, pressed, chatOpen }: { title: string; heading: string; paragraphs: string[]; pressed?: OutputKind; chatOpen?: boolean }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <StageHeader
        icon={FileText}
        title={title}
        meta="PDF · 转换后的文本"
        chatOpen={chatOpen}
        actions={
          <span className="text-ink-2 grid size-[30px] place-items-center">
            <ExternalLink className="size-4" strokeWidth={1.75} />
          </span>
        }
      />
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className="text-tau-body-lg text-ink-1 mx-auto max-w-[760px] px-10 pt-2 pb-16 leading-[1.85]">
          <h2 className="mt-2 mb-4 text-[20px] font-semibold">{heading}</h2>
          {paragraphs.map(p => (
            <p key={p} className="my-3">
              {p}
            </p>
          ))}
        </div>
      </div>
      <QuickGenerate pressed={pressed} />
    </div>
  );
}

/** 生成过程（TaskStage）：基于哪份资料 + 正在写出的内容 + 底部计数条 */
export function TaskProgress({
  kind,
  title,
  basedOn,
  running,
  chars,
  seconds,
  quiz,
  children,
}: {
  kind: OutputKind;
  title: string;
  basedOn: string[];
  running: boolean;
  chars: number;
  seconds: number;
  /** 测验：已出的题干 */
  quiz?: { prompts: string[]; total: number; startPressed?: boolean };
  children?: ReactNode;
}) {
  const Icon = OUTPUT_ICON[kind];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <StageHeader
        icon={Icon}
        title={title}
        meta={`${OUTPUT_LABEL[kind]} · 生成过程`}
        actions={
          running ? (
            <Button variant="ghost" size="sm" icon={Square}>
              停止
            </Button>
          ) : kind === "quiz" ? (
            <span data-hit="start-quiz">
              <Pressed on={!!quiz?.startPressed}>
                <Button variant="soft" size="sm">
                  开始测验
                </Button>
              </Pressed>
            </span>
          ) : undefined
        }
      />
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className="mx-auto max-w-[760px] px-10 pt-1 pb-10">
          <p className="text-tau-sm text-ink-3 m-0 mb-3 leading-relaxed">基于 {basedOn.join("、")}</p>
          {quiz ? (
            <>
              <div className="text-tau-sm text-ink-3 mt-5 mb-2 flex items-center gap-1.5">
                {running && <span className="bg-accent size-1.5 rounded-full" />}
                {running ? `已出 ${quiz.prompts.length} 题，还在写…` : `共 ${quiz.total} 题`}
              </div>
              <ol className="m-0 flex list-none flex-col gap-1 p-0">
                {quiz.prompts.map((prompt, i) => (
                  <li key={i} className="text-tau-body text-ink-1 flex gap-3 leading-relaxed">
                    <span className="text-ink-3 w-6 shrink-0 text-right tabular-nums">{i + 1}.</span>
                    <span className="min-w-0">{prompt}</span>
                  </li>
                ))}
              </ol>
            </>
          ) : (
            children
          )}
        </div>
      </div>
      <div className="text-tau-sm flex h-[40px] shrink-0 items-center gap-2 px-5">
        <span className={clsx("size-2 rounded-full", running ? "bg-accent" : "bg-ok")} />
        <span className="text-ink-1">{running ? "输出中" : "已完成"}</span>
        <span className="text-ink-3 tabular-nums">
          已写 {chars.toLocaleString("en-US")} 字 · {seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`}
        </span>
      </div>
    </div>
  );
}

/** 题干的纯文本（生成过程里列题目用） */
export const promptOf = (q: QuizQuestion) => (q.type === "cloze" ? `${q.before}____${q.after}` : q.prompt);

/** 打开的文字产物（NoteEditorView）：分节标题 + 要点，reveal 0→1 依次出现 */
export function NoteView({ kind, title, sections, reveal = 1, chatOpen }: { kind: OutputKind; title: string; sections: { heading: string; items: string[] }[]; reveal?: number; chatOpen?: boolean }) {
  const total = sections.reduce((n, s) => n + 1 + s.items.length, 0);
  let k = 0;
  const at = () => Math.max(0, Math.min(1, reveal * total - k++));
  return (
    <div className="flex h-full min-h-0 flex-col">
      <StageHeader
        icon={OUTPUT_ICON[kind]}
        title={title}
        chatOpen={chatOpen}
        actions={
          <>
            <Button variant="ghost" size="sm" icon={History}>
              生成过程
            </Button>
            <span className="text-ink-2 grid size-[30px] place-items-center">
              <MoreHorizontal className="size-4" strokeWidth={1.75} />
            </span>
          </>
        }
      />
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className="text-tau-body-lg text-ink-1 mx-auto max-w-[760px] px-10 pt-2 pb-16 leading-[1.85]">
          {sections.map(section => {
            const h = at();
            return (
              <div key={section.heading}>
                <h3 className="mt-5 mb-1 text-[17px] font-semibold first:mt-1" style={fade(h)}>
                  {section.heading}
                </h3>
                <ul className="marker:text-ink-3 my-1 list-disc pl-6">
                  {section.items.map(item => (
                    <li key={item} className="my-0.5" style={fade(at())}>
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ---------- 思维导图（MindMapRenderer：@tau/whiteboard 的 MindUtil 布局 + MindThemeUtil 配色，classic / solid） ---------- */

const FONT = 14;
const NODE_H = Math.round(FONT * 1.6 + 24);
const nodeW = (text: string) => [...text].length * FONT + 32;
const GAP_X = 36;
const GAP_L2 = 24;
const GAP_L3 = 12;

type MapNode = { id: string; text: string; level: number; branch: number; parent?: string; x: number; y: number; w: number };

export function layoutMindmap(tree: { root: string; branches: { text: string; children: string[] }[] }) {
  const sub = (n: number) => n * NODE_H + (n - 1) * GAP_L3;
  const total = tree.branches.reduce((n, b) => n + sub(b.children.length), 0) + GAP_L2 * (tree.branches.length - 1);
  const rootW = nodeW(tree.root);
  const nodes: MapNode[] = [{ id: "r", text: tree.root, level: 1, branch: -1, x: 0, y: total / 2 - NODE_H / 2, w: rootW }];
  const l2W = Math.max(...tree.branches.map(b => nodeW(b.text)));
  let top = 0;
  tree.branches.forEach((b, i) => {
    const h = sub(b.children.length);
    nodes.push({ id: `b${i}`, text: b.text, level: 2, branch: i, parent: "r", x: rootW + GAP_X, y: top + h / 2 - NODE_H / 2, w: nodeW(b.text) });
    b.children.forEach((text, c) => nodes.push({ id: `b${i}-${c}`, text, level: 3, branch: i, parent: `b${i}`, x: rootW + GAP_X + l2W + GAP_X, y: top + c * (NODE_H + GAP_L3), w: nodeW(text) }));
    top += h + GAP_L2;
  });
  const width = Math.max(...nodes.map(n => n.x + n.w));
  return { nodes, width, height: total };
}

/** 导图画布：reveal 是按层的进度（0→3），每层先画连线、再弹出节点 */
export function MindmapCanvas({ tree, reveal }: { tree: { root: string; branches: { text: string; children: string[] }[] }; reveal: number }) {
  const { nodes, width, height } = layoutMindmap(tree);
  const visual = (n: MapNode) => MindThemeUtil.getNodeVisual({ themeId: "classic", themeStyle: "solid" }, n.level, n.branch, "light");
  const levelT = (level: number) => Math.max(0, Math.min(1, reveal - (level - 1)));
  return (
    <div className="relative" style={{ width, height }}>
      <svg className="absolute top-0 left-0 overflow-visible" width={width} height={height}>
        {nodes.map(n => {
          const p = nodes.find(m => m.id === n.parent);
          const t = levelT(n.level);
          if (!p || t <= 0) return null;
          const v = visual(n);
          const sx = p.x + p.w;
          const sy = p.y + NODE_H / 2;
          const ex = n.x;
          const ey = n.y + NODE_H / 2;
          const mx = sx + (ex - sx) / 2;
          return (
            <path
              key={n.id}
              d={`M ${sx} ${sy} C ${mx} ${sy} ${mx} ${ey} ${ex} ${ey}`}
              fill="none"
              stroke={v.lineColor}
              strokeWidth={v.lineWidth}
              strokeLinecap="round"
              pathLength={1}
              strokeDasharray={`${Math.min(1, t * 1.6)} 1`}
            />
          );
        })}
      </svg>
      {nodes.map(n => {
        const t = levelT(n.level);
        // 连线先画到一半，节点再弹出
        const pop = n.level === 1 ? t : progress(t, 0.35, 0.65, ease.out);
        if (pop <= 0) return null;
        const v = visual(n);
        return (
          <div
            key={n.id}
            className={clsx("absolute box-border flex items-center justify-center px-4 text-[14px] leading-[1.6] whitespace-nowrap", v.background && "shadow-[0_2px_8px_rgba(15,23,42,0.08)]")}
            style={{
              left: n.x,
              top: n.y,
              width: n.w,
              height: NODE_H,
              background: v.background || undefined,
              color: v.textColor,
              borderRadius: v.borderRadius,
              border: v.borderWidth > 0 ? `${v.borderWidth}px solid ${v.borderColor}` : undefined,
              opacity: Math.min(1, pop * 2),
              transform: `scale(${0.6 + 0.4 * pop})`,
              transformOrigin: "left center",
            }}
          >
            {n.text}
          </div>
        );
      })}
    </div>
  );
}

/** 打开的思维导图产物：标题栏 + 圆角画布区，导图居中 */
export function MindmapView({ title, tree, reveal, chatOpen }: { title: string; tree: { root: string; branches: { text: string; children: string[] }[] }; reveal: number; chatOpen?: boolean }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <StageHeader
        icon={Network}
        title={title}
        chatOpen={chatOpen}
        actions={
          <>
            <Button variant="ghost" size="sm" icon={History}>
              生成过程
            </Button>
            <span className="text-ink-2 grid size-[30px] place-items-center">
              <MoreHorizontal className="size-4" strokeWidth={1.75} />
            </span>
          </>
        }
      />
      <div data-hit="mindmap" className="rounded-tau-md bg-surface mx-4 mb-4 grid min-h-0 flex-1 place-items-center overflow-hidden">
        <MindmapCanvas tree={tree} reveal={reveal} />
      </div>
    </div>
  );
}
