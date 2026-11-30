import { randomUUID } from "node:crypto";
import { resolve, dirname } from "node:path";
import type { AgentSessionContext } from "@tau/plugins/agent";
import type { AgentProtocolPeer, AgentMethodContext } from "@tau/plugins/agent-peer";
import {
  AgentProtocolError,
  agentJson,
  sameAgentSessionContext,
} from "@tau/plugins/agent-protocol";
import type { Disposable, JsonValue } from "@tau/plugins";
import { PiSessionAccess, canonicalSessionPath } from "../pi-session-access";
import { runtimeRecord, runtimeString } from "./validation";

export interface AgentSessionTarget {
  sessionId: string;
  cwd: string;
  sessionFile?: string;
  parentSession?: string;
  reason?: string;
}

interface FileLease {
  id: string;
  target: AgentSessionTarget;
  release(): void;
}

const sharedAccess = new PiSessionAccess();
const bindingVersion = { major: 1, minor: 0 };

export class AgentRuntimeBindings implements Disposable {
  private readonly registrations: Disposable[] = [];
  private readonly leases = new Map<string, FileLease>();
  private closed = false;
  private retainingUntilExit = false;
  private target: AgentSessionTarget | undefined;

  get sessionTarget(): AgentSessionTarget | undefined {
    return this.target ? structuredClone(this.target) : undefined;
  }

  constructor(
    private readonly peer: AgentProtocolPeer,
    private readonly options: {
      access?: PiSessionAccess;
      resolveWorkspace?(
        target: AgentSessionTarget,
        previous: AgentSessionContext
      ): string | Promise<string>;
      onContext?(context: AgentSessionContext, phase: "preparing" | "invalid"): void;
    } = {}
  ) {
    const register = (
      method: string,
      handler: (payload: JsonValue, context: AgentMethodContext) => JsonValue | Promise<JsonValue>
    ) => {
      this.registrations.push(
        peer.register(
          { domain: "host.context", method, payloadVersion: bindingVersion, binding: "runtime" },
          handler
        )
      );
    };
    register("bind", (value, context) => this.bind(value, context));
    register("invalidate", (_value, context) => {
      this.assertCurrent(context);
      const next = { ...peer.sessionContext, epoch: randomUUID() };
      this.target = undefined;
      this.replace(next, context, "invalid");
      return agentJson(next);
    });
    register("release", value => {
      const input = runtimeRecord(value, "会话租约");
      this.release(runtimeString(input.leaseId, "leaseId"));
      return null;
    });
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const registration of this.registrations.splice(0).reverse()) void registration.dispose();
    for (const id of [...this.leases.keys()]) this.release(id, true);
  }

  retainUntilExit(): void {
    this.retainingUntilExit = true;
  }

  private async bind(value: JsonValue, context: AgentMethodContext): Promise<JsonValue> {
    this.assertCurrent(context);
    const input = runtimeRecord(value, "会话绑定");
    const cwd = runtimeString(input.cwd, "cwd");
    const target: AgentSessionTarget = {
      cwd,
      sessionId: runtimeString(input.sessionId, "sessionId"),
      ...(input.sessionFile === undefined
        ? {}
        : {
            sessionFile: canonicalSessionPath(
              resolve(cwd, runtimeString(input.sessionFile, "sessionFile"))
            ),
          }),
    };
    if (input.parentSession !== undefined)
      target.parentSession = canonicalSessionPath(
        resolve(
          target.sessionFile ? dirname(target.sessionFile) : cwd,
          runtimeString(input.parentSession, "父会话文件")
        )
      );
    if (input.reason !== undefined) target.reason = runtimeString(input.reason, "原生启动原因");
    if (typeof input.acquire !== "boolean")
      throw new AgentProtocolError("INVALID_ARGUMENT", "会话租约模式无效");
    let lease: FileLease | undefined;
    console.info("[agent-runtime] session.bind.start", {
      ...context.execution,
      targetSessionId: target.sessionId,
      acquire: input.acquire,
      persisted: !!target.sessionFile,
    });
    if (input.acquire) {
      let release: () => void;
      try {
        release = (this.options.access ?? sharedAccess).acquire(
          target.sessionFile ? [target.sessionFile] : []
        );
      } catch (error) {
        console.warn("[agent-runtime] session.bind.busy", {
          ...context.execution,
          targetSessionId: target.sessionId,
        });
        throw new AgentProtocolError(
          "SESSION_FILE_BUSY",
          error instanceof Error ? error.message : "会话文件正在使用",
          "not-started",
          true
        );
      }
      lease = { id: randomUUID(), target, release };
      this.leases.set(lease.id, lease);
    } else {
      lease = [...this.leases.values()].find(
        candidate =>
          candidate.target.sessionId === target.sessionId &&
          candidate.target.sessionFile === target.sessionFile
      );
      if (!lease) throw new AgentProtocolError("SESSION_FILE_RELEASED", "会话文件租约已失效");
    }
    try {
      const workspaceId =
        (await this.options.resolveWorkspace?.(target, this.peer.sessionContext)) ??
        this.peer.sessionContext.workspaceId;
      this.assertCurrent(context);
      context.signal.throwIfAborted();
      const next: AgentSessionContext = {
        workspaceId,
        sessionId: target.sessionId,
        epoch: randomUUID(),
      };
      this.replace(next, context, "preparing");
      this.target = target;
      console.info("[agent-runtime] session.bind.complete", {
        ...this.peer.runtimeIdentity,
        ...next,
        leaseId: lease.id,
        acquired: input.acquire,
      });
      return agentJson({
        context: next,
        leaseId: lease.id,
        ...(target.sessionFile ? { sessionFile: target.sessionFile } : {}),
      });
    } catch (error) {
      console.warn("[agent-runtime] session.bind.failed", {
        ...context.execution,
        targetSessionId: target.sessionId,
        canceled: context.signal.aborted,
      });
      if (input.acquire) this.release(lease.id);
      throw error;
    }
  }

  private replace(
    next: AgentSessionContext,
    context: AgentMethodContext,
    phase: "preparing" | "invalid"
  ): void {
    this.peer.replaceSession(next, {
      retainRequestIds: context.execution.parentCallId ? [context.execution.parentCallId] : [],
    });
    this.options.onContext?.(next, phase);
  }

  private release(id: string, force = false): void {
    if (this.retainingUntilExit && !force) return;
    const lease = this.leases.get(id);
    if (!lease) return;
    this.leases.delete(id);
    lease.release();
    console.info("[agent-runtime] session.lease.released", {
      ...this.peer.runtimeIdentity,
      sessionId: lease.target.sessionId,
      leaseId: id,
      force,
    });
  }

  private assertCurrent(context: AgentMethodContext): void {
    if (this.closed) throw new AgentProtocolError("SESSION_CLOSED", "会话绑定已关闭");
    if (!sameAgentSessionContext(context.execution, this.peer.sessionContext))
      throw new AgentProtocolError("SESSION_REPLACED", "原会话绑定已失效");
  }
}
