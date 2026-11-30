import type { ChildProcess } from "node:child_process";
import type { AgentRuntimeProcess, AgentProcessExit } from "./process";
import { AgentProtocolError, agentJson } from "@tau/plugins/agent-protocol";

export function nodeAgentProcess(child: ChildProcess): AgentRuntimeProcess {
  return {
    get pid() {
      return child.pid;
    },
    send(message) {
      return new Promise<void>((resolve, reject) => {
        if (!child.connected || !child.send) {
          reject(
            new AgentProtocolError("PROCESS_DISCONNECTED", "Agent 容器 IPC 已断开", "unknown")
          );
          return;
        }
        const value = agentJson(message);
        if (!value || typeof value !== "object") {
          reject(new AgentProtocolError("INVALID_MESSAGE", "Agent 容器消息必须是对象"));
          return;
        }
        child.send(value, error => (error ? reject(error) : resolve()));
      });
    },
    subscribe(listener) {
      child.on("message", listener);
      return {
        dispose() {
          child.off("message", listener);
        },
      };
    },
    onExit(listener) {
      const exited = (code: number | null, signal: NodeJS.Signals | null) =>
        listener({ code, signal });
      child.on("exit", exited);
      return {
        dispose() {
          child.off("exit", exited);
        },
      };
    },
    onError(listener) {
      child.on("error", listener);
      return {
        dispose() {
          child.off("error", listener);
        },
      };
    },
    async terminate() {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      const ended = Promise.withResolvers<void>();
      void ended.promise.catch(() => {});
      const finish = () => ended.resolve();
      const failed = (error: Error) => ended.reject(error);
      child.once("exit", finish);
      child.once("error", failed);
      try {
        if (!child.kill("SIGKILL") && child.exitCode === null && child.signalCode === null)
          throw new Error("Agent 容器无法终止");
        await ended.promise;
      } finally {
        child.off("exit", finish);
        child.off("error", failed);
      }
    },
  };
}

export function agentProcessExitJson(exit: AgentProcessExit) {
  return { code: exit.code, signal: exit.signal ?? null, error: exit.error?.message ?? null };
}
