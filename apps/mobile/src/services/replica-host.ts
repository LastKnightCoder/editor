import {
  AutomaticReplicaSync,
  type ReplicaObjectProvider,
  type ReplicationStatus,
} from "@tau/database-replication/transport";
import { createMobileReplicaWorker } from "./replica-worker/endpoint";
import type { WorkerReplicaOptions } from "./replica-worker/protocol";
import type { MobileCaptureScope, ReplicaInvoke } from "./replica-capture";
import { MobileReplicaResources } from "./replica-resources";

type MobileReplicaProvider = ReplicaObjectProvider & { close?(): Promise<void> };
export interface MobileReplicaRegistration {
  readonly scope: MobileCaptureScope;
  readonly options: WorkerReplicaOptions;
  readonly schemaRevision: number;
  readonly pollMilliseconds?: number;
  readonly provider: (signal: AbortSignal) => Promise<MobileReplicaProvider>;
}
interface Session {
  readonly worker: Awaited<ReturnType<typeof createMobileReplicaWorker>>;
  readonly sync: AutomaticReplicaSync;
  readonly provider: MobileReplicaProvider;
  readonly unsubscribe: () => void;
  closing?: Promise<void>;
}

/** 暂停释放隔离规划与网络会话，恢复只从原生耐久队列继续。 */
export class MobileReplicaHost {
  private queue: Promise<unknown> = Promise.resolve();
  private session: Session | undefined;
  private controller: AbortController | undefined;
  private wanted = false;
  private closed = false;
  private generation = 0;
  private state: ReplicationStatus = { phase: "stopped" };
  private listeners = new Set<(status: ReplicationStatus) => void>();
  private readonly registration: MobileReplicaRegistration;
  constructor(
    registration: MobileReplicaRegistration,
    private readonly check: () => void,
    private readonly transport?: ReplicaInvoke
  ) {
    this.registration = {
      ...registration,
      scope: structuredClone(registration.scope),
      options: structuredClone(registration.options),
    };
    if (!Number.isSafeInteger(registration.schemaRevision) || registration.schemaRevision < 1)
      throw new Error("复制schema代次无效");
    const poll = registration.pollMilliseconds ?? 1000;
    if (!Number.isSafeInteger(poll) || poll < 100 || poll > 2_147_483_647)
      throw new Error("复制轮询间隔无效");
  }
  get status() {
    return this.state;
  }
  onStatus(listener: (status: ReplicationStatus) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private publish(status: ReplicationStatus) {
    this.state = status;
    for (const listener of this.listeners)
      try {
        listener(status);
      } catch (error) {
        console.error("移动同步状态订阅失败", error);
      }
  }
  private exclusive<T>(body: () => Promise<T>): Promise<T> {
    const task = this.queue.then(body);
    this.queue = task.catch(() => undefined);
    return task;
  }
  resume(): Promise<void> {
    if (this.closed) return Promise.reject(new Error("REPLICA_CLOSED: 移动同步宿主已关闭"));
    this.wanted = true;
    const generation = this.generation;
    return this.exclusive(async () => {
      if (!this.wanted || this.closed || generation !== this.generation) return;
      if (this.session?.worker.closed) {
        await this.retire(this.session);
        this.session = undefined;
      }
      if (this.session) {
        await this.session.sync.flush();
        return;
      }
      const controller = new AbortController();
      this.controller = controller;
      const check = () => {
        if (
          controller.signal.aborted ||
          !this.wanted ||
          this.closed ||
          generation !== this.generation
        )
          throw new Error("REPLICA_CLOSED: 移动同步会话已暂停");
        this.check();
      };
      let worker: Session["worker"] | undefined, provider: MobileReplicaProvider | undefined;
      this.publish({ phase: "syncing" });
      try {
        check();
        worker = await createMobileReplicaWorker(
          this.registration.scope,
          this.registration.options,
          check,
          this.transport,
          controller.signal
        );
        check();
        provider = await this.registration.provider(controller.signal);
        check();
        const resources = worker.endpoint.profile.tables.some(
          table => table.name === "resource_blobs"
        )
          ? new MobileReplicaResources(
              this.registration.scope,
              worker.endpoint,
              provider,
              check,
              this.transport
            )
          : undefined;
        const sync = new AutomaticReplicaSync(
          worker.endpoint,
          provider,
          this.registration.schemaRevision,
          this.registration.pollMilliseconds ?? 1000,
          resources && (() => resources.sync())
        );
        const unsubscribe = sync.onStatus(status => {
          if (!controller.signal.aborted && this.wanted && generation === this.generation)
            this.publish(status);
        });
        this.session = { worker, provider, sync, unsubscribe };
        await sync.start();
      } catch (error) {
        const report = !controller.signal.aborted && this.wanted && generation === this.generation;
        if (!this.session) {
          controller.abort();
          const results = await Promise.allSettled([worker?.close(), provider?.close?.()]);
          for (const result of results)
            if (result.status === "rejected") console.warn("移动同步启动清理失败", result.reason);
        }
        if (report)
          this.publish({
            phase: "error",
            error: error instanceof Error ? error.message : String(error),
          });
        if (!this.wanted || this.closed || generation !== this.generation) return;
        throw error;
      }
    });
  }
  private retire(session: Session): Promise<void> {
    return (session.closing ??= (async () => {
      session.unsubscribe();
      const results = await Promise.allSettled([
        session.sync.stop(),
        session.worker.close(),
        session.provider.close?.(),
      ]);
      const failed = results.find(result => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
    })());
  }
  pause(): Promise<void> {
    this.wanted = false;
    this.generation++;
    this.controller?.abort();
    const session = this.session;
    const retiring = session ? this.retire(session) : Promise.resolve();
    void retiring.catch(() => undefined);
    return this.exclusive(async () => {
      try {
        await retiring;
      } finally {
        if (this.session === session) this.session = undefined;
        this.publish({ phase: "stopped" });
      }
    });
  }
  async close(): Promise<void> {
    this.closed = true;
    try {
      await this.pause();
    } finally {
      this.listeners.clear();
    }
  }
}

export function bindMobileReplicaLifecycle(host: MobileReplicaHost): () => Promise<void> {
  const resume = () => {
    if (document.visibilityState === "hidden")
      void host.pause().catch(error => console.warn("移动同步暂停未完成", error));
    else void host.resume().catch(error => console.warn("移动同步暂未完成，原队列保留", error));
  };
  document.addEventListener("visibilitychange", resume);
  window.addEventListener("online", resume);
  resume();
  return async () => {
    document.removeEventListener("visibilitychange", resume);
    window.removeEventListener("online", resume);
    await host.close();
  };
}
