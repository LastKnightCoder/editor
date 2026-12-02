import { useEffect, useSyncExternalStore } from "react";
import { captureContentWriteContext } from "../services/content-write-context";
import {
  databaseReplacementState,
  subscribeDatabaseReplacement,
} from "../services/database-runtime";

export function LocalDatabaseBackground({ database }: { database: string }) {
  const replacement = useSyncExternalStore(subscribeDatabaseReplacement, () =>
    databaseReplacementState(database)
  );
  useEffect(() => {
    if (!database || replacement.active) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void (async () => {
      const context = await captureContentWriteContext(database);
      const { subscribeReplicaNotices } = await import("../services/replica-notices");
      if (disposed) return;
      const unsubscribe = await subscribeReplicaNotices(context);
      if (disposed) unsubscribe();
      else stop = unsubscribe;
    })().catch(error => {
      if (!disposed) console.warn("[replica] 无法订阅资料库提交通知", error);
    });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [database, replacement.active, replacement.version]);
  useEffect(() => {
    if (!database || replacement.active) return;
    let disposed = false;
    let worker: import("../services/content-preparation").LocalContentPreparation | undefined;
    let task: Promise<void> | undefined;
    const check = () => {
      if (disposed || document.visibilityState === "hidden")
        throw new Error("CONTENT_SESSION_CHANGED: 正文后台准备已暂停");
    };
    const run = () => {
      if (disposed || document.visibilityState === "hidden") return;
      task ??= (async () => {
        const context = await captureContentWriteContext(database);
        check();
        const { LocalContentPreparation } = await import("../services/content-preparation");
        check();
        worker ??= new LocalContentPreparation();
        const results = await worker.flush(context, check);
        const failed = results.filter(result => result.status === "failed");
        if (failed.length)
          console.warn("[local-content] 后台准备保留待处理项", {
            contentIds: failed.map(result => result.contentId),
          });
      })()
        .catch(error => {
          if (!disposed && document.visibilityState !== "hidden")
            console.warn("[local-content] 后台准备暂未完成，原输入已保留", {
              errorName: error instanceof Error ? error.name : "Error",
            });
        })
        .finally(() => {
          task = undefined;
        });
    };
    const timer = setInterval(run, 1000);
    document.addEventListener("visibilitychange", run);
    run();
    return () => {
      disposed = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", run);
      worker?.stop();
    };
  }, [database, replacement.active, replacement.version]);

  useEffect(() => {
    if (!database || replacement.active) return;
    let disposed = false,
      migrationReported = false;
    let lastErrorName: string | undefined;
    let worker: import("../services/operation-preparation").LocalOperationPreparation | undefined;
    let task: Promise<void> | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      if (disposed || document.visibilityState === "hidden")
        throw new Error("DATABASE_REPLACED: 活动后台准备已暂停");
    };
    const run = () => {
      if (disposed || task || document.visibilityState === "hidden") return;
      clearTimeout(timer);
      let delay = 1000;
      task = (async () => {
        const context = await captureContentWriteContext(database);
        check();
        const { LocalOperationPreparation } = await import("../services/operation-preparation");
        check();
        worker ??= new LocalOperationPreparation();
        const page = await worker.flush(context, check);
        check();
        lastErrorName = undefined;
        if (page.phase === "migration-required" && !migrationReported)
          console.warn("[database-preparation] 旧活动等待显式日志迁移");
        migrationReported = page.phase === "migration-required";
        if (page.hasMore) delay = 0;
      })()
        .catch(error => {
          const errorName = error instanceof Error ? error.name : "Error";
          if (!disposed && document.visibilityState !== "hidden" && lastErrorName !== errorName) {
            lastErrorName = errorName;
            console.warn("[database-preparation] 活动准备中断，原记录与游标保留", {
              errorName,
            });
          }
        })
        .finally(() => {
          task = undefined;
          if (!disposed && document.visibilityState !== "hidden") timer = setTimeout(run, delay);
        });
    };
    document.addEventListener("visibilitychange", run);
    run();
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", run);
      worker?.stop();
    };
  }, [database, replacement.active, replacement.version]);
  return null;
}
