import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import type { AnalyticsAdminApi } from "@tau/analytics/contracts";
import type { FeedbackAdminApi } from "@tau/plugin-portal/contracts";
import type { ShareAdminApi } from "@tau/share-cloudflare/contracts";
import type { Env } from "./platform";

/** 真实 SQL 跑在 Node SQLite 上；三个服务绑定是假的，只记录收到的调用。 */
export function testEnvironment() {
  const sqlite = new DatabaseSync(":memory:");
  const directory = new URL("../infra/migrations/", import.meta.url);
  for (const filename of readdirSync(directory)
    .filter(file => file.endsWith(".sql"))
    .sort())
    sqlite.exec(readFileSync(new URL(filename, directory), "utf8"));
  class Statement {
    constructor(
      readonly sql: string,
      readonly args: unknown[] = []
    ) {}
    bind(...args: unknown[]) {
      return new Statement(this.sql, args);
    }
    async first(column?: string) {
      const row = sqlite.prepare(this.sql).get(...(this.args as never[])) ?? null;
      return column ? (row?.[column] ?? null) : row;
    }
    async all() {
      return { results: sqlite.prepare(this.sql).all(...(this.args as never[])), success: true };
    }
    async run() {
      return this.execute();
    }
    execute() {
      const result = sqlite.prepare(this.sql).run(...(this.args as never[]));
      return { success: true, results: [], meta: { changes: Number(result.changes) } };
    }
  }
  const calls: { service: string; method: string; args: unknown[] }[] = [];
  const fake = <T extends object>(service: string, respond: (method: string) => unknown) =>
    new Proxy({} as T, {
      get:
        (_target, method: string) =>
        async (...args: unknown[]) => {
          calls.push({ service, method, args });
          return respond(method);
        },
    });
  const env: Env = {
    DB: {
      prepare: (sql: string) => new Statement(sql),
      batch: async (statements: Statement[]) => {
        sqlite.exec("BEGIN");
        try {
          const result = statements.map(statement => statement.execute());
          sqlite.exec("COMMIT");
          return result;
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      },
    } as unknown as Env["DB"],
    ASSETS: { fetch: async () => new Response("<!doctype html>") },
    SHARE: fake<ShareAdminApi>("share", () => ({ shareId: "s1" })),
    ANALYTICS: fake<AnalyticsAdminApi>("analytics", () => ({ data: {}, meta: {} })),
    FEEDBACK: fake<FeedbackAdminApi>("feedback", method =>
      method === "getAttachment"
        ? {
            data: {
              body: new Blob(["png"]).stream(),
              mime: "image/png",
              size: 3,
              inline: true,
              filename: "feedback-1-image.png",
            },
          }
        : { data: { id: "f1" } }
    ),
    ADMIN_ORIGIN: "https://admin.taunote.app",
    ADMIN_GITHUB_IDS: "1001",
    GITHUB_CLIENT_ID: "test-client",
    GITHUB_CLIENT_SECRET: "test-only-secret",
  };
  return { env, sqlite, calls };
}
