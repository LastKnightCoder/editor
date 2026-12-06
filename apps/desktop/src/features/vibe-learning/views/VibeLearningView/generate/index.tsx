/**
 * 生成入口的宿主：一次只挂一个配置弹窗（内置生成应用、插件的 Notebook 输出 + PPT / 报告的 AI 编辑）。
 * 入口在目录「产物」组的 ＋ 菜单、阅读区底部「基于这份资料」与产物的「AI 编辑」；
 * 预选资料经显式 props 传入 GenerateDialog，不依赖模块级可变全局状态。
 */

import { forwardRef, memo, useImperativeHandle, useState } from "react";
import type { VLNote, VLResource } from "@/types/vibe-learning";
import type { RegisteredPluginNotebookOutput } from "@/app/plugins/notebook-outputs";
import type { GenerateAppKey } from "../appMeta";
import type { VLTaskKind } from "../tasks/store";
import { GenerateDialog } from "./GenerateDialog";

export interface GenerationHostRef {
  /** 打开生成配置；传 resourceId 时只预选这一份资料 */
  open: (key: GenerateAppKey, resourceId?: number) => void;
  openOutput: (output: RegisteredPluginNotebookOutput, resourceId?: number) => void;
  editPPT: (note: VLNote) => void;
  editReport: (note: VLNote) => void;
}

export interface TaskStarted {
  taskId: string;
  kind: VLTaskKind;
  note?: VLNote;
  quizSetId?: number;
  pluginEntityId?: number;
}

interface GenerationHostProps {
  projectId: number;
  mainDbName: string;
  notebookTitle: string;
  /** 当前 Notebook 已加载的资料列表（传入则复用缓存，避免弹窗重复拉取） */
  resources?: VLResource[];
  /** 左栏已勾选且非空的资料范围；未显式指定单份资料时作为生成弹窗默认预选 */
  scopedResourceIds?: number[];
  /** 任务已启动：页面在阅读区打开它的执行过程 */
  onTaskStarted: (started: TaskStarted) => void;
}

const GenerationHost = memo(
  forwardRef<GenerationHostRef, GenerationHostProps>(
    (
      { projectId, mainDbName, notebookTitle, resources, scopedResourceIds, onTaskStarted },
      ref
    ) => {
      const [active, setActive] = useState<{
        kind: VLTaskKind;
        note?: VLNote;
        output?: RegisteredPluginNotebookOutput;
        initialSelectedIds?: number[];
        seq: number;
      } | null>(null);

      useImperativeHandle(ref, () => {
        const resolveInitialScope = (resourceId?: number): number[] | undefined => {
          if (resourceId !== undefined) return [resourceId];
          return scopedResourceIds && scopedResourceIds.length > 0 ? scopedResourceIds : undefined;
        };
        return {
          open: (kind, resourceId) => {
            setActive({
              kind,
              initialSelectedIds: resolveInitialScope(resourceId),
              seq: Date.now(),
            });
          },
          openOutput: (output, resourceId) => {
            setActive({
              kind: "plugin",
              output,
              initialSelectedIds: resolveInitialScope(resourceId),
              seq: Date.now(),
            });
          },
          editPPT: note => {
            setActive({ kind: "ppt_edit", note, seq: Date.now() });
          },
          editReport: note => {
            setActive({ kind: "report_edit", note, seq: Date.now() });
          },
        };
      }, [scopedResourceIds]);

      if (!active) return null;
      return (
        <GenerateDialog
          key={active.seq}
          kind={active.kind}
          note={active.note}
          output={active.output}
          notebookTitle={notebookTitle}
          projectId={projectId}
          mainDbName={mainDbName}
          resources={resources}
          initialSelectedIds={active.initialSelectedIds}
          onClose={() => setActive(null)}
          onStarted={result => onTaskStarted({ ...result, kind: active.kind })}
        />
      );
    }
  )
);

GenerationHost.displayName = "GenerationHost";

export default GenerationHost;
