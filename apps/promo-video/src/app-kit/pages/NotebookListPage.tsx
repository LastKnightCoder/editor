/**
 * Notebook 列表页与「新建 Notebook」弹窗，结构摘自 features/shared/cockpit（EntityCockpit 工具栏 + 网格卡 CockpitGridCard、EntityDialog）
 * 与 features/vibe-learning/views/VibeLearningListView（图标 FlaskConical、accent 模块色、「N 份资料」）。
 */
import clsx from "clsx";
import { ArrowDownUp, ChevronDown, FileText, FlaskConical, LayoutGrid, Plus } from "lucide-react";
import { Button } from "@tau/ui";
import { DialogFrame, Pressed } from "../parts/Dialog";
import { NB_LIST } from "../../mock/notebook";

type ListItem = { title: string; desc: string; count: number; last?: string; time: string };

function GridCard({ item, appear = 1, hit }: { item: ListItem; appear?: number; hit?: string }) {
  return (
    <article
      data-hit={hit}
      className="bg-surface border-line-1 relative flex flex-col rounded-[var(--tau-radius-md)] border px-4 pt-3.5 pb-[13px]"
      style={appear < 1 ? { opacity: Math.min(1, appear * 1.6), transform: `translateY(${(1 - appear) * 10}px) scale(${0.97 + 0.03 * appear})` } : undefined}
    >
      <div className="flex min-w-0 items-center gap-2.5 pr-14">
        <span className="bg-accent-soft text-accent-text grid size-8 shrink-0 place-items-center rounded-[10px]">
          <FlaskConical className="size-4" strokeWidth={1.9} />
        </span>
        <h3 className="m-0 min-w-0 truncate text-[14.5px] font-semibold tracking-[-0.005em]">{item.title}</h3>
      </div>
      <p className="text-ink-2 mt-2 line-clamp-2 text-[12.5px] leading-[1.6]">{item.desc}</p>
      <div className="mt-auto flex flex-col gap-2.5 pt-3">
        {item.last && (
          <p className="text-ink-2 bg-hover rounded-tau-sm m-0 flex h-[30px] min-w-0 items-center gap-1.5 px-2.5 text-[12px]">
            <FileText className="text-ink-3 size-[13px] shrink-0" strokeWidth={1.75} />
            <span className="text-ink-3 shrink-0">上次看到</span>
            <span className="truncate">{item.last}</span>
          </p>
        )}
        <p className="text-ink-3 m-0 flex items-center gap-2 text-[11.5px] tabular-nums">
          <span>{item.count} 份资料</span>
          <span className="bg-ink-3 size-[2.5px] rounded-full opacity-60" />
          <span>{item.time}</span>
        </p>
      </div>
    </article>
  );
}

/** 列表页；created 是新建出来的那张卡（排在最前，appear 0→1） */
export function NotebookListPage({ pressedCreate, created }: { pressedCreate?: boolean; created?: { item: ListItem; appear: number } }) {
  const items: ListItem[] = NB_LIST;
  const count = items.length + (created ? 1 : 0);
  const resources = items.reduce((n, item) => n + item.count, 0);
  return (
    <div className="@container mx-auto flex h-full min-h-0 w-full max-w-[1720px] flex-col px-4 pt-1 pb-4">
      <div className="bg-surface shadow-card rounded-tau-lg relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex flex-none flex-col px-8 pt-5">
          <div className="flex h-10 flex-none items-center gap-3.5">
            <h1 className="text-tau-title-lg m-0 shrink-0 font-semibold tracking-[-0.01em] whitespace-nowrap">Notebook</h1>
            <span className="text-tau-meta text-ink-2 w-0 flex-1 truncate whitespace-nowrap tabular-nums">
              {count} 个 Notebook
              <span className="text-ink-3 mx-1.5">·</span>
              {resources} 份资料
            </span>
            <span className="text-tau-sm text-ink-2 flex h-7 w-[168px] items-center gap-1.5 rounded-[8px] px-2.5">
              <ArrowDownUp className="size-[14px] shrink-0" strokeWidth={1.75} />
              <span className="min-w-0 flex-1 truncate">最近打开</span>
              <ChevronDown className="text-ink-3 size-3" strokeWidth={1.75} />
            </span>
            <span className="text-ink-2 grid size-7 place-items-center">
              <LayoutGrid className="size-[15px]" strokeWidth={1.75} />
            </span>
            <span data-hit="create">
              <Pressed on={!!pressedCreate}>
                <Button variant="primary" size="sm" icon={Plus} className="shrink-0 whitespace-nowrap">
                  新建 Notebook
                </Button>
              </Pressed>
            </span>
          </div>
        </div>
        <div className="mb-4 min-h-0 flex-1 overflow-hidden pt-4 pr-8 pb-2 pl-8">
          <section className="mb-[26px]">
            <header className="flex items-baseline gap-3 pt-0.5 pb-[13px] pl-0.5">
              <span className="text-[16px] font-semibold tracking-[-0.01em]">全部</span>
              <span className="text-ink-3 text-[11.5px] tabular-nums">{count} 个 Notebook · 按最近打开</span>
            </header>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(280px,1fr))] gap-3">
              {created && created.appear > 0 && <GridCard item={created.item} appear={created.appear} hit="created" />}
              {items.map(item => (
                <GridCard key={item.title} item={item} />
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

/** 「新建 Notebook」：名称 + 描述（可选），描述提示「这个 Notebook 想搞懂什么」 */
export function CreateNotebookDialog({
  appear,
  title = "",
  desc = "",
  caret,
  pressed,
}: {
  appear: number;
  title?: string;
  desc?: string;
  /** 光标在哪一栏 */
  caret?: "title" | "desc";
  pressed?: boolean;
}) {
  const Caret = () => <i className="bg-accent ml-px inline-block h-[1.15em] w-[1.5px] translate-y-[3px]" />;
  return (
    <DialogFrame
      title="新建 Notebook"
      width={560}
      appear={appear}
      footer={
        <>
          <Button variant="secondary" size="sm">
            取消
          </Button>
          <span data-hit="create-confirm">
            <Pressed on={!!pressed}>
              <Button variant="primary" size="sm">
                创建
              </Button>
            </Pressed>
          </span>
        </>
      }
    >
      <div className="min-h-0 pt-[14px] pr-[18px] pb-[22px] pl-6">
        <div className="flex flex-col gap-3.5">
          <label className="flex flex-col gap-1.5">
            <span className="text-ink-2 text-[12px]">名称</span>
            <span
              data-hit="create-title"
              className={clsx(
                "rounded-tau-sm border-line-1 bg-surface text-tau-body flex h-[34px] min-w-0 items-center border pr-1 pl-3",
                caret === "title" && "border-accent shadow-[var(--tau-focus-ring)]"
              )}
            >
              <span className={clsx("min-w-0 flex-1 truncate", title ? "text-ink-1" : "text-ink-3")}>
                {title || "名称"}
                {caret === "title" && <Caret />}
              </span>
            </span>
          </label>
          <div className="flex flex-col gap-1.5">
            <span className="text-ink-2 text-[12px]">描述（可选）</span>
            <div
              data-hit="create-desc"
              className={clsx("border-line-1 bg-surface rounded-tau-sm text-tau-body min-h-[136px] border px-3 py-2", caret === "desc" && "border-accent shadow-[var(--tau-focus-ring)]")}
            >
              <span className={desc ? "text-ink-1" : "text-ink-3"}>
                {desc || (caret !== "desc" && "这个 Notebook 想搞懂什么")}
                {caret === "desc" && <Caret />}
              </span>
            </div>
          </div>
        </div>
      </div>
    </DialogFrame>
  );
}
