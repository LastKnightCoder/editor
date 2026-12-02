/**
 * Notebook 目录，结构摘自 features/vibe-learning/views/VibeLearningView/tree（TreeRow / TreeGroupHeader / ResourceGroup 的 StatusFlag / OutputGroup）。
 * 「资料」「产物」两组，各带「+」；资料行右侧是处理状态（完成不标），产物行生成中图标换成转圈、右侧「生成中」。
 * 新落进来的行用 appear 0→1 撑开高度并带一层由浅到深的选中底。
 */
import type { CSSProperties, ReactNode } from "react";
import clsx from "clsx";
import { ChevronDown, Clapperboard, FileText, Globe, Highlighter, Loader2, NotebookPen, Plus, type LucideIcon } from "lucide-react";
import { useCurrentFrame } from "remotion";
import { Pressed } from "./Dialog";
import { MenuItem, MenuSeparator, MenuSurface } from "./Menu";
import { OUTPUT_ICON, OUTPUT_LABEL } from "./NotebookStage";
import type { NotebookOutput, NotebookSource, NotebookSourceKind, OutputKind, SourceStatus } from "../../mock/notebook";

/** 「产物」旁「+」的菜单：新建笔记，然后是「基于全部资料生成」的各类产物（GENERATE_APPS 的顺序） */
const GENERATE_KINDS: OutputKind[] = ["outline", "highlights", "article", "mindmap", "ppt", "report", "quiz"];
/** 插件注册的 Notebook 输出，排在内置产物之后（播客插件） */
const PLUGIN_KINDS: OutputKind[] = ["podcast"];

/** 产物菜单：appear 0→1 展开，highlighted 是光标停着的那一项（menu:<kind>） */
export type OutputMenu = { appear: number; highlighted?: string };

function OutputMenuView({ menu }: { menu: OutputMenu }) {
  return (
    <div className="absolute z-[250]" style={{ left: 150, top: 34, opacity: menu.appear, transform: `translateY(${(1 - menu.appear) * 4}px)` }}>
      <MenuSurface className="!relative">
        <MenuItem icon={<NotebookPen strokeWidth={1.75} />} hit="menu:note" highlighted={menu.highlighted === "menu:note"}>
          新建笔记
        </MenuItem>
        <MenuSeparator />
        <div className="text-tau-sm text-ink-3 px-2.5 pt-0.5 pb-1">基于全部资料生成</div>
        {[...GENERATE_KINDS, ...PLUGIN_KINDS].map(kind => {
          const Icon = OUTPUT_ICON[kind];
          return (
            <MenuItem key={kind} icon={<Icon strokeWidth={1.75} />} hit={`menu:${kind}`} highlighted={menu.highlighted === `menu:${kind}`}>
              {OUTPUT_LABEL[kind]}
            </MenuItem>
          );
        })}
      </MenuSurface>
    </div>
  );
}

export const SOURCE_ICON: Record<NotebookSourceKind, LucideIcon> = { file: FileText, web: Globe, video: Clapperboard, note: NotebookPen, excerpt: Highlighter };

const STATUS_LABEL: Record<Exclude<SourceStatus, "completed">, string> = { pending: "待处理", downloading: "下载中", transcribing: "转录中", converting: "转换中", indexing: "索引中" };

export function TreeGroupHeader({ title, count, hit, pressed }: { title: string; count: number; hit?: string; pressed?: boolean }) {
  return (
    <div className="flex h-[30px] items-center gap-1 pr-1 pl-1">
      <span className="text-tau-sm text-ink-2 flex min-w-0 flex-1 items-center gap-1 font-semibold">
        <ChevronDown className="text-ink-3 size-3.5 shrink-0" strokeWidth={1.75} />
        {title}
        <span className="text-ink-3 font-normal tabular-nums">{count}</span>
      </span>
      <span data-hit={hit}>
        <Pressed on={!!pressed}>
          <span className={clsx("text-ink-2 grid size-[24px] place-items-center rounded-[8px]", pressed && "bg-hover text-ink-1")}>
            <Plus className="size-[15px]" strokeWidth={1.75} />
          </span>
        </Pressed>
      </span>
    </div>
  );
}

export function TreeRow({ icon, title, active, flag, hit, style }: { icon: ReactNode; title: string; active?: boolean; flag?: ReactNode; hit?: string; style?: CSSProperties }) {
  return (
    <div data-hit={hit} className={clsx("text-tau-meta relative flex h-[30px] items-center gap-2 rounded-[7px] pr-1 pl-2", active ? "bg-selected text-ink-1" : "text-ink-2")} style={style}>
      <span className={clsx("grid shrink-0 place-items-center", active ? "text-ink-2" : "text-ink-3")}>{icon}</span>
      <span className="min-w-0 flex-1 truncate">{title}</span>
      {flag && <span className="text-tau-micro shrink-0 pr-1 tabular-nums">{flag}</span>}
    </div>
  );
}

function StatusFlag({ status, percent }: { status?: SourceStatus; percent?: number }) {
  if (!status || status === "completed") return null;
  if (status === "pending") return <span className="text-ink-3">{STATUS_LABEL.pending}</span>;
  return (
    <span className="text-accent-text">
      {STATUS_LABEL[status]}
      {percent !== undefined && ` ${percent}%`}
    </span>
  );
}

/** 新行：高度从 0 撑开、内容上浮淡入，选中底从 accent-soft 过渡到 selected */
function Landing({ appear, children }: { appear: number; children: (style: CSSProperties) => ReactNode }) {
  if (appear >= 1) return <>{children({})}</>;
  const t = Math.max(0, appear);
  return <div style={{ height: 31 * Math.min(1, t * 1.5), overflow: "hidden" }}>{children({ opacity: Math.min(1, t * 1.6), transform: `translateY(${(1 - t) * 8}px)` })}</div>;
}

export type TreeResource = NotebookSource & { status?: SourceStatus; percent?: number; appear?: number };
/** generating 时 flag 换掉「生成中」（AI 编辑是「改写中」） */
export type TreeOutput = NotebookOutput & { generating?: boolean; flag?: string; appear?: number };

export function NotebookTree({
  resources,
  outputs,
  active,
  pressed,
  outputMenu,
}: {
  resources: TreeResource[];
  outputs: TreeOutput[];
  outputMenu?: OutputMenu;
  /** 当前打开的行 id */
  active?: string;
  /** 正在按下的「+」（add-resource / add-output）或行 id */
  pressed?: string;
}) {
  const frame = useCurrentFrame();
  const shownResources = resources.filter(r => (r.appear ?? 1) > 0);
  const shownOutputs = outputs.filter(o => (o.appear ?? 1) > 0);
  const rowStyle = (id: string, style: CSSProperties): CSSProperties => (pressed === id ? { ...style, background: "var(--tau-bg-hover)" } : style);
  return (
    <div className="h-full py-3 pr-1 pl-2.5">
      <TreeGroupHeader title="资料" count={shownResources.length} hit="add-resource" pressed={pressed === "add-resource"} />
      {shownResources.length === 0 ? (
        <div className="text-tau-sm px-3 pt-1 pb-3">
          <span className="text-accent-text">添加第一份资料</span>
        </div>
      ) : (
        <div className="flex flex-col gap-px">
          {shownResources.map(r => {
            const Icon = SOURCE_ICON[r.kind];
            return (
              <Landing key={r.id} appear={r.appear ?? 1}>
                {style => (
                  <TreeRow
                    hit={`row:${r.id}`}
                    icon={<Icon className="size-[15px]" strokeWidth={1.75} />}
                    title={r.title}
                    active={active === r.id}
                    flag={<StatusFlag status={r.status} percent={r.percent} />}
                    style={rowStyle(r.id, style)}
                  />
                )}
              </Landing>
            );
          })}
        </div>
      )}
      <div className="h-3" />
      <div className="relative">
        <TreeGroupHeader title="产物" count={shownOutputs.length} hit="add-output" pressed={pressed === "add-output"} />
        {outputMenu && outputMenu.appear > 0 && <OutputMenuView menu={outputMenu} />}
      </div>
      {shownOutputs.length === 0 ? (
        <p className="text-tau-sm text-ink-3 m-0 px-3 pt-1 pb-3">生成的内容会放在这里</p>
      ) : (
        <div className="flex flex-col gap-px">
          {shownOutputs.map(o => {
            const Icon = o.generating ? Loader2 : OUTPUT_ICON[o.kind];
            const icon = <Icon className={clsx("size-[15px]", o.generating && "text-accent-text")} strokeWidth={1.75} style={o.generating ? { transform: `rotate(${frame * 8}deg)` } : undefined} />;
            const flag = o.generating ? <span className="text-accent-text">{o.flag ?? "生成中"}</span> : o.flag ? <span className="text-ink-3">{o.flag}</span> : undefined;
            return (
              <Landing key={o.id} appear={o.appear ?? 1}>
                {style => <TreeRow hit={`row:${o.id}`} icon={icon} title={o.title} active={active === o.id} flag={flag} style={rowStyle(o.id, style)} />}
              </Landing>
            );
          })}
        </div>
      )}
    </div>
  );
}
