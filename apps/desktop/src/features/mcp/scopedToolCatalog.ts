import type { McpMetadataKey } from "./metadata.messages";
/**
 * 功能专属工具目录：学习项目（Notebook）场景工具的静态展示定义。
 * PDF / 音视频 / 白板工具已迁移为标准静态 MCPProviderDefinition，直接在内置工具列表中展示。
 */

import type { ToolDefinition } from "@/types";
import { createUnifiedVibeLearningTool } from "@/tools/vibeLearningSearchTool";
import { createVibeLearningProductTools } from "@/features/vibe-learning/views/VibeLearningView/chat/productTools";

export interface ScopedToolGroup {
  /** 分组标识（同时也是 ServerIcon 的图标匹配键） */
  id: string;
  labelKey: McpMetadataKey;
  descriptionKey: McpMetadataKey;
  tools: Array<{ name: string; description: string; parameters?: ToolDefinition["parameters"] }>;
}

const toToolSummaries = (definitions: ToolDefinition[]) =>
  definitions.map(({ name, description, parameters }) => ({ name, description, parameters }));

export const SCOPED_TOOL_GROUPS: ScopedToolGroup[] = [
  {
    id: "scoped-vibe-learning",
    labelKey: "scope.learning.name",
    descriptionKey: "scope.learning.description",
    tools: toToolSummaries([
      createUnifiedVibeLearningTool(0, ""),
      ...createVibeLearningProductTools(0, ""),
    ]),
  },
];
