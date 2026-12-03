/**
 * 浏览器伴读的渲染端协作：主进程驱动扩展对话的宿主会话，但桌面工具（ToolRegistry、MCP）只有渲染端有。
 * 主进程建会话前经 `browser-bridge:tool-catalog` 要一份与桌面对话相同的工具清单（扩展被授予
 * 「使用 Tau 里的工具」时才要），执行时宿主经已有的 pi-tool-call 工具桥派给这里。
 *
 * 由主窗口的 BrowserCompanionHost 安装；没有主窗口时主进程只给扩展页面工具。
 */
import { on, send } from "@/electron";
import { getToolRegistryAgentTools } from "@/agent/toolRegistryAgentTools";
import type { PiHostToolSpec } from "@/types/pi-session";
import {
  initPiToolBridge,
  registerPiToolSessionContext,
  unregisterPiToolSessionContext,
} from "./piToolBridge";
import { getChatDatabase } from "./chatDatabase";
import useSkillStore from "@/stores/useSkillStore";
import { buildPiChatSystemPrompt } from "./piChatSession";
import { installBrowserCompanionClipBridge } from "./browserCompanionClip";

let installed = false;
const catalogs = new Map<string, { requestId: string; controller: AbortController }>();

/** 桌面工具清单：只给已启用的（扩展对话每轮新建会话，不需要全集 + 活跃子集） */
export const desktopToolCatalog = (
  tools = getToolRegistryAgentTools({ includeBuiltinSkillTools: true })
): PiHostToolSpec[] =>
  tools
    .map(tool => ({
      name: tool.name,
      executionIdentity: tool.executionIdentity,
      description: tool.description,
      parameters: tool.parameters as Record<string, unknown>,
      risk: tool.risk ?? "execute",
      source: tool.source,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

export function installBrowserBridgeRenderer(): void {
  if (installed) return;
  installed = true;
  initPiToolBridge();
  installBrowserCompanionClipBridge();
  on(
    "browser-bridge:tool-release",
    (_event: unknown, payload: { sessionId: string; requestId?: string }) => {
      const current = catalogs.get(payload.sessionId);
      if (payload.requestId && current?.requestId !== payload.requestId) return;
      current?.controller.abort();
      catalogs.delete(payload.sessionId);
      unregisterPiToolSessionContext(payload.sessionId);
    }
  );
  on(
    "browser-bridge:tool-catalog",
    async (_event: unknown, payload: { requestId: string; sessionId: string }) => {
      catalogs.get(payload.sessionId)?.controller.abort();
      const current = { requestId: payload.requestId, controller: new AbortController() };
      catalogs.set(payload.sessionId, current);
      const databaseName = getChatDatabase();
      const tools = getToolRegistryAgentTools({ databaseName, includeBuiltinSkillTools: true });
      const toolSetId = registerPiToolSessionContext(payload.sessionId, {
        databaseName,
        sessionTools: tools.map(tool => ({ ...tool, executor: tool.execute })),
      });
      try {
        if (!databaseName) throw new Error("会话所属资料库尚未就绪");
        // 与桌面对话同一份 Skills 清单注入（只列清单，正文由 get_skill_readme 按需读取）
        await useSkillStore.getState().loadSkills();
        current.controller.signal.throwIfAborted();
        if (catalogs.get(payload.sessionId) !== current) return;
        if (getChatDatabase() !== databaseName)
          throw new Error("准备工具清单期间资料库已切换，请重新发起回答");
        const skillsPrompt = buildPiChatSystemPrompt(
          "",
          useSkillStore.getState().skills,
          []
        ).trim();
        send("browser-bridge:tool-catalog-result", {
          requestId: payload.requestId,
          databaseName,
          toolSetId,
          tools: desktopToolCatalog(tools),
          skillsPrompt,
        });
      } catch (error) {
        if (current.controller.signal.aborted || catalogs.get(payload.sessionId) !== current)
          return;
        unregisterPiToolSessionContext(payload.sessionId);
        catalogs.delete(payload.sessionId);
        send("browser-bridge:tool-catalog-result", {
          requestId: payload.requestId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  );
}
