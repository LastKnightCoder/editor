import { utilityProcess } from "electron";
import type { AgentRuntimeProcess } from "./process";

export function spawnElectronAgentRuntime(
  entry: string,
  options: {
    cwd: string;
    name: string;
    env?: NodeJS.ProcessEnv;
    onOutput?(channel: "stdout" | "stderr", data: string): void;
  }
): AgentRuntimeProcess {
  const child = utilityProcess.fork(entry, [], {
    cwd: options.cwd,
    ...(options.env === undefined ? {} : { env: options.env }),
    stdio: "pipe",
    serviceName: options.name,
  });
  let exited = false;
  let terminating = false;
  child.once("exit", () => {
    exited = true;
  });
  child.once("spawn", () => {
    if (terminating) child.kill();
  });
  child.stdout?.on("data", (data: Buffer) => options.onOutput?.("stdout", data.toString()));
  child.stderr?.on("data", (data: Buffer) => options.onOutput?.("stderr", data.toString()));
  return {
    get pid() {
      return child.pid;
    },
    async send(message) {
      if (exited || terminating) throw new Error("Agent 容器已退出");
      child.postMessage(message);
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
      const ended = (code: number) => listener({ code });
      child.on("exit", ended);
      return {
        dispose() {
          child.off("exit", ended);
        },
      };
    },
    onError(listener) {
      const failed = (type: "FatalError", location: string, _report: string) =>
        listener(new Error(`Agent ${type}: ${location}`));
      child.on("error", failed);
      return {
        dispose() {
          child.off("error", failed);
        },
      };
    },
    async terminate() {
      if (exited) return;
      terminating = true;
      const ended = Promise.withResolvers<void>();
      const finish = () => ended.resolve();
      child.once("exit", finish);
      try {
        if (child.pid && !child.kill()) throw new Error("Agent 容器无法终止");
        await ended.promise;
      } finally {
        child.off("exit", finish);
      }
    },
  };
}
