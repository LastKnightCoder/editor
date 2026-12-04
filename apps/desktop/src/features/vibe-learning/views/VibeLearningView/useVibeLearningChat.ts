import { mcpMetadataT } from "@/features/mcp/metadata.binding";
import { useLayoutEffect } from "react";
import toolRegistry from "@/tools";
import { createUnifiedVibeLearningTool } from "@/tools/vibeLearningSearchTool";
import { createVibeLearningProductTools } from "./chat/productTools";

interface NotebookToolScope {
  key: string;
  generation: number;
  controller: AbortController;
  owner: symbol;
}

// 会话快照可以比页面活得更久，范围撤销必须跨越组件重挂载。
const scopes = new Map<string, NotebookToolScope>();
let nextGeneration = 0;

export const useVibeLearningChat = (
  projectId: number,
  mainDbName: string,
  allowedResourceIds: number[]
) => {
  const sourceId = `vibe-learning-${mainDbName.replace(/\.db$/, "")}-${projectId}`;
  const scopeKey = [...new Set(allowedResourceIds)].sort((a, b) => a - b).join(",");

  useLayoutEffect(() => {
    let scope = scopes.get(sourceId);
    const owner = Symbol();
    if (!scope || scope.key !== scopeKey) {
      scope?.controller.abort();
      scope = {
        key: scopeKey,
        generation: ++nextGeneration,
        controller: new AbortController(),
        owner,
      };
      scopes.set(sourceId, scope);
    }
    scope.owner = owner;
    const { controller, generation } = scope;
    const scopedIds = scopeKey ? scopeKey.split(",").map(Number) : [];
    const tools = [
      createUnifiedVibeLearningTool(projectId, mainDbName, { allowedResourceIds: scopedIds }),
      ...createVibeLearningProductTools(projectId, mainDbName, scopedIds),
    ].map(tool => ({
      ...tool,
      databaseName: mainDbName,
      executionIdentity: `${sourceId}:${generation}:${tool.name}`,
      executor: async (...[args, context]: Parameters<typeof tool.executor>) => {
        const revoked = () =>
          scopes.get(sourceId)?.generation !== generation || controller.signal.aborted;
        const rejected = () => ({
          content: JSON.stringify({
            success: false,
            error: "资料范围已变化，请按当前勾选范围重新查询。",
          }),
          isCancelled: true,
        });
        if (revoked()) return rejected();
        const signal = context?.signal
          ? AbortSignal.any([context.signal, controller.signal])
          : controller.signal;
        try {
          const result = await tool.executor(args, {
            toolCallId: "",
            toolName: tool.name,
            source: sourceId,
            ...context,
            databaseName: mainDbName,
            signal,
          });
          return revoked() ? rejected() : result;
        } catch (error) {
          if (revoked()) return rejected();
          throw error;
        }
      },
    }));
    toolRegistry.registerScopedTools(sourceId, "学习项目资料", tools, {
      getLabel: () => mcpMetadataT("source.learning"),
    });
    // 隐藏页面时会话继续使用快照；只有真实范围变化才撤销原范围。
    return () => {
      if (scopes.get(sourceId)?.owner === owner) toolRegistry.unregisterSource(sourceId);
    };
  }, [scopeKey, sourceId, projectId, mainDbName]);

  return sourceId;
};

export default useVibeLearningChat;
