import { invokingCommandScope, type CommandScope } from "@/services/command-context";
import { logThrottled } from "@/utils/throttled-log";
import { beginPerfOperation, currentPerfTrace } from "@/utils/perf-trace";
import { isTracedDatabaseCommand } from "../shared/perf-diagnostics";
import { readDatabaseReadResponse } from "../shared/database-reads";

const bridge = window.electron;

export const platform: string = bridge?.platform ?? "web";
/** 是否运行在 Electron 环境；Web 端据此隐藏窗口概念相关的 UI 入口 */
export const isElectron: boolean = platform !== "web";

const ensureBridge = (): ElectronAPI => {
  if (!bridge) {
    throw new Error("Electron API is not available in this runtime");
  }
  return bridge;
};

// 启动竞态兜底：BACKGROUND 层模块的 handler 注册晚于窗口创建，此窗口期内的
// "No handler registered" 做有限重试；收到过任意成功响应后视为确定性错误不再空等
const RETRY_INTERVAL_MS = 500;
const RETRY_TIMEOUT_MS = 5000;

let ipcReady = false;

function isNoHandlerError(error: unknown): boolean {
  return error instanceof Error && error.message.includes("No handler registered");
}

/**
 * Electron 把主进程抛出的错误包成 "Error invoking remote method '<channel>': Error: <message>"，
 * 界面直接展示会漏出通道名。在 IPC 边界统一还原为主进程的原始文案（调用方按 message
 * 子串判定的错误码如 CONTENT_VERSION_CONFLICT 不受影响）。
 */
const REMOTE_ERROR_PREFIX = /^Error invoking remote method '[^']*': (?:[A-Za-z]*Error: )?/;
function unwrapRemoteError(error: unknown): unknown {
  if (!(error instanceof Error) || !REMOTE_ERROR_PREFIX.test(error.message)) return error;
  const unwrapped = new Error(error.message.replace(REMOTE_ERROR_PREFIX, ""));
  unwrapped.stack = error.stack;
  return unwrapped;
}

// 调用方可能自行吞掉错误，入口处不留痕时日志里就是一片空白。
// 作用域 signal 已中止即用户取消，属预期路径不记；按通道节流，重复失败的条数随汇总写出
function reportInvokeFailure(
  channel: string,
  failure: unknown,
  elapsedMs: number,
  scope?: CommandScope
) {
  if (scope?.signal?.aborted) return;
  logThrottled(`failed:${channel}`, "warn", "[ipc] 调用失败", {
    channel,
    elapsedMs,
    error: failure instanceof Error ? failure.message : String(failure),
  });
}

async function invokeWithRetry<T>(
  channel: string,
  args: unknown[],
  scope?: CommandScope
): Promise<T> {
  const startedAt = Date.now();
  let lastError: unknown;
  let attempts = 0;
  while (Date.now() - startedAt <= RETRY_TIMEOUT_MS) {
    scope?.signal?.throwIfAborted();
    try {
      const result = await ensureBridge().invoke<T>(channel, ...args);
      scope?.signal?.throwIfAborted();
      if (attempts > 0)
        logThrottled(`late:${channel}`, "info", "[ipc] 通道注册晚于调用，重试后成功", {
          channel,
          attempts,
          waitedMs: Date.now() - startedAt,
        });
      ipcReady = true;
      return result;
    } catch (error) {
      if (!isNoHandlerError(error) || ipcReady) {
        const failure = unwrapRemoteError(error);
        reportInvokeFailure(channel, failure, Date.now() - startedAt, scope);
        throw failure;
      }
      lastError = error;
      attempts += 1;
    }
    // 重试等待不越过窗口边界，保证整体重试时长不超过 RETRY_TIMEOUT_MS
    const remaining = RETRY_TIMEOUT_MS - (Date.now() - startedAt);
    if (remaining <= 0) {
      break;
    }
    await new Promise(resolve => setTimeout(resolve, Math.min(RETRY_INTERVAL_MS, remaining)));
  }
  logThrottled(`missing:${channel}`, "error", "[ipc] 通道未注册，重试后放弃", {
    channel,
    attempts,
    waitedMs: Date.now() - startedAt,
  });
  throw lastError;
}

export const invoke = <T = unknown>(channel: string, ...args: unknown[]): Promise<T> => {
  const scope = invokingCommandScope();
  const operation =
    isTracedDatabaseCommand(channel) && bridge
      ? beginPerfOperation(channel, {
          ...currentPerfTrace()?.context,
          ...(typeof args[0] === "number" && channel.startsWith("content:")
            ? { contentId: args[0] }
            : {}),
          connectionId: scope?.connectionId,
        })
      : undefined;
  const metadata = {
    ...(scope?.onDatabaseRead ? { databaseReadTracking: 1 } : {}),
    ...(scope?.databaseName
      ? {
          toolDatabaseName: scope.databaseName,
          ...(scope.connectionId ? { toolDatabaseConnection: scope.connectionId } : {}),
          ...(scope.locationId ? { toolLibraryLocation: scope.locationId } : {}),
        }
      : {}),
    ...(operation ? { perfTrace: operation.trace } : {}),
  };
  const response = invokeWithRetry<unknown>(
    channel,
    Object.keys(metadata).length ? [...args, metadata] : args,
    scope
  );
  const request = response.then(value => {
    if (!scope?.onDatabaseRead) return value as T;
    const tracked = readDatabaseReadResponse(value);
    if (
      tracked.receipt.databaseName.replace(/\.db$/, "") !==
        scope.databaseName?.replace(/\.db$/, "") ||
      tracked.receipt.connectionId !== scope.connectionId
    )
      throw new Error("DATABASE_CONNECTION_CHANGED: 读取依赖不属于当前资料库连接");
    scope.onDatabaseRead(tracked.receipt);
    return tracked.value as T;
  });
  if (!operation) return request;
  return request.then(
    value => {
      operation.end();
      return value;
    },
    error => {
      operation.end(scope?.signal?.aborted ? "cancelled" : "error");
      throw error;
    }
  );
};

// 以下三者对齐 HTTP 版语义：订阅与单向通知在无 bridge 环境（单测/浏览器预览）
// 降级并告警，不阻断模块加载；仅 invoke 因需要返回值而必须抛错
export const send = (channel: string, ...args: unknown[]): void => {
  if (!bridge) {
    console.error(`[electron] send "${channel}" 在无 Electron 环境下被丢弃`);
    return;
  }
  bridge.send(channel, ...args);
};

export const on = <Args extends unknown[]>(
  channel: string,
  listener: (...args: Args) => void
): void => {
  if (!bridge) {
    return;
  }
  bridge.on(channel, listener as (...args: unknown[]) => void);
};

export const off = <Args extends unknown[]>(
  channel: string,
  listener: (...args: Args) => void
): void => {
  if (!bridge) {
    return;
  }
  bridge.off(channel, listener as (...args: unknown[]) => void);
};
