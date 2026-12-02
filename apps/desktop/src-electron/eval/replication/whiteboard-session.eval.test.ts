// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { join, resolve } from "node:path";
import { existsSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { WhiteboardModel } from "@tau/collaboration";
import type { WhiteboardDocumentEvent, WhiteboardDocumentOpen } from "@/types/whiteboard-document";
import { WhiteboardJournal, journalKey } from "../../main/modules/whiteboard-documents/journal";
import { WhiteboardDocumentSessions } from "../../main/modules/whiteboard-documents/sessions";
import * as preparation from "../../main/modules/whiteboard-documents/prepare-append";
import { validateWhiteboardConnection } from "../../main/modules/database-replication/whiteboard-validation";
import {
  cleanup,
  closeWhiteboardHosts,
  peer,
  directory,
  board,
  create,
  repository,
  update,
} from "./whiteboard-host-fixture";
import { exchange } from "./fixture";

afterEach(() => {
  vi.restoreAllMocks();
  closeWhiteboardHosts();
});
type Peer = Awaited<ReturnType<typeof peer>>;
function runtime(target: Peer, path = ":memory:") {
  const journal = new WhiteboardJournal(path),
    events: WhiteboardDocumentEvent[] = [],
    views = new Map<number, WhiteboardModel>();
  let current: Database.Database = target.db;
  const sessions = new WhiteboardDocumentSessions(
    journal,
    () => current,
    (owner, event) => {
      events.push(event);
      const view = views.get(owner);
      if (view && event.update) Y.applyUpdate(view.doc, event.update, "replica-durable");
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    () => true
  );
  cleanup.push(() => {
    sessions.dispose();
    if (journal.db.open) journal.close();
  });
  return {
    journal,
    sessions,
    events,
    views,
    swap: (db: Database.Database) => {
      current = db;
    },
  };
}
async function fixture(control = { fail: false }) {
  const source = await peer("source"),
    content = await create(source.db),
    target = await peer("target", source.store.checkpoint(), ":memory:", control);
  await exchange(source.store, target.store);
  const host = runtime(target),
    id = Number(
      target.db
        .prepare("SELECT content_id FROM whiteboard_document_pages WHERE page_id=?")
        .pluck()
        .get(content.page)
    ),
    opened = await host.sessions.open("library", id, 7, "view"),
    view = board(opened.state);
  host.views.set(7, view);
  return { source, target, content, host, id, opened, view };
}
const text = (model: WhiteboardModel, id: string) =>
  String(
    model
      .read()
      .pages.flatMap(page => page.children)
      .find(node => node.id === id)?.body ?? ""
  );
function change(model: WhiteboardModel, id: string, mark: string) {
  model.submit(
    [
      {
        type: "edit_text",
        id,
        field: null,
        edit: { offset: text(model, id).length, remove: 0, text: mark },
      },
    ],
    "local"
  );
}
async function append(
  host: ReturnType<typeof runtime>,
  opened: WhiteboardDocumentOpen,
  view: WhiteboardModel,
  id: string,
  mark: string
) {
  const before = Y.encodeStateVector(view.doc);
  change(view, id, mark);
  return host.sessions.append(
    opened.leaseId,
    7,
    `input-${randomUUID()}`,
    Y.encodeStateAsUpdate(view.doc, before),
    "renderer"
  );
}
const sourceEvents = (target: Peer) =>
  Number(
    target.db.prepare("SELECT count(*) FROM replica_events WHERE actor='target'").pluck().get()
  );

it("远端状态进入原租约和 Y.Doc，纯接收不制造编辑事件或改动来源时间", async () => {
  const f = await fixture(),
    originalDoc = f.view.doc,
    holders = f.host.sessions.holders();
  change(f.content.model, f.content.id, "-远端");
  update(f.source.db, f.content.model);
  await exchange(f.source.store, f.target.store);
  const times = f.target.db
    .prepare("SELECT document_id,update_time FROM whiteboard_documents")
    .all();
  expect(text(f.view, f.content.id)).toBe("真实白板");
  expect(await f.host.sessions.refreshReplica("library.db")).toEqual([
    { documentId: "document", status: "merged" },
  ]);
  expect(f.view.doc).toBe(originalDoc);
  expect(f.host.sessions.holders()).toEqual(holders);
  expect(text(f.view, f.content.id)).toBe("真实白板-远端");
  expect(sourceEvents(f.target)).toBe(0);
  expect(
    f.target.db.prepare("SELECT document_id,update_time FROM whiteboard_documents").all()
  ).toEqual(times);
  const saved = f.host.journal.load(journalKey(f.opened.identity));
  if (!saved) throw new Error("日志缺失");
  expect(saved.projectedRevision).toBe(saved.revision);
  expect(saved.projectedHash).toBe(saved.hash);
  const receipt = f.host.sessions.snapshot(f.opened.leaseId, 7);
  expect(receipt.leaseId).toBe(f.opened.leaseId);
  expect(receipt.pageId).toBe(f.opened.pageId);
  const updates = f.host.journal.db.prepare("SELECT COUNT(*) FROM updates").pluck().get();
  expect(await f.host.sessions.refreshReplica("library")).toEqual([
    { documentId: "document", status: "unchanged" },
  ]);
  await f.host.sessions.flush(f.opened.leaseId, 7);
  expect(sourceEvents(f.target)).toBe(0);
  expect(f.host.journal.db.prepare("SELECT COUNT(*) FROM updates").pluck().get()).toBe(updates);
});

it("尚未投影的耐久输入与远端并存，之后的撤销保留远端输入", async () => {
  const control = { fail: false },
    f = await fixture(control),
    history = f.view.createUndoManager({ trackedOrigins: new Set(["local"]), captureTimeout: 0 });
  cleanup.push(() => history.destroy());
  control.fail = true;
  const local = await append(f.host, f.opened, f.view, f.content.id, "-本机");
  expect(local.error).toContain("board projection interrupted");
  expect(sourceEvents(f.target)).toBe(0);
  control.fail = false;
  change(f.content.model, f.content.id, "-远端");
  update(f.source.db, f.content.model);
  await exchange(f.source.store, f.target.store);
  expect(await f.host.sessions.refreshReplica("library")).toEqual([
    { documentId: "document", status: "merged" },
  ]);
  const merged = text(f.view, f.content.id);
  expect(merged.split("-本机").length - 1).toBe(1);
  expect(merged.split("-远端").length - 1).toBe(1);
  expect(sourceEvents(f.target)).toBe(1);
  const vector = Y.encodeStateVector(f.view.doc);
  history.undo();
  await f.host.sessions.append(
    f.opened.leaseId,
    7,
    "undo-local",
    Y.encodeStateAsUpdate(f.view.doc, vector),
    "renderer"
  );
  expect(text(f.view, f.content.id)).not.toContain("-本机");
  expect(text(f.view, f.content.id)).toContain("-远端");
  await exchange(f.target.store, f.source.store);
  expect(text(board(repository(f.source.db).read("document")?.state), f.content.id)).toBe(
    text(f.view, f.content.id)
  );
});

it("复制日志写入失败不推进原画布，重试继续原来源而不丢失接收状态", async () => {
  const f = await fixture(),
    original = f.host.journal.load(journalKey(f.opened.identity));
  change(f.content.model, f.content.id, "-已落主库");
  update(f.source.db, f.content.model);
  await exchange(f.source.store, f.target.store);
  f.host.journal.db.exec(
    "CREATE TEMP TRIGGER reject_replica_log BEFORE UPDATE ON documents BEGIN SELECT RAISE(ABORT,'replica journal unavailable');END"
  );
  expect(await f.host.sessions.refreshReplica("library")).toMatchObject([
    { documentId: "document", status: "failed", error: "replica journal unavailable" },
  ]);
  expect(text(f.view, f.content.id)).toBe("真实白板");
  expect(f.host.journal.load(journalKey(f.opened.identity))).toEqual(original);
  expect(sourceEvents(f.target)).toBe(0);
  f.host.journal.db.exec("DROP TRIGGER reject_replica_log");
  expect(await f.host.sessions.refreshReplica("library")).toEqual([
    { documentId: "document", status: "merged" },
  ]);
  expect(text(f.view, f.content.id)).toContain("-已落主库");
});

it("受控白板连接的后续写入继续拒绝未接管页面和实体，整笔失败保留原库", async () => {
  const f = await fixture();
  validateWhiteboardConnection(f.target.db, false);
  const original = f.target.store.frames(),
    rows = f.target.db.prepare("SELECT * FROM white_board_contents ORDER BY id").all();
  for (const sql of [
    "INSERT INTO white_board_contents(create_time,update_time,name,data)VALUES(1,1,'unsupported','{}')",
    "INSERT INTO entity_identities(entity_kind,entity_id,local_id,created_at)VALUES('card','unsupported',1,1)",
    "UPDATE whiteboard_documents SET board_id=NULL WHERE document_id='document'",
  ]) {
    expect(() => f.target.db.transaction(() => f.target.db.exec(sql))()).toThrow("尚未接管");
    expect(f.target.store.frames()).toEqual(original);
    expect(f.target.db.prepare("SELECT * FROM white_board_contents ORDER BY id").all()).toEqual(
      rows
    );
  }
  await append(f.host, f.opened, f.view, f.content.id, "-正常输入");
  expect(text(f.view, f.content.id)).toBe("真实白板-正常输入");
});

it("候选准备期间头变化或连接更换保留旧日志，重新读取后可继续合入", async () => {
  const f = await fixture(),
    original = f.host.journal.load(journalKey(f.opened.identity));
  change(f.content.model, f.content.id, "-第一笔");
  update(f.source.db, f.content.model);
  await exchange(f.source.store, f.target.store);
  const entered = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>(),
    prepare = preparation.prepareAppend;
  vi.spyOn(preparation, "prepareAppend").mockImplementationOnce(async input => {
    entered.resolve();
    await resume.promise;
    return prepare(input);
  });
  const pending = f.host.sessions.refreshReplica("library");
  await entered.promise;
  change(f.content.model, f.content.id, "-第二笔");
  update(f.source.db, f.content.model);
  await exchange(f.source.store, f.target.store);
  resume.resolve();
  expect(await pending).toMatchObject([
    { status: "failed", error: "复制白板在合入期间已变化，原日志保留" },
  ]);
  expect(f.host.journal.load(journalKey(f.opened.identity))).toEqual(original);
  expect(text(f.view, f.content.id)).toBe("真实白板");
  const secondEntered = Promise.withResolvers<void>(),
    secondResume = Promise.withResolvers<void>();
  vi.spyOn(preparation, "prepareAppend").mockImplementationOnce(async input => {
    secondEntered.resolve();
    await secondResume.promise;
    return prepare(input);
  });
  const swapped = f.host.sessions.refreshReplica("library");
  await secondEntered.promise;
  f.host.swap(f.source.db);
  secondResume.resolve();
  expect(await swapped).toMatchObject([
    { status: "failed", error: "数据库连接代次已变化，旧会话禁止写入" },
  ]);
  expect(f.host.journal.load(journalKey(f.opened.identity))).toEqual(original);
  f.host.swap(f.target.db);
  expect(await f.host.sessions.refreshReplica("library")).toEqual([
    { documentId: "document", status: "merged" },
  ]);
  expect(text(f.view, f.content.id)).toBe("真实白板-第一笔-第二笔");
});

it("重基日志已落盘但主库确认失败时，重开保留日志并合入后续远端输入", async () => {
  const path = directory(),
    source = await peer("source"),
    content = await create(source.db),
    target = await peer("target", source.store.checkpoint());
  await exchange(source.store, target.store);
  const journalFile = join(path, "journal.db"),
    first = runtime(target, journalFile),
    id = Number(
      target.db
        .prepare("SELECT content_id FROM whiteboard_document_pages WHERE page_id=?")
        .pluck()
        .get(content.page)
    ),
    opened = await first.sessions.open("library", id, 7, "view"),
    view = board(opened.state);
  first.views.set(7, view);
  change(content.model, content.id, "-远端一");
  update(source.db, content.model);
  await exchange(source.store, target.store);
  target.store.driver.db.exec(
    "CREATE TEMP TRIGGER reject_replica_ack BEFORE UPDATE OF revision ON whiteboard_documents BEGIN SELECT RAISE(ABORT,'ack unavailable');END"
  );
  expect(await first.sessions.refreshReplica("library")).toMatchObject([
    { status: "failed", error: "ack unavailable" },
  ]);
  const durable = first.journal.load(journalKey(opened.identity));
  if (!durable) throw new Error("日志缺失");
  expect(durable.projectedRevision).toBeLessThan(durable.revision);
  first.sessions.dispose();
  first.journal.close();
  target.store.driver.db.exec("DROP TRIGGER reject_replica_ack");
  change(content.model, content.id, "-远端二");
  update(source.db, content.model);
  await exchange(source.store, target.store);
  const second = runtime(target, journalFile),
    reopened = await second.sessions.open("library", id, 7, "new-view");
  expect(text(board(reopened.state), content.id)).toBe("真实白板-远端一-远端二");
  expect(sourceEvents(target)).toBe(0);
  expect(reopened.revision).toBeGreaterThan(durable.revision);
  expect(reopened.projectedRevision).toBe(reopened.revision);
  const discarded = join(path, "discarded");
  expect(existsSync(discarded) ? readdirSync(discarded) : []).toEqual([]);
});

it.runIf(process.env.TAU_WHITEBOARD_SESSION_STRESS === "1")(
  "持久白板会话多轮离线并发、仅删除、日志失败及原视图恢复后收敛",
  async () => {
    const path = resolve("../../output/replica-business/whiteboard-session-pressure", randomUUID());
    mkdirSync(path, { recursive: true });
    const seed = await peer("seed", undefined, join(path, "seed.db")),
      content = await create(seed.db),
      baseline = seed.store.checkpoint(),
      targets = await Promise.all(
        [0, 1, 2].map(index => peer(`peer-${index}`, baseline, join(path, `peer-${index}.db`)))
      ),
      oracle = await peer("oracle", baseline, join(path, "oracle.db"), { fail: false }, true);
    for (const target of [...targets, oracle]) await exchange(seed.store, target.store);
    const hosts = targets.map((target, index) =>
        runtime(target, join(path, `journal-${index}.db`))
      ),
      opened: WhiteboardDocumentOpen[] = [],
      views: WhiteboardModel[] = [],
      holderIds: unknown[] = [];
    for (const [index, target] of targets.entries()) {
      const id = Number(
          target.db
            .prepare("SELECT content_id FROM whiteboard_document_pages WHERE page_id=?")
            .pluck()
            .get(content.page)
        ),
        entry = await hosts[index].sessions.open("library", id, 7, "view"),
        view = board(entry.state);
      hosts[index].views.set(7, view);
      opened.push(entry);
      views.push(view);
      holderIds.push(hosts[index].sessions.holders());
    }
    const expected = new Set<string>();
    const rounds = 32;
    let journalFailures = 0,
      sourceFailures = 0;
    for (let round = 0; round < rounds; round++) {
      for (const [index, host] of hosts.entries()) {
        const marker = `【${index}:${round}】`;
        expected.add(marker);
        if (round % 8 === 2 && index === 1) {
          targets[index].store.driver.db.exec(
            "CREATE TEMP TRIGGER fail_session_project BEFORE UPDATE OF state ON whiteboard_documents BEGIN SELECT RAISE(ABORT,'pressure projection failed');END"
          );
          sourceFailures++;
        }
        const result = await append(host, opened[index], views[index], content.id, marker);
        if (round % 8 === 2 && index === 1) {
          expect(result.error).toBe("pressure projection failed");
          targets[index].store.driver.db.exec("DROP TRIGGER fail_session_project");
        }
      }
      for (const [index, target] of targets.entries()) {
        for (const source of targets)
          for (const frame of source.store.frames().reverse()) {
            await target.store.receive(frame);
            await target.store.receive(frame);
          }
        target.store.reconcile();
        if (round % 8 === 4 && index === 2) {
          hosts[index].journal.db.exec(
            "CREATE TEMP TRIGGER fail_session_log BEFORE UPDATE ON documents BEGIN SELECT RAISE(ABORT,'pressure journal failed');END"
          );
          journalFailures++;
        }
        const result = await hosts[index].sessions.refreshReplica("library.db");
        if (round % 8 === 4 && index === 2) {
          expect(result).toMatchObject([{ status: "failed", error: "pressure journal failed" }]);
          hosts[index].journal.db.exec("DROP TRIGGER fail_session_log");
          await hosts[index].sessions.refreshReplica("library");
        }
      }
      if (round % 8 === 6) {
        const before = Y.encodeStateVector(views[0].doc),
          offset = views[0].text(content.id).toString().indexOf(`【0:${round}】`);
        if (offset < 0) throw new Error("本机删除目标未找到");
        views[0].submit(
          [
            {
              type: "edit_text",
              id: content.id,
              field: null,
              edit: {
                offset,
                remove: `【0:${round}】`.length,
                text: "",
              },
            },
          ],
          "local"
        );
        expected.delete(`【0:${round}】`);
        await hosts[0].sessions.append(
          opened[0].leaseId,
          7,
          `delete-${round}`,
          Y.encodeStateAsUpdate(views[0].doc, before),
          "renderer"
        );
      }
      for (const [index, host] of hosts.entries()) {
        expect(host.sessions.holders()).toEqual(holderIds[index]);
        expect(host.sessions.snapshot(opened[index].leaseId, 7).leaseId).toBe(
          opened[index].leaseId
        );
      }
    }
    for (let pass = 0; pass < 3; pass++)
      for (const [index, target] of targets.entries()) {
        for (const source of targets) await exchange(source.store, target.store, true);
        await hosts[index].sessions.refreshReplica("library");
        await hosts[index].sessions.flush(opened[index].leaseId, 7);
      }
    for (const source of targets) await exchange(source.store, oracle.store, true);
    const truth = text(board(repository(oracle.db).read("document")?.state), content.id);
    for (const marker of expected) expect(truth.split(marker).length - 1).toBe(1);
    for (const [index, target] of targets.entries()) {
      expect(text(views[index], content.id)).toBe(truth);
      expect(target.store.logicalRows()).toEqual(oracle.store.logicalRows());
      const durable = hosts[index].journal.load(journalKey(opened[index].identity));
      if (!durable) throw new Error("压力日志丢失");
      expect(durable.hash).toBe(durable.projectedHash);
      expect(durable.revision).toBe(durable.projectedRevision);
      expect(target.db.pragma("foreign_key_check")).toEqual([]);
      expect(target.db.pragma("integrity_check", { simple: true })).toBe("ok");
    }
    const frameCounts = targets.map(target => target.store.frames().length);
    for (let idle = 0; idle < 4; idle++)
      for (const [index, host] of hosts.entries()) {
        await host.sessions.refreshReplica("library");
        await host.sessions.flush(opened[index].leaseId, 7);
      }
    expect(targets.map(target => target.store.frames().length)).toEqual(frameCounts);
    hosts[1].sessions.dispose();
    hosts[1].journal.close();
    const restarted = runtime(targets[1], join(path, "journal-1.db")),
      id = Number(
        targets[1].db
          .prepare("SELECT content_id FROM whiteboard_document_pages WHERE page_id=?")
          .pluck()
          .get(content.page)
      ),
      resumed = await restarted.sessions.open("library", id, 7, "reopened");
    expect(text(board(resumed.state), content.id)).toBe(truth);
    writeFileSync(
      join(path, "summary.json"),
      JSON.stringify(
        {
          status: "passed",
          logicalDevices: 4,
          rounds,
          inputActions: 96,
          deleteOnlyActions: 4,
          journalFailures,
          sourceFailures,
          originalViewsAndLeasesPreserved: true,
          reopen: true,
          noIdleFeedbackEvents: true,
          fullReplayOracle: true,
          fullObjectiveComplete: false,
        },
        null,
        2
      )
    );
  },
  120000
);
