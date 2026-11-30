/**
 * 派子 Agent 分头做事演示：一句话点名 @校对 与 @调研 → 任务卡展示分段进度条、耗时与实时活动
 * → @校对 出现「等你处理」的行内提问，点击选项后继续完成 → 点击任意子 Agent 行可查看完整经过与执行记录。
 * 视觉结构按 features/chat/components/subagents 的 SubagentTaskCard 与 SubagentDetail 重建。
 */
import { useEffect, useState, type CSSProperties } from "react";
import {
  ArrowLeft,
  BellRing,
  Check,
  ChevronRight,
  GitFork,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { cn } from "@tau/ui";
import { AppWindow } from "../AppWindow.tsx";

type SubStatus = "running" | "waiting" | "done";
type AgentKey = "proof" | "research";

interface AgentSpec {
  key: AgentKey;
  title: string;
  letter: string;
  color: CSSProperties;
  brief: string;
  activityRunning: string;
  runs: { tool: string; summary: string; duration: string }[];
  result: string;
}

const AGENTS: Record<AgentKey, AgentSpec> = {
  proof: {
    key: "proof",
    title: "校对",
    letter: "校",
    color: { "--agent": "var(--tau-info)" } as CSSProperties,
    brief: "通读《深度工作》读书笔记，挑出错别字与术语不统一的地方，改动落成建议。",
    activityRunning: "通读第 2 节，核对术语一致性…",
    runs: [
      {
        tool: "read_content",
        summary: "读取《深度工作》读书笔记（1,280 字）",
        duration: "190 毫秒",
      },
      {
        tool: "apply_content_edit_operations",
        summary: "生成 2 处术语统一与措辞建议，等待审阅",
        duration: "920 毫秒",
      },
    ],
    result: "已完成通读：发现 1 处错别字、2 处术语不统一，均已落成署名「校对」的建议卡。",
  },
  research: {
    key: "research",
    title: "调研",
    letter: "调",
    color: { "--agent": "var(--tau-ok)" } as CSSProperties,
    brief: "查证「注意力残留」的原始论文出处，并对照用户已有的读书划线。",
    activityRunning: "检索资料库与读书划线…",
    runs: [
      {
        tool: "search_knowledge",
        summary: "命中《注意力残留》卡片与《深度工作》第 2 章划线",
        duration: "410 毫秒",
      },
    ],
    result:
      "「注意力残留（Attention Residue）」源自明尼苏达大学商学院教授 Sophie Leroy 于 2009 年发表的论文《Why Is It So Hard to Do My Work?》。",
  },
};

export default function SubagentsDemo() {
  const [proofStatus, setProofStatus] = useState<SubStatus>("running");
  const [researchStatus, setResearchStatus] = useState<SubStatus>("running");
  const [choice, setChoice] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(1);
  const [detailKey, setDetailKey] = useState<AgentKey | null>(null);
  const [detailTab, setDetailTab] = useState<"talk" | "runs">("talk");

  // 演示节奏：1.1s 后「调研」先完成，1.5s 后「校对」进入等你处理
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    if (researchStatus === "running") {
      timers.push(setTimeout(() => setResearchStatus("done"), 1150));
    }
    if (proofStatus === "running" && !choice) {
      timers.push(setTimeout(() => setProofStatus("waiting"), 1550));
    }
    if (proofStatus === "running" && choice) {
      timers.push(setTimeout(() => setProofStatus("done"), 850));
    }
    return () => timers.forEach(clearTimeout);
  }, [proofStatus, researchStatus, choice]);

  useEffect(() => {
    if (proofStatus === "done" && researchStatus === "done") return;
    const timer = setInterval(() => setElapsed(s => s + 1), 1000);
    return () => clearInterval(timer);
  }, [proofStatus, researchStatus]);

  const reset = () => {
    setProofStatus("running");
    setResearchStatus("running");
    setChoice(null);
    setElapsed(1);
    setDetailKey(null);
  };

  const statuses: Record<AgentKey, SubStatus> = {
    proof: proofStatus,
    research: researchStatus,
  };
  const attention = (Object.values(statuses) as SubStatus[]).filter(s => s === "waiting").length;
  const doneCount = (Object.values(statuses) as SubStatus[]).filter(s => s === "done").length;
  const allDone = doneCount === 2;

  const capsuleText =
    attention > 0
      ? `${attention} 个等你处理`
      : allDone
        ? "2 个子 Agent · 已结束"
        : `${2 - doneCount} 个子 Agent 工作中`;

  const detail = detailKey ? AGENTS[detailKey] : null;

  return (
    <AppWindow active="chat" crumb="AI 对话" height={470}>
      <div className="flex h-full flex-col">
        {/* 对话顶栏：标题 + 子 Agent 汇总胶囊 + 重播 */}
        <div className="border-line-2 flex h-12 shrink-0 items-center gap-2 border-b pr-3 pl-5">
          {detail ? (
            <button
              type="button"
              onClick={() => setDetailKey(null)}
              className="text-ink-2 hover:text-ink-1 inline-flex cursor-pointer items-center gap-1.5 text-[13px] font-medium"
            >
              <ArrowLeft className="size-3.5" strokeWidth={1.75} />
              返回对话
            </button>
          ) : (
            <span className="text-tau-body truncate font-medium">《深度工作》笔记校对与查证</span>
          )}
          <span className="flex-1" />
          <span
            className={cn(
              "border-line-1 inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px]",
              attention > 0 ? "border-warn/40 bg-warn-soft text-warn font-medium" : "text-ink-2"
            )}
          >
            <i
              className={cn(
                "size-1.5 rounded-full",
                attention > 0 ? "bg-warn" : allDone ? "bg-ok" : "bg-accent animate-pulse"
              )}
            />
            {capsuleText}
          </span>
          <button
            type="button"
            onClick={reset}
            title="重新演示"
            className="text-ink-2 hover:bg-hover hover:text-ink-1 inline-flex h-7 cursor-pointer items-center gap-1 rounded-[7px] px-2 text-[12px]"
          >
            <RotateCcw className="size-3.5" strokeWidth={1.75} />
            重播
          </button>
        </div>

        {/* 主视图 vs 子 Agent 详情 */}
        {detail ? (
          <div className="scrollbar-hide min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-5 max-sm:px-4">
            <div className="mx-auto max-w-[560px]">
              <div className="flex items-center gap-2.5">
                <span
                  style={detail.color}
                  className="grid size-7 place-items-center rounded-full bg-[color-mix(in_oklch,var(--agent)_16%,transparent)] text-[13px] font-semibold text-[var(--agent)]"
                >
                  {detail.letter}
                </span>
                <div>
                  <div className="text-[14px] font-semibold">{detail.title}</div>
                  <div className="text-ink-3 text-[12px]">主 Agent 的任务 · 同步</div>
                </div>
              </div>

              <div className="border-line-2 mt-3 flex gap-4 border-b text-[12.5px]">
                {(
                  [
                    ["talk", "对话"],
                    ["runs", `执行记录 ${detail.runs.length}`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setDetailTab(key)}
                    className={cn(
                      "relative cursor-pointer pb-2 transition-colors",
                      detailTab === key
                        ? "text-ink-1 after:bg-accent font-semibold after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full"
                        : "text-ink-3 hover:text-ink-1"
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {detailTab === "talk" ? (
                <div className="mt-3.5 space-y-3 text-[13.5px] leading-[1.75]">
                  <div className="bg-surface-hover rounded-[12px] px-3.5 py-2.5">
                    <div className="text-ink-3 mb-1 text-[11.5px]">派发任务</div>
                    <p>{detail.brief}</p>
                  </div>
                  <div className="border-line-1 rounded-[12px] border px-3.5 py-2.5">
                    <div className="text-ok mb-1 flex items-center gap-1 text-[11.5px] font-medium">
                      <Check className="size-3" strokeWidth={2.2} />
                      {statuses[detail.key] === "done" ? "结果已回传给主 Agent" : "执行中"}
                    </div>
                    <p>
                      {statuses[detail.key] === "done" ? detail.result : detail.activityRunning}
                    </p>
                  </div>
                </div>
              ) : (
                <div className="mt-3.5 space-y-2">
                  {detail.runs.map(run => (
                    <div
                      key={run.tool}
                      className="border-line-1 rounded-[10px] border px-3 py-2 text-[12.5px]"
                    >
                      <div className="flex items-center gap-2">
                        <Check className="text-ok size-3.5" strokeWidth={2} />
                        <span className="font-tau-mono text-[12px]">{run.tool}</span>
                        <span className="text-ink-3 ml-auto tabular-nums">{run.duration}</span>
                      </div>
                      <p className="text-ink-2 mt-1 pl-5">{run.summary}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="scrollbar-hide min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-5">
            <div className="mx-auto max-w-[580px] space-y-3.5">
              {/* 用户消息 */}
              <div className="bg-accent/[0.18] ml-auto w-fit max-w-[88%] rounded-[14px_14px_4px_14px] px-3.5 py-2 text-[13.5px] leading-[1.65]">
                <span className="text-info font-medium">@校对</span> 通读《深度工作》读书笔记挑错，
                <span className="text-ok font-medium">@调研</span>{" "}
                查一下「注意力残留」的原始论文出处
              </div>

              <p className="text-tau-body leading-[1.75]">
                好的，我分派两个子 Agent 同时处理：一个负责通读挑错，一个查证原始论文出处。
              </p>

              {/* SubagentTaskCard */}
              <div className="border-line-1 bg-surface rounded-tau-lg overflow-hidden border">
                <div className="text-tau-meta text-ink-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 py-2.5 pr-3 pl-3.5">
                  <GitFork className="size-4" strokeWidth={1.75} />
                  <b className="text-tau-body text-ink-1 font-semibold">派出子任务</b>
                  <span className="max-sm:hidden">2 个子 Agent · 主 Agent 等待结果</span>
                  <span className="flex-1" />
                  {attention > 0 ? (
                    <span className="text-warn inline-flex items-center gap-1 font-medium">
                      <BellRing className="size-3.5" strokeWidth={1.75} />
                      {attention} 个等你处理
                    </span>
                  ) : (
                    <span className="tabular-nums">{doneCount}/2 完成</span>
                  )}
                  <span className="bg-hover flex h-[3px] w-20 gap-0.5 overflow-hidden rounded-full">
                    {(["proof", "research"] as AgentKey[]).map(key => {
                      const s = statuses[key];
                      return (
                        <i
                          key={key}
                          className={cn(
                            "flex-1 transition-colors",
                            s === "done"
                              ? "bg-ok"
                              : s === "waiting"
                                ? "bg-warn"
                                : "bg-accent animate-pulse"
                          )}
                        />
                      );
                    })}
                  </span>
                </div>

                <div className="flex flex-col px-1.5 pb-1.5">
                  {(["proof", "research"] as AgentKey[]).map(key => {
                    const spec = AGENTS[key];
                    const status = statuses[key];
                    return (
                      <div key={key}>
                        <button
                          type="button"
                          onClick={() => {
                            setDetailKey(key);
                            setDetailTab("talk");
                          }}
                          className="rounded-tau-md hover:bg-hover grid w-full cursor-pointer grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-0.5 px-2.5 py-2 text-left transition-colors"
                        >
                          <span
                            style={spec.color}
                            className="relative grid size-[22px] place-items-center rounded-full bg-[color-mix(in_oklch,var(--agent)_16%,transparent)] text-[11px] font-semibold text-[var(--agent)]"
                          >
                            {spec.letter}
                            <span className="bg-surface absolute -right-[2px] -bottom-[2px] grid size-2.5 place-items-center rounded-full">
                              <Sparkles className="size-[7px]" strokeWidth={2} />
                            </span>
                            {status === "running" && (
                              <span className="absolute -inset-[3px] animate-spin rounded-full border-[1.5px] border-[var(--agent)] border-r-transparent [animation-duration:1.3s]" />
                            )}
                            {status === "waiting" && (
                              <span className="bg-warn ring-surface absolute -top-0.5 -right-0.5 size-2 rounded-full ring-2" />
                            )}
                          </span>

                          <span
                            className={cn(
                              "text-tau-body truncate",
                              status === "done" ? "text-ink-2" : "text-ink-1 font-medium"
                            )}
                          >
                            {spec.title}
                          </span>

                          <span className="text-tau-micro text-ink-3 flex items-center gap-2">
                            <span className="tabular-nums">
                              {key === "research" && status === "done" ? "1.1 秒" : `${elapsed} 秒`}
                            </span>
                            <span
                              className={cn(
                                "rounded-full px-1.5 py-px",
                                status === "done"
                                  ? "bg-ok-soft text-ok"
                                  : status === "waiting"
                                    ? "bg-warn-soft text-warn font-medium"
                                    : "bg-accent-soft text-accent-text"
                              )}
                            >
                              {status === "done"
                                ? "已结束"
                                : status === "waiting"
                                  ? "等你处理"
                                  : "工作中"}
                            </span>
                            <ChevronRight className="size-3.5" strokeWidth={1.75} />
                          </span>

                          {status === "running" && (
                            <span className="text-ink-3 col-span-2 col-start-2 truncate text-[12px]">
                              {choice && key === "proof"
                                ? `按「${choice}」生成 2 处正文修改建议…`
                                : spec.activityRunning}
                            </span>
                          )}
                        </button>

                        {/* 校对卡住等待确认时的行内交互 */}
                        {key === "proof" && status === "waiting" && (
                          <div className="bg-warn-soft animate-doc-in mt-1 mr-2 mb-2 ml-[42px] rounded-[10px] px-3 py-2.5 text-[12.5px]">
                            <p className="text-ink-1">
                              正文里同时出现了「浅层工作」和「浮浅工作」，要统一成哪一个？
                            </p>
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {["统一为「浅层工作」", "保留原译「浮浅工作」"].map(option => (
                                <button
                                  key={option}
                                  type="button"
                                  onClick={() => {
                                    setChoice(option);
                                    setProofStatus("running");
                                  }}
                                  className="bg-surface border-line-1 hover:border-accent hover:text-accent-text h-7 cursor-pointer rounded-[8px] border px-2.5 text-[12px] font-medium transition-colors"
                                >
                                  {option}
                                </button>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 全部完成后的汇总 */}
              {allDone && (
                <div className="text-tau-body animate-doc-in space-y-1.5 leading-[1.75]">
                  <p>两个子任务都完成了：</p>
                  <ul className="list-disc space-y-1 pl-5 text-[13.5px]">
                    <li>
                      <b>校对</b>：已按你的选择（{choice}）提交 2
                      处修改建议，均署名为「校对」，可直接逐条接受。
                    </li>
                    <li>
                      <b>调研</b>：「注意力残留」出自 Sophie Leroy 2009 年发表的论文{" "}
                      <i>Why Is It So Hard to Do My Work?</i>，与你之前的《深度工作》第 2
                      章划线一致。
                    </li>
                  </ul>
                  <p className="text-ink-3 text-[12px]">
                    点击上方任意子 Agent 行，可查看它的完整对话与执行记录。
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </AppWindow>
  );
}
