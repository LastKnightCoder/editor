/**
 * Skill 管理：切换每个 Skill 的调用方式（自动 / 仅手动 / 停用），
 * 实时观察右上角「常驻上下文」token 数与卡片提示的变化。
 * 卡片结构按 features/skills 的 SkillsView 重建。
 */
import { useState } from "react";
import { CalendarRange, FileCheck2, PenTool, type LucideIcon } from "lucide-react";
import { cn } from "@tau/ui";
import { AppWindow } from "../AppWindow.tsx";

type SkillMode = "auto" | "manual" | "off";

interface Skill {
  id: number;
  name: string;
  description: string;
  icon: LucideIcon;
  mode: SkillMode;
  tokens: number;
  uses: number;
}

const INITIAL_SKILLS: Skill[] = [
  {
    id: 1,
    name: "读书卡片",
    description: "把一段摘录改写成一张卡片：先用自己的话复述，再写一句联想。",
    icon: PenTool,
    mode: "auto",
    tokens: 120,
    uses: 14,
  },
  {
    id: 2,
    name: "周报",
    description: "汇总本周的日记、已完成待办和会议日程，按待办项目整理成周报。",
    icon: FileCheck2,
    mode: "auto",
    tokens: 145,
    uses: 9,
  },
  {
    id: 3,
    name: "季度复盘",
    description: "按季度回顾目标完成度、代表性笔记与下季度三项重点，只在季末点名使用。",
    icon: CalendarRange,
    mode: "manual",
    tokens: 160,
    uses: 2,
  },
];

const MODES: { value: SkillMode; label: string }[] = [
  { value: "auto", label: "自动" },
  { value: "manual", label: "仅手动" },
  { value: "off", label: "停用" },
];

export default function SkillsDemo() {
  const [skills, setSkills] = useState(INITIAL_SKILLS);
  const enabledCount = skills.filter(skill => skill.mode !== "off").length;
  const budget = skills
    .filter(skill => skill.mode === "auto")
    .reduce((sum, skill) => sum + skill.tokens, 0);

  return (
    <AppWindow active="skills" crumb="Skill" height={370}>
      <div className="scrollbar-hide h-full overflow-y-auto px-7 pt-5 pb-6 max-sm:px-4">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="text-tau-title-lg font-semibold tracking-[-0.01em]">Skill</h3>
          <span className="text-tau-meta text-ink-2">
            已启用 <b className="text-ink-1 font-semibold">{enabledCount}</b> / {skills.length}
          </span>
          <span className="text-ink-3 text-tau-sm ml-auto tabular-nums">
            常驻上下文{" "}
            <b className={cn("font-semibold", budget > 0 ? "text-ink-1" : "text-ink-3")}>
              {budget}
            </b>{" "}
            tokens
          </span>
        </div>

        <div className="mt-4 grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3.5">
          {skills.map(skill => {
            const Icon = skill.icon;
            return (
              <div
                key={skill.id}
                className={cn(
                  "border-line-1 hover:shadow-lift flex min-h-[148px] flex-col gap-2.5 rounded-[var(--tau-radius-lg)] border p-3.5 transition-[box-shadow,border-color,opacity] duration-200 hover:border-transparent",
                  skill.mode === "off" && "opacity-65"
                )}
              >
                <div className="flex items-center gap-2.5">
                  <span className="bg-hover text-ink-2 grid size-[30px] place-items-center rounded-[9px]">
                    <Icon className="size-4" strokeWidth={1.75} />
                  </span>
                  <b className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">
                    {skill.name}
                  </b>
                  <span
                    className={cn(
                      "rounded-full px-2 text-[11px] leading-5",
                      skill.mode === "off"
                        ? "border-line-1 text-ink-3 border border-dashed"
                        : skill.mode === "auto"
                          ? "bg-ok-soft text-ok"
                          : "bg-info-soft text-info"
                    )}
                  >
                    {skill.mode === "off" ? "已停用" : skill.mode === "auto" ? "自动" : "仅手动"}
                  </span>
                </div>

                <p className="text-ink-2 line-clamp-2 text-[12.5px] leading-[1.6]">
                  {skill.description}
                </p>

                <div className="mt-auto space-y-2 pt-1">
                  <div
                    role="radiogroup"
                    aria-label={`${skill.name} 的调用方式`}
                    className="bg-hover grid grid-cols-3 rounded-[8px] p-0.5 text-[11.5px]"
                  >
                    {MODES.map(option => (
                      <button
                        key={option.value}
                        type="button"
                        role="radio"
                        aria-checked={skill.mode === option.value}
                        onClick={() =>
                          setSkills(list =>
                            list.map(item =>
                              item.id === skill.id ? { ...item, mode: option.value } : item
                            )
                          )
                        }
                        className={cn(
                          "h-6 cursor-pointer rounded-[6px] transition-colors",
                          skill.mode === option.value
                            ? "bg-surface text-ink-1 shadow-card font-medium"
                            : "text-ink-2 hover:text-ink-1"
                        )}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>

                  <div className="text-ink-3 flex items-center justify-between text-[11px] tabular-nums">
                    <span>
                      {skill.mode === "manual"
                        ? "对话里输入 $ 点名，不占常驻"
                        : skill.mode === "auto"
                          ? `占常驻 ${skill.tokens} tokens`
                          : "AI 看不到此 Skill"}
                    </span>
                    <span>用过 {skill.uses} 次</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </AppWindow>
  );
}
