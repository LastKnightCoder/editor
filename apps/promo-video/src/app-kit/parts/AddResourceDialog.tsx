/**
 * Notebook「添加资料」弹窗，结构摘自 features/vibe-learning/views/VibeLearningView/AddResourceModal.tsx（540 宽，分段 文件 / 网页 / 视频 / 笔记）
 * 与 components/EntityPicker（「把笔记加入资料」720 宽，多选）。各段状态由调用方给。
 */
import type { ReactNode } from "react";
import clsx from "clsx";
import { Check, Clapperboard, FileText, Globe, NotebookPen, Plus, Search, Upload, type LucideIcon } from "lucide-react";
import { Button } from "@tau/ui";
import { DialogFrame, Pressed } from "./Dialog";
import { SpinnerLook } from "./FormLook";
import { LectureCover } from "./LectureSlide";

export type AddTab = "file" | "url" | "video" | "note";

const TABS: { value: AddTab; icon: LucideIcon; label: string }[] = [
  { value: "file", icon: FileText, label: "文件" },
  { value: "url", icon: Globe, label: "网页" },
  { value: "video", icon: Clapperboard, label: "视频" },
  { value: "note", icon: NotebookPen, label: "笔记" },
];

const SELECT_TRIGGER = "border-line-1 bg-surface text-ink-1 rounded-tau-sm inline-flex w-full items-center gap-2 border text-tau-body h-[34px] pr-[5px] pl-3";

function SegmentedTabs({ active }: { active: AddTab }) {
  return (
    <div className="border-line-1 bg-surface inline-flex w-fit items-stretch rounded-[9px] border">
      {TABS.map(tab => (
        <span
          key={tab.value}
          data-hit={`tab:${tab.value}`}
          className={clsx(
            "text-tau-meta border-line-1 relative inline-flex h-[32px] items-center gap-1.5 px-[16px] font-medium [&+&]:border-l",
            "first:rounded-l-[8px] last:rounded-r-[8px]",
            tab.value === active ? "bg-accent-soft text-accent-text font-semibold" : "text-ink-2"
          )}
        >
          <tab.icon size={14} strokeWidth={1.75} className="shrink-0" />
          {tab.label}
        </span>
      ))}
    </div>
  );
}

function FieldRow({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="flex items-center gap-2">
        <span className="text-ink-2 text-[12px]">{label}</span>
        {hint && <span className="text-ink-3 text-[11.5px]">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

/** ResourceSelectInput：h-10 pl-3.5，正文 body-lg */
function TextInput({ value, placeholder, caret, mono, hit }: { value?: string; placeholder: string; caret?: boolean; mono?: boolean; hit?: string }) {
  return (
    <span data-hit={hit} className={clsx("border-line-1 bg-surface rounded-tau-sm flex h-10 min-w-0 items-center gap-2 border pr-1 pl-3.5", caret && "border-accent shadow-[var(--tau-focus-ring)]")}>
      <span className={clsx("text-tau-body-lg min-w-0 flex-1 truncate", value ? "text-ink-1" : "text-ink-3", mono && value && "font-tau-mono text-tau-body")}>
        {value || placeholder}
        {caret && <i className="bg-accent ml-px inline-block h-[1.2em] w-[1.5px] translate-y-[3px]" />}
      </span>
    </span>
  );
}

function StatusBlock({ text, sub, ok }: { text: string; sub?: string; ok?: boolean }) {
  return (
    <div className="flex flex-col items-center gap-2 py-8 text-center">
      {ok ? (
        <span className="bg-ok-soft text-ok grid size-9 place-items-center rounded-full">
          <Check className="size-4" strokeWidth={2} />
        </span>
      ) : (
        <SpinnerLook className="size-5" />
      )}
      <span className="text-tau-body text-ink-1 font-medium">{text}</span>
      {sub && <span className="text-tau-sm text-ink-3">{sub}</span>}
    </div>
  );
}

export type AddResourceState =
  | { tab: "file"; dragOver?: boolean; uploaded?: string[] }
  | { tab: "url"; url?: string; caret?: boolean; step?: "fetching" | "extracting" | "saving" | "done" }
  | { tab: "video"; provider: string; url?: string; caret?: boolean; parsing?: boolean; resolved?: { title: string; variants: string[]; selected: number; appear: number }; step?: "adding" | "done" }
  | { tab: "note" };

export function AddResourceDialog({ state, appear, pressed }: { state: AddResourceState; appear: number; pressed?: "clip" | "parse" | "add" | "pick" | "done" }) {
  const primary = (hit: string, on: boolean, label: ReactNode, disabled?: boolean) => (
    <span data-hit={hit}>
      <Pressed on={on}>
        <Button variant="primary" size="sm" disabled={disabled}>
          {label}
        </Button>
      </Pressed>
    </span>
  );
  const close = (label: string) => (
    <span data-hit="done">
      <Pressed on={pressed === "done"}>
        <Button variant="secondary" size="sm">
          {label}
        </Button>
      </Pressed>
    </span>
  );

  let body: ReactNode;
  let footer: ReactNode;
  if (state.tab === "file") {
    const uploaded = state.uploaded ?? [];
    body = (
      <div className="flex flex-col gap-3">
        <span
          data-hit="select-to:pdf"
          className={clsx("rounded-tau-md flex flex-col items-center gap-2 border border-dashed px-6 py-8 text-center", state.dragOver ? "border-accent bg-accent-soft/40" : "border-line-1")}
        >
          <Upload className="text-ink-2 size-5" strokeWidth={1.75} />
          <span className="text-tau-body text-ink-1 font-medium">点击或拖入文件</span>
          <span className="text-tau-sm text-ink-3">PDF、Office、Markdown、音视频、图片</span>
        </span>
        {uploaded.length > 0 && (
          <div className="flex flex-col gap-0.5">
            {uploaded.map(name => (
              <div key={name} className="text-tau-meta text-ink-2 flex items-center gap-2 px-1 py-1">
                <Check className="text-ok size-4 shrink-0" strokeWidth={2} />
                <span className="truncate">{name}</span>
              </div>
            ))}
            <p className="text-tau-sm text-ink-3 m-0 mt-1 px-1">已加入资料，正在后台转换与索引</p>
          </div>
        )}
      </div>
    );
    footer = close(uploaded.length > 0 ? "完成" : "取消");
  } else if (state.tab === "url") {
    const step = state.step;
    body =
      step === "done" ? (
        <StatusBlock ok text="剪藏完成" sub="已加入资料，正在后台索引" />
      ) : step ? (
        <StatusBlock text={step === "fetching" ? "正在获取网页…" : step === "extracting" ? "正在提取正文…" : "正在保存…"} />
      ) : (
        <div className="flex flex-col gap-3.5">
          <FieldRow label="网页地址">
            <TextInput hit="url" value={state.url} placeholder="https://example.com/article" caret={state.caret} mono />
          </FieldRow>
          <FieldRow label="标题" hint="可选，留空从网页提取">
            <TextInput placeholder="网页标题" />
          </FieldRow>
        </div>
      );
    footer = step ? (
      close(step === "done" ? "完成" : "取消")
    ) : (
      <>
        <Button variant="secondary" size="sm">
          取消
        </Button>
        {primary("clip", pressed === "clip", "开始剪藏", !state.url)}
      </>
    );
  } else if (state.tab === "video") {
    const { resolved, step } = state;
    body =
      step === "done" ? (
        <StatusBlock ok text="已加入资料" sub="视频正在后台下载与转录" />
      ) : step === "adding" ? (
        <StatusBlock text="正在添加视频…" />
      ) : resolved ? (
        <div data-hit="resolved" className="flex flex-col gap-3.5" style={{ opacity: resolved.appear, transform: `translateY(${(1 - resolved.appear) * 6}px)` }}>
          <div className="flex items-center gap-3">
            <span className="rounded-tau-sm relative h-[54px] w-24 shrink-0 overflow-hidden">
              <LectureCover kind="focused" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-tau-body text-ink-1 truncate font-semibold">{resolved.title}</div>
              <div className="text-tau-sm text-ink-3">{state.provider}</div>
            </div>
          </div>
          <FieldRow label="清晰度">
            <span className={SELECT_TRIGGER}>
              <span className="min-w-0 flex-1 truncate text-left">{resolved.variants[resolved.selected]}</span>
              <svg viewBox="0 0 16 16" className="text-ink-3 size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.75}>
                <path d="m4 6 4 4 4-4" />
              </svg>
            </span>
          </FieldRow>
        </div>
      ) : (
        <div className="flex flex-col gap-3.5">
          <FieldRow label="视频来源">
            <span className={SELECT_TRIGGER}>
              <span className="min-w-0 flex-1 truncate text-left">{state.provider}</span>
              <svg viewBox="0 0 16 16" className="text-ink-3 size-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.75}>
                <path d="m4 6 4 4 4-4" />
              </svg>
            </span>
          </FieldRow>
          <FieldRow label="视频链接">
            <TextInput hit="video-url" value={state.url} placeholder="粘贴视频链接" caret={state.caret && !state.parsing} mono />
          </FieldRow>
        </div>
      );
    footer =
      step === "done" ? (
        close("完成")
      ) : step === "adding" ? (
        close("取消")
      ) : resolved ? (
        <>
          <Button variant="secondary" size="sm">
            返回
          </Button>
          {primary("add", pressed === "add", "加入资料")}
        </>
      ) : (
        <>
          <Button variant="secondary" size="sm" disabled={state.parsing}>
            取消
          </Button>
          {primary(
            "parse",
            pressed === "parse",
            state.parsing ? (
              <>
                <SpinnerLook current className="size-[13px]" />
                正在解析…
              </>
            ) : (
              "解析视频"
            ),
            !state.url || state.parsing
          )}
        </>
      );
  } else {
    body = (
      <div className="flex flex-col items-center gap-3 px-6 py-6 text-center">
        <NotebookPen className="text-ink-2 size-5" strokeWidth={1.75} />
        <p className="text-tau-meta text-ink-2 m-0 max-w-[34ch] leading-relaxed">从卡片库、文章、项目文档和日记里挑已有的笔记加入资料，可以一次选多篇。</p>
        <span data-hit="pick">
          <Pressed on={pressed === "pick"}>
            <Button variant="secondary" size="sm">
              选择笔记
            </Button>
          </Pressed>
        </span>
      </div>
    );
    footer = close("取消");
  }

  return (
    <DialogFrame title="添加资料" icon={<Plus strokeWidth={1.75} />} width={540} appear={appear} footer={footer}>
      <div className="min-h-0 pt-[14px] pr-[18px] pb-[22px] pl-6">
        <div className="flex flex-col gap-4">
          <SegmentedTabs active={state.tab} />
          {body}
        </div>
      </div>
    </DialogFrame>
  );
}

export type PickerItem = { title: string; kind: string; excerpt?: string; time: string };

/** 「把笔记加入资料」：EntityPicker 多选，搜索 + 类型分段 + 列表，底栏「已选 N 项」 */
export function NotePickerDialog({ items, picked, appear, pressed }: { items: PickerItem[]; picked: string[]; appear: number; pressed?: boolean }) {
  return (
    <DialogFrame
      title="把笔记加入资料"
      width={720}
      appear={appear}
      footer={
        <>
          <span className="text-ink-2 mr-auto flex items-center gap-3 text-[12.5px]">{picked.length ? `已选 ${picked.length} 项` : "未选择"}</span>
          <Button variant="secondary" size="sm">
            取消
          </Button>
          <span data-hit="picker-add">
            <Pressed on={!!pressed}>
              <Button variant="primary" size="sm" disabled={!picked.length}>
                加入资料
              </Button>
            </Pressed>
          </span>
        </>
      }
    >
      <div className="min-h-0 pt-[14px] pr-[18px] pb-[22px] pl-6">
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2.5">
            <span className="rounded-tau-sm border-line-1 bg-surface text-tau-body flex h-[34px] min-w-0 flex-1 items-center gap-2 border pr-1 pl-3">
              <Search className="text-ink-3 size-[14px] shrink-0" strokeWidth={1.75} />
              <span className="text-ink-3 min-w-0 flex-1 truncate">搜索笔记…</span>
            </span>
            <div className="border-line-1 bg-surface rounded-tau-sm inline-flex w-fit items-stretch border">
              {["全部", "卡片", "文章", "项目文档", "日记"].map((label, i) => (
                <span
                  key={label}
                  className={clsx(
                    "text-tau-sm border-line-1 inline-flex h-[26px] items-center px-[14px] font-medium [&+&]:border-l first:rounded-l-[7px] last:rounded-r-[7px]",
                    i === 0 ? "bg-accent-soft text-accent-text font-semibold" : "text-ink-2"
                  )}
                >
                  {label}
                </span>
              ))}
            </div>
          </div>
          <div className="-mr-3.5 h-[400px] overflow-hidden pr-2">
            {items.map((item, i) => {
              const on = picked.includes(item.title);
              return (
                <div key={item.title} data-hit={`pick:${i}`} className={clsx("flex w-full items-center gap-[11px] rounded-[10px] px-2.5 py-[9px]", on && "bg-selected")}>
                  <span className={clsx("grid size-4 shrink-0 place-items-center rounded-[5px] border-[1.5px]", on ? "bg-accent border-accent text-ink-inverse" : "border-ink-3 text-transparent")}>
                    <Check className="size-[11px]" strokeWidth={3} />
                  </span>
                  <NotebookPen className="text-ink-3 size-[14px] shrink-0" strokeWidth={1.75} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-ink-1 truncate text-[13px] font-medium">{item.title}</span>
                    {item.excerpt && <span className="text-ink-3 truncate text-[12px]">{item.excerpt}</span>}
                  </span>
                  <span className="text-ink-3 shrink-0 text-[11.5px]">{[item.kind, item.time].join(" · ")}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </DialogFrame>
  );
}
