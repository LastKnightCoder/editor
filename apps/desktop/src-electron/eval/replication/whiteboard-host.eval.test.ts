// @vitest-environment node
import { afterEach, expect, it } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import type { ReplicaStore } from "@tau/database-replication/store";
import schema from "@tau/db-schema/schema/main.sql?raw";
import { whiteboardReplicaProjection } from "../../main/modules/database-replication/whiteboard-projection";
import { desktopReplicaCodecs } from "../../main/modules/database-replication/codecs";
import { NativeReplicaEndpoint } from "../../main/modules/database-replication/native-endpoint";
import { namespace, exchange, binding } from "./fixture";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import {
  closeWhiteboardHosts,
  peer,
  directory,
  board,
  repository,
  create,
  update,
} from "./whiteboard-host-fixture";
afterEach(closeWhiteboardHosts);
it("原白板仓库的目录、稳定页身份和正文在接收端同事务投影，已有本机页编号保留", async () => {
  const left = await peer("a"),
    right = await peer("b", left.store.checkpoint()),
    f = await create(left.db);
  await exchange(left.store, right.store, true);
  const first = right.db
    .prepare(
      "SELECT p.page_id,p.content_id,c.page_key,c.ref_count FROM whiteboard_document_pages p JOIN white_board_contents c ON c.id=p.content_id ORDER BY p.page_id"
    )
    .all();
  expect(first).toHaveLength(2);
  expect(
    first.every(
      value => typeof value === "object" && value !== null && Reflect.get(value, "ref_count") === 1
    )
  ).toBe(true);
  const a = board(repository(left.db).read("document")?.state),
    b = board(repository(right.db).read("document")?.state);
  a.submit(
    [
      { type: "edit_title", edit: { offset: 0, remove: 0, text: "并发标题" } },
      { type: "create_page", id: "new-page", title: "新增" },
    ],
    "a"
  );
  update(left.db, a);
  b.submit(
    [
      { type: "edit_text", id: f.id, field: null, edit: { offset: 4, remove: 0, text: "手机" } },
      { type: "remove_page", id: f.second, observedElementIds: [] },
    ],
    "b"
  );
  update(right.db, b);
  await exchange(left.store, right.store, true);
  await exchange(right.store, left.store, true);
  const leftStored = repository(left.db).read("document"),
    rightStored = repository(right.db).read("document");
  if (!leftStored || !rightStored) throw new Error("missing projected board");
  expect(board(leftStored.state).read()).toEqual(board(rightStored.state).read());
  const state = board(rightStored.state).read();
  expect(state.title).toBe("并发标题");
  expect(state.pages).toHaveLength(2);
  expect(state.pages[0].children[0].body).toBe("真实白板手机");
  for (const value of first as { page_id: string; content_id: number }[])
    expect(
      right.db
        .prepare(
          "SELECT content_id FROM whiteboard_document_pages WHERE document_id='document' AND page_id=?"
        )
        .pluck()
        .get(value.page_id)
    ).toBe(value.content_id);
  expect(
    right.db
      .prepare("SELECT visible FROM whiteboard_document_pages WHERE page_id=?")
      .pluck()
      .get(f.second)
  ).toBe(0);
  expect(left.store.logicalRows()).toEqual(right.store.logicalRows());
  expect(right.db.pragma("foreign_key_check")).toEqual([]);
});
it("页面投影失败回滚整组目录和协同状态，解除故障后沿原输入恢复", async () => {
  const left = await peer("a"),
    control = { fail: false },
    right = await peer("b", left.store.checkpoint(), ":memory:", control),
    f = await create(left.db);
  await exchange(left.store, right.store);
  const original = right.db.prepare("SELECT * FROM white_board_contents ORDER BY id").all(),
    state = repository(right.db).read("document");
  f.model.submit([{ type: "create_page", id: "late", title: "故障页" }], "a");
  update(left.db, f.model);
  for (const frame of left.store.frames()) await right.store.receive(frame);
  control.fail = true;
  expect(() => right.store.reconcile()).toThrow("board projection interrupted");
  expect(right.db.prepare("SELECT * FROM white_board_contents ORDER BY id").all()).toEqual(
    original
  );
  expect(repository(right.db).read("document")).toEqual(state);
  control.fail = false;
  right.store.reconcile();
  expect(board(repository(right.db).read("document")?.state).read().pages).toHaveLength(3);
});
it.runIf(process.env.TAU_REPLICA_MOBILE_PEER === "1")(
  "真实 Rust 持久端安装页面事实后还原原白板仓库读取",
  async () => {
    const path = directory(),
      left = await peer("pc"),
      baseline = left.store.checkpoint(),
      f = await create(left.db),
      nativePath = join(path, "native");
    mkdirSync(nativePath);
    const native = await openRustReplicaPeer(nativePath, schema);
    let phone: NativeReplicaEndpoint | undefined;
    try {
      phone = await NativeReplicaEndpoint.open(
        native.connection,
        { nativeBinding: binding },
        { ...namespace, actor: "phone" },
        left.declaration,
        baseline,
        desktopReplicaCodecs,
        { projector: whiteboardReplicaProjection }
      );
      for (const frame of left.store.frames().reverse()) await phone.receive(frame);
      await phone.reconcile();
      expect(
        await phone.rows(
          "SELECT page_id,visible,page_index FROM whiteboard_document_pages ORDER BY page_id"
        )
      ).toEqual(
        left.store.driver.db
          .prepare(
            "SELECT page_id,visible,page_index FROM whiteboard_document_pages ORDER BY page_id"
          )
          .all()
      );
      f.model.submit(
        [{ type: "edit_title", edit: { offset: 0, remove: 0, text: "电脑新标题" } }],
        "a"
      );
      update(left.db, f.model);
      for (const frame of left.store.frames()) await phone.receive(frame);
      await phone.reconcile();
      expect(await phone.rows("SELECT title FROM white_boards")).toEqual([{ title: "电脑新标题" }]);
      await phone.write(db => {
        const stored = repository(db).read("document");
        if (!stored) throw new Error("原生白板缺失");
        const model = board(stored.state);
        model.submit(
          [
            {
              type: "edit_text",
              id: f.id,
              field: null,
              edit: { offset: 4, remove: 0, text: "原生写入" },
            },
            { type: "create_page", id: "native-page", title: "手机页" },
          ],
          "native"
        );
        update(db, model);
      });
      for (const frame of await phone.frames()) await left.store.receive(frame);
      left.store.reconcile();
      expect(
        board(repository(left.db).read("document")?.state).read().pages[0].children[0].body
      ).toBe("真实白板原生写入");
      expect(
        left.db
          .prepare(
            "SELECT page_key FROM white_board_contents WHERE page_key=json_array('document','native-page')"
          )
          .pluck()
          .get()
      ).toBe('["document","native-page"]');
      expect(await phone.rows("PRAGMA foreign_key_check")).toEqual([]);
    } finally {
      await phone?.close();
      await native.close();
    }
  },
  30000
);

it.runIf(process.env.TAU_WHITEBOARD_REPLICA_STRESS === "1")(
  "正式白板仓库多端页面并发、重复和投影回滚保留原编号及关系账",
  async () => {
    const path = resolve("../../output/replica-business/whiteboard-host-pressure", randomUUID());
    mkdirSync(path, { recursive: true });
    const seed = await peer("seed", undefined, join(path, "seed.db")),
      fixtures = [];
    for (let index = 0; index < 8; index++) fixtures.push(await create(seed.db, `board-${index}`));
    const baseline = seed.store.checkpoint(),
      devices = await Promise.all(
        [0, 1, 2].map(index => peer(`actor-${index}`, baseline, join(path, `peer-${index}.db`)))
      ),
      oracle = await peer("oracle", baseline, join(path, "oracle.db"), { fail: false }, true);
    for (const target of [...devices, oracle]) await exchange(seed.store, target.store, true);
    const oldIds = devices.map(
      peer =>
        peer.db
          .prepare(
            "SELECT document_id,page_id,content_id FROM whiteboard_document_pages ORDER BY document_id,page_id"
          )
          .all() as { document_id: string; page_id: string; content_id: number }[]
    );
    let rollbacks = 0,
      duplicates = 0,
      delayed = 0;
    for (const [actor, peer] of devices.entries())
      for (const [index, f] of fixtures.entries()) {
        const model = board(repository(peer.db).read(`board-${index}`)?.state);
        for (let round = 0; round < 4; round++) {
          if (actor === 0)
            model.submit(
              [
                {
                  type: "edit_title",
                  edit: { offset: model.read().title.length, remove: 0, text: `[${round}]` },
                },
              ],
              "local"
            );
          if (actor === 1)
            model.submit(
              [
                {
                  type: "edit_text",
                  id: f.id,
                  field: null,
                  edit: {
                    offset: String(model.read().pages[0].children[0].body ?? "").length,
                    remove: 0,
                    text: `<${round}>`,
                  },
                },
              ],
              "local"
            );
          if (actor === 2)
            model.submit(
              [
                {
                  type: "set_node",
                  id: f.id,
                  patch: {
                    geometry: { x: round + index, y: 0, width: 100, height: 80, rotation: 0 },
                  },
                },
              ],
              "local"
            );
          if (round === 0)
            model.submit(
              [{ type: "create_page", id: `new-${actor}-${index}`, title: `分支${actor}` }],
              "local"
            );
          if (round === 2)
            model.submit(
              [{ type: "remove_page", id: `new-${actor}-${index}`, observedElementIds: [] }],
              "local"
            );
          if (round === 3 && actor === 1)
            model.submit([{ type: "remove_page", id: f.second, observedElementIds: [] }], "local");
          if (round === 1 && index % 2 === 0) {
            const before = peer.db
                .prepare("SELECT page_key,data FROM white_board_contents ORDER BY page_key")
                .all(),
              events = peer.store.frames();
            peer.store.driver.db.exec(
              `CREATE TEMP TRIGGER fault_board_state BEFORE UPDATE ON whiteboard_documents WHEN NEW.document_id='board-${index}' BEGIN SELECT RAISE(ABORT,'board source fault');END`
            );
            expect(() => update(peer.db, model, `board-${index}`)).toThrow("board source fault");
            expect(peer.store.frames()).toEqual(events);
            expect(
              peer.db
                .prepare("SELECT page_key,data FROM white_board_contents ORDER BY page_key")
                .all()
            ).toEqual(before);
            peer.store.driver.db.exec("DROP TRIGGER fault_board_state");
            rollbacks++;
          }
          update(peer.db, model, `board-${index}`);
        }
      }
    const waiting = new Map<ReplicaStore, Uint8Array[]>();
    for (const target of [...devices, oracle]) {
      const missing: Uint8Array[] = [];
      for (const source of devices)
        for (const [index, frame] of source.store.frames().reverse().entries()) {
          if (index % 5 === 0) {
            missing.push(frame);
            delayed++;
            continue;
          }
          await target.store.receive(frame);
          if (index % 7 === 0) {
            await target.store.receive(frame);
            duplicates++;
          }
        }
      target.store.reconcile();
      waiting.set(target.store, missing);
    }
    for (const target of [...devices, oracle]) {
      for (const frame of waiting.get(target.store) ?? []) await target.store.receive(frame);
      target.store.reconcile();
    }
    for (const [actor, target] of devices.entries()) {
      expect(target.store.logicalRows()).toEqual(oracle.store.logicalRows());
      expect(target.store.backlog()).toEqual({
        waiting: false,
        conflict: false,
        invalid: false,
        incompatible: false,
      });
      for (const original of oldIds[actor])
        expect(
          target.db
            .prepare(
              "SELECT content_id FROM whiteboard_document_pages WHERE document_id=? AND page_id=?"
            )
            .pluck()
            .get(original.document_id, original.page_id)
        ).toBe(original.content_id);
      expect(
        target.db
          .prepare("SELECT COUNT(*) FROM white_board_contents WHERE ref_count IS NOT 1")
          .pluck()
          .get()
      ).toBe(0);
      for (const [index, f] of fixtures.entries()) {
        const model = board(repository(target.db).read(`board-${index}`)?.state),
          snapshot = model.read();
        expect(snapshot.pages).toHaveLength(1);
        const shape = snapshot.pages[0].children.find(shape => shape.id === f.id);
        if (!shape) throw new Error("元素丢失");
        expect(shape.geometry.x).toBe(index + 3);
        expect(shape.body).toBe("真实白板<0><1><2><3>");
        expect(snapshot.title).toBe("[0][1][2][3]");
      }
      expect(target.db.pragma("foreign_key_check")).toEqual([]);
      expect(target.db.pragma("integrity_check", { simple: true })).toBe("ok");
    }
    devices[0].store.close();
    const reopened = await peer("actor-0", undefined, join(path, "peer-0.db"));
    expect(reopened.store.logicalRows()).toEqual(oracle.store.logicalRows());
    writeFileSync(
      join(path, "summary.json"),
      JSON.stringify(
        {
          status: "passed",
          boards: 8,
          sourceWrites: 96,
          sourceRollbacks: rollbacks,
          logicalDevices: 4,
          delayed,
          duplicates,
          reopen: true,
          pageIdsPreserved: true,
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
