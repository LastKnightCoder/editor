import type Database from "better-sqlite3";
import type { OperationPreparationProgress } from "@tau/db-schema/operation-subject";
import { assertDatabaseNotSyncing } from "@tau/db-schema/sync";
import { prepareLegacyOperations } from "./operation-preparation";

/** 游标只加速当前连接；重开后从耐久待准备索引恢复，不把末页当全库准入。 */
export class OperationPreparationService {
  private readonly cursors = new WeakMap<Database.Database, string>();
  private readonly progress = new WeakMap<Database.Database, OperationPreparationProgress>();
  private readonly warnings = new WeakMap<Database.Database, string>();
  private nextLibrary = 0;
  private running = false;
  private timer?: ReturnType<typeof setTimeout>;
  private attempted?: { databaseName: string; db: Database.Database };

  constructor(
    private readonly databases: () => ReadonlyMap<string, Database.Database>,
    private readonly limit = 128
  ) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
      throw new Error("活动准备分页预算无效");
  }

  flush(): (OperationPreparationProgress & { databaseName: string }) | undefined {
    const libraries = [...this.databases()].filter(([, db]) => db.open && !db.inTransaction);
    if (!libraries.length) return;
    const [databaseName, db] = libraries[this.nextLibrary % libraries.length];
    this.nextLibrary = (this.nextLibrary + 1) % libraries.length;
    this.attempted = { databaseName, db };
    assertDatabaseNotSyncing(db.name);
    const afterId = this.cursors.get(db);
    let result: OperationPreparationProgress;
    if (!db.prepare("SELECT 1 FROM operation WHERE subject IS NULL LIMIT 1").get()) {
      this.cursors.delete(db);
      result = {
        phase: "idle",
        afterId: afterId ?? "0",
        hasMore: false,
        prepared: 0,
        recovered: 0,
      };
    } else if (db.prepare("SELECT 1 FROM replica_state LIMIT 1").get()) {
      result = {
        phase: "migration-required",
        afterId: afterId ?? "0",
        hasMore: false,
        prepared: 0,
        recovered: 0,
      };
    } else {
      const page = prepareLegacyOperations(db, afterId, this.limit);
      if (page.hasMore) this.cursors.set(db, page.afterId);
      else this.cursors.delete(db);
      result = { ...page, phase: "prepared" };
    }
    const previous = this.progress.get(db);
    this.progress.set(db, result);
    this.warnings.delete(db);
    if (result.phase === "migration-required" && previous?.phase !== result.phase)
      console.warn("[database-preparation] 旧活动等待显式日志迁移", { databaseName });
    return { ...result, databaseName };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.schedule(0);
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(delay: number): void {
    this.timer = setTimeout(() => {
      let failed = false;
      try {
        this.flush();
      } catch (error) {
        failed = true;
        const errorName = error instanceof Error ? error.name : "Error";
        if (this.attempted) {
          const { databaseName, db } = this.attempted;
          if (db.open && this.warnings.get(db) !== errorName) {
            this.warnings.set(db, errorName);
            console.warn("[database-preparation] 活动准备中断，原记录与游标保留", {
              databaseName,
              errorName,
            });
          }
        }
      }
      if (!this.running) return;
      const more =
        !failed &&
        [...this.databases().values()].some(db => db.open && this.progress.get(db)?.hasMore);
      this.schedule(more ? 0 : 1000);
    }, delay);
    this.timer.unref?.();
  }
}
