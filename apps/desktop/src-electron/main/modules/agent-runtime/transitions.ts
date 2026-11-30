import { AsyncLocalStorage } from "node:async_hooks";
import { AgentProtocolError } from "@tau/plugins/agent-protocol";

interface TransitionScope {
  applied: boolean;
  closed: boolean;
  children: Promise<void>;
}

/** 仅串行化会话状态转换；提交后的 withSession 可重入，普通宿主请求不占该队列。 */
export class AgentSessionTransitions {
  private readonly scope = new AsyncLocalStorage<TransitionScope>();
  private tail: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(
    private readonly before?: () => void | Promise<void>,
    private readonly failed?: (error: unknown) => void | Promise<void>
  ) {}

  get isClosed(): boolean {
    return this.closed;
  }

  applied(): void {
    const scope = this.scope.getStore();
    if (scope && !scope.closed) scope.applied = true;
  }

  run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(this.closedError());
    const current = this.scope.getStore();
    const parent = current && !current.closed ? current : undefined;
    if (parent && !parent.applied)
      return Promise.reject(
        new AgentProtocolError("REENTRANT_SESSION_CHANGE", "会话提交前不能再次替换会话")
      );
    const prior = parent ? parent.children : this.tail;
    const task = prior.then(async () => {
      if (this.closed) throw this.closedError();
      const scope: TransitionScope = { applied: false, closed: false, children: Promise.resolve() };
      return this.scope.run(scope, async () => {
        try {
          await this.before?.();
          if (this.closed) throw this.closedError();
          return await operation();
        } catch (error) {
          await this.failed?.(error);
          throw error;
        } finally {
          await scope.children;
          scope.closed = true;
        }
      });
    });
    const settled = task.then(
      () => {},
      () => {}
    );
    if (parent) parent.children = settled;
    else this.tail = settled;
    return task;
  }

  close(): void {
    this.closed = true;
  }

  async drain(): Promise<void> {
    const current = this.scope.getStore();
    if (current && !current.closed) return;
    await this.tail;
  }

  private closedError(): AgentProtocolError {
    return new AgentProtocolError("SESSION_CLOSED", "会话运行容器已关闭", "unknown");
  }
}
