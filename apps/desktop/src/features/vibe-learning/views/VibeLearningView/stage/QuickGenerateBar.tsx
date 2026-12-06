import { Fragment } from "react";
import { ChevronDown, MoreHorizontal, Sparkles } from "lucide-react";
import { Button, IconButton, Menu, Tooltip } from "@tau/ui";
import {
  notebookOutputIcon,
  useNotebookOutputs,
  type RegisteredPluginNotebookOutput,
} from "@/app/plugins/notebook-outputs";
import { notebookTranslator, useNotebookI18n } from "@/features/vibe-learning/i18n";
import {
  MORE_GENERATE_OUTPUTS,
  QUICK_GENERATE_OUTPUTS,
  type GenerateAppKey,
} from "@/features/vibe-learning/outputs/registry";

const t = notebookTranslator.t;

interface QuickGenerateProps {
  onGenerate: (key: GenerateAppKey) => void;
  onGenerateOutput: (output: RegisteredPluginNotebookOutput) => void;
}

/** 原件 PDF 模式下收进 StageHeader 右侧的轻菜单，把底部空间完全让给 PDF HUD。 */
export function GenerateMenuButton({ onGenerate, onGenerateOutput }: QuickGenerateProps) {
  useNotebookI18n();
  const outputs = useNotebookOutputs();

  return (
    <Menu
      align="end"
      trigger={
        <button
          type="button"
          aria-label={t("pdf.generateAction")}
          className="text-tau-sm bg-accent-soft text-accent-text hover:bg-selected inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-[7px] px-2.5 font-medium whitespace-nowrap transition-colors"
        >
          <Sparkles className="size-3.5" strokeWidth={1.75} />
          <span className="hidden @[480px]/resource-stage:inline">{t("pdf.generateAction")}</span>
          <ChevronDown
            className="hidden size-3 opacity-75 @[480px]/resource-stage:block"
            strokeWidth={2}
          />
        </button>
      }
    >
      {QUICK_GENERATE_OUTPUTS.map(app => (
        <Menu.Item
          key={app.key}
          icon={<app.icon className="size-4" strokeWidth={1.75} />}
          onSelect={() => onGenerate(app.key)}
        >
          {app.label}
        </Menu.Item>
      ))}
      <Menu.Separator />
      {MORE_GENERATE_OUTPUTS.map(app => (
        <Menu.Item
          key={app.key}
          icon={<app.icon className="size-4" strokeWidth={1.75} />}
          onSelect={() => onGenerate(app.key)}
        >
          {app.label}
        </Menu.Item>
      ))}
      {outputs.map(output => {
        const Icon = notebookOutputIcon(output);
        return (
          <Menu.Item
            key={output.id}
            icon={<Icon className="size-4" strokeWidth={1.75} />}
            onSelect={() => onGenerateOutput(output)}
          >
            {output.definition.title}
          </Menu.Item>
        );
      })}
    </Menu>
  );
}

export function QuickGenerateBar({ onGenerate, onGenerateOutput }: QuickGenerateProps) {
  useNotebookI18n();
  const outputs = useNotebookOutputs();

  return (
    <div className="@container flex shrink-0 justify-center px-4 pt-2 pb-3">
      <div className="bg-surface border-line-1 rounded-tau-lg shadow-lift flex items-center gap-0.5 border p-1">
        <span className="text-tau-sm text-accent-text flex items-center gap-1 px-2 font-medium whitespace-nowrap">
          <Sparkles className="size-3.5" strokeWidth={1.75} />
          <span className="hidden @[560px]:inline">{t("resource.basedOn")}</span>
        </span>
        <span aria-hidden className="bg-line-1 mx-1 h-4 w-px shrink-0" />
        {/* 窄栏收起文字：≥560 全显，440–560 隐去前缀文字，<440 只留图标 */}
        {QUICK_GENERATE_OUTPUTS.map(app => (
          <Fragment key={app.key}>
            <Button
              className="hidden @[440px]:inline-flex"
              variant="ghost"
              size="sm"
              icon={app.icon}
              onClick={() => onGenerate(app.key)}
            >
              {app.label}
            </Button>
            <Tooltip content={app.label} placement="top">
              <IconButton
                className="size-[28px] @[440px]:hidden"
                aria-label={app.label}
                onClick={() => onGenerate(app.key)}
              >
                <app.icon className="size-4" strokeWidth={1.75} />
              </IconButton>
            </Tooltip>
          </Fragment>
        ))}
        <Menu
          align="end"
          trigger={
            <IconButton className="size-[28px]" aria-label={t("resource.moreGenerate")}>
              <MoreHorizontal className="size-4" strokeWidth={1.75} />
            </IconButton>
          }
        >
          {MORE_GENERATE_OUTPUTS.map(app => (
            <Menu.Item
              key={app.key}
              icon={<app.icon className="size-4" strokeWidth={1.75} />}
              onSelect={() => onGenerate(app.key)}
            >
              {app.label}
            </Menu.Item>
          ))}
          {outputs.map(output => {
            const Icon = notebookOutputIcon(output);
            return (
              <Menu.Item
                key={output.id}
                icon={<Icon className="size-4" strokeWidth={1.75} />}
                onSelect={() => onGenerateOutput(output)}
              >
                {output.definition.title}
              </Menu.Item>
            );
          })}
        </Menu>
      </div>
    </div>
  );
}
