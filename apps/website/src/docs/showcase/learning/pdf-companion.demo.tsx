/**
 * PDF 边读边写与白板联动：左栏阅读 PDF，右栏可切换「关联文档」或「关联白板」；
 * 点左栏标注的「摘入笔记 / 直落白板」立即写入右栏并附带页码出处，点出处时左栏原文高亮闪烁回跳。
 */
import { useState } from "react";
import { ArrowRight, FileText, Presentation, Sparkles } from "lucide-react";
import { cn } from "@tau/ui";
import { AppWindow } from "../AppWindow.tsx";

interface QuoteItem {
  id: string;
  page: number;
  text: string;
  note: string;
}

const QUOTES: QuoteItem[] = [
  {
    id: "q1",
    page: 12,
    text: "深度工作是一种越来越稀缺、也越来越有价值的能力。",
    note: "每天保留两小时免打扰块",
  },
  {
    id: "q2",
    page: 18,
    text: "从一件事切到另一件，注意力会有一部分留在上一件上。",
    note: "避免频繁切消息造成注意力残留",
  },
];

export default function PdfCompanionDemo() {
  const [rightMode, setRightMode] = useState<"note" | "whiteboard">("note");
  const [noteQuotes, setNoteQuotes] = useState<QuoteItem[]>([QUOTES[0]]);
  const [boardQuotes, setBoardQuotes] = useState<QuoteItem[]>([QUOTES[0]]);
  const [flashId, setFlashId] = useState<string | null>(null);
  const [activePage, setActivePage] = useState(12);

  const sendToRight = (item: QuoteItem) => {
    if (rightMode === "note") {
      setNoteQuotes(prev => (prev.some(q => q.id === item.id) ? prev : [...prev, item]));
    } else {
      setBoardQuotes(prev => (prev.some(q => q.id === item.id) ? prev : [...prev, item]));
    }
  };

  const jumpBack = (item: QuoteItem) => {
    setActivePage(item.page);
    setFlashId(item.id);
    setTimeout(() => setFlashId(current => (current === item.id ? null : current)), 1100);
  };

  const rightList = rightMode === "note" ? noteQuotes : boardQuotes;

  return (
    <AppWindow
      active="pdfs"
      crumb={`PDF / 深度工作 · 第 ${activePage} 页`}
      height={440}
      paper={false}
    >
      <div className="flex h-full gap-3">
        <div className="bg-page flex min-w-0 flex-1 flex-col overflow-hidden rounded-[12px] p-3">
          <div className="bg-surface shadow-card flex-1 rounded-[4px] px-6 py-5 font-serif">
            <p className="text-ink-3 mb-3 font-sans text-[11px] tracking-[0.18em]">
              第一章 · 深度工作很有价值
            </p>
            <div className="flex flex-col gap-4">
              {QUOTES.map(item => {
                const inserted = rightList.some(q => q.id === item.id);
                const flashing = flashId === item.id;
                return (
                  <div
                    key={item.id}
                    className={cn(
                      "rounded-[8px] p-2.5 transition-all duration-200",
                      flashing ? "bg-accent-soft ring-accent ring-2" : "bg-page/60"
                    )}
                  >
                    <p className="text-ink-1 text-[13.5px] leading-[1.8]">
                      <span className="bg-tag-4-soft rounded-[2px] px-0.5">{item.text}</span>
                    </p>
                    <div className="mt-2 flex items-center justify-between gap-2 font-sans">
                      <span className="text-ink-3 text-[11px] tabular-nums">第 {item.page} 页</span>
                      <button
                        type="button"
                        onClick={() => sendToRight(item)}
                        className={cn(
                          "inline-flex items-center gap-1 rounded-[7px] px-2 py-0.5 text-[11.5px] font-medium transition-colors",
                          inserted
                            ? "bg-ok-soft text-ok"
                            : "bg-accent text-ink-inverse hover:opacity-90"
                        )}
                      >
                        {inserted
                          ? rightMode === "note"
                            ? "已摘入笔记"
                            : "已落入白板"
                          : rightMode === "note"
                            ? "摘入「读书笔记」"
                            : "直落右侧白板"}
                        {!inserted && <ArrowRight className="size-3" strokeWidth={2} />}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="bg-surface shadow-paper flex w-[46%] shrink-0 flex-col overflow-hidden rounded-[12px] max-sm:w-[52%]">
          <div className="border-line-1 flex items-center gap-1 border-b px-3 py-2">
            <button
              type="button"
              onClick={() => setRightMode("note")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-[12px] transition-colors",
                rightMode === "note"
                  ? "bg-selected text-accent-text font-medium"
                  : "text-ink-2 hover:bg-hover"
              )}
            >
              <FileText className="size-3.5" strokeWidth={1.75} />
              读书笔记
            </button>
            <button
              type="button"
              onClick={() => setRightMode("whiteboard")}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-[8px] px-2.5 py-1 text-[12px] transition-colors",
                rightMode === "whiteboard"
                  ? "bg-selected text-accent-text font-medium"
                  : "text-ink-2 hover:bg-hover"
              )}
            >
              <Presentation className="size-3.5" strokeWidth={1.75} />
              关联白板
            </button>
          </div>

          {rightMode === "note" ? (
            <div className="scrollbar-hide flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
              <p className="text-ink-1 text-[14px] font-semibold">《深度工作》核心摘录</p>
              {noteQuotes.map(item => (
                <div key={item.id} className="animate-doc-in">
                  <blockquote className="border-line-2 text-ink-2 border-l-2 pl-3 text-[12.5px] leading-relaxed">
                    {item.text}
                  </blockquote>
                  <p className="text-ink-1 mt-1.5 text-[12px]">{item.note}</p>
                  <button
                    type="button"
                    onClick={() => jumpBack(item)}
                    className="bg-accent-soft text-accent-text mt-1.5 inline-flex items-center gap-1 rounded-[6px] px-2 py-0.5 text-[11px] font-medium hover:opacity-85"
                  >
                    <Sparkles className="size-2.5" strokeWidth={2} />
                    深度工作.pdf · 第 {item.page} 页
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="bg-page relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3.5">
              <span className="text-ink-3 text-[11px]">白板画布 · 点击卡片底部页码回跳原文</span>
              <div className="flex flex-col gap-2.5">
                {boardQuotes.map(item => (
                  <div
                    key={item.id}
                    className="bg-surface border-line-1 shadow-card animate-doc-in rounded-[10px] border p-3"
                  >
                    <p className="border-accent text-ink-1 border-l-2 pl-2.5 text-[12px] leading-relaxed">
                      {item.text}
                    </p>
                    <div className="mt-2 flex items-center justify-between">
                      <span className="text-ink-3 text-[11px]">{item.note}</span>
                      <button
                        type="button"
                        onClick={() => jumpBack(item)}
                        className="bg-accent-soft text-accent-text rounded-[6px] px-2 py-0.5 text-[11px] font-medium hover:opacity-85"
                      >
                        第 {item.page} 页 ↗
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </AppWindow>
  );
}
