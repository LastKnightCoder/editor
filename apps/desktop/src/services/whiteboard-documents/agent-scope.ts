import type { ToolDefinition, ToolExecutionContext, ToolExecutor } from "@/types/tool";

export interface ActiveWhiteboardHost {
  hostId: string;
  documentId: string;
  pageId: string;
  databaseName: string;
  /** 同库多白板并存时的路由优先级（如右侧 WhiteboardDock 高于背景页） */
  priority?: number;
  lifetime: AbortSignal;
  executors: Readonly<Record<string, ToolExecutor>>;
}

const MINDMAP_TOOL_NAMES = new Set([
  "read_whiteboard_mindmap",
  "apply_whiteboard_mindmap_operations",
]);

const normalizeDb = (name?: string) => (name ? name.replace(/\.db$/, "") : "");

const hosts = new Map<string, ActiveWhiteboardHost>();
const targetToHostId = new Map<string, string>();

const purgeTargetsForHost = (hostId: string) => {
  for (const [target, mappedHostId] of targetToHostId) {
    if (mappedHostId === hostId) targetToHostId.delete(target);
  }
};

export function createWhiteboardHostExecutors(
  tools: readonly ToolDefinition[]
): Record<string, ToolExecutor> {
  return Object.fromEntries(tools.map(tool => [tool.name, tool.executor]));
}

/** 登记当前存活的白板编辑宿主（卸载或切页时释放，不动 toolRegistry 以保持 Prompt Cache 稳定） */
export function registerActiveWhiteboardHost(host: ActiveWhiteboardHost): () => void {
  hosts.set(host.hostId, host);
  const onAbort = () => {
    if (hosts.get(host.hostId) === host) {
      hosts.delete(host.hostId);
      purgeTargetsForHost(host.hostId);
    }
  };
  if (host.lifetime.aborted) {
    onAbort();
  } else {
    host.lifetime.addEventListener("abort", onAbort, { once: true });
  }
  return () => {
    host.lifetime.removeEventListener("abort", onAbort);
    if (hosts.get(host.hostId) === host) {
      hosts.delete(host.hostId);
      purgeTargetsForHost(host.hostId);
    }
  };
}

export function resolveActiveWhiteboardHost(databaseName?: string): ActiveWhiteboardHost | null {
  const expectedDb = normalizeDb(databaseName);
  let chosen: ActiveWhiteboardHost | null = null;
  let chosenPriority = -Infinity;
  for (const host of hosts.values()) {
    if (host.lifetime.aborted) continue;
    if (expectedDb && normalizeDb(host.databaseName) !== expectedDb) continue;
    const priority = host.priority ?? 0;
    if (!chosen || priority >= chosenPriority) {
      chosen = host;
      chosenPriority = priority;
    }
  }
  return chosen;
}

export function listActiveWhiteboardHosts(): ActiveWhiteboardHost[] {
  return [...hosts.values()].filter(host => !host.lifetime.aborted);
}

/** 静态 whiteboard-tools Provider 的统一执行路由：按当前活跃宿主或已签发 target 精确分发 */
export async function executeWhiteboardTool(
  toolName: string,
  args: Record<string, unknown>,
  context?: ToolExecutionContext
): ReturnType<ToolExecutor> {
  if (toolName === "get_whiteboard_context") {
    const host = resolveActiveWhiteboardHost(context?.databaseName);
    if (!host) {
      return {
        content: JSON.stringify({
          ok: false,
          code: "NO_ACTIVE_WHITEBOARD",
          error: "当前未打开可编辑的白板",
        }),
      };
    }
    const executor = host.executors[toolName];
    if (!executor) {
      throw new Error(`白板宿主未实现工具：${toolName}`);
    }
    const result = await executor(args, context);
    const content =
      typeof result === "string"
        ? result
        : result && typeof result === "object" && typeof result.content === "string"
          ? result.content
          : null;
    if (hosts.get(host.hostId) === host && !host.lifetime.aborted && content) {
      try {
        const parsed = JSON.parse(content) as { target?: unknown };
        if (typeof parsed.target === "string" && parsed.target.length > 0) {
          targetToHostId.set(parsed.target, host.hostId);
        }
      } catch {
        // 非 JSON 结果忽略句柄登记
      }
    }
    return result;
  }

  const targetHandle = typeof args.target === "string" ? args.target : "";
  const hostId = targetHandle ? targetToHostId.get(targetHandle) : undefined;
  const host = hostId ? hosts.get(hostId) : undefined;

  if (!host || host.lifetime.aborted) {
    if (MINDMAP_TOOL_NAMES.has(toolName)) {
      return {
        content: JSON.stringify({
          ok: false,
          error: {
            code: "TARGET_EXPIRED",
            message: "目标句柄已失效，请重新读取当前白板",
            retry: "refresh_context",
            suggestion: "重新调用 get_whiteboard_context 获取当前页目标，再重试。",
            commitStatus: "not_applied",
          },
        }),
        isParameterError: true,
        ...(context?.signal?.aborted ? { isCancelled: true } : {}),
      };
    }
    throw new Error("目标句柄已失效，请重新读取当前白板");
  }

  const executor = host.executors[toolName];
  if (!executor) {
    throw new Error(`白板宿主未实现工具：${toolName}`);
  }
  return executor(args, context);
}
