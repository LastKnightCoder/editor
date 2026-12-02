// @vitest-environment node
import { expect, it, vi } from "vitest";
vi.mock("electron");
vi.mock("../../main/modules/video-note-index-queue");
import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build, createServer } from "vite";
import { chromium } from "@playwright/test";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { ReplicaStore } from "@tau/database-replication/store";
import { AutomaticReplicaSync } from "@tau/database-replication/transport";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { ensureMainSchema } from "../../main/modules/main-schema";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import { desktopReplicaCodecs } from "../../main/modules/database-replication/codecs";
import { contentReplicaProjection } from "../../main/modules/database-replication/content-projection";
import * as Y from "yjs";
import { NodeTree, readNodeDocument, type ContentNode } from "@tau/collaboration";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import indexSchema from "@tau/db-schema/schema/index.sql?raw";
import { ContentDocumentTable } from "../../main/modules/tables/content-document";
import CardTable from "../../main/modules/tables/card";
import GroupTable from "../../main/modules/tables/todo-group";
import {
  promoteDocTask,
  setContentExcluded,
  documentReminderAccess,
} from "../../main/modules/doc-tasks/settings";
import { listTaskGroups } from "../../main/modules/doc-tasks/group-names";
import { createEvent } from "../../main/modules/task-assistant/calendar";
import CalendarEventTable from "../../main/modules/tables/calendar-event";
import CalendarTable from "../../main/modules/tables/calendar";
import { withReplicaInstallScope } from "@tau/database-replication/install-scope";
import { getContentLength } from "@/utils/helper";
import {
  LoopbackReplicaProvider,
  startLocalReplicaRelay,
} from "../../main/modules/database-replication/local-relay";
import { nativeResourcePort } from "./native-resource-port";
import { documentTaskPolicies } from "./document-tasks-fixture";
import type {} from "../../../../mobile/validation/replication/business-entry";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const logical = (db: Database.Database) =>
  db.prepare("SELECT row_key,baseline,materialized FROM replica_rows ORDER BY row_key").all();
const semantic = (db: Database.Database) => {
  const rows = (sql: string) => db.prepare(sql).safeIntegers(true).all();
  return {
    settings: rows(
      "SELECT d.document_id,s.task_id,s.kind,t.document_task_origin target FROM doc_task_settings s JOIN content_documents d ON d.content_id=s.content_id LEFT JOIN todo_item t ON t.id=s.todo_item_id ORDER BY 1,2,3"
    ),
    todos: rows(
      "SELECT t.title,t.document_task_origin,g.title group_name,p.document_task_origin parent FROM todo_item t JOIN todo_group g ON g.id=t.group_id LEFT JOIN todo_item p ON p.id=t.parent_id ORDER BY t.document_task_origin,t.title"
    ),
    notes: rows(
      "SELECT n.document_task_origin,t.document_task_origin target,d.document_id FROM todo_note_link n JOIN todo_item t ON t.id=n.todo_id JOIN content_documents d ON d.content_id=n.content_id ORDER BY n.document_task_origin"
    ),
    aliases: rows(
      "SELECT n.title,g.title current_name,n.group_created_at FROM doc_task_group_names n JOIN todo_group g ON g.id=n.group_id AND g.create_time=n.group_created_at ORDER BY current_name,n.title"
    ),
    events: rows(
      "SELECT e.title,d.document_id,l.task_id,l.series_id,l.occurrence_date FROM doc_task_calendar_link l JOIN calendar_event e ON e.id=l.calendar_event_id JOIN content_documents d ON d.content_id=l.content_id ORDER BY e.title"
    ),
  };
};

it.runIf(process.env.TAU_DOCUMENT_TASKS_BROWSER === "1")(
  "真实正文任务离线转出收敛到同一待办树，排除、别名与日程关联经原生故障和重开保持正确",
  async () => {
    const material = JSON.parse(
      readFileSync(
        resolve("../../output/replica-business/mobile-resource-input-latest.json"),
        "utf8"
      )
    ) as { directory: string };
    const sourceFile = join(material.directory, "main.db"),
      sourceHash = hash(readFileSync(sourceFile));
    const directory = resolve("../../output/replica-business/document-tasks-browser", randomUUID());
    mkdirSync(directory, { recursive: true });
    const original = new Database(sourceFile, { readonly: true, fileMustExist: true }),
      file = join(directory, "main.db");
    await original.backup(file);
    original.close();
    const db = new Database(file);
    ensureMainSchema(db);
    db.pragma("foreign_keys=ON");
    const documents = db
      .prepare(
        "SELECT d.content_id,d.document_id FROM content_documents d JOIN content_document_states s USING(content_id) ORDER BY length(s.state),d.document_id LIMIT 2"
      )
      .all() as { content_id: number; document_id: string }[];
    if (documents.length !== 2) throw new Error("two actual documents required");
    await db.backup(join(directory, "original-input.db"));
    const taskContract = await prepareContentContract("tau.document-task-pressure", {
      type: "check-list-item",
      kind: "block",
      dataVersion: 1,
    });
    for (const document of documents) {
      const state = db
        .prepare("SELECT state FROM content_document_states WHERE content_id=?")
        .pluck()
        .get(document.content_id) as Buffer;
      const doc = new Y.Doc({ gc: false });
      Y.applyUpdate(doc, state);
      const tree = new NodeTree(doc);
      try {
        await tree.installContracts({ [taskContract.id]: taskContract.contract }, "fixture-tasks");
        for (let round = 0; round < 12; round++)
          if (documents[round % 2].document_id === document.document_id)
            tree.insertNode(
              {
                type: "check-list-item",
                collabId: `promotion-node-${round}`,
                tauContract: taskContract.id,
                taskId: `promotion-task-${round}`,
                checked: false,
                children: [{ text: `promotion task ${round}` }],
              },
              null,
              tree.snapshot().length,
              "fixture-task",
              true
            );
        const snapshot = readNodeDocument(doc),
          stored = ContentDocumentTable.read(db, document.content_id);
        if (!stored) throw new Error("original body absent");
        const bytes = Buffer.from(Y.encodeStateAsUpdate(doc));
        db.transaction(() =>
          withReplicaInstallScope(db, () => {
            const saved = ContentDocumentTable.commit(
              db,
              document.content_id,
              {
                documentId: document.document_id,
                content: snapshot.content as ContentNode[],
                contracts: doc.getMap("node-tree:contracts").toJSON(),
              },
              {
                expectedRevision: stored.revision,
                installDocument: true,
                projection: true,
                preserveUpdateTime: true,
                count: getContentLength(snapshot.content as import("slate").Descendant[]),
              }
            );
            db.prepare(
              "UPDATE content_document_states SET state=?,state_hash=?,projection_revision=? WHERE content_id=?"
            ).run(bytes, hash(bytes), saved.revision, document.content_id);
          })
        )();
        CardTable.buildCardFromContent(db, document.content_id);
      } finally {
        tree.dispose();
        doc.destroy();
      }
    }
    const policies = documentTaskPolicies(db, true);
    const baseline = await ReplicaStore.open(
      new ReplicaDriver({}, file),
      { source: "library", epoch: "document-tasks", actor: "mobile" },
      policies,
      undefined,
      undefined,
      desktopReplicaCodecs,
      { projector: contentReplicaProjection }
    );
    const checkpoint = baseline.checkpoint(),
      configuration = {
        sourceId: "library",
        generation: "generation",
        epoch: "document-tasks",
        actor: "mobile",
        profileHash: baseline.profile.hash,
        tables: [
          ...new Set([
            ...Object.entries(policies)
              .filter(([, policy]) => policy.scope !== "local")
              .map(([name]) => name),
            "calendar_event_records",
            "calendar_event_origins",
          ]),
        ]
          .filter(name => !name.startsWith("replica_"))
          .sort(),
      };
    baseline.close();
    const savedState = db.prepare("SELECT * FROM replica_state").get() as Record<string, unknown>;
    db.exec("DELETE FROM replica_state");
    const openNative = () =>
      nativeResourcePort(directory, join(directory, "native.log"), {
        test: "database::capture::tests::native_capture_ports",
        environment: { TAU_NATIVE_CAPTURE_DB: file },
        marker: "TAU_NATIVE_CAPTURE_REPLY:",
      });
    let port = openNative();
    let desktop: ReplicaStore | undefined,
      full: ReplicaStore | undefined,
      sync: AutomaticReplicaSync | undefined,
      browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    const relay = await startLocalReplicaRelay({ database: join(directory, "relay.db") }),
      site = join(directory, "site");
    await build({
      configFile: false,
      root: resolve("../mobile"),
      logLevel: "error",
      build: {
        outDir: site,
        rolldownOptions: { input: resolve("../mobile/validation/replication/business.html") },
      },
    });
    const server = await createServer({
      configFile: false,
      root: site,
      logLevel: "error",
      plugins: [
        {
          name: "native-document-tasks-verification",
          configureServer(current) {
            current.middlewares.use((request, response, next) => {
              if (request.url !== "/replica-native") {
                next();
                return;
              }
              void (async () => {
                try {
                  let raw = "";
                  for await (const chunk of request) raw += String(chunk);
                  const result = await port.request(JSON.parse(raw));
                  response.setHeader("content-type", "application/json");
                  response.end(JSON.stringify({ result }));
                } catch (error) {
                  response.statusCode = 500;
                  response.end(
                    JSON.stringify({
                      error: error instanceof Error ? error.message : String(error),
                    })
                  );
                }
              })();
            });
          },
        },
      ],
      server: {
        host: "127.0.0.1",
        port: 0,
        proxy: { "/objects": relay.url, "/changes": relay.url },
      },
    });
    let calls = 0,
      faults = 0,
      reopens = 0,
      collisions = 0;
    const markers: { document: string; task: string; origin: string; group: string }[] = [];
    const indexDb = new Database(":memory:");
    indexDb.exec(indexSchema);
    try {
      await port.request({ action: "configure", configuration });
      const keys = Object.keys(savedState);
      db.prepare(
        `INSERT INTO replica_state(${keys.join(",")})VALUES(${keys.map(() => "?").join(",")})`
      ).run(...Object.values(savedState));
      await db.backup(join(directory, "baseline.db"));
      const create = async (actor: string) => {
        const driver = new ReplicaDriver({}, join(directory, `${actor}.db`));
        driver.db.exec(schema);
        return ReplicaStore.open(
          driver,
          { source: "library", epoch: configuration.epoch, actor },
          policies,
          checkpoint,
          undefined,
          desktopReplicaCodecs,
          { projector: contentReplicaProjection, eventWindow: actor === "full" ? false : undefined }
        );
      };
      desktop = await create("desktop");
      full = await create("full");
      const peer = desktop,
        managed = managedReplicaDatabase(peer);
      sync = new AutomaticReplicaSync(
        peer,
        new LoopbackReplicaProvider(relay.url, relay.token),
        1,
        600000
      );
      await sync.start();
      await server.listen();
      const address = server.httpServer?.address();
      if (!address || typeof address === "string") throw new Error("document task server absent");
      browser = await chromium.launch({
        headless: true,
        channel: process.env.TAU_BROWSER_CHANNEL ?? "msedge",
      });
      const page = await browser.newPage(),
        errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${address.port}/validation/replication/business.html`);
      await page.waitForFunction(() => Boolean(window.mobileBusiness), {}, { timeout: 30000 });
      await page.evaluate(input => window.mobileBusiness.open(input), {
        scope: { database: "library", configuration },
        options: { policies, maxBatches: 31, projections: ["content"] as const },
        relayToken: relay.token,
      });
      const flush = async () => {
        await page.evaluate(() => window.mobileBusiness.flush());
        await sync?.flush();
        await page.evaluate(() => window.mobileBusiness.flush());
      };
      const business = async (sql: string) => {
        calls++;
        return port.request({ action: "business", kind: "transaction", sql });
      };
      const calendar = managed.transaction(() =>
        CalendarTable.createDirectory(managed, { title: "promotion calendar" })
      )();
      await flush();
      const nativeCalendar = Number(
        db.prepare("SELECT id FROM calendar WHERE title='promotion calendar'").pluck().get()
      );
      for (let round = 0; round < 12; round++) {
        const document = documents[round % 2],
          task = `promotion-task-${round}`,
          origin = JSON.stringify(["document-task", document.document_id, task]);
        const remoteContent = Number(
          peer.driver.db
            .prepare("SELECT content_id FROM content_documents WHERE document_id=?")
            .pluck()
            .get(document.document_id)
        );
        const nativeSql = `INSERT INTO todo_group(title,create_time,update_time)VALUES('mobile-group-${round}',${1000 + round},${1000 + round});INSERT INTO todo_item(group_id,title,create_time,update_time,document_task_origin)SELECT id,'promotion task ${round}',${1000 + round},${1000 + round},'${origin}' FROM todo_group WHERE title='mobile-group-${round}';INSERT INTO doc_task_settings(content_id,task_id,kind,todo_item_id,create_time)VALUES(${document.content_id},'${task}','promoted',last_insert_rowid(),${1000 + round});INSERT INTO todo_note_link(todo_id,content_id,title,type,create_time,update_time,document_task_origin)SELECT todo_item_id,content_id,'actual body','card',${1000 + round},${1000 + round},'${origin}' FROM doc_task_settings WHERE content_id=${document.content_id} AND task_id='${task}' AND kind='promoted';UPDATE contents SET ref_count=ref_count+1 WHERE id=${document.content_id};`;
        if (round % 4 === 0) {
          const count = db.prepare("SELECT count(*) FROM doc_task_settings").pluck().get();
          await port.request({ action: "fail" });
          await expect(business(nativeSql)).rejects.toThrow("native capture fault");
          expect(db.prepare("SELECT count(*) FROM doc_task_settings").pluck().get()).toBe(count);
          await port.request({ action: "resume" });
          faults++;
        }
        await business(nativeSql);
        const nativeTodo = Number(
          db.prepare("SELECT id FROM todo_item WHERE document_task_origin=?").pluck().get(origin)
        );
        let groupId = 0,
          todoId = 0;
        managed.transaction(() => {
          const group = GroupTable.createGroup(managed, { title: `desktop-group-${round}` });
          if (!group) throw new Error("desktop group absent");
          groupId = group.id;
          const result = promoteDocTask(managed, indexDb, remoteContent, task, groupId);
          if (!result.ok) throw new Error(`promotion failed: ${result.reason}`);
          todoId = result.todoId;
          GroupTable.updateGroup(managed, { id: groupId, title: `desktop-renamed-${round}` });
        })();
        if (nativeTodo === todoId) collisions++;
        await sync.flush();
        if (round % 4 === 1) {
          await port.request({
            action: "unmanaged",
            sql: "CREATE TEMP TRIGGER fail_promotion_receive BEFORE INSERT ON main.doc_task_group_names BEGIN SELECT RAISE(ABORT,'promotion receive fault');END",
          });
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow(
            "Native apply refused"
          );
          await port.request({ action: "unmanaged", sql: "DROP TRIGGER fail_promotion_receive" });
          faults++;
        }
        if (round % 4 === 2) {
          await page.evaluate(() => window.mobileBusiness.arm("lost"));
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow(
            "acknowledgement lost"
          );
          faults++;
        }
        if (round === 7) {
          await page.evaluate(() => window.mobileBusiness.arm("crash"));
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow(
            "exited 95"
          );
          await expect(port.close()).rejects.toThrow("exited 95");
          port = openNative();
          reopens++;
          faults++;
        }
        await flush();
        expect(
          db
            .prepare("SELECT count(*) FROM todo_item WHERE document_task_origin=?")
            .pluck()
            .get(origin)
        ).toBe(1);
        expect(
          db
            .prepare("SELECT count(*) FROM todo_note_link WHERE document_task_origin=?")
            .pluck()
            .get(origin)
        ).toBe(1);
        const merged = Number(
          peer.driver.db
            .prepare("SELECT id FROM todo_item WHERE document_task_origin=?")
            .pluck()
            .get(origin)
        );
        const settings = db
          .prepare(
            "SELECT todo_item_id FROM doc_task_settings WHERE content_id=? AND task_id=? AND kind='promoted'"
          )
          .get(document.content_id, task) as { todo_item_id: number };
        expect(settings.todo_item_id).toBe(
          Number(
            db.prepare("SELECT id FROM todo_item WHERE document_task_origin=?").pluck().get(origin)
          )
        );
        managed.transaction(() => {
          const again = promoteDocTask(managed, indexDb, remoteContent, task, groupId);
          if (!again.ok) throw new Error("repeat promotion failed");
          expect(again.todoId).toBe(merged);
        })();
        const created = db
          .prepare("SELECT create_time FROM contents WHERE id=?")
          .pluck()
          .get(document.content_id) as number;
        await business(
          `INSERT INTO calendar_event(create_time,update_time,calendar_id,title,start_date,end_date,all_day)VALUES(${2000 + round},${2000 + round},${nativeCalendar},'mobile-event-${round}',1893456000000,1893456000000,1);INSERT INTO doc_task_calendar_link VALUES(last_insert_rowid(),${document.content_id},${created},'${task}',NULL,NULL,${2000 + round});`
        );
        managed.transaction(() => {
          createEvent(
            managed,
            {
              calendarId: calendar,
              title: `desktop-event-${round}`,
              start: "2030-01-01",
              end: "2030-01-02",
              allDay: true,
              taskRef: {
                kind: "document",
                contentId: remoteContent,
                createdAt: created,
                taskId: task,
              },
            },
            `desktop-event-${round}`
          );
        })();
        await flush();
        const remoteEvent = Number(
          peer.driver.db
            .prepare("SELECT id FROM calendar_event WHERE title=?")
            .pluck()
            .get(`desktop-event-${round}`)
        );
        if (round % 3 === 0) {
          managed.transaction(() => CalendarEventTable.deleteEvent(managed, remoteEvent))();
          await flush();
        }
        if (round % 4 === 3 && round !== 7) {
          await port.request({ action: "reopen" });
          reopens++;
          await flush();
        }
        expect(logical(db)).toEqual(logical(peer.driver.db));
        expect(semantic(db)).toEqual(semantic(peer.driver.db));
        markers.push({
          document: document.document_id,
          task,
          origin,
          group: `desktop-renamed-${round}`,
        });
      }
      for (let round = 0; round < 6; round++) {
        const document = documents[round % 2],
          remoteContent = Number(
            peer.driver.db
              .prepare("SELECT content_id FROM content_documents WHERE document_id=?")
              .pluck()
              .get(document.document_id)
          );
        await business(
          `INSERT OR IGNORE INTO doc_task_settings(content_id,task_id,kind,create_time)VALUES(${document.content_id},'','excluded',${3000 + round});`
        );
        managed.transaction(() => setContentExcluded(managed, remoteContent, true))();
        await flush();
        expect(documentReminderAccess(db, document.content_id).excluded).toBe(true);
        managed.transaction(() => setContentExcluded(managed, remoteContent, false))();
        await flush();
        expect(documentReminderAccess(db, document.content_id).excluded).toBe(false);
      }
      for (const connection of [db, peer.driver.db]) {
        const groups = listTaskGroups(
          new Proxy(connection, {
            get(target, key) {
              if (key === "prepare")
                return (sql: string) => target.prepare(sql).safeIntegers(false);
              const value = Reflect.get(target, key, target);
              return typeof value === "function" ? value.bind(target) : value;
            },
          })
        );
        for (let round = 0; round < 12; round++)
          expect(
            groups.find(group => group.title === `desktop-renamed-${round}`)?.aliases
          ).toContain(`desktop-group-${round}`);
      }
      expect(collisions).toBeGreaterThan(0);
      for (const frame of [...peer.frames()].reverse()) {
        await full.receive(frame);
        await full.receive(frame);
      }
      full.reconcile();
      expect(logical(db)).toEqual(logical(full.driver.db));
      expect(semantic(db)).toEqual(semantic(full.driver.db));
      for (const connection of [db, peer.driver.db, full.driver.db]) {
        expect(connection.pragma("integrity_check", { simple: true })).toBe("ok");
        expect(connection.pragma("foreign_key_check")).toEqual([]);
      }
      expect(db.prepare("SELECT count(*) FROM replica_capture_batches").pluck().get()).toBe(0);
      expect(db.prepare("SELECT count(*) FROM replica_capture_parts").pluck().get()).toBe(0);
      expect(errors).toEqual([]);
      expect(hash(readFileSync(sourceFile))).toBe(sourceHash);
      const diagnostics = await page.evaluate(() => window.mobileBusiness.diagnostics());
      await page.evaluate(() => window.mobileBusiness.close());
      await db.backup(join(directory, "final-native.db"));
      const report = {
        directory,
        sourceFile,
        sourceHash,
        documents,
        markers,
        rounds: 12,
        calls,
        faults,
        reopens,
        collisions,
        configuration,
        diagnostics,
        productionBrowser: true,
        simultaneousPromotions: 12,
        exclusionCycles: 6,
        nativeDesktopAndFullReplayEqual: true,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/document-tasks-browser-latest.json"),
        JSON.stringify(report, null, 2)
      );
    } finally {
      await sync?.stop();
      await browser?.close();
      await server.close();
      await relay.close();
      await port.close();
      desktop?.close();
      full?.close();
      indexDb.close();
      if (db.open) db.close();
    }
  },
  900000
);
