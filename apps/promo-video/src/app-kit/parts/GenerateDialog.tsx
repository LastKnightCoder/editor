/**
 * Notebook 生成设置窗口，结构摘自 features/vibe-learning/views/VibeLearningView/generate/GenerateDialog.tsx 与 fields.tsx
 * （测验名称、资料勾选「已选 N / M」+ 全选/全不选、额外要求，脚注「开始后在后台生成，可以离开这个页面」）。
 * kind 为 ppt_edit 时是「AI 编辑」：修改要求 + 可选的参考资料，按钮「开始改写」。
 * kind 为 podcast 时是播客插件的输出：选项区摘自 tau-plugin-podcast 的 PodcastOptionsForm（形式、谁来说、时长、审稿勾选）。
 */
import { ChevronDown, Sparkles } from "lucide-react";
import clsx from "clsx";
import { Button } from "@tau/ui";
import { DialogFrame, Pressed } from "./Dialog";
import { CheckLook } from "./FormLook";
import { OUTPUT_ICON, OUTPUT_LABEL } from "./NotebookStage";
import { SOURCE_ICON } from "./NotebookTree";
import { PODCAST, type NotebookSource, type OutputKind } from "../../mock/notebook";

type DialogKind = OutputKind | "ppt_edit";

const COPY: Partial<Record<DialogKind, { subtitle: string; placeholder: string }>> = {
  outline: { subtitle: "梳理成结构化的学习路径", placeholder: "例如：重点关注核心概念，按难度递进排列" },
  highlights: { subtitle: "提取核心知识点", placeholder: "例如：重点关注概念和公式，适合考试复习" },
  mindmap: { subtitle: "把知识结构画成导图", placeholder: "例如：按主题分类，层级不超过四层" },
  quiz: { subtitle: "出一套自测题", placeholder: "例如：重点考察 XXX 概念，难度适中" },
  podcast: { subtitle: "在卡片、文章或项目文档的「⋯」菜单里选「生成播客」，把内容变成一期对话，通勤路上听。", placeholder: "例如：重点讲哪些部分、写给谁看" },
  ppt_edit: { subtitle: "按你的要求改写这份演示文稿", placeholder: "例如：第 3 页加一个流程图，整体配色更克制" },
};

function Field({ label, hint, action, children }: { label: string; hint?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <span className="text-ink-2 text-[12px]">{label}</span>
        {hint && <span className="text-ink-3 text-[11.5px]">{hint}</span>}
        <span className="flex-1" />
        {action}
      </div>
      {children}
    </div>
  );
}

const TONE_CLASS: Record<number, string> = { 1: "bg-tag-1-soft text-tag-1", 2: "bg-tag-2-soft text-tag-2", 3: "bg-tag-3-soft text-tag-3" };

function Avatar({ name, tone, size = "sm" }: { name: string; tone: number; size?: "sm" | "md" }) {
  return (
    <span
      className={clsx(
        "inline-grid shrink-0 place-items-center rounded-full font-semibold shadow-[0_0_0_2px_var(--tau-bg-surface)]",
        size === "sm" ? "size-[22px] text-[11px]" : "size-[28px] text-[12.5px]",
        TONE_CLASS[tone]
      )}
    >
      {name.slice(0, 1)}
    </span>
  );
}

/** 播客选项区：format 是选中的形式（duo / panel / solo），pressedFormat 是正被点的那张卡 */
export type PodcastFormState = { format: string; pressedFormat?: string };

const speakersFor = (format: string) => PODCAST.speakers.slice(0, format === "solo" ? 1 : format === "duo" ? 2 : 3);

function PodcastOptions({ form }: { form: PodcastFormState }) {
  const speakers = speakersFor(form.format);
  return (
    <>
      <Field label="形式">
        <div className="grid grid-cols-3 gap-2">
          {PODCAST.formats.map(item => {
            const active = form.format === item.key;
            return (
              <span key={item.key} data-hit={`format:${item.key}`} className="grid">
                <Pressed on={form.pressedFormat === item.key}>
                  <span className={clsx("rounded-tau-md block w-full border px-3 py-2.5 text-left", active ? "border-accent bg-accent-soft" : "border-line-1")}>
                    <span className="text-ink-1 block text-[12.5px] font-medium">{item.title}</span>
                    <span className="text-ink-3 mt-0.5 block truncate text-[11.5px]">{item.desc}</span>
                    <span className="mt-2 inline-flex h-[22px] -space-x-1.5">
                      {(active ? speakers : []).map(s => (
                        <Avatar key={s.name} name={s.name} tone={s.tone} />
                      ))}
                    </span>
                  </span>
                </Pressed>
              </span>
            );
          })}
        </div>
      </Field>
      <Field label="谁来说" action={<span className="text-ink-3 text-[12px]">上次的选择会记住</span>}>
        <div>
          {speakers.map((s, i) => (
            <div key={s.name} className={clsx("grid grid-cols-[28px_120px_minmax(0,1fr)] items-center gap-2.5 py-1.5", i > 0 && "border-line-2 border-t")}>
              <Avatar name={s.name} tone={s.tone} size="md" />
              <span className="rounded-tau-sm border-line-1 bg-surface text-tau-sm text-ink-1 flex h-[28px] items-center border px-2.5">{s.name}</span>
              <span className="rounded-tau-sm border-line-1 flex h-[30px] min-w-0 items-center gap-2 border pr-2 pl-2.5 text-[12.5px]">
                <span className="text-ink-1 min-w-0 flex-1 truncate">{s.voice}</span>
                <span className="text-ink-3 shrink-0 text-[11px]">{form.format === "solo" ? "讲述" : s.role}</span>
                <ChevronDown className="text-ink-3 size-[14px] shrink-0" strokeWidth={1.75} />
              </span>
            </div>
          ))}
        </div>
      </Field>
      <div className="grid grid-cols-[180px] gap-3.5">
        <Field label="时长">
          <span className="border-line-1 rounded-tau-sm text-ink-1 flex h-[30px] w-full items-center justify-between border px-2.5 text-[12.5px]">
            约 {PODCAST.minutes} 分钟
            <ChevronDown className="text-ink-3 size-[14px]" strokeWidth={1.75} />
          </span>
        </Field>
      </div>
      <div className="text-tau-meta text-ink-1 -ml-1 flex items-center gap-1">
        <CheckLook checked={false} />
        脚本写好后先给我看一遍，再合成语音
      </div>
    </>
  );
}

export function GenerateDialog({
  kind,
  resources,
  selected,
  appear,
  pressed,
  edit,
  podcast,
}: {
  kind: DialogKind;
  resources: NotebookSource[];
  /** 勾选的资料 id */
  selected: string[];
  appear: number;
  pressed?: boolean;
  /** AI 编辑：被改的产物标题、已打出的修改要求、是否显示光标 */
  edit?: { note: string; text: string; caret: boolean };
  podcast?: PodcastFormState;
}) {
  const isEdit = kind === "ppt_edit";
  const Icon = OUTPUT_ICON[isEdit ? "ppt" : kind];
  const copy = COPY[kind];
  const all = selected.length === resources.length;
  const width = kind === "podcast" ? 640 : 560;
  return (
    <DialogFrame
      title={isEdit ? "AI 编辑" : `生成${OUTPUT_LABEL[kind]}`}
      subtitle={copy?.subtitle}
      icon={<Icon strokeWidth={1.75} />}
      context={isEdit ? edit?.note : undefined}
      width={width}
      appear={appear}
      impact="开始后在后台生成，可以离开这个页面"
      footer={
        <>
          <Button variant="secondary" size="sm">
            取消
          </Button>
          <span data-hit="generate-start">
            <Pressed on={!!pressed}>
              <Button variant="primary" size="sm" icon={Sparkles} disabled={isEdit ? !edit?.text : !selected.length}>
                {isEdit ? "开始改写" : "开始生成"}
              </Button>
            </Pressed>
          </span>
        </>
      }
    >
      <div className="min-h-0 pt-[14px] pr-[18px] pb-[22px] pl-6">
        <div className="flex flex-col gap-4">
          {kind === "quiz" && (
            <Field label="测验名称" hint="可选，留空按资料命名">
              <span className="rounded-tau-sm border-line-1 bg-surface text-tau-body flex h-[34px] items-center border pr-1 pl-3">
                <span className="text-ink-3 truncate">例如：第 3 章自测</span>
              </span>
            </Field>
          )}
          {isEdit && (
            <Field label="修改要求">
              <div data-hit="edit-input" className={clsx("border-line-1 bg-surface rounded-tau-sm flex w-full items-start border p-2", edit?.caret && "border-accent shadow-[var(--tau-focus-ring)]")}>
                <span className={clsx("min-h-[88px] min-w-0 flex-1 text-[13px] leading-[1.65]", edit?.text ? "text-ink-1" : "text-ink-3")}>
                  {edit?.text || (!edit?.caret && copy?.placeholder)}
                  {edit?.caret && <span className="bg-ink-1 ml-px inline-block h-[1.05em] w-[1.5px] translate-y-[2px]" />}
                </span>
              </div>
            </Field>
          )}
          <Field
            label={isEdit ? "参考资料（可选）" : "资料"}
            hint={`已选 ${selected.length} / ${resources.length}`}
            action={<span className="text-accent-text text-[12px]">{all ? "全不选" : "全选"}</span>}
          >
            <div className="border-line-1 rounded-tau-sm max-h-[220px] overflow-hidden border p-1">
              {resources.map(resource => {
                const ResIcon = SOURCE_ICON[resource.kind];
                const checked = selected.includes(resource.id);
                return (
                  <div key={resource.id} className={`text-tau-meta flex h-[32px] items-center gap-2.5 rounded-[7px] px-2 ${checked ? "text-ink-1" : "text-ink-2"}`}>
                    <CheckLook checked={checked} />
                    <ResIcon className="text-ink-3 size-[15px] shrink-0" strokeWidth={1.75} />
                    <span className="min-w-0 flex-1 truncate">{resource.title}</span>
                  </div>
                );
              })}
            </div>
          </Field>
          {kind === "podcast" && podcast && <PodcastOptions form={podcast} />}
          {!isEdit && (
            <Field label="额外要求" hint="可选">
              <div className="border-line-1 bg-surface rounded-tau-sm flex w-full items-start gap-2 border p-2">
                <span className="text-ink-3 min-h-16 min-w-0 flex-1 text-[13px] leading-[1.65]">{copy?.placeholder}</span>
              </div>
            </Field>
          )}
        </div>
      </div>
    </DialogFrame>
  );
}
