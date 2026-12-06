import { Fragment } from "react";
import { MoreHorizontal, Sparkles } from "lucide-react";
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

interface QuickGenerateBarProps {
  onGenerate: (key: GenerateAppKey) => void;
  onGenerateOutput: (output: RegisteredPluginNotebookOutput) => void;
}

export function QuickGenerateBar({ onGenerate, onGenerateOutput }: QuickGenerateBarProps) {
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
