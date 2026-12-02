/** 只声明本服务用到的 `cloudflare:workers` 部分，避免引入与 DOM lib 冲突的全局类型。 */
declare module "cloudflare:workers" {
  export abstract class WorkerEntrypoint<Env = unknown> {
    protected ctx: { waitUntil(promise: Promise<unknown>): void };
    protected env: Env;
    constructor(ctx: unknown, env: Env);
  }
}
