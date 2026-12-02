import { afterEach, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { canonicalJson, decodeReplicaEvent, encodeReplicaEvent } from "@tau/db-schema/replication";
import type { ReplicaCheckpoint } from "@tau/db-schema/replication";
import { peer, binding, namespace, schema, policies } from "./fixture";
import { ReplicaStore } from "@tau/database-replication/store";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { standardReplicaCodecs } from "@tau/collaboration/replication";
import type { EventWindowLimits } from "@tau/database-replication/event-window";

const stores: ReplicaStore[] = [],
  directories: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) if (store.driver.db.open) store.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
async function make(
  checkpoint?: ReplicaCheckpoint,
  actor = "local",
  window?: false | EventWindowLimits,
  file = ":memory:"
) {
  const store = await peer(checkpoint, file, actor, { storeOptions: { eventWindow: window } });
  stores.push(store);
  return store;
}
async function apply(store: ReplicaStore, frames: readonly Uint8Array[]) {
  for (const frame of frames) {
    const status = await store.receive(frame);
    expect(
      status,
      JSON.stringify(
        store.driver.db.prepare("SELECT detail FROM replica_inbox WHERE status='invalid'").all()
      )
    ).toBe("known");
  }
  store.reconcile();
}
function equal(warm: ReplicaStore, cold: ReplicaStore) {
  expect(canonicalJson(warm.logicalRows())).toBe(canonicalJson(cold.logicalRows()));
  expect(warm.outcomes()).toEqual(cold.outcomes());
  for (const store of [warm, cold]) {
    expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
    expect(store.driver.db.pragma("integrity_check", { simple: true })).toBe("ok");
  }
}
async function seed() {
  const store = await peer(undefined, ":memory:", "seed", {
    initialize: db => db.exec("INSERT INTO notes(id,title,body)VALUES(1,'共同条目','共同正文')"),
  });
  stores.push(store);
  return store.checkpoint();
}

it("近期迟到的发布组以完整单元撤回，交错的独立事务与全量重算一致", async () => {
  const checkpoint = await seed(),
    source = await make(checkpoint, "group-source"),
    warm = await make(checkpoint, "group-warm", { maxTransactions: 16 }),
    cold = await make(checkpoint, "group-cold", false),
    remote = await make(checkpoint, "group-remote", false);
  let cursor: string | undefined;
  const observations: unknown[] = [];
  warm.onCommitted(change => {
    if (change.origin === "remote")
      observations.push(warm.driver.db.prepare("SELECT title,body FROM notes").get());
  });
  for (let round = 0; round < 40; round++) {
    source.write(db => db.prepare("UPDATE notes SET title=?").run(`v${round}`));
    source.write(db =>
      db.prepare("INSERT INTO folders(title) VALUES(?)").run(`independent-${round}`)
    );
    source.write(db => db.prepare("UPDATE notes SET body=?").run(`v${round}`));
    source.registerPublication({
      id: `group-${round}`,
      events: [`group-source#${round * 3 + 1}`, `group-source#${round * 3 + 3}`],
    });
    const page = await source.framesPage(cursor);
    cursor = page.cursor;
    await apply(warm, page.frames);
    if (round === 37) await apply(remote, source.frames());
  }
  remote.write(db => db.exec("UPDATE notes SET done=1,completed_at=42"));
  remote.registerPublication({ id: "late-group", events: ["group-remote#1"] });
  await apply(warm, remote.frames());
  await apply(cold, source.frames());
  await apply(cold, remote.frames());
  expect(warm.replayDiagnostics.mode).toBe("window");
  expect(warm.replayDiagnostics.events).toBeLessThan(30);
  expect(warm.replayDiagnostics.retainedTransactions).toBeLessThanOrEqual(16);
  expect(cold.replayDiagnostics.mode).toBe("full");
  expect(warm.driver.db.prepare("SELECT title,body,done,completed_at FROM notes").get()).toEqual({
    title: "v39",
    body: "v39",
    done: 1n,
    completed_at: 42n,
  });
  for (const sample of observations) {
    const row = sample as { title: string; body: string };
    expect(row.title).toBe(row.body);
  }
  equal(warm, cold);
});

it("超过事务预算的发布组整体淘汰，后续小组不能跨过缺失的组前状态", async () => {
  const checkpoint = await seed(),
    source = await make(checkpoint, "large-group"),
    warm = await make(checkpoint, "warm", { maxTransactions: 2 }),
    cold = await make(checkpoint, "cold", false),
    remote = await make(checkpoint, "remote", false);
  // 先建立可追加的已核验前缀，随后让一个完整组超出缓存事务预算。
  source.write(db => db.exec("INSERT INTO folders(title) VALUES('prefix')"));
  await apply(warm, source.frames());
  for (let at = 0; at < 4; at++)
    source.write(db => db.prepare("UPDATE notes SET body=?").run(`large-${at}`));
  source.registerPublication({
    id: "large",
    events: ["large-group#2", "large-group#3", "large-group#4", "large-group#5"],
  });
  await apply(warm, source.frames());
  expect(warm.replayDiagnostics.retainedTransactions).toBe(0);
  source.write(db => db.exec("INSERT INTO folders(title) VALUES('after-large')"));
  source.registerPublication({ id: "small", events: ["large-group#6"] });
  await apply(warm, source.frames());
  remote.write(db => db.exec("UPDATE notes SET title='early'"));
  remote.registerPublication({ id: "early", events: ["remote#1"] });
  await apply(warm, remote.frames());
  await apply(cold, [...source.frames(), ...remote.frames()]);
  expect(warm.replayDiagnostics.mode).toBe("full");
  equal(warm, cold);
});

it("近期迟到修改只重算有界尾段，结果与关闭缓存的规范重算完全一致", async () => {
  const checkpoint = await seed(),
    warm = await make(checkpoint),
    cold = await make(checkpoint, "cold", false),
    remote = await make(checkpoint, "remote", false);
  for (let index = 0; index < 80; index++)
    warm.write(db => db.prepare("UPDATE notes SET body=? WHERE id=1").run(`本机正文 ${index}`));
  const history = warm.frames();
  await apply(cold, history);
  await apply(remote, history.slice(0, -2));
  remote.write(db => db.prepare("UPDATE notes SET title='迟到标题' WHERE id=1").run());
  await apply(warm, remote.frames());
  await apply(cold, remote.frames());
  expect(warm.replayDiagnostics.mode).toBe("window");
  expect(cold.replayDiagnostics.mode).toBe("full");
  expect(warm.replayDiagnostics.events).toBeLessThan(history.length);
  expect(warm.driver.db.prepare("SELECT title,body FROM notes").get()).toEqual({
    title: "迟到标题",
    body: "本机正文 79",
  });
  equal(warm, cold);
});

it("撤回尾段时补齐修改前的引用闭包，不把旧引用遗失为不存在", async () => {
  const origin = await make(undefined, "origin", false),
    checkpoint = origin.checkpoint();
  const source = await make(checkpoint, "a", false),
    warm = await make(checkpoint, "warm", { maxTransactions: 2 }),
    cold = await make(checkpoint, "cold", false),
    remote = await make(checkpoint, "z", false);
  source.write(db => db.prepare("INSERT INTO folders(id,title)VALUES(1,'旧目标')").run());
  source.write(db =>
    db.prepare("INSERT INTO notes(id,folder_id,title,body)VALUES(1,1,'条目','正文')").run()
  );
  await apply(remote, source.frames());
  for (const frame of source.frames()) {
    await apply(warm, [frame]);
    await apply(cold, [frame]);
  }
  source.write(db => db.prepare("INSERT INTO folders(id,title)VALUES(2,'新目标')").run());
  await apply(warm, source.frames());
  await apply(cold, source.frames());
  source.write(db => db.prepare("UPDATE notes SET folder_id=2 WHERE id=1").run());
  await apply(warm, source.frames());
  await apply(cold, source.frames());
  remote.write(db => db.prepare("UPDATE notes SET body='迟到正文' WHERE id=1").run());
  await apply(warm, remote.frames());
  await apply(cold, remote.frames());
  expect(warm.replayDiagnostics.mode).toBe("window");
  expect(
    warm.driver.db
      .prepare("SELECT n.body,f.title FROM notes n JOIN folders f ON f.id=n.folder_id")
      .get()
  ).toEqual({ body: "迟到正文", title: "新目标" });
  equal(warm, cold);
});

it("消息早于已淘汰的事务时回退，重复传输不会改变规范结果", async () => {
  const checkpoint = await seed(),
    warm = await make(checkpoint, "local", { maxTransactions: 2 }),
    cold = await make(checkpoint, "cold", false),
    remote = await make(checkpoint, "remote", false);
  for (let index = 0; index < 5; index++)
    warm.write(db => db.prepare("UPDATE notes SET body=? WHERE id=1").run(`本机 ${index}`));
  await apply(cold, warm.frames());
  await apply(remote, warm.frames().slice(0, 1));
  remote.write(db => db.prepare("UPDATE notes SET title='较早的标题' WHERE id=1").run());
  await apply(warm, remote.frames());
  await apply(cold, remote.frames());
  expect(warm.replayDiagnostics.mode).toBe("full");
  equal(warm, cold);
  await apply(warm, [...remote.frames(), ...remote.frames()]);
  equal(warm, cold);
});

it("超预算的多行事务整体跳过缓存，后续小事务不能跨过缺失依据", async () => {
  const checkpoint = await seed(),
    budget = 2500;
  const warm = await make(checkpoint, "local", { maxTransactions: 4, maxBytes: budget }),
    cold = await make(checkpoint, "cold", false),
    remote = await make(checkpoint, "remote", false);
  warm.write(db => {
    db.prepare("UPDATE notes SET body=? WHERE id=1").run("大正文".repeat(3000));
    db.exec("INSERT INTO folders(title)VALUES('同一事务甲'),('同一事务乙')");
  });
  warm.write(db => db.prepare("INSERT INTO opaque(wide)VALUES(9)").run());
  expect(warm.replayDiagnostics.estimatedBytes).toBeLessThanOrEqual(budget);
  await apply(cold, warm.frames());
  remote.write(db => db.prepare("UPDATE notes SET title='早于大事务后的尾段' WHERE id=1").run());
  await apply(warm, remote.frames());
  await apply(cold, remote.frames());
  expect(warm.replayDiagnostics.mode).toBe("full");
  expect(warm.driver.db.prepare("SELECT title FROM folders ORDER BY title").all()).toEqual([
    { title: "同一事务乙" },
    { title: "同一事务甲" },
  ]);
  equal(warm, cold);
});

it("尾段出现约束冲突时改用完整路径，胜负不由先到先得决定", async () => {
  const origin = await make(undefined, "origin", false),
    checkpoint = origin.checkpoint();
  const warm = await make(checkpoint, "z"),
    cold = await make(checkpoint, "cold", false),
    remote = await make(checkpoint, "a", false);
  warm.write(db => db.prepare("INSERT INTO folders(title)VALUES('唯一名称')").run());
  warm.write(db => db.prepare("INSERT INTO opaque(wide)VALUES(17)").run());
  await apply(cold, warm.frames());
  remote.write(db => db.prepare("INSERT INTO folders(title)VALUES('唯一名称')").run());
  await apply(warm, remote.frames());
  await apply(cold, remote.frames());
  expect(warm.replayDiagnostics.mode).toBe("full");
  expect(warm.replayDiagnostics.fallbacks).toBeGreaterThan(0);
  expect(warm.outcomes().find(value => value.event === "z#1")?.status).toBe("conflict");
  equal(warm, cold);
});

it("依赖等待、同身份歧义和跨前缀的时钟倒退均不跳过规范核验", async () => {
  for (const kind of ["waiting", "future", "equivocation", "clock"] as const) {
    const checkpoint = await seed(),
      warm = await make(checkpoint, "z", { maxTransactions: 2 }),
      cold = await make(checkpoint, "cold", false),
      remote = await make(checkpoint, "a", false);
    for (let index = 0; index < 4; index++)
      warm.write(db => db.prepare("UPDATE notes SET body=? WHERE id=1").run(`版本 ${index}`));
    await apply(cold, warm.frames());
    await apply(remote, warm.frames().slice(0, 2));
    remote.write(db => db.prepare("UPDATE notes SET title='输入保留' WHERE id=1").run());
    const original =
      kind === "equivocation"
        ? warm.frames()[0]
        : remote
            .frames()
            .find(frame => decodeReplicaEvent(frame, remote.profile, remote.limits).actor === "a");
    if (!original) throw new Error("fixture frame missing");
    const event = decodeReplicaEvent(original, warm.profile, warm.limits);
    const changed =
      kind === "waiting"
        ? { ...event, dependencies: [...event.dependencies, "missing#1"].sort() }
        : kind === "future"
          ? { ...event, dependencies: [...event.dependencies, "z#4"].sort() }
          : kind === "equivocation"
            ? { ...event, clock: "3" }
            : { ...event, actor: "z", id: "z#5", sequence: "5", clock: "3" };
    await apply(warm, [encodeReplicaEvent(changed)]);
    await apply(cold, [encodeReplicaEvent(changed)]);
    expect(warm.replayDiagnostics.mode, kind).toBe("full");
    expect(warm.outcomes().some(value => value.status !== "applied")).toBe(true);
    equal(warm, cold);
  }
});

it("规划不提前发布缓存，过期提交丢弃依据后可安全重算", async () => {
  const checkpoint = await seed(),
    warm = await make(checkpoint),
    cold = await make(checkpoint, "cold", false),
    remote = await make(checkpoint, "remote", false);
  for (let index = 0; index < 3; index++)
    warm.write(db => db.prepare("UPDATE notes SET body=? WHERE id=1").run(`本机 ${index}`));
  await apply(cold, warm.frames());
  await apply(remote, warm.frames().slice(0, 1));
  remote.write(db => db.prepare("UPDATE notes SET title='迟到' WHERE id=1").run());
  for (const frame of remote.frames()) await warm.receive(frame);
  const before = warm.replayDiagnostics.retainedTransactions;
  const plan = warm.prepare();
  expect(warm.replayDiagnostics.mode).toBe("window");
  expect(warm.replayDiagnostics.retainedTransactions).toBe(before);
  warm.driver.db.exec("UPDATE replica_state SET revision=revision+1 WHERE id='main'");
  expect(warm.commit(plan)).toBe("stale");
  warm.reconcile();
  await apply(cold, remote.frames());
  expect(warm.replayDiagnostics.mode).toBe("full");
  equal(warm, cold);
});

it("进程重开不恢复内存尾段，冷启动仍从耐久事件取得相同结果", async () => {
  const checkpoint = await seed(),
    directory = mkdtempSync(join(tmpdir(), "tau-event-window-"));
  directories.push(directory);
  const file = join(directory, "main.db");
  const initial = await make(checkpoint, "local", undefined, file),
    cold = await make(checkpoint, "cold", false),
    remote = await make(checkpoint, "remote", false);
  for (let index = 0; index < 3; index++)
    initial.write(db => db.prepare("UPDATE notes SET body=? WHERE id=1").run(`版本 ${index}`));
  await apply(cold, initial.frames());
  await apply(remote, initial.frames().slice(0, 1));
  initial.close();
  const reopened = await make(undefined, "local", undefined, file);
  remote.write(db => db.prepare("UPDATE notes SET title='重开后接收' WHERE id=1").run());
  await apply(reopened, remote.frames());
  await apply(cold, remote.frames());
  expect(reopened.replayDiagnostics.mode).toBe("full");
  equal(reopened, cold);
});

it("相同逻辑时钟的事务不会只保留半组，淘汰后仍与完整顺序一致", async () => {
  const checkpoint = await seed(),
    warm = await make(checkpoint, "receiver", { maxTransactions: 1 }),
    cold = await make(checkpoint, "cold", false);
  const a = await make(checkpoint, "a", false),
    b = await make(checkpoint, "b", false),
    c = await make(checkpoint, "c", false);
  a.write(db => db.prepare("UPDATE notes SET title='并发标题' WHERE id=1").run());
  b.write(db => db.prepare("UPDATE notes SET body='并发正文' WHERE id=1").run());
  c.write(db => db.prepare("UPDATE notes SET done=1,completed_at=99 WHERE id=1").run());
  for (const sender of [a, b, c]) {
    await apply(warm, sender.frames());
    await apply(cold, sender.frames());
    equal(warm, cold);
  }
  expect(warm.replayDiagnostics.mode).toBe("full");
});

it("迟到的明确恢复创建新生命期，旧生命期更新不能修改恢复后的正文", async () => {
  const checkpoint = await seed(),
    warm = await make(checkpoint, "local"),
    cold = await make(checkpoint, "cold", false),
    remote = await make(checkpoint, "remote", false),
    old = await make(checkpoint, "old", false);
  const previous = warm.logicalRows().find(row => row.ref.table === "notes");
  if (!previous) throw new Error("original note missing");
  warm.write(db => db.exec("DELETE FROM notes"));
  await apply(remote, warm.frames());
  const deletion = decodeReplicaEvent(warm.frames()[0], warm.profile, warm.limits);
  warm.write(db => db.prepare("INSERT INTO folders(title)VALUES('独立一')").run());
  warm.write(db => db.prepare("INSERT INTO folders(title)VALUES('独立二')").run());
  await apply(cold, warm.frames());
  remote.write(db =>
    db.prepare("INSERT INTO notes(title,body)VALUES('恢复条目','恢复正文')").run()
  );
  const frame = remote
    .frames()
    .find(bytes => decodeReplicaEvent(bytes, remote.profile, remote.limits).actor === "remote");
  if (!frame) throw new Error("restore input missing");
  const created = decodeReplicaEvent(frame, remote.profile, remote.limits);
  const mutation = created.mutations[0];
  if (!mutation || mutation.kind === "delete") throw new Error("restore fields missing");
  const restored = {
    ...created,
    dependencies: [...new Set([...created.dependencies, deletion.id])].sort(),
    mutations: [
      {
        ...mutation,
        kind: "restore" as const,
        row: { ...previous.ref, birth: created.id },
        previous: previous.ref,
        deletedBy: deletion.id,
      },
    ],
  };
  await apply(warm, [encodeReplicaEvent(restored)]);
  await apply(cold, [encodeReplicaEvent(restored)]);
  expect(warm.replayDiagnostics.mode).toBe("window");
  equal(warm, cold);
  old.write(db => db.prepare("UPDATE notes SET body='过期输入' WHERE id=1").run());
  await apply(warm, old.frames());
  await apply(cold, old.frames());
  expect(warm.driver.db.prepare("SELECT title,body FROM notes").all()).toEqual([
    { title: "恢复条目", body: "恢复正文" },
  ]);
  equal(warm, cold);
});

async function rich(checkpoint: ReplicaCheckpoint | undefined, actor: string, enabled: boolean) {
  const driver = new ReplicaDriver({ nativeBinding: binding });
  driver.db.exec(
    schema +
      "ALTER TABLE notes ADD visits INTEGER NOT NULL DEFAULT 0; ALTER TABLE notes ADD tags TEXT NOT NULL DEFAULT '[]'; CREATE TABLE record_lists(id INTEGER PRIMARY KEY AUTOINCREMENT,payload TEXT NOT NULL)"
  );
  if (!checkpoint)
    driver.db.exec(
      `INSERT INTO notes(id,title,body)VALUES(1,'条目','基础'); INSERT INTO record_lists(id,payload)VALUES(1,'[{"id":"row","target":1,"a":0,"b":0}]')`
    );
  const store = await ReplicaStore.open(
    driver,
    { ...namespace, actor },
    {
      ...policies,
      notes: {
        ...policies.notes,
        codecs: { body: "yjs-text@2", visits: "counter@1", tags: "set@1" },
      },
      record_lists: {
        codecs: { payload: "record-list@1" },
        jsonReferences: { payload: [{ path: ["*", "target"], targetTable: "notes" }] },
      },
    },
    checkpoint,
    undefined,
    standardReplicaCodecs,
    { eventWindow: enabled ? {} : false }
  );
  stores.push(store);
  return store;
}

it("尾段重算保留协同文字、仅删除更新、计数集合与记录内稳定引用", async () => {
  const origin = await rich(undefined, "seed", false),
    checkpoint = origin.checkpoint();
  const warm = await rich(checkpoint, "local", true),
    cold = await rich(checkpoint, "cold", false),
    remote = await rich(checkpoint, "remote", false);
  warm.write(db => {
    db.exec(
      `UPDATE notes SET body='基础本机',visits=visits+1,tags='["本机"]'; UPDATE record_lists SET payload='[{"id":"row","target":1,"a":1,"b":0}]'`
    );
  });
  warm.write(db => db.prepare("INSERT INTO opaque(wide)VALUES(1)").run());
  await apply(cold, warm.frames());
  remote.write(db => {
    db.exec(
      `UPDATE notes SET body='远端基础',visits=visits+1,tags='["远端"]'; UPDATE record_lists SET payload='[{"id":"row","target":1,"a":0,"b":1}]'`
    );
  });
  await apply(warm, remote.frames());
  await apply(cold, remote.frames());
  expect(warm.replayDiagnostics.mode).toBe("window");
  equal(warm, cold);
  const row = warm.driver.db.prepare("SELECT body,visits,tags FROM notes").get() as {
    body: string;
    visits: bigint;
    tags: string;
  };
  expect(row.body).toBe("远端基础本机");
  expect(row.visits).toBe(2n);
  expect(new Set(JSON.parse(row.tags))).toEqual(new Set(["本机", "远端"]));
  expect(
    JSON.parse(String(warm.driver.db.prepare("SELECT payload FROM record_lists").pluck().get()))
  ).toEqual([{ id: "row", target: 1, a: 1, b: 1 }]);
  await apply(remote, warm.frames());
  remote.write(db => db.prepare("UPDATE notes SET body=?").run(row.body.replace("基础", "")));
  warm.write(db => db.prepare("INSERT INTO opaque(wide)VALUES(2)").run());
  warm.write(db => db.prepare("INSERT INTO opaque(wide)VALUES(3)").run());
  await apply(cold, warm.frames());
  await apply(warm, remote.frames());
  await apply(cold, remote.frames());
  expect(warm.replayDiagnostics.mode).toBe("window");
  expect(warm.driver.db.prepare("SELECT body FROM notes").pluck().get()).toBe("远端本机");
  equal(warm, cold);
});
