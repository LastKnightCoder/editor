import { WHITEBOARD_AGENT_TOOL_SPECS } from "@/services/whiteboard-documents/agent-tools";
import { executeWhiteboardTool } from "@/services/whiteboard-documents/agent-scope";
import type { MCPProviderDefinition } from "./types";

export const whiteboardToolsProvider: MCPProviderDefinition = {
  id: "whiteboard-tools",
  name: "白板与思维导图工具",
  description:
    "读取并编辑当前打开的白板元素与原生思维导图；操作前先调用 get_whiteboard_context 获取目标句柄。",
  defaultEnabled: true,
  tools: () =>
    WHITEBOARD_AGENT_TOOL_SPECS.map(spec => ({
      ...spec,
      executor: (args, context) => executeWhiteboardTool(spec.name, args, context),
    })),
};
