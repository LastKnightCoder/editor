/**
 * PDF 资料管理与书目整理：按层级标签与阅读状态筛选、切换封面/列表视图，
 * 打开论文信息卡输入 DOI 一键「识别补全」作者、年份与出处并复制 BibTeX。
 */
import { useState } from "react";
import {
  BookOpen,
  Check,
  Copy,
  FileText,
  FolderTree,
  LayoutGrid,
  List,
  Sparkles,
  Tag,
} from "lucide-react";
import { cn } from "@tau/ui";
import { AppWindow } from "../AppWindow.tsx";

type ReadStatus = "unread" | "reading" | "done";

interface PdfRecord {
  id: string;
  title: string;
  fileName: string;
  author: string;
  year: string;
  venue: string;
  doi?: string;
  tags: string[];
  status: ReadStatus;
  progress: string;
  coverTone: string;
}

const INITIAL_PDFS: PdfRecord[] = [
  {
    id: "transformer",
    title: "1706.03762.pdf",
    fileName: "1706.03762.pdf",
    author: "",
    year: "",
    venue: "",
    doi: "10.48550/arXiv.1706.03762",
    tags: ["论文/深度学习"],
    status: "reading",
    progress: "第 5 / 15 页",
    coverTone: "bg-tag-2-soft text-tag-2",
  },
  {
    id: "ml-lec03",
    title: "第 3 讲：反向传播与梯度检查",
    fileName: "lec03_backprop.pdf",
    author: "CS231n 课程组",
    year: "2025",
    venue: "机器学习讲义",
    tags: ["课程/机器学习"],
    status: "done",
    progress: "已读完 · 28 页",
    coverTone: "bg-tag-1-soft text-tag-1",
  },
  {
    id: "deep-work",
    title: "深度工作",
    fileName: "深度工作.pdf",
    author: "Cal Newport",
    year: "2016",
    venue: "Grand Central",
    tags: ["读书"],
    status: "reading",
    progress: "第 42 / 218 页",
    coverTone: "bg-tag-4-soft text-tag-4",
  },
  {
    id: "ml-hw2",
    title: "正则化与交叉验证笔记",
    fileName: "regularization_notes.pdf",
    author: "机器学习课程组",
    year: "2025",
    venue: "课程补充材料",
    tags: ["课程/机器学习"],
    status: "unread",
    progress: "共 18 页",
    coverTone: "bg-tag-3-soft text-tag-3",
  },
];

const TAG_TREE = ["全部", "课程/机器学习", "论文/深度学习", "读书"];

const STATUS_META: Record<ReadStatus, { label: string; badge: string }> = {
  unread: { label: "待读", badge: "bg-hover text-ink-2" },
  reading: { label: "在读", badge: "bg-accent-soft text-accent-text" },
  done: { label: "已读", badge: "bg-ok-soft text-ok" },
};

const NEXT_STATUS: Record<ReadStatus, ReadStatus> = {
  unread: "reading",
  reading: "done",
  done: "unread",
};

export default function PdfLibraryDemo() {
  const [pdfs, setPdfs] = useState<PdfRecord[]>(INITIAL_PDFS);
  const [selectedTag, setSelectedTag] = useState("全部");
  const [statusFilter, setStatusFilter] = useState<ReadStatus | "all">("all");
  const [layout, setLayout] = useState<"grid" | "list">("list");
  const [enriched, setEnriched] = useState(false);
  const [copiedBib, setCopiedBib] = useState(false);

  const visible = pdfs.filter(item => {
    if (selectedTag !== "全部" && !item.tags.includes(selectedTag)) return false;
    if (statusFilter !== "all" && item.status !== statusFilter) return false;
    return true;
  });

  const targetPaper = pdfs.find(item => item.id === "transformer")!;

  const runEnrich = () => {
    setPdfs(list =>
      list.map(item =>
        item.id === "transformer"
          ? {
              ...item,
              title: "Attention Is All You Need",
              author: "Ashish Vaswani 等",
              year: "2017",
              venue: "NeurIPS 2017",
            }
          : item
      )
    );
    setEnriched(true);
  };

  const toggleStatus = (id: string) => {
    setPdfs(list =>
      list.map(item => (item.id === id ? { ...item, status: NEXT_STATUS[item.status] } : item))
    );
  };

  const copyBibtex = () => {
    setCopiedBib(true);
    setTimeout(() => setCopiedBib(false), 2000);
  };

  return (
    <AppWindow active="pdfs" crumb="PDF" height={450} paper={false}>
      <div className="flex h-full gap-3">
        <aside className="bg-surface shadow-paper flex w-[156px] shrink-0 flex-col rounded-[12px] p-3 max-sm:hidden">
          <div className="text-ink-3 mb-2 flex items-center gap-1.5 text-[11.5px] font-medium">
            <FolderTree className="size-3.5" strokeWidth={1.75} />
            标签目录
          </div>
          <div className="flex flex-col gap-0.5">
            {TAG_TREE.map(tag => {
              const count =
                tag === "全部" ? pdfs.length : pdfs.filter(p => p.tags.includes(tag)).length;
              const active = selectedTag === tag;
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setSelectedTag(tag)}
                  className={cn(
                    "flex items-center justify-between rounded-[8px] px-2 py-1.5 text-left text-[12px] transition-colors",
                    active
                      ? "bg-selected text-accent-text font-medium"
                      : "text-ink-2 hover:bg-hover"
                  )}
                >
                  <span className="flex min-w-0 items-center gap-1.5 truncate">
                    <Tag className="size-3 shrink-0 opacity-70" strokeWidth={1.75} />
                    <span className="truncate">{tag}</span>
                  </span>
                  <span className="text-ink-3 text-[11px] tabular-nums">{count}</span>
                </button>
              );
            })}
          </div>
          <div className="border-line-1 bg-page mt-auto rounded-[10px] border p-2.5">
            <p className="text-ink-1 text-[11.5px] font-medium">书目识别补全</p>
            <p className="text-ink-3 mt-1 truncate font-mono text-[10.5px]">{targetPaper.doi}</p>
            <div className="mt-2 flex flex-col gap-1.5">
              <button
                type="button"
                onClick={runEnrich}
                disabled={enriched}
                className={cn(
                  "flex h-7 items-center justify-center gap-1 rounded-[7px] text-[11.5px] font-medium transition-colors",
                  enriched ? "bg-ok-soft text-ok" : "bg-accent text-ink-inverse hover:opacity-90"
                )}
              >
                {enriched ? (
                  <>
                    <Check className="size-3" strokeWidth={2} />
                    已补全书目
                  </>
                ) : (
                  <>
                    <Sparkles className="size-3" strokeWidth={1.75} />
                    识别补全
                  </>
                )}
              </button>
              {enriched && (
                <button
                  type="button"
                  onClick={copyBibtex}
                  className="border-line-1 bg-surface text-ink-2 hover:bg-hover flex h-6 items-center justify-center gap-1 rounded-[7px] border text-[11px]"
                >
                  {copiedBib ? (
                    <>
                      <Check className="text-ok size-3" strokeWidth={2} />
                      已复制 BibTeX
                    </>
                  ) : (
                    <>
                      <Copy className="size-3" strokeWidth={1.75} />
                      复制 BibTeX
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        </aside>

        <div className="bg-surface shadow-paper flex min-w-0 flex-1 flex-col overflow-hidden rounded-[12px]">
          <div className="border-line-1 flex items-center justify-between gap-2 border-b px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-1">
              {(["all", "unread", "reading", "done"] as const).map(key => {
                const active = statusFilter === key;
                const label = key === "all" ? "全部" : STATUS_META[key].label;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setStatusFilter(key)}
                    className={cn(
                      "rounded-full px-2.5 py-0.5 text-[12px] transition-colors",
                      active
                        ? "bg-selected text-accent-text font-medium"
                        : "text-ink-2 hover:bg-hover"
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="封面排布"
                onClick={() => setLayout("grid")}
                className={cn(
                  "grid size-7 place-items-center rounded-[7px]",
                  layout === "grid" ? "bg-selected text-accent-text" : "text-ink-3 hover:bg-hover"
                )}
              >
                <LayoutGrid className="size-3.5" strokeWidth={1.75} />
              </button>
              <button
                type="button"
                aria-label="列表排布"
                onClick={() => setLayout("list")}
                className={cn(
                  "grid size-7 place-items-center rounded-[7px]",
                  layout === "list" ? "bg-selected text-accent-text" : "text-ink-3 hover:bg-hover"
                )}
              >
                <List className="size-3.5" strokeWidth={1.75} />
              </button>
            </div>
          </div>

          <div className="scrollbar-hide min-h-0 flex-1 overflow-y-auto p-3">
            {layout === "list" ? (
              <div className="flex flex-col gap-1.5">
                {visible.map(item => {
                  const meta = STATUS_META[item.status];
                  return (
                    <div
                      key={item.id}
                      className="border-line-1 hover:bg-hover/60 flex items-center gap-3 rounded-[10px] border px-3 py-2.5 transition-colors"
                    >
                      <span
                        className={cn(
                          "grid size-9 shrink-0 place-items-center rounded-[8px]",
                          item.coverTone
                        )}
                      >
                        <FileText className="size-4" strokeWidth={1.75} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-ink-1 truncate text-[13px] font-medium">{item.title}</p>
                        <p className="text-ink-3 mt-0.5 truncate text-[11.5px]">
                          {item.author
                            ? `${item.author} · ${item.year} · ${item.venue}`
                            : `${item.fileName}（未补全书目）`}
                        </p>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {item.tags.map(tag => (
                            <span
                              key={tag}
                              className="bg-page text-ink-2 rounded-[5px] px-1.5 py-0.5 text-[10.5px]"
                            >
                              #{tag}
                            </span>
                          ))}
                          <span className="text-ink-3 text-[10.5px]">{item.progress}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => toggleStatus(item.id)}
                        title="点击切换阅读状态"
                        className={cn(
                          "shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                          meta.badge
                        )}
                      >
                        {meta.label}
                      </button>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                {visible.map(item => {
                  const meta = STATUS_META[item.status];
                  return (
                    <div
                      key={item.id}
                      className="border-line-1 bg-page/60 flex flex-col rounded-[10px] border p-2.5"
                    >
                      <div
                        className={cn(
                          "flex h-20 flex-col justify-between rounded-[7px] p-2.5",
                          item.coverTone
                        )}
                      >
                        <BookOpen className="size-4 opacity-80" strokeWidth={1.75} />
                        <p className="line-clamp-2 text-[12px] leading-snug font-semibold">
                          {item.title}
                        </p>
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-1">
                        <span className="text-ink-3 truncate text-[11px]">
                          {item.author || item.fileName}
                        </span>
                        <button
                          type="button"
                          onClick={() => toggleStatus(item.id)}
                          className={cn(
                            "shrink-0 rounded-full px-2 py-0.5 text-[10.5px] font-medium",
                            meta.badge
                          )}
                        >
                          {meta.label}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </AppWindow>
  );
}
