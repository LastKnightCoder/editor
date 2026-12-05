/**
 * 论文内链预读 + 选区 AI 气泡：
 * 1. 点击文中的 [1] 弹出参考文献预读卡片，支持「钉住」到右上角或「跳到第 11 页」并从底栏一键「返回第 3 页」；
 * 2. 点击关键句子触发「问 AI」轻气泡（解释 / 翻译），可将回答一键「存为页边批注」。
 */
import { useState } from "react";
import { ArrowLeft, BookmarkCheck, Pin, PinOff, Sparkles, X } from "lucide-react";
import { cn } from "@tau/ui";
import { AppWindow } from "../AppWindow.tsx";

type AiAction = "explain" | "translate";

const AI_ANSWERS: Record<AiAction, { label: string; text: string }> = {
  explain: {
    label: "解释这段内容",
    text: "核心思路是用自注意力直接计算任意两个词的关联，不再按顺序一步步递推，因此训练更容易并行，也更能抓住长距离依赖。",
  },
  translate: {
    label: "翻译成中文",
    text: "我们提出一种完全基于注意力机制的全新网络架构 Transformer，彻底省去了循环和卷积结构。",
  },
};

export default function PdfReadingAssistDemo() {
  const [page, setPage] = useState<3 | 11>(3);
  const [refOpen, setRefOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [aiMode, setAiMode] = useState<AiAction>("explain");
  const [marginNotes, setMarginNotes] = useState<string[]>([]);

  const jumpToRef = () => {
    setPage(11);
    setRefOpen(false);
  };

  const saveToMargin = () => {
    const text = AI_ANSWERS[aiMode].text;
    if (!marginNotes.includes(text)) {
      setMarginNotes(prev => [...prev, text]);
    }
    setAiOpen(false);
  };

  return (
    <AppWindow
      active="pdfs"
      crumb={`PDF / Attention Is All You Need · 第 ${page} 页`}
      height={440}
      paper={false}
    >
      <div className="bg-page relative flex h-full justify-center overflow-hidden rounded-[12px] px-4 pt-4 pb-12">
        {pinned && (
          <div className="bg-surface border-line-1 shadow-float animate-doc-in absolute top-3 right-3 z-20 w-[220px] rounded-[10px] border p-2.5 text-[11.5px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-accent-text font-medium">已钉住 · 第 11 页</span>
              <button
                type="button"
                aria-label="取消钉住"
                onClick={() => setPinned(false)}
                className="text-ink-3 hover:bg-hover grid size-5 place-items-center rounded-[5px]"
              >
                <PinOff className="size-3" strokeWidth={1.75} />
              </button>
            </div>
            <p className="text-ink-2 mt-1.5 leading-relaxed">
              [1] Bahdanau et al. (2015). Neural Machine Translation by Jointly Learning to Align
              and Translate.
            </p>
          </div>
        )}

        <div className="bg-surface shadow-card relative flex w-[min(640px,100%)] rounded-[2px]">
          <div className="min-w-0 flex-1 px-8 pt-7 pb-6 font-serif max-sm:px-5">
            {page === 3 ? (
              <>
                <p className="text-ink-3 mb-3 font-sans text-[11px] tracking-[0.18em]">
                  1 INTRODUCTION · 第 3 页
                </p>
                <p className="text-ink-1 text-[14px] leading-[1.95]">
                  循环神经网络长期是序列建模的主流方法，但其顺序计算特性限制了长序列上的并行训练。注意力机制{" "}
                  <span className="relative inline-block">
                    <button
                      type="button"
                      onClick={() => {
                        setRefOpen(v => !v);
                        setAiOpen(false);
                      }}
                      className="bg-info-soft text-info hover:bg-selected rounded-[4px] px-1 font-sans text-[12px] font-medium transition-colors"
                    >
                      [1]
                    </button>
                    {refOpen && (
                      <span className="bg-surface border-line-1 shadow-float animate-doc-in absolute top-full left-0 z-20 mt-1.5 block w-[260px] rounded-[10px] border p-3 text-left font-sans text-[12px]">
                        <span className="text-ink-3 flex items-center justify-between text-[11px]">
                          <span>参考文献预读 · 第 11 页</span>
                          <span className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setPinned(true);
                                setRefOpen(false);
                              }}
                              className="text-ink-2 hover:bg-hover inline-flex items-center gap-0.5 rounded-[5px] px-1.5 py-0.5"
                            >
                              <Pin className="size-3" strokeWidth={1.75} />
                              钉住
                            </button>
                            <button
                              type="button"
                              aria-label="关闭预读"
                              onClick={() => setRefOpen(false)}
                              className="text-ink-3 hover:bg-hover grid size-5 place-items-center rounded-[5px]"
                            >
                              <X className="size-3" strokeWidth={1.75} />
                            </button>
                          </span>
                        </span>
                        <span className="text-ink-1 mt-1.5 block leading-relaxed">
                          [1] Dzmitry Bahdanau, Kyunghyun Cho, Yoshua Bengio. Neural Machine
                          Translation by Jointly Learning to Align and Translate. ICLR 2015.
                        </span>
                        <button
                          type="button"
                          onClick={jumpToRef}
                          className="text-accent-text hover:bg-accent-soft mt-2 inline-flex items-center rounded-[6px] px-2 py-1 text-[11.5px] font-medium"
                        >
                          跳到第 11 页 →
                        </button>
                      </span>
                    )}
                  </span>{" "}
                  允许在不考虑距离的情况下直接建立依赖关系。
                </p>

                <p className="text-ink-1 relative mt-4 text-[14px] leading-[1.95]">
                  <span
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setAiOpen(v => !v);
                      setRefOpen(false);
                    }}
                    onKeyDown={event => event.key === "Enter" && setAiOpen(v => !v)}
                    className="bg-tag-4-soft cursor-pointer rounded-[3px] px-0.5 transition-colors hover:opacity-90"
                  >
                    We propose a new simple network architecture, the Transformer, based solely on
                    attention mechanisms, dispensing with recurrence and convolutions entirely.
                  </span>

                  {aiOpen && (
                    <span className="bg-surface border-line-1 shadow-float animate-doc-in absolute top-full left-0 z-20 mt-2 block w-[min(360px,100%)] rounded-[12px] border p-3 font-sans">
                      <span className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1">
                          {(["explain", "translate"] as const).map(action => (
                            <button
                              key={action}
                              type="button"
                              onClick={() => setAiMode(action)}
                              className={cn(
                                "inline-flex items-center gap-1 rounded-[7px] px-2 py-1 text-[11.5px] transition-colors",
                                aiMode === action
                                  ? "bg-accent-soft text-accent-text font-medium"
                                  : "text-ink-2 hover:bg-hover"
                              )}
                            >
                              <Sparkles className="size-3" strokeWidth={1.75} />
                              {AI_ANSWERS[action].label}
                            </button>
                          ))}
                        </span>
                        <button
                          type="button"
                          aria-label="关闭气泡"
                          onClick={() => setAiOpen(false)}
                          className="text-ink-3 hover:bg-hover grid size-6 place-items-center rounded-[6px]"
                        >
                          <X className="size-3.5" strokeWidth={1.75} />
                        </button>
                      </span>
                      <span className="text-ink-1 mt-2 block text-[12.5px] leading-relaxed">
                        {AI_ANSWERS[aiMode].text}
                      </span>
                      <span className="mt-2.5 flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={saveToMargin}
                          className="bg-accent text-ink-inverse inline-flex items-center gap-1 rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium hover:opacity-90"
                        >
                          <BookmarkCheck className="size-3" strokeWidth={1.75} />
                          存为页边批注
                        </button>
                      </span>
                    </span>
                  )}
                </p>
              </>
            ) : (
              <>
                <p className="text-ink-3 mb-3 font-sans text-[11px] tracking-[0.18em]">
                  REFERENCES · 第 11 页
                </p>
                <div className="bg-accent-soft/70 border-accent rounded-[8px] border-l-2 p-3 text-[13.5px] leading-relaxed">
                  [1] Dzmitry Bahdanau, Kyunghyun Cho, Yoshua Bengio. Neural Machine Translation by
                  Jointly Learning to Align and Translate. ICLR 2015.
                </div>
                <p className="text-ink-3 mt-3 text-[13px] leading-relaxed">
                  [2] Jimmy Lei Ba, Jamie Ryan Kiros, Geoffrey E. Hinton. Layer Normalization.
                  arXiv:1607.06450, 2016.
                </p>
              </>
            )}
          </div>

          <div className="border-line-1 w-[176px] shrink-0 border-l border-dashed px-3 pt-14 max-md:hidden">
            <p className="text-ink-3 mb-2 font-sans text-[11px]">页边批注</p>
            {marginNotes.length === 0 ? (
              <p className="text-ink-3 font-sans text-[11.5px] leading-relaxed">
                点左侧黄色句子选「问 AI」，可将回答存到这里对照阅读。
              </p>
            ) : (
              marginNotes.map((note, idx) => (
                <div
                  key={idx}
                  className="bg-surface border-line-1 animate-doc-in mb-2 rounded-[9px] border p-2.5 font-sans text-[11.5px] leading-relaxed"
                >
                  <span className="text-accent-text mb-1 flex items-center gap-1 text-[10.5px] font-medium">
                    <Sparkles className="size-3" strokeWidth={1.75} />
                    AI 伴读批注
                  </span>
                  <span className="text-ink-1">{note}</span>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="bg-surface shadow-float border-line-1 absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full border px-3 py-1 text-[12px]">
          {page === 11 && (
            <button
              type="button"
              onClick={() => setPage(3)}
              className="bg-accent-soft text-accent-text inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-medium"
            >
              <ArrowLeft className="size-3" strokeWidth={2} />
              返回第 3 页
            </button>
          )}
          <span className="text-ink-2 tabular-nums">第 {page} / 15 页</span>
          <span className="text-ink-3 text-[11px]">点 [1] 预读 · 点黄句问 AI</span>
        </div>
      </div>
    </AppWindow>
  );
}
