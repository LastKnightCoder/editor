import type { PluginContext } from "@tau/plugins";
import { agentJson } from "@tau/plugins/agent-protocol";
import type { PiPackageManager } from "./manager";
import { object, type InstallJob } from "./model";

export type JobState =
  | "queued"
  | "running"
  | "canceling"
  | "waiting"
  | "failed"
  | "canceled"
  | "interrupted"
  | "missing";
export type FailureCode = "not-found" | "auth" | "network" | "no-package" | "failed";
export interface JobView {
  job: InstallJob;
  state: JobState;
  startedAt?: number;
  code?: FailureCode;
  error?: string;
}
export interface JobsSnapshot {
  views: JobView[];
  /** 首次核对完成前为 false，界面不把空列表当成「没有任务」。 */
  ready: boolean;
}

const POLL_MS = 1500;
const codes = new Set<FailureCode>(["not-found", "auth", "network", "no-package", "failed"]);

/**
 * 安装任务的唯一核对者：按资料库里的任务记录向后台查询真实状态，完成的任务按 operationId 应用一次。
 * 生命周期跟随插件激活而不是页面，离页期间完成的安装同样会被应用。
 */
export class InstallJobs {
  private snapshot: JobsSnapshot = { views: [], ready: false };
  private readonly listeners = new Set<(snapshot: JobsSnapshot) => void>();
  private readonly canceling = new Set<string>();
  private syncing: Promise<void> | undefined;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private subscription: { dispose(): void | Promise<void> } | undefined;

  constructor(
    private readonly context: Pick<PluginContext, "signal" | "backend">,
    private readonly manager: PiPackageManager
  ) {
    context.signal.addEventListener("abort", () => {
      clearTimeout(this.timer);
      void this.subscription?.dispose();
    });
  }

  current(): JobsSnapshot {
    return this.snapshot;
  }

  watch(listener: (snapshot: JobsSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    void this.sync();
    return () => this.listeners.delete(listener);
  }

  /** 合并并发请求：进行中的核对结束后最多再跑一轮。 */
  sync(): Promise<void> {
    if (this.syncing) {
      this.again = true;
      return this.syncing;
    }
    this.syncing = this.run().finally(() => {
      this.syncing = undefined;
      if (this.again && !this.context.signal.aborted) {
        this.again = false;
        void this.sync();
      }
    });
    return this.syncing;
  }

  async cancel(operationId: string): Promise<void> {
    this.canceling.add(operationId);
    this.publish(this.withCanceling(this.snapshot.views));
    try {
      // 后台在外部安装进程真正退出后才返回。
      await this.context.backend.call("cancel", { operationId }, { signal: this.context.signal });
    } finally {
      this.canceling.delete(operationId);
      await this.sync();
    }
  }

  private async run() {
    if (this.context.signal.aborted) return;
    const jobs = await this.manager.jobs();
    const views: JobView[] = [];
    for (const job of jobs) {
      const view = await this.inspect(job);
      if (view) views.push(view);
    }
    if (this.context.signal.aborted) return;
    this.publish(this.withCanceling(views));
    this.schedule(
      views.some(
        view => view.state === "queued" || view.state === "running" || view.state === "waiting"
      )
    );
  }

  private async inspect(job: InstallJob): Promise<JobView | undefined> {
    let status: Record<string, unknown>;
    try {
      status = object(
        await this.context.backend.call(
          "status",
          { operationId: job.operationId },
          { signal: this.context.signal }
        )
      );
    } catch (error) {
      // 后台未授权或暂不可用时保留任务，界面另行提示授权，恢复后再核对。
      if (this.context.signal.aborted) return undefined;
      return { job, state: "waiting", error: message(error) };
    }
    if (status.state === "completed") {
      try {
        await this.manager.apply(agentJson(job));
        return undefined;
      } catch (error) {
        return { job, state: "failed", code: "failed", error: message(error) };
      }
    }
    if (status.state === "running")
      return {
        job,
        state: status.queued === true ? "queued" : "running",
        ...(typeof status.startedAt === "number" ? { startedAt: status.startedAt } : {}),
      };
    const error = typeof status.error === "string" ? status.error : undefined;
    if (status.state === "canceled") return { job, state: "canceled" };
    if (status.state === "interrupted" || status.state === "missing")
      return { job, state: status.state };
    const code = codes.has(status.code as FailureCode) ? (status.code as FailureCode) : "failed";
    return { job, state: "failed", code, ...(error ? { error } : {}) };
  }

  private withCanceling(views: JobView[]): JobView[] {
    return views.map(view =>
      this.canceling.has(view.job.operationId) &&
      (view.state === "running" || view.state === "queued")
        ? { ...view, state: "canceling" }
        : view
    );
  }

  private publish(views: JobView[]) {
    this.snapshot = { views, ready: true };
    for (const listener of this.listeners) listener(this.snapshot);
  }

  /** 有进行中的任务时订阅后台推送，并以轮询兜底推送在重连期间的丢失。 */
  private schedule(active: boolean) {
    clearTimeout(this.timer);
    if (!active) return;
    if (!this.subscription)
      try {
        this.subscription = this.context.backend.subscribe("job", () => void this.sync());
      } catch {
        /* 订阅失败时只靠轮询。 */
      }
    this.timer = setTimeout(() => void this.sync(), POLL_MS);
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
