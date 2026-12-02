import type { OperationPreparationProgress } from "@tau/db-schema/operation-subject";
import { assertContentWriteContext, type ContentWriteContext } from "./content-write-context";
import { prepareOperationBackgroundPage } from "./tauri";

export class LocalOperationPreparation {
  private context = "";
  private afterId?: string;
  private stopped = false;
  private task?: { context: string; promise: Promise<OperationPreparationProgress> };

  stop(): void {
    this.stopped = true;
  }

  flush(
    context: ContentWriteContext,
    checkScope?: () => void
  ): Promise<OperationPreparationProgress> {
    const key = JSON.stringify(context);
    const check = () => {
      if (this.stopped) throw new Error("DATABASE_REPLACED: 活动后台准备已停止");
      assertContentWriteContext(context);
      checkScope?.();
    };
    check();
    if (this.task) {
      if (this.task.context !== key) throw new Error("DATABASE_REPLACED: 原资料库活动准备仍在结束");
      return this.task.promise;
    }
    if (this.context !== key) {
      this.context = key;
      this.afterId = undefined;
    }
    const promise = (async () => {
      const page = await prepareOperationBackgroundPage(context, { afterId: this.afterId });
      check();
      this.afterId = page.hasMore ? page.afterId : undefined;
      return page;
    })().finally(() => {
      this.task = undefined;
    });
    this.task = { context: key, promise };
    return promise;
  }
}
