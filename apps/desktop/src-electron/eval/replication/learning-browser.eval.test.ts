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
import ProjectTable from "../../main/modules/tables/vibe-learning-project";
import ResourceTable from "../../main/modules/tables/vibe-learning-resource";
import NoteTable from "../../main/modules/tables/vl-note";
import QuizTable from "../../main/modules/tables/vl-quiz";
import ContentTable from "../../main/modules/tables/content";
import {
  LoopbackReplicaProvider,
  startLocalReplicaRelay,
} from "../../main/modules/database-replication/local-relay";
import { nativeResourcePort } from "./native-resource-port";
import { learningPolicies } from "./learning-fixture";
import type {} from "../../../../mobile/validation/replication/business-entry";

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const logical = (db: Database.Database) =>
  db.prepare("SELECT row_key,baseline,materialized FROM replica_rows ORDER BY row_key").all();
const semantic = (db: Database.Database) => {
  const rows = (sql: string) => db.prepare(sql).safeIntegers(true).all();
  return {
    resources: rows(
      "SELECT r.name,p.title project,r.original_path,r.source_type FROM vibe_learning_resources r JOIN vibe_learning_project p ON p.id=r.project_id ORDER BY r.name"
    ),
    notes: rows(
      "SELECT n.title,p.title project,d.document_id FROM vl_note n JOIN vibe_learning_project p ON p.id=n.project_id JOIN content_documents d ON d.content_id=n.content_id ORDER BY n.title"
    ),
    sets: rows(
      "SELECT q.name,p.title project,(SELECT json_group_array(r.name) FROM json_each(q.resource_ids) j LEFT JOIN vibe_learning_resources r ON r.id=j.value) resources FROM vl_quiz_set q JOIN vibe_learning_project p ON p.id=q.project_id ORDER BY q.name"
    ),
    answers: rows(
      "SELECT s.name,p.title project,r.score,r.correct_count,r.total_count,r.duration,json_extract(j.value,'$.userAnswer') answer,i.prompt question FROM vl_quiz_record r JOIN vl_quiz_set s ON s.id=r.quiz_set_id JOIN vibe_learning_project p ON p.id=r.project_id JOIN json_each(r.answers) j LEFT JOIN vl_quiz_item i ON i.id=json_extract(j.value,'$.itemId') ORDER BY s.name,r.score,r.duration,answer"
    ),
    opened: rows(
      "SELECT p.title,p.last_open_kind,CASE p.last_open_kind WHEN 'resource' THEN r.name WHEN 'note' THEN n.title END item FROM vibe_learning_project p LEFT JOIN vibe_learning_resources r ON p.last_open_kind='resource' AND r.id=p.last_open_item_id LEFT JOIN vl_note n ON p.last_open_kind='note' AND n.id=p.last_open_item_id ORDER BY p.title"
    ),
  };
};

it.runIf(process.env.TAU_LEARNING_BROWSER === "1")(
  "学习项目及测验在真实资料副本双向重映射，JSON答案与资源目标在同号并发、删除和原生故障后仍正确",
  async () => {
    const material = JSON.parse(
      readFileSync(
        resolve("../../output/replica-business/mobile-resource-input-latest.json"),
        "utf8"
      )
    ) as { directory: string };
    const sourceFile = join(material.directory, "main.db"),
      sourceHash = hash(readFileSync(sourceFile));
    const directory = resolve("../../output/replica-business/learning-browser", randomUUID());
    mkdirSync(directory, { recursive: true });
    const original = new Database(sourceFile, { readonly: true, fileMustExist: true }),
      file = join(directory, "main.db");
    await original.backup(file);
    original.close();
    const db = new Database(file);
    ensureMainSchema(db);
    db.pragma("foreign_keys=ON");
    for (const table of [
      "vibe_learning_project",
      "vibe_learning_resources",
      "vl_note",
      "vl_quiz_set",
      "vl_quiz_item",
      "vl_quiz_record",
    ])
      expect(db.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(0);
    const documents = db
      .prepare("SELECT content_id,document_id FROM content_documents ORDER BY document_id LIMIT 2")
      .all() as { content_id: number; document_id: string }[];
    if (documents.length !== 2) throw new Error("two actual documents required");
    const policies = learningPolicies(db);
    const baseline = await ReplicaStore.open(
      new ReplicaDriver({}, file),
      { source: "library", epoch: "learning", actor: "mobile" },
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
        epoch: "learning",
        actor: "mobile",
        profileHash: baseline.profile.hash,
        tables: [
          ...new Set([
            ...Object.entries(policies)
              .filter(([, policy]) => policy.scope !== "local")
              .map(([name]) => name),
            "project",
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
          name: "native-learning-verification",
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
    const markers: {
      project: string;
      resource: string;
      set: string;
      note: string;
      document: string;
      answer: string;
    }[] = [];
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
      if (!address || typeof address === "string") throw new Error("learning server absent");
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
      const nativeId = (table: string, field: string, value: string) =>
        Number(db.prepare(`SELECT id FROM ${table} WHERE ${field}=?`).pluck().get(value));
      for (let round = 0; round < 12; round++) {
        const mobileDocument = documents[round % 2],
          desktopDocument = documents[(round + 1) % 2];
        const body = Number(
          peer.driver.db
            .prepare("SELECT content_id FROM content_documents WHERE document_id=?")
            .pluck()
            .get(desktopDocument.document_id)
        );
        const nativeSql = `INSERT INTO vibe_learning_project(create_time,update_time,title,desc)VALUES(${1000 + round},${1000 + round},'mobile-project-${round}','[]');
          INSERT INTO vibe_learning_resources(project_id,create_time,update_time,name,original_path,resource_type,source_type,markdown_path)VALUES(last_insert_rowid(),${1000 + round},${1000 + round},'mobile-resource-${round}','https://example.com/mobile/${round}','txt','remote','mobile-cache-${round}');
          INSERT INTO vl_quiz_set(project_id,name,resource_ids,create_time,update_time)SELECT project_id,'mobile-set-${round}',json_array(id),${1000 + round},${1000 + round} FROM vibe_learning_resources WHERE name='mobile-resource-${round}';
          INSERT INTO vl_quiz_item(quiz_set_id,type,prompt,data,create_time,update_time)VALUES(last_insert_rowid(),'short-answer','mobile-question-${round}','{}',${1000 + round},${1000 + round});
          INSERT INTO vl_quiz_record(quiz_set_id,project_id,score,correct_count,total_count,answers,duration,create_time)SELECT i.quiz_set_id,s.project_id,1,1,1,json_array(json_object('itemId',i.id,'userAnswer','mobile-answer-${round}','isCorrect',json('true'),'score',1,'duration',3)),3,${1000 + round} FROM vl_quiz_item i JOIN vl_quiz_set s ON s.id=i.quiz_set_id WHERE i.prompt='mobile-question-${round}';
          INSERT INTO vl_note(create_time,update_time,project_id,content_id,title)SELECT ${1000 + round},${1000 + round},id,${mobileDocument.content_id},'mobile-note-${round}' FROM vibe_learning_project WHERE title='mobile-project-${round}';
          UPDATE contents SET ref_count=ref_count+1 WHERE id=${mobileDocument.content_id};
          UPDATE vibe_learning_project SET last_open_time=${1000 + round},last_open_kind='resource',last_open_item_id=(SELECT id FROM vibe_learning_resources WHERE name='mobile-resource-${round}') WHERE title='mobile-project-${round}';`;
        if (round % 4 === 0) {
          const count = db.prepare("SELECT count(*) FROM vl_quiz_record").pluck().get();
          await port.request({ action: "fail" });
          await expect(business(nativeSql)).rejects.toThrow("native capture fault");
          expect(db.prepare("SELECT count(*) FROM vl_quiz_record").pluck().get()).toBe(count);
          await port.request({ action: "resume" });
          faults++;
        }
        await business(nativeSql);
        let projectId = 0,
          resourceId = 0,
          itemId = 0;
        managed.transaction(() => {
          const project = ProjectTable.create(managed, { title: `desktop-project-${round}` });
          projectId = project.id;
          const resource = ResourceTable.createResource(managed, {
            projectId,
            name: `desktop-resource-${round}`,
            originalPath: `https://example.com/desktop/${round}`,
            resourceType: "txt",
            sourceType: "remote",
          });
          resourceId = resource.id;
          const set = QuizTable.createQuizSet(managed, {
            projectId,
            name: `desktop-set-${round}`,
            resourceIds: [resourceId],
          });
          const item = QuizTable.createQuizItem(managed, {
            quizSetId: set.id,
            type: "short-answer",
            prompt: [
              {
                type: "paragraph",
                children: [{ type: "formatted", text: `desktop-question-${round}` }],
              },
            ],
            data: { answer: `desktop-answer-${round}` },
          });
          itemId = item.id;
          QuizTable.createQuizRecord(managed, {
            quizSetId: set.id,
            projectId,
            score: 2,
            correctCount: 1,
            totalCount: 1,
            answers: [
              {
                itemId,
                userAnswer: `desktop-answer-${round}`,
                isCorrect: true,
                score: 2,
                duration: 7,
              },
            ],
            duration: 7,
          });
          const note = NoteTable.create(managed, {
            projectId,
            contentId: body,
            title: `desktop-note-${round}`,
          });
          ContentTable.incrementRefCount(managed, body);
          ProjectTable.recordOpen(managed, projectId, { kind: "note", id: note.id });
        })();
        if (
          projectId === nativeId("vibe_learning_project", "title", `mobile-project-${round}`) &&
          resourceId === nativeId("vibe_learning_resources", "name", `mobile-resource-${round}`)
        )
          collisions++;
        markers.push({
          project: `mobile-project-${round}`,
          resource: `mobile-resource-${round}`,
          set: `mobile-set-${round}`,
          note: `mobile-note-${round}`,
          document: mobileDocument.document_id,
          answer: `mobile-answer-${round}`,
        });
        markers.push({
          project: `desktop-project-${round}`,
          resource: `desktop-resource-${round}`,
          set: `desktop-set-${round}`,
          note: `desktop-note-${round}`,
          document: desktopDocument.document_id,
          answer: `desktop-answer-${round}`,
        });
        if (round % 4 === 1) {
          await sync.flush();
          await page.evaluate(() => window.mobileBusiness.arm("lost"));
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow(
            "acknowledgement lost"
          );
          faults++;
        }
        await flush();
        const mobileSet = Number(
          peer.driver.db
            .prepare("SELECT id FROM vl_quiz_set WHERE name=?")
            .pluck()
            .get(`mobile-set-${round}`)
        );
        await business(
          `UPDATE vl_quiz_set SET description='mobile-description-${round}' WHERE name='mobile-set-${round}'`
        );
        managed.transaction(() => {
          QuizTable.updateQuizSet(managed, { id: mobileSet, emoji: "📚" });
        })();
        if (round % 4 === 2) {
          await sync.flush();
          await port.request({
            action: "unmanaged",
            sql: "CREATE TEMP TRIGGER fail_learning_receive BEFORE UPDATE ON main.vl_quiz_set BEGIN SELECT RAISE(ABORT,'learning receive fault');END",
          });
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow();
          await port.request({ action: "unmanaged", sql: "DROP TRIGGER fail_learning_receive" });
          faults++;
        }
        await flush();
        if (round % 3 === 0) {
          const resource = nativeId("vibe_learning_resources", "name", `mobile-resource-${round}`);
          await business(
            `DELETE FROM vibe_learning_resources WHERE id=${resource};DELETE FROM vl_quiz_item WHERE prompt='mobile-question-${round}'`
          );
          await flush();
          expect(
            db
              .prepare(
                "SELECT count(*) FROM vl_quiz_record r JOIN vl_quiz_set s ON s.id=r.quiz_set_id WHERE s.name=?"
              )
              .pluck()
              .get(`mobile-set-${round}`)
          ).toBe(1);
        }
        if (round === 5 || round === 9) {
          await port.request({ action: "reopen" });
          reopens++;
          await flush();
        }
        if (round === 7) {
          await page.evaluate(() => window.mobileBusiness.arm("crash"));
          managed.transaction(() => {
            QuizTable.updateQuizSet(managed, { id: mobileSet, prompt: "after-crash" });
          })();
          await sync.flush();
          await expect(page.evaluate(() => window.mobileBusiness.flush())).rejects.toThrow();
          await port.close().catch(error => expect(String(error)).toContain("95"));
          port = openNative();
          reopens++;
          faults++;
          await flush();
        }
        expect(logical(db)).toEqual(logical(peer.driver.db));
        expect(semantic(db)).toEqual(semantic(peer.driver.db));
      }
      expect(collisions).toBeGreaterThan(0);
      const sharedSetName = "mobile-set-1";
      const sharedSet = Number(
        peer.driver.db.prepare("SELECT id FROM vl_quiz_set WHERE name=?").pluck().get(sharedSetName)
      );
      const sharedProject = Number(
        peer.driver.db
          .prepare("SELECT project_id FROM vl_quiz_set WHERE id=?")
          .pluck()
          .get(sharedSet)
      );
      const sharedItem = Number(
        peer.driver.db
          .prepare("SELECT id FROM vl_quiz_item WHERE quiz_set_id=?")
          .pluck()
          .get(sharedSet)
      );
      for (let attempt = 0; attempt < 6; attempt++) {
        await business(
          `INSERT INTO vl_quiz_record(quiz_set_id,project_id,score,correct_count,total_count,answers,duration,create_time)SELECT s.id,s.project_id,${10 + attempt},1,1,json_array(json_object('itemId',i.id,'userAnswer','shared-mobile-${attempt}','isCorrect',json('true'),'score',${10 + attempt},'duration',11)),11,${5000 + attempt} FROM vl_quiz_set s JOIN vl_quiz_item i ON i.quiz_set_id=s.id WHERE s.name='${sharedSetName}'`
        );
        managed.transaction(() => {
          QuizTable.createQuizRecord(managed, {
            quizSetId: sharedSet,
            projectId: sharedProject,
            score: 20 + attempt,
            correctCount: 1,
            totalCount: 1,
            answers: [
              {
                itemId: sharedItem,
                userAnswer: `shared-desktop-${attempt}`,
                isCorrect: true,
                score: 20 + attempt,
                duration: 13,
              },
            ],
            duration: 13,
          });
        })();
        await flush();
      }
      const deletedSet = "mobile-set-11";
      await business(
        "UPDATE vl_quiz_item SET detail='offline input before set deletion' WHERE prompt='mobile-question-11'"
      );
      managed.transaction(() => {
        const id = Number(
          peer.driver.db.prepare("SELECT id FROM vl_quiz_set WHERE name=?").pluck().get(deletedSet)
        );
        QuizTable.deleteQuizSet(managed, id);
      })();
      await flush();
      expect(
        db.prepare("SELECT count(*) FROM vl_quiz_set WHERE name=?").pluck().get(deletedSet)
      ).toBe(0);
      expect(logical(db)).toEqual(logical(peer.driver.db));
      expect(semantic(db)).toEqual(semantic(peer.driver.db));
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
        sharedSetName,
        sharedAttempts: 6,
        deletedSet,
        configuration,
        diagnostics,
        productionBrowser: true,
        sourceLearningTablesInitiallyEmpty: true,
        nativeDesktopAndFullReplayEqual: true,
        fullObjectiveComplete: false,
      };
      writeFileSync(join(directory, "summary.json"), JSON.stringify(report, null, 2));
      writeFileSync(
        resolve("../../output/replica-business/learning-browser-latest.json"),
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
      if (db.open) db.close();
    }
  },
  900000
);
