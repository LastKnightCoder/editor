/**
 * PDF 划线批注：点一句话代替选中文字，弹出浮动工具条，可切换五种颜色与四种标注样式（高亮、下划线、波浪线、删除线），
 * 或点「写笔记」在页边留一条批注；左侧「标注」计数随之增加。
 */
import { useState } from "react";
import {
  Copy,
  Highlighter,
  MessageSquareText,
  Sparkles,
  Strikethrough,
  Underline,
} from "lucide-react";
import { cn } from "@tau/ui";
import { AppWindow } from "../AppWindow.tsx";

type MarkStyle = "highlight" | "underline" | "squiggly" | "strikeout";

const COLORS = [
  {
    name: "黄",
    swatch: "bg-tag-4",
    mark: "bg-tag-4-soft",
    deco: "decoration-[var(--tau-tag-4)]",
  },
  {
    name: "红",
    swatch: "bg-danger",
    mark: "bg-danger-soft",
    deco: "decoration-[var(--tau-danger)]",
  },
  {
    name: "绿",
    swatch: "bg-ok",
    mark: "bg-ok-soft",
    deco: "decoration-[var(--tau-ok)]",
  },
  {
    name: "蓝",
    swatch: "bg-info",
    mark: "bg-info-soft",
    deco: "decoration-[var(--tau-info)]",
  },
  {
    name: "紫",
    swatch: "bg-tag-3",
    mark: "bg-tag-3-soft",
    deco: "decoration-[var(--tau-tag-3)]",
  },
];

const STYLES: { id: MarkStyle; label: string }[] = [
  { id: "highlight", label: "高亮" },
  { id: "underline", label: "下划线" },
  { id: "squiggly", label: "波浪线" },
  { id: "strikeout", label: "删除线" },
];

const SENTENCES = [
  "心流是一种全神贯注的状态，",
  "人在其中会忘记时间，甚至忘记自我。",
  "它最常出现在挑战与能力恰好匹配的时候：",
  "太难让人焦虑，太简单又让人无聊。",
  "要进入心流，目标必须清晰，反馈必须及时。",
  "这也解释了为什么游戏比工作更容易让人投入。",
];

interface Mark {
  color: number;
  style: MarkStyle;
  note?: string;
}

function markClass(mark: Mark): string {
  const color = COLORS[mark.color];
  switch (mark.style) {
    case "underline":
      return cn("underline decoration-2 underline-offset-4", color.deco);
    case "squiggly":
      return cn("underline decoration-wavy decoration-2 underline-offset-4", color.deco);
    case "strikeout":
      return cn("line-through decoration-2", color.deco);
    default:
      return color.mark;
  }
}

export default function HighlightDemo() {
  const [marks, setMarks] = useState<Record<number, Mark>>({
    1: { color: 0, style: "highlight" },
    4: { color: 3, style: "underline" },
  });
  const [currentStyle, setCurrentStyle] = useState<MarkStyle>("highlight");
  const [active, setActive] = useState<number | null>(null);
  const [writing, setWriting] = useState<number | null>(null);
  const [draft, setDraft] = useState("");

  const count = Object.keys(marks).length;

  return (
    <AppWindow active="pdfs" crumb="PDF / 心流" height={430} paper={false}>
      <div className="flex h-full gap-3">
        <aside className="bg-surface shadow-paper w-[158px] shrink-0 rounded-[12px] px-3 pt-3 max-sm:hidden">
          <div className="text-tau-sm border-line-1 flex gap-3 border-b pb-2">
            <span className="text-ink-3">目录</span>
            <span className="text-ink-1 relative font-medium">
              标注 <b className="text-accent-text tabular-nums">{count}</b>
              <i className="bg-accent absolute inset-x-0 -bottom-2 h-0.5 rounded-full" />
            </span>
          </div>
          <div className="mt-3 flex flex-col gap-2">
            {Object.entries(marks).map(([index, mark]) => (
              <div
                key={index}
                className="animate-doc-in border-line-1 rounded-[8px] border px-2 py-1.5 text-[11.5px] leading-snug"
              >
                <div className="flex items-center gap-1.5">
                  <span
                    className={cn(
                      "inline-block size-2 shrink-0 rounded-full",
                      COLORS[mark.color].swatch
                    )}
                  />
                  <span className="text-ink-3 text-[10.5px]">
                    {STYLES.find(s => s.id === mark.style)?.label}
                  </span>
                </div>
                <span className="text-ink-2 mt-0.5 line-clamp-2 block">
                  {SENTENCES[Number(index)]}
                </span>
                {mark.note && <p className="text-ink-1 mt-1 line-clamp-2">{mark.note}</p>}
                <p className="text-ink-3 mt-0.5 text-[10.5px]">第 3 页</p>
              </div>
            ))}
          </div>
        </aside>
        <div className="bg-page relative flex min-w-0 flex-1 justify-center overflow-hidden rounded-[12px]">
          <div className="bg-surface shadow-card relative mt-5 flex w-[min(560px,100%)] gap-0 rounded-[2px]">
            <div className="min-w-0 flex-1 px-9 pt-8 pb-6 font-serif max-sm:px-5">
              <p className="text-ink-3 mb-4 text-[11px] tracking-[0.2em]">第三章 · 心流的条件</p>
              <p className="text-[15px] leading-[2]">
                {SENTENCES.map((sentence, index) => {
                  const mark = marks[index];
                  return (
                    <span key={index} className="relative">
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={() => setActive(active === index ? null : index)}
                        onKeyDown={event => event.key === "Enter" && setActive(index)}
                        className={cn(
                          "cursor-text rounded-[2px] transition-colors duration-150",
                          mark ? markClass(mark) : "hover:bg-hover",
                          active === index && !mark && "bg-info-soft"
                        )}
                      >
                        {sentence}
                      </span>
                      {active === index && (
                        <span className="bg-surface shadow-float rounded-tau-md animate-doc-in absolute bottom-full left-0 z-10 mb-1.5 flex flex-col gap-1 p-1.5 font-sans whitespace-nowrap">
                          <span className="flex items-center gap-0.5">
                            {COLORS.map((color, colorIndex) => (
                              <button
                                key={color.name}
                                type="button"
                                aria-label={`${color.name}色`}
                                onClick={() => {
                                  const nextStyle = mark?.style ?? currentStyle;
                                  setMarks(map => ({
                                    ...map,
                                    [index]: { ...map[index], color: colorIndex, style: nextStyle },
                                  }));
                                  setActive(null);
                                }}
                                className="hover:bg-hover grid size-7 place-items-center rounded-[7px]"
                              >
                                <i
                                  className={cn(
                                    "size-3.5 rounded-full",
                                    color.swatch,
                                    mark?.color === colorIndex && "ring-ink-1 ring-2 ring-offset-1"
                                  )}
                                />
                              </button>
                            ))}
                            <i className="bg-line-1 mx-1 h-4 w-px" />
                            <button
                              type="button"
                              onClick={() => {
                                setMarks(map => ({
                                  ...map,
                                  [index]: {
                                    color: map[index]?.color ?? 0,
                                    style: map[index]?.style ?? currentStyle,
                                    note: map[index]?.note,
                                  },
                                }));
                                setWriting(index);
                                setDraft(marks[index]?.note ?? "");
                                setActive(null);
                              }}
                              className="text-ink-2 hover:bg-hover flex h-7 items-center gap-1 rounded-[7px] px-2 text-[12px]"
                            >
                              <MessageSquareText className="size-3.5" strokeWidth={1.75} />
                              写笔记
                            </button>
                            <span className="text-accent-text hover:bg-accent-soft flex h-7 items-center gap-1 rounded-[7px] px-2 text-[12px]">
                              <Sparkles className="size-3.5" strokeWidth={1.75} />
                              问 AI
                            </span>
                            <span className="text-ink-2 grid size-7 place-items-center">
                              <Copy className="size-3.5" strokeWidth={1.75} />
                            </span>
                          </span>
                          <span className="border-line-1 flex items-center gap-1 border-t pt-1">
                            {STYLES.map(styleItem => {
                              const selected = (mark?.style ?? currentStyle) === styleItem.id;
                              return (
                                <button
                                  key={styleItem.id}
                                  type="button"
                                  onClick={() => {
                                    setCurrentStyle(styleItem.id);
                                    setMarks(map => ({
                                      ...map,
                                      [index]: {
                                        color: map[index]?.color ?? 0,
                                        style: styleItem.id,
                                        note: map[index]?.note,
                                      },
                                    }));
                                  }}
                                  className={cn(
                                    "flex h-6 items-center gap-1 rounded-[6px] px-2 text-[11px] transition-colors",
                                    selected
                                      ? "bg-selected text-accent-text font-medium"
                                      : "text-ink-2 hover:bg-hover"
                                  )}
                                >
                                  {styleItem.id === "highlight" && (
                                    <Highlighter className="size-3" strokeWidth={1.75} />
                                  )}
                                  {styleItem.id === "underline" && (
                                    <Underline className="size-3" strokeWidth={1.75} />
                                  )}
                                  {styleItem.id === "squiggly" && (
                                    <span className="text-[10px] font-semibold underline decoration-wavy">
                                      U
                                    </span>
                                  )}
                                  {styleItem.id === "strikeout" && (
                                    <Strikethrough className="size-3" strokeWidth={1.75} />
                                  )}
                                  {styleItem.label}
                                </button>
                              );
                            })}
                          </span>
                        </span>
                      )}
                    </span>
                  );
                })}
              </p>
            </div>
            <div className="border-line-1 w-[150px] shrink-0 border-l border-dashed px-2.5 pt-16 max-md:hidden">
              {writing !== null ? (
                <div className="bg-surface border-line-1 shadow-card animate-doc-in rounded-[10px] border p-2.5 font-sans">
                  <p className="border-accent text-ink-2 line-clamp-2 border-l-2 pl-2 text-[11px]">
                    {SENTENCES[writing]}
                  </p>
                  <textarea
                    autoFocus
                    value={draft}
                    onChange={event => setDraft(event.target.value)}
                    placeholder="写下你的想法…"
                    rows={3}
                    className="placeholder:text-ink-3 mt-2 w-full resize-none bg-transparent text-[12px] outline-none select-text"
                  />
                  <div className="flex justify-end gap-1 text-[11.5px]">
                    <button
                      type="button"
                      onClick={() => setWriting(null)}
                      className="text-ink-2 hover:bg-hover rounded-[6px] px-2 py-0.5"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const note = draft.trim();
                        setMarks(map => ({
                          ...map,
                          [writing]: {
                            ...map[writing],
                            note: note || undefined,
                          },
                        }));
                        setWriting(null);
                      }}
                      className="bg-accent text-ink-inverse rounded-[6px] px-2 py-0.5"
                    >
                      保存
                    </button>
                  </div>
                </div>
              ) : (
                Object.entries(marks)
                  .filter(([, mark]) => mark.note)
                  .map(([index, mark]) => (
                    <div
                      key={index}
                      className="bg-surface border-line-1 animate-doc-in mb-2 rounded-[10px] border p-2.5 font-sans text-[12px] leading-snug"
                    >
                      {mark.note}
                    </div>
                  ))
              )}
            </div>
          </div>
        </div>
      </div>
    </AppWindow>
  );
}
