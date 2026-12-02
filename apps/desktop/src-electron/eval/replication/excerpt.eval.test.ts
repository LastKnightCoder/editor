import { afterEach, expect, it } from "vitest";
import { canonicalJson } from "@tau/db-schema/replication";
import ExcerptTable from "../../main/modules/tables/excerpt";
import WebPageTable from "../../main/modules/tables/web-page";
import {
  closeExcerptReplicas,
  excerptReplica,
  exchangeExcerpts,
  excerptView,
  excerptInput,
} from "./excerpt-fixture";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import MAIN_SQL from "@tau/db-schema/schema/main.sql?raw";
import { openRustReplicaPeer } from "./rust-peer-fixture";
import {
  NativeReplicaEndpoint,
  nativePeerRequest,
} from "../../main/modules/database-replication/native-endpoint";
import { binding } from "./fixture";

afterEach(closeExcerptReplicas);

it("网页改名与另一端采集并发后，摘录所有读取使用用户显示名，恢复后使用最新网页标题", async () => {
  const left = await excerptReplica("a"),
    right = await excerptReplica("b", left.store.checkpoint());
  const url = "https://example.com/page";
  WebPageTable.touch(left.db, url, "原网页标题");
  ExcerptTable.syncSource(left.db, "web", url, "原网页标题", [excerptInput("web-entry")]);
  await exchangeExcerpts(left, right);
  WebPageTable.rename(left.db, url, "用户自定义名");
  WebPageTable.touch(right.db, url, "网站的新标题");
  ExcerptTable.syncSource(right.db, "web", url, "网站的新标题", [
    excerptInput("web-entry", "新的引文"),
  ]);
  await exchangeExcerpts(right, left);
  await exchangeExcerpts(left, right);
  for (const peer of [left, right]) {
    const id = ExcerptTable.findByExternal(peer.db, "web", ["web-entry"])?.id;
    if (!id) throw new Error("网页摘录缺失");
    expect(WebPageTable.displayTitle(peer.db, url)).toBe("用户自定义名");
    expect(ExcerptTable.getById(peer.db, id)?.sourceTitle).toBe("用户自定义名");
    expect(ExcerptTable.listActive(peer.db)[0].sourceTitle).toBe("用户自定义名");
    expect(ExcerptTable.listWebPage(peer.db, url)[0].quote).toBe("新的引文");
  }
  WebPageTable.rename(left.db, url, null);
  await exchangeExcerpts(left, right);
  expect(ExcerptTable.listWebPage(right.db, url)[0].sourceTitle).toBe("网站的新标题");
});

it("两端独立采集同一摘录按外部身份归一，本机同号的其他来源不会串对象", async () => {
  const left = await excerptReplica("a"),
    right = await excerptReplica("b", left.store.checkpoint());
  ExcerptTable.syncSource(left.db, "provider.one", "source", "来源", [excerptInput("shared")]);
  ExcerptTable.syncSource(right.db, "provider.other", "source", "其他", [
    excerptInput("shared", "其他来源"),
  ]);
  ExcerptTable.syncSource(right.db, "provider.one", "source", "来源", [excerptInput("shared")]);
  await exchangeExcerpts(left, right);
  await exchangeExcerpts(right, left);
  left.db.prepare("UPDATE excerpt SET note='电脑想法' WHERE source_type='provider.one'").run();
  right.db.prepare("UPDATE excerpt SET color='blue' WHERE source_type='provider.one'").run();
  await exchangeExcerpts(left, right);
  await exchangeExcerpts(right, left);
  for (const peer of [left, right]) {
    const rows = ExcerptTable.listItemsOfProvider(peer.db, "provider.one", "source");
    expect(
      rows.map(row => ({ quote: row.quote, note: row.note, color: row.color, anchor: row.anchor }))
    ).toEqual([
      {
        quote: "原始摘录",
        note: "电脑想法",
        color: "blue",
        anchor: { local_id: 42, path: "provider://original", start: 0 },
      },
    ]);
    expect(peer.db.prepare("SELECT count(*) FROM excerpt").pluck().get()).toBe(2);
    expect(peer.store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
  }
  expect(canonicalJson(left.store.logicalRows())).toBe(canonicalJson(right.store.logicalRows()));
});

it("摘录软删除保留引文和稳定身份，重新采集复位；来源改址与定位作为整体取舍", async () => {
  const left = await excerptReplica("a"),
    right = await excerptReplica("b", left.store.checkpoint());
  ExcerptTable.syncSource(left.db, "provider.one", "old", "原来源", [excerptInput("entry")]);
  await exchangeExcerpts(left, right);
  const old = ExcerptTable.findByExternal(left.db, "provider.one", ["entry"]);
  ExcerptTable.deleteSource(left.db, "provider.one", "old");
  right.db.prepare("UPDATE excerpt SET note='离线保留想法'").run();
  await exchangeExcerpts(right, left);
  await exchangeExcerpts(left, right);
  expect(ExcerptTable.findByExternal(left.db, "provider.one", ["entry"])).toMatchObject({
    isDeleted: true,
    quote: "原始摘录",
    note: "离线保留想法",
  });
  ExcerptTable.syncSource(left.db, "provider.one", "new", "新来源", [
    excerptInput("entry", "新引文", {
      anchor: { start: 9 },
      url: "https://example.com/new",
      location: "第9页",
      sourceTime: 900,
    }),
  ]);
  await exchangeExcerpts(left, right);
  expect(ExcerptTable.findByExternal(left.db, "provider.one", ["entry"])?.id).toBe(old?.id);
  expect(excerptView(right.db)).toEqual(excerptView(left.db));
  expect(ExcerptTable.findByExternal(right.db, "provider.one", ["entry"])).toMatchObject({
    sourceKey: "new",
    isDeleted: false,
    quote: "新引文",
    anchor: { start: 9 },
    sourceTime: 900,
  });
});

it("旧读书资料的原始载荷与进度一致组可搬运，设备凭据和通知水位各自保留", async () => {
  const left = await excerptReplica("a");
  left.db.exec(
    "INSERT INTO weread_notebook(book_id,title,created_at,updated_at,chapter_highlights,note_count,bookmark_count,synckey_highlights,reading_progress,reading_status)VALUES('book','原书',1,1,'{\"unknown\":9223372036854775807}',3,2,9,0.5,1);INSERT INTO weread_config VALUES('private','left-secret',1);UPDATE data_change_state SET retention=7"
  );
  const right = await excerptReplica("b", left.store.checkpoint(), ":memory:", {
    initialize(db) {
      db.exec(
        "INSERT INTO weread_config VALUES('private','right-secret',1);UPDATE data_change_state SET retention=11"
      );
    },
  });
  await exchangeExcerpts(left, right);
  left.db.exec(
    "UPDATE weread_notebook SET chapter_highlights='raw preserved payload',note_count=8,bookmark_count=6,synckey_highlights=10;INSERT INTO data_change_log(domain,entity_id,operation)VALUES('todo','local-a','upsert')"
  );
  right.db.exec(
    "UPDATE weread_notebook SET reading_progress=0.9,reading_status=2;INSERT INTO data_change_log(domain,entity_id,operation)VALUES('todo','local-b','upsert')"
  );
  await exchangeExcerpts(left, right);
  await exchangeExcerpts(right, left);
  expect(
    left.db
      .prepare(
        "SELECT chapter_highlights,note_count,bookmark_count,synckey_highlights,reading_progress,reading_status FROM weread_notebook"
      )
      .get()
  ).toEqual({
    chapter_highlights: "raw preserved payload",
    note_count: 8,
    bookmark_count: 6,
    synckey_highlights: 10,
    reading_progress: 0.9,
    reading_status: 2,
  });
  expect(right.db.prepare("SELECT * FROM weread_notebook").all()).toEqual(
    left.db.prepare("SELECT * FROM weread_notebook").all()
  );
  expect(left.db.prepare("SELECT value FROM weread_config").pluck().get()).toBe("left-secret");
  expect(right.db.prepare("SELECT value FROM weread_config").pluck().get()).toBe("right-secret");
  expect(left.db.prepare("SELECT retention FROM data_change_state").pluck().get()).toBe(7);
  expect(right.db.prepare("SELECT retention FROM data_change_state").pluck().get()).toBe(11);
  expect(left.db.prepare("SELECT entity_id FROM data_change_log").pluck().all()).toEqual([
    "local-a",
  ]);
  expect(right.db.prepare("SELECT entity_id FROM data_change_log").pluck().all()).toEqual([
    "local-b",
  ]);
});

it("Rust 持久端接收摘录并以原生存储反向写入，软删除重复接收后连接保持", async () => {
  const left = await excerptReplica("a"),
    peer = await openRustReplicaPeer(
      mkdtempSync(join(tmpdir(), "tau-excerpt-native-")),
      MAIN_SQL +
        ";DELETE FROM excerpt_provider;INSERT INTO weread_config VALUES('private','native-secret',1)"
    );
  let phone: NativeReplicaEndpoint | undefined;
  try {
    phone = await NativeReplicaEndpoint.open(
      peer.connection,
      { nativeBinding: binding },
      { source: "excerpt-library", epoch: "epoch", actor: "native" },
      left.policies,
      left.store.checkpoint()
    );
    ExcerptTable.syncSource(left.db, "provider.one", "source", "来源", [excerptInput("entry")]);
    for (const frame of left.store.frames()) await phone.receive(frame);
    await phone.reconcile();
    await phone.write(db => db.exec("UPDATE excerpt SET note='native input'"));
    for (const frame of await phone.frames()) await left.store.receive(frame);
    left.store.reconcile();
    expect(ExcerptTable.findByExternal(left.db, "provider.one", ["entry"])?.note).toBe(
      "native input"
    );
    ExcerptTable.deleteSource(left.db, "provider.one", "source");
    for (const frame of left.store.frames().reverse()) {
      await phone.receive(frame);
      await phone.receive(frame);
    }
    await phone.reconcile();
    expect(await phone.rows("SELECT note,is_deleted FROM excerpt")).toEqual([
      { note: "native input", is_deleted: 1n },
    ]);
    expect(await phone.rows("SELECT value FROM weread_config")).toEqual([
      { value: "native-secret" },
    ]);
    expect(await nativePeerRequest(peer.connection, { command: "snapshot" })).toMatchObject({
      connectionGeneration: 1,
    });
  } finally {
    await phone?.close();
    await peer.close();
  }
}, 30000);
