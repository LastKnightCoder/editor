/**
 * 手机端：「我的 › 同步」页。云端有其他设备上传的新版本时主按钮是「下载更新」，
 * 下载完成后变成「已是最新」；顶栏 ＋ 展开新建菜单，底栏 ✦ 打开新对话。
 * 结构按 apps/mobile 的 SyncCenterSection（状态球、同步到、内容）、syncState 与 AppDock 重建。
 */
import { useEffect, useState, type ReactNode } from "react";
import {
  BookOpen,
  CalendarPlus,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  CloudDownload,
  Database,
  FileText,
  House,
  Image as ImageIcon,
  Layers,
  Mic,
  NotebookPen,
  Plus,
  RefreshCw,
  Sparkles,
  User,
} from "lucide-react";
import { cn } from "@tau/ui";

type State = "behind" | "syncing" | "latest";

const HERO: Record<State, { title: string; description: string; button: string; orb: string }> = {
  behind: {
    title: "云端有更新",
    description: "其他设备上传了新版本，下载后即可看到",
    button: "下载更新",
    orb: "bg-warn-soft text-warn",
  },
  syncing: {
    title: "正在同步…",
    description: "可以离开此页，完成后会提示",
    button: "同步中",
    orb: "bg-info-soft text-info",
  },
  latest: {
    title: "已是最新",
    description: "云端没有其他设备的新版本",
    button: "立即同步",
    orb: "bg-ok-soft text-ok",
  },
};

const CREATE_ACTIONS = [
  { icon: BookOpen, label: "写日记" },
  { icon: CheckSquare, label: "新待办" },
  { icon: CalendarPlus, label: "新日程" },
  { icon: FileText, label: "新文章" },
  { icon: Layers, label: "新卡片" },
  { icon: Mic, label: "说一段" },
];

function Row({ tile, title, detail }: { tile: ReactNode; title: string; detail: string }) {
  return (
    <div className="flex min-h-[52px] items-center gap-3 px-3.5">
      {tile}
      <span className="min-w-0 flex-1">
        <span className="text-tau-body block font-medium">{title}</span>
        <span className="text-ink-3 text-tau-sm block truncate">{detail}</span>
      </span>
      <ChevronRight className="text-ink-3 size-4" />
    </div>
  );
}

export default function MobileDemo() {
  const [state, setState] = useState<State>("behind");
  const [createOpen, setCreateOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const hero = HERO[state];

  useEffect(() => {
    if (state !== "syncing") return;
    const timer = setTimeout(() => setState("latest"), 1600);
    return () => clearTimeout(timer);
  }, [state]);

  return (
    <div className="flex justify-center">
      <div className="bg-page border-line-1 shadow-float font-tau text-ink-1 relative flex h-[560px] w-[290px] flex-col overflow-hidden rounded-[38px] border-[6px] select-none">
        <div className="flex h-8 shrink-0 items-center justify-between px-6 pt-1 text-[11px] font-semibold">
          <span>9:41</span>
          <span className="bg-ink-1 h-[18px] w-[72px] rounded-full" />
          <span>100%</span>
        </div>
        <div className="flex-1 overflow-hidden px-3.5 pt-2">
          <div className="flex items-center justify-between px-1">
            <p className="text-tau-title font-semibold">同步</p>
            <button
              type="button"
              aria-label="新建"
              aria-expanded={createOpen}
              onClick={() => setCreateOpen(open => !open)}
              className="bg-surface text-ink-2 shadow-card grid size-8 place-items-center rounded-[11px]"
            >
              <Plus className="size-[18px]" strokeWidth={2} />
            </button>
          </div>
          <div className="bg-surface shadow-card mt-3 flex flex-col items-center rounded-[20px] px-4 pt-5 pb-4 text-center">
            <span
              className={cn(
                "grid size-[64px] place-items-center rounded-full transition-colors duration-300",
                hero.orb
              )}
            >
              {state === "latest" ? (
                <CircleCheck className="animate-doc-in size-7" strokeWidth={1.9} />
              ) : state === "syncing" ? (
                <RefreshCw
                  className="size-7 animate-spin [animation-duration:1.6s]"
                  strokeWidth={1.9}
                />
              ) : (
                <CloudDownload className="size-7" strokeWidth={1.9} />
              )}
            </span>
            <b className="text-tau-title-lg mt-2.5 font-extrabold tracking-tight">{hero.title}</b>
            <span className="text-ink-2 text-tau-sm mt-0.5 leading-relaxed">
              {hero.description}
            </span>
            <span className="text-ink-3 text-tau-sm mt-2 flex gap-3 tabular-nums">
              <span>本机 v{state === "latest" ? 42 : 41}</span>
              <span>云端 v42</span>
              <span>data.db</span>
            </span>
          </div>
          <button
            type="button"
            disabled={state === "syncing"}
            onClick={() => setState(state === "latest" ? "behind" : "syncing")}
            className={cn(
              "mt-3 flex h-11 w-full items-center justify-center rounded-[14px] text-[14px] font-semibold transition-transform active:scale-[0.98] disabled:opacity-60",
              state === "latest"
                ? "bg-surface text-ink-1 shadow-card"
                : "bg-accent text-ink-inverse"
            )}
          >
            {hero.button}
          </button>

          <p className="text-ink-2 text-tau-sm mt-3 mb-1.5 px-1.5">同步到</p>
          <div className="bg-surface shadow-card overflow-hidden rounded-[16px]">
            <Row
              tile={
                <span className="bg-hover text-ink-2 grid size-[34px] shrink-0 place-items-center rounded-xl text-[14px] font-extrabold">
                  W
                </span>
              }
              title="WebDAV"
              detail="https://dav.jianguoyun.com/dav · tau"
            />
          </div>
          <p className="text-ink-2 text-tau-sm mt-3 mb-1.5 px-1.5">内容</p>
          <div className="bg-surface shadow-card divide-line-2 divide-y overflow-hidden rounded-[16px]">
            <Row
              tile={
                <span className="bg-tag-3-soft text-tag-3 grid size-[34px] shrink-0 place-items-center rounded-xl">
                  <Database className="size-4" strokeWidth={1.9} />
                </span>
              }
              title="数据库"
              detail="data.db"
            />
            <Row
              tile={
                <span className="bg-tag-4-soft text-tag-4 grid size-[34px] shrink-0 place-items-center rounded-xl">
                  <ImageIcon className="size-4" strokeWidth={1.9} />
                </span>
              }
              title="资源文件"
              detail="128 个"
            />
          </div>
        </div>

        {createOpen && (
          <>
            <button
              type="button"
              aria-label="关闭新建菜单"
              onClick={() => setCreateOpen(false)}
              className="absolute inset-0 z-10"
              style={{ background: "var(--tau-overlay)" }}
            />
            <div className="bg-surface shadow-float animate-doc-in absolute top-[82px] right-3 z-10 w-[190px] rounded-[16px] p-1.5">
              {CREATE_ACTIONS.map(item => (
                <span
                  key={item.label}
                  className="text-ink-1 flex h-10 items-center gap-3 px-3 text-[13px] font-semibold"
                >
                  <item.icon className="text-ink-2 size-[18px]" strokeWidth={1.75} />
                  {item.label}
                </span>
              ))}
            </div>
          </>
        )}
        <div className="bg-surface shadow-float mx-3 mb-3 flex h-[62px] shrink-0 items-center justify-around rounded-[22px] px-2">
          {[
            { icon: House, label: "今天" },
            { icon: Layers, label: "卡片" },
          ].map(item => (
            <span
              key={item.label}
              className="text-ink-3 flex flex-col items-center gap-0.5 text-[10px]"
            >
              <item.icon className="size-5" strokeWidth={1.75} />
              {item.label}
            </span>
          ))}
          <button
            type="button"
            aria-label="开始 AI 对话"
            onClick={() => setChatOpen(true)}
            className="bg-accent text-ink-inverse shadow-lift grid size-12 place-items-center rounded-[17px]"
          >
            <Sparkles className="size-6" strokeWidth={2} />
          </button>
          {[
            { icon: NotebookPen, label: "日记" },
            { icon: User, label: "我的", on: true },
          ].map(item => (
            <span
              key={item.label}
              className={cn(
                "flex flex-col items-center gap-0.5 text-[10px]",
                item.on ? "text-accent-text" : "text-ink-3"
              )}
            >
              <item.icon className="size-5" strokeWidth={1.75} />
              {item.label}
            </span>
          ))}
        </div>
        {chatOpen && (
          <div className="bg-page absolute inset-0 z-20 flex flex-col px-4 pt-10 pb-5">
            <div className="flex items-center gap-2">
              <button
                type="button"
                aria-label="返回"
                onClick={() => setChatOpen(false)}
                className="text-ink-2 grid size-8 place-items-center"
              >
                <ChevronLeft className="size-5" />
              </button>
              <span className="text-tau-body font-semibold">新对话</span>
            </div>
            <h3 className="text-ink-1 mt-10 text-xl font-bold">今天想整理点什么？</h3>
            <p className="text-ink-3 text-tau-sm mt-3 leading-relaxed">
              可以问笔记里的内容，也能帮你查日程、排待办。
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
