import { expect, test, type ElectronApplication } from "@playwright/test";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";
import {
  airtableFixture,
  notionFixture,
  nodes,
} from "../src-electron/main/importers/online/__tests__/fixture";
import type { OnlineTransport } from "../src-electron/main/importers/online/http";

for (const provider of ["airtable", "notion"] as const)
  test(`${provider} imports through real IPC and native HTTP using explicit protocol fixtures, then undoes documents and tables`, async () => {
    test.setTimeout(180_000);
    const directory = await createSandbox(`tau-import-online-${provider}-`);
    let running: ElectronApplication | undefined;
    const data = provider === "airtable" ? await airtableFixture() : await notionFixture();
    const failures: Error[] = [];
    let apiRequests = 0,
      mediaRequests = 0;
    const server = createServer(async (request, outgoing) => {
      try {
        const host = String(request.headers["x-fixture-host"]);
        if (host.startsWith("api.")) {
          apiRequests++;
          if (request.headers.authorization !== "Bearer isolated-read-token") {
            outgoing.writeHead(401);
            outgoing.end("{}");
            return;
          }
          if (provider === "notion") expect(request.headers["notion-version"]).toBe("2026-03-11");
        } else {
          mediaRequests++;
          expect(request.headers.authorization).toBeUndefined();
        }
        let body = "";
        for await (const chunk of request) body += String(chunk);
        const options: Parameters<OnlineTransport>[1] = {
          method: request.method as "GET" | "POST",
          headers: {},
          ...(body ? { body } : {}),
        };
        const response = await data.transport(new URL(request.url!, `https://${host}`), options);
        outgoing.writeHead(response.status);
        for await (const chunk of response.body)
          if (!outgoing.write(chunk)) await once(outgoing, "drain");
        outgoing.end();
      } catch (error) {
        failures.push(error as Error);
        outgoing.destroy();
      }
    });
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No fixture port");
      await writeFile(
        join(directory, "online-fixture.json"),
        JSON.stringify({ port: address.port })
      );
      const { app, page } = await launch(
        directory,
        await availablePort(),
        value => {
          running = value;
        },
        undefined,
        "bootstrap-import-online.cjs"
      );
      await page.getByTitle("搜索或跳转 (Ctrl+K)").click();
      await page.getByPlaceholder(/^搜索名称或内容/).fill("导入笔记");
      await page.getByText("导入笔记…", { exact: true }).click();
      const wizard = page.getByRole("dialog");
      await wizard
        .getByRole("region", { name: "从在线服务读取" })
        .getByRole("button", {
          name: new RegExp(`^${provider === "airtable" ? "Airtable" : "Notion"}`),
        })
        .click();
      await wizard
        .getByLabel(provider === "airtable" ? "Base 链接或 ID" : "页面或数据库链接", {
          exact: true,
        })
        .fill(
          provider === "airtable"
            ? (data as Awaited<ReturnType<typeof airtableFixture>>).source.baseId
            : (data as Awaited<ReturnType<typeof notionFixture>>).root
        );
      const token = wizard.getByLabel(provider === "airtable" ? "个人访问令牌" : "集成令牌", {
        exact: true,
      });
      await token.fill("expired-read-token");
      await wizard.getByRole("button", { name: "连接并检查", exact: true }).click();
      await expect(wizard.getByRole("alert")).toContainText("令牌", {
        timeout: 30_000,
      });
      await token.fill("isolated-read-token");
      await wizard.getByRole("button", { name: "重新连接", exact: true }).click();
      await expect(wizard.getByRole("button", { name: /^导入 / })).toBeEnabled({
        timeout: 60_000,
      });
      await wizard.getByRole("radio", { name: /^文章/ }).check();
      await wizard.getByRole("button", { name: "导入 6 篇", exact: true }).click();
      await expect(wizard.getByText(/^已导入 6 篇到/)).toBeVisible({
        timeout: 60_000,
      });
      const db = new DatabaseSync(join(directory, "home/.editor/data.db"), {
        readOnly: true,
      });
      try {
        const rows = db
          .prepare(
            "SELECT a.id,a.title,c.content,o.importer_id FROM articles a JOIN content_snapshots c ON c.id=a.content_id JOIN content_import_origins o ON o.content_id=a.content_id"
          )
          .all();
        expect(rows).toHaveLength(6);
        expect(rows.every(row => row.importer_id === `tau:${provider}-api`)).toBe(true);
        const bodies = rows.map(row => JSON.parse(String(row.content)));
        expect(bodies.flatMap(body => nodes(body, "content-link")).length).toBeGreaterThan(2);
        expect(
          bodies
            .flatMap(body => nodes(body, "image"))
            .every(image => String(image.url).startsWith("~/"))
        ).toBe(true);
        expect(bodies.flatMap(body => nodes(body, "image")).length).toBeGreaterThan(0);
        if (provider === "notion") {
          expect(
            bodies.flatMap(body => nodes(body, "check-list-item")).map(item => item.checked)
          ).toEqual([true, false]);
          expect(bodies.flatMap(body => nodes(body, "table-cell"))).toHaveLength(4);
        }
        expect(db.prepare("SELECT count(*) AS n FROM data_tables").get()?.n).toBe(
          provider === "airtable" ? 2 : 1
        );
        expect(JSON.stringify(rows)).not.toContain("tau-import-");
        expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
          "isolated-read-token"
        );
        await expect
          .poll(() =>
            app.evaluate(() =>
              (
                globalThis as unknown as {
                  __tauOnlineWorkspacesClosed(): boolean;
                }
              ).__tauOnlineWorkspacesClosed()
            )
          )
          .toBe(true);
        await wizard.getByRole("button", { name: "撤销这次导入", exact: true }).click();
        await page.getByRole("button", { name: "撤销导入", exact: true }).click();
        await expect
          .poll(() => ({
            articles: db.prepare("SELECT count(*) AS n FROM articles").get()?.n,
            databases: db.prepare("SELECT count(*) AS n FROM database_item").get()?.n,
            origins: db.prepare("SELECT count(*) AS n FROM content_import_origins").get()?.n,
          }))
          .toEqual({ articles: 0, databases: 0, origins: 0 });
        expect(db.prepare("SELECT count(*) AS n FROM data_tables WHERE ref_count>0").get()?.n).toBe(
          0
        );
        expect(
          db
            .prepare(
              "SELECT count(*) AS n FROM data_tables t JOIN data_table_pending_releases p ON p.table_id=t.id WHERE t.ref_count=0"
            )
            .get()?.n
        ).toBe(provider === "airtable" ? 2 : 1);
      } finally {
        db.close();
      }
      expect(apiRequests).toBeGreaterThan(2);
      expect(mediaRequests).toBeGreaterThan(0);
      expect(failures).toEqual([]);
    } finally {
      await disposeSandbox(directory, running);
      await new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve()))
      );
    }
  });

test("closing an online preview cancels an in-flight HTTP request and removes the source session without business writes", async () => {
  test.setTimeout(90_000);
  const directory = await createSandbox("tau-import-online-cancel-");
  let running: ElectronApplication | undefined;
  let requests = 0,
    closed = false;
  const server = createServer((_request, response) => {
    requests++;
    response.once("close", () => {
      closed = true;
    });
    // Keep the API response pending until the user closes the import session.
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No fixture port");
    await writeFile(join(directory, "online-fixture.json"), JSON.stringify({ port: address.port }));
    const { app, page } = await launch(
      directory,
      await availablePort(),
      value => {
        running = value;
      },
      undefined,
      "bootstrap-import-online.cjs"
    );
    await page.getByTitle("搜索或跳转 (Ctrl+K)").click();
    await page.getByPlaceholder(/^搜索名称或内容/).fill("导入笔记");
    await page.getByText("导入笔记…", { exact: true }).click();
    const wizard = page.getByRole("dialog");
    await wizard
      .getByRole("region", { name: "从在线服务读取" })
      .getByRole("button", { name: /^Airtable/ })
      .click();
    await wizard.getByLabel("Base 链接或 ID", { exact: true }).fill("appCancel00000001");
    await wizard.getByLabel("个人访问令牌", { exact: true }).fill("isolated-read-token");
    await wizard.getByRole("button", { name: "连接并检查", exact: true }).click();
    await expect.poll(() => requests).toBe(1);
    await expect(wizard.getByRole("button", { name: /^导入 / })).toHaveCount(0);
    await wizard.getByRole("button", { name: "关闭", exact: true }).click();
    await expect(wizard).not.toBeVisible();
    await expect.poll(() => closed).toBe(true);
    await expect
      .poll(() =>
        app.evaluate(() =>
          (
            globalThis as unknown as { __tauOnlineWorkspacesClosed(): boolean }
          ).__tauOnlineWorkspacesClosed()
        )
      )
      .toBe(true);
    const db = new DatabaseSync(join(directory, "home/.editor/data.db"), {
      readOnly: true,
    });
    try {
      expect(db.prepare("SELECT count(*) AS n FROM articles").get()?.n).toBe(0);
      expect(db.prepare("SELECT count(*) AS n FROM content_import_origins").get()?.n).toBe(0);
    } finally {
      db.close();
    }
  } finally {
    await disposeSandbox(directory, running);
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  }
});
