import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import Database from "better-sqlite3";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReplicaStore } from "@tau/database-replication/store";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { exchange, peer, visible, binding, policies, namespace, schema } from "./fixture";
import type { ReplicaCheckpoint } from "@tau/db-schema/replication";
import { managedReplicaDatabase } from "../../main/modules/database-replication/managed";
import { canonicalJson, encodeReplicaCheckpoint } from "@tau/db-schema/replication";

const owned: ReplicaStore[] = [];
const directories: string[] = [];

it("新附属表仅凭主键外键关系参与同步，同号创建与字段并发保持正确归属，级联删除不复活", async () => {
  const sql =
    "CREATE TABLE owners(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL UNIQUE);CREATE TABLE details(owner INTEGER PRIMARY KEY REFERENCES owners(id) ON DELETE CASCADE,note TEXT NOT NULL DEFAULT '',flag INTEGER NOT NULL DEFAULT 0);CREATE TABLE extras(owner INTEGER PRIMARY KEY REFERENCES details(owner) ON DELETE CASCADE,label TEXT NOT NULL)";
  const open = async (actor: string, checkpoint?: ReplicaCheckpoint) => {
    const driver = new ReplicaDriver({}, ":memory:");
    driver.db.exec(sql);
    try {
      const store = await ReplicaStore.open(
        driver,
        { source: "inferred-owned-key", epoch: "epoch", actor },
        {},
        checkpoint
      );
      owned.push(store);
      return store;
    } catch (error) {
      driver.close();
      throw error;
    }
  };
  const left = await open("a");
  left.write(db =>
    db.exec(
      "INSERT INTO owners VALUES(1,'shared');INSERT INTO details(owner,note)VALUES(1,'before');INSERT INTO extras VALUES(1,'original')"
    )
  );
  const right = await open("b", left.checkpoint()),
    oracle = await open("oracle", left.checkpoint());
  await exchange(left, right);
  await exchange(left, oracle);
  const create = (store: ReplicaStore, name: string) =>
    store.write(db => {
      const id = db.prepare("INSERT INTO owners(name)VALUES(?)").run(name).lastInsertRowid;
      db.prepare("INSERT INTO details(owner,note)VALUES(?,?)").run(id, name + " detail");
      db.prepare("INSERT INTO extras(owner,label)VALUES(?,?)").run(id, name + " extra");
      return id;
    });
  expect(create(left, "left")).toBe(create(right, "right"));
  left.write(db => db.exec("UPDATE details SET note='left edit' WHERE owner=1"));
  right.write(db => db.exec("UPDATE details SET flag=1 WHERE owner=1"));
  const read = (store: ReplicaStore) =>
    store.driver.db
      .prepare(
        "SELECT o.name,d.note,d.flag,e.label FROM owners o JOIN details d ON d.owner=o.id JOIN extras e ON e.owner=d.owner ORDER BY o.name"
      )
      .all();
  for (const source of [right, left])
    for (const target of [left, right, oracle])
      if (source !== target) {
        await exchange(source, target, true);
        await exchange(source, target, true);
      }
  for (const store of [left, right, oracle])
    expect(read(store)).toEqual([
      { name: "left", note: "left detail", flag: 0n, label: "left extra" },
      { name: "right", note: "right detail", flag: 0n, label: "right extra" },
      { name: "shared", note: "left edit", flag: 1n, label: "original" },
    ]);
  right.write(db => db.exec("UPDATE details SET note='offline stale' WHERE owner=1"));
  left.write(db => db.exec("DELETE FROM owners WHERE id=1"));
  for (const source of [right, left])
    for (const target of [left, right, oracle])
      if (source !== target) await exchange(source, target, true);
  for (const store of [left, right, oracle]) {
    expect(read(store).map(row => (row as { name: string }).name)).toEqual(["left", "right"]);
    expect(canonicalJson(store.logicalRows())).toBe(canonicalJson(left.logicalRows()));
    expect(store.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
    expect(store.driver.db.pragma("foreign_key_check")).toEqual([]);
  }
});

it("文本列保存整数目标引用时遵循SQLite亲和性，宽整数和两端同号对象重映射后可继续对账", async () => {
  const sql =
    "CREATE TABLE objects(id INTEGER PRIMARY KEY AUTOINCREMENT,label TEXT NOT NULL);CREATE TABLE text_refs(id INTEGER PRIMARY KEY AUTOINCREMENT,owner TEXT NOT NULL);";
  const declaration = {
    text_refs: {
      references: [{ columns: ["owner"], targetTable: "objects", targetColumns: ["id"] }],
    },
  };
  const open = async (actor: string, checkpoint?: ReplicaCheckpoint) => {
    const driver = new ReplicaDriver({}, ":memory:");
    driver.db.exec(sql);
    const store = await ReplicaStore.open(
      driver,
      { source: "typed-ref", epoch: "epoch", actor },
      declaration,
      checkpoint
    );
    owned.push(store);
    return store;
  };
  const left = await open("a"),
    right = await open("b", left.checkpoint());
  left.write(db =>
    db.exec(
      "INSERT INTO objects VALUES(9007199254740993,'left');INSERT INTO text_refs(owner)VALUES('9007199254740993')"
    )
  );
  right.write(db =>
    db.exec(
      "INSERT INTO objects VALUES(9007199254740993,'right');INSERT INTO text_refs(owner)VALUES('9007199254740993')"
    )
  );
  left.reconcile();
  right.reconcile();
  for (const frame of left.frames()) await right.receive(frame);
  right.reconcile();
  for (const frame of right.frames()) await left.receive(frame);
  left.reconcile();
  for (const store of [left, right])
    expect(
      store.driver.db
        .prepare(
          "SELECT o.label,typeof(r.owner) kind FROM text_refs r JOIN objects o ON o.id=r.owner ORDER BY o.label"
        )
        .all()
    ).toEqual([
      { label: "left", kind: "text" },
      { label: "right", kind: "text" },
    ]);
  expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
});

it("声明式唯一关系在并发与相反到达顺序下给出同一裁决，独立事实继续同步", async () => {
  const constrained = { ...policies, notes: { ...policies.notes, unique: [["folder_id"]] } };
  const left = await peer(undefined, ":memory:", "a", { policies: constrained });
  owned.push(left);
  left.write(db => db.prepare("INSERT INTO folders(title)VALUES('owner')").run());
  const checkpoint = left.checkpoint();
  const right = await peer(checkpoint, ":memory:", "b", { policies: constrained }),
    reverse = await peer(checkpoint, ":memory:", "c", { policies: constrained });
  owned.push(right, reverse);
  await exchange(left, right);
  await exchange(left, reverse);
  const folder = (store: ReplicaStore) =>
    store.driver.db.prepare("SELECT id FROM folders WHERE title='owner'").pluck().get() as bigint;
  left.write(db =>
    db.prepare("INSERT INTO notes(folder_id,title,body)VALUES(?,'left','one')").run(folder(left))
  );
  right.write(db =>
    db.prepare("INSERT INTO notes(folder_id,title,body)VALUES(?,'right','two')").run(folder(right))
  );
  right.write(db => db.prepare("INSERT INTO folders(title)VALUES('independent')").run());
  const frames = [...right.frames(), ...left.frames()].reverse();
  for (const frame of frames) await reverse.receive(frame);
  reverse.reconcile();
  await exchange(left, right, true);
  await exchange(right, left, true);
  for (const store of [right, reverse]) {
    expect(canonicalJson(store.logicalRows())).toBe(canonicalJson(left.logicalRows()));
    expect(store.outcomes()).toEqual(left.outcomes());
  }
  expect(left.outcomes().filter(outcome => outcome.status === "conflict")).toHaveLength(1);
  expect(
    left.driver.db.prepare("SELECT title FROM folders WHERE title='independent'").pluck().get()
  ).toBe("independent");
  const before = left.frames();
  expect(() =>
    left.write(db =>
      db
        .prepare("INSERT INTO notes(folder_id,title,body)VALUES(?,'duplicate','three')")
        .run(folder(left))
    )
  ).toThrow("唯一约束");
  expect(left.frames()).toEqual(before);
  left.write(db => db.exec("INSERT INTO notes(title,body)VALUES('null-a','a'),('null-b','b')"));
  expect(
    left.driver.db.prepare("SELECT count(*) FROM notes WHERE folder_id IS NULL").pluck().get()
  ).toBe(2n);
  const other = left.driver.db
    .prepare("SELECT id FROM folders WHERE title='independent'")
    .pluck()
    .get() as bigint;
  left.write(db =>
    db.prepare("INSERT INTO notes(folder_id,title,body)VALUES(?,'second-slot','second')").run(other)
  );
  left.write(db => {
    db.prepare("UPDATE notes SET folder_id=? WHERE folder_id=?").run(folder(left), other);
    db.prepare("UPDATE notes SET folder_id=? WHERE title<>'second-slot' AND folder_id=?").run(
      other,
      folder(left)
    );
  });
  expect(
    left.driver.db.prepare("SELECT title FROM notes WHERE folder_id=?").pluck().get(folder(left))
  ).toBe("second-slot");
});

it("已有资料违反声明式唯一性时不建立复制会话，原行和字节保留", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-declared-unique-"));
  directories.push(directory);
  const filename = join(directory, "source.db");
  await expect(
    peer(undefined, filename, "a", {
      policies: { ...policies, notes: { ...policies.notes, unique: [["folder_id"]] } },
      initialize: db =>
        db.exec(
          "INSERT INTO folders(id,title)VALUES(1,'owner');INSERT INTO notes(folder_id,title,body)VALUES(1,'one','original-one'),(1,'two','original-two')"
        ),
    })
  ).rejects.toThrow("唯一约束");
  const raw = new Database(filename, { readonly: true, fileMustExist: true });
  try {
    expect(raw.prepare("SELECT title,body FROM notes ORDER BY title").all()).toEqual([
      { title: "one", body: "original-one" },
      { title: "two", body: "original-two" },
    ]);
    expect(raw.prepare("SELECT count(*) FROM replica_state").pluck().get()).toBe(0);
  } finally {
    raw.close();
  }
  const source = await peer(undefined, ":memory:", "unvalidated", {
    initialize: db =>
      db.exec(
        "INSERT INTO folders(id,title)VALUES(1,'owner');INSERT INTO notes(folder_id,title,body)VALUES(1,'one','one'),(1,'two','two')"
      ),
  });
  const constrained = { ...policies, notes: { ...policies.notes, unique: [["folder_id"]] } };
  const empty = await peer(undefined, ":memory:", "empty", { policies: constrained });
  owned.push(source, empty);
  const checkpoint = { ...source.checkpoint(), profile: empty.profile.hash },
    targetFile = join(directory, "target.db");
  await expect(peer(checkpoint, targetFile, "target", { policies: constrained })).rejects.toThrow(
    "唯一约束"
  );
  const target = new Database(targetFile, { readonly: true, fileMustExist: true });
  try {
    expect(target.prepare("SELECT count(*) FROM notes").pluck().get()).toBe(0);
    expect(target.prepare("SELECT count(*) FROM replica_identity").pluck().get()).toBe(0);
    expect(target.prepare("SELECT count(*) FROM replica_state").pluck().get()).toBe(0);
  } finally {
    target.close();
  }
});

it("自然关系显式删除后可重新添加，文本主键的无损检查不会阻止新的用户意图", async () => {
  const left = await peer(),
    right = await peer(left.checkpoint());
  owned.push(left, right);
  left.write(db => {
    db.prepare("INSERT INTO notes(id,title,body)VALUES(1,'owner','body')").run();
    db.prepare("INSERT INTO links(note_id,kind,position)VALUES(1,'pin',0)").run();
  });
  left.write(db => db.prepare("DELETE FROM links WHERE note_id=1 AND kind='pin'").run());
  left.write(db => db.prepare("INSERT INTO links(note_id,kind,position)VALUES(1,'pin',9)").run());
  await exchange(left, right, true);
  expect(right.driver.db.prepare("SELECT kind,position FROM links").all()).toEqual([
    { kind: "pin", position: 9n },
  ]);
});

it("损坏 UTF8 不会被替换字符伪装成可同步正文，初始化保留原字节，受管写入拒绝后不留事件", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-lossless-text-"));
  directories.push(directory);
  const filename = join(directory, "bad.db");
  await expect(
    peer(undefined, filename, "bad-text", {
      initialize: db =>
        db.exec("INSERT INTO notes(title,body)VALUES('bad',CAST(x'61FF0062' AS TEXT))"),
    })
  ).rejects.toThrow("文本不能无损编码");
  const db = new Database(filename, { readonly: true, fileMustExist: true });
  try {
    expect(db.prepare("SELECT hex(CAST(body AS BLOB)) FROM notes").pluck().get()).toBe("61FF0062");
  } finally {
    db.close();
  }
  const healthy = await peer();
  owned.push(healthy);
  const frames = healthy.frames();
  expect(() =>
    healthy.write(db =>
      db.exec("INSERT INTO notes(title,body)VALUES('bad',CAST(x'61FF0062' AS TEXT))")
    )
  ).toThrow("文本不能无损编码");
  expect(healthy.driver.db.prepare("SELECT * FROM notes").all()).toEqual([]);
  expect(healthy.frames()).toEqual(frames);
});
it.each(["UTF-16le", "UTF-16be"] as const)(
  "合法 %s 文本含 NUL 和非 BMP 字符往返保持原值",
  async encoding => {
    const db = new Database(":memory:");
    db.pragma(`encoding='${encoding}'`);
    db.exec(schema);
    const text = "记录\0🙂";
    db.prepare("INSERT INTO notes(title,body)VALUES(?,?)").run(text, text);
    const driver = new ReplicaDriver({}, db);
    let source: ReplicaStore;
    try {
      source = await ReplicaStore.open(driver, { ...namespace, actor: "utf16" }, policies);
    } catch (error) {
      driver.close();
      throw error;
    }
    owned.push(source);
    const target = await peer(source.checkpoint());
    owned.push(target);
    expect(target.driver.db.prepare("SELECT title,body FROM notes").get()).toEqual({
      title: text,
      body: text,
    });
    expect(source.driver.db.prepare("SELECT title,body FROM notes").get()).toEqual({
      title: text,
      body: text,
    });
    source.write(db => db.prepare("UPDATE notes SET body=?").run(text + " updated"));
    await exchange(source, target);
    target.write(db => db.prepare("UPDATE notes SET title=?").run(text + " remote"));
    await exchange(target, source);
    expect(source.driver.db.prepare("SELECT title,body FROM notes").get()).toEqual({
      title: text + " remote",
      body: text + " updated",
    });
    expect(target.driver.db.prepare("SELECT title,body FROM notes").get()).toEqual({
      title: text + " remote",
      body: text + " updated",
    });
  }
);

it("事实表相同但已声明的读取投影结构不同，首次加入仍拒绝不兼容的检查点", async () => {
  const declaration = { ...policies, display_cache: { scope: "projection" as const } };
  const source = await peer(undefined, ":memory:", "projection-schema", {
    policies: declaration,
    initialize: db =>
      db.exec(
        "CREATE TABLE display_cache(id INTEGER PRIMARY KEY,title TEXT);INSERT INTO notes(title,body)VALUES('original','original')"
      ),
  });
  owned.push(source);
  await expect(
    peer(source.checkpoint(), ":memory:", "other-schema", {
      policies: declaration,
      initialize: db =>
        db.exec("CREATE TABLE display_cache(id INTEGER PRIMARY KEY,title TEXT,color TEXT)"),
    })
  ).rejects.toThrow();
  expect(source.driver.db.prepare("SELECT title,body FROM notes").get()).toEqual({
    title: "original",
    body: "original",
  });
});

it("事实和本机缓存共享编号池时，首次接收、缓存插入和重开后的增量不会撞号", async () => {
  const declaration = {
    ...policies,
    notes: { ...policies.notes, allocator: "event_pool" },
    event_pool: { scope: "projection" as const },
  };
  const extra = "CREATE TABLE event_pool(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT);";
  const left = await peer(undefined, ":memory:", "pool-source", {
    policies: declaration,
    initialize: db => db.exec(extra + "INSERT INTO notes(title,body)VALUES('first','body')"),
  });
  owned.push(left);
  const directory = mkdtempSync(join(tmpdir(), "tau-shared-pool-"));
  directories.push(directory);
  const filename = join(directory, "target.db");
  const right = await peer(left.checkpoint(), filename, "pool-target", {
    policies: declaration,
    initialize: db => {
      db.exec(extra);
      db.prepare("INSERT INTO sqlite_sequence(name,seq)VALUES('event_pool',?)").run(9000);
    },
  });
  owned.push(right);
  expect(right.driver.db.prepare("SELECT id FROM notes").pluck().get()).toBe(9001n);
  expect(
    right.driver.db.prepare("INSERT INTO event_pool(title)VALUES('cached')").run().lastInsertRowid
  ).toBe(9002n);
  right.close();
  const reopened = await peer(undefined, filename, "pool-target", {
    policies: declaration,
    initialize: db => db.exec(extra.replace("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ")),
  });
  owned.push(reopened);
  left.write(db => db.exec("INSERT INTO notes(title,body)VALUES('second','body')"));
  await exchange(left, reopened);
  expect(reopened.driver.db.prepare("SELECT id,title FROM notes ORDER BY title").all()).toEqual([
    { id: 9001n, title: "first" },
    { id: 9003n, title: "second" },
  ]);
  expect(reopened.driver.db.prepare("SELECT id,title FROM event_pool").all()).toEqual([
    { id: 9002n, title: "cached" },
  ]);
  expect(
    reopened.driver.db.prepare("INSERT INTO event_pool(title)VALUES('next cached')").run()
      .lastInsertRowid
  ).toBe(9004n);
});

it.each([5000, 9007199254740993n])(
  "精确编号水位 %s 在首次接收和重开后不复用已删编号",
  async watermark => {
    const left = await peer(undefined, ":memory:", "watermark-source", {
      initialize: db => db.exec("INSERT INTO notes(title,body)VALUES('source','body')"),
    });
    owned.push(left);
    const directory = mkdtempSync(join(tmpdir(), "tau-watermark-"));
    directories.push(directory);
    const filename = join(directory, "target.db");
    const right = await peer(left.checkpoint(), filename, "watermark-target", {
      initialize: db => {
        db.exec(
          "INSERT INTO folders(title)VALUES('temporary');DELETE FROM folders;INSERT INTO notes(title,body)VALUES('temporary','temporary');DELETE FROM notes;"
        );
        db.prepare("UPDATE sqlite_sequence SET seq=? WHERE name IN('folders','notes')").run(
          watermark
        );
      },
    });
    owned.push(right);
    const counter = BigInt(watermark),
      note = right.driver.db.prepare("SELECT id,title FROM notes").get() as {
        id: bigint;
        title: string;
      };
    expect(note.title).toBe("source");
    expect(note.id).toBeGreaterThan(counter);
    right.close();
    const reopened = await peer(undefined, filename, "watermark-target");
    owned.push(reopened);
    reopened.write(db => db.prepare("INSERT INTO folders(title)VALUES('new folder')").run());
    expect(reopened.driver.db.prepare("SELECT id FROM folders").pluck().get()).toBeGreaterThan(
      counter
    );
    expect(reopened.driver.db.prepare("SELECT id,title FROM notes").get()).toEqual(note);
  }
);

it.each([1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, "invalid-counter"])(
  "不可解释的编号水位 %s 拒绝首次导入，源数据和目标水位保持原样",
  async watermark => {
    const source = await peer(undefined, ":memory:", "watermark-source", {
      initialize: db =>
        db.exec("INSERT INTO notes(id,title,body)VALUES(41,'original','original body')"),
    });
    owned.push(source);
    const directory = mkdtempSync(join(tmpdir(), "tau-invalid-watermark-"));
    directories.push(directory);
    const filename = join(directory, "source.db");
    await expect(
      peer(source.checkpoint(), filename, "watermark", {
        initialize: db => {
          db.exec(
            "INSERT INTO notes(id,title,body)VALUES(99,'temporary','temporary');DELETE FROM notes"
          );
          db.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='notes'").run(watermark);
        },
      })
    ).rejects.toThrow("水位不是可精确表示的整数");
    const db = new Database(filename, { readonly: true, fileMustExist: true });
    try {
      expect(db.prepare("SELECT id,title,body FROM notes").all()).toEqual([]);
      expect(source.driver.db.prepare("SELECT id,title,body FROM notes").get()).toEqual({
        id: 41n,
        title: "original",
        body: "original body",
      });
      expect(db.prepare("SELECT * FROM replica_state").all()).toEqual([]);
      expect(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='notes'").pluck().get()).toBe(
        watermark
      );
    } finally {
      db.close();
    }
    const repaired = new Database(filename);
    try {
      repaired.prepare("UPDATE sqlite_sequence SET seq=? WHERE name='notes'").run(1000n);
    } finally {
      repaired.close();
    }
    const retried = await peer(source.checkpoint(), filename, "watermark");
    owned.push(retried);
    expect(retried.driver.db.prepare("SELECT id,title,body FROM notes").get()).toEqual({
      id: 1001n,
      title: "original",
      body: "original body",
    });
  }
);

it("离线创建的关系跟随目标唯一字段改名，目标主键身份保持不变", async () => {
  const make = async (checkpoint?: ReplicaCheckpoint, actor = "z") => {
    const store = await peer(checkpoint, ":memory:", actor, {
      initialize: db => {
        db.exec(
          "CREATE TABLE named_links(id INTEGER PRIMARY KEY AUTOINCREMENT,folder_title TEXT NOT NULL)"
        );
        if (!checkpoint) db.exec("INSERT INTO folders(id,title)VALUES(42,'旧名称')");
      },
      policies: {
        ...policies,
        named_links: {
          references: [
            { columns: ["folder_title"], targetTable: "folders", targetColumns: ["title"] },
          ],
        },
      },
    });
    owned.push(store);
    return store;
  };
  const left = await make(),
    right = await make(left.checkpoint(), "a");
  left.write(db => db.exec("UPDATE folders SET title='新名称' WHERE id=42"));
  right.write(db => db.exec("INSERT INTO named_links(folder_title)VALUES('旧名称')"));
  await exchange(left, right);
  await exchange(right, left);
  for (const store of [left, right])
    expect(store.driver.db.prepare("SELECT folder_title FROM named_links").pluck().get()).toBe(
      "新名称"
    );
  expect(visible(left)).toEqual(visible(right));
});
async function pair() {
  const left = await peer();
  owned.push(left);
  const right = await peer(left.checkpoint());
  owned.push(right);
  return [left, right] as const;
}
afterEach(() => {
  for (const store of owned.splice(0)) if (store.driver.db.open) store.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

it("连接工厂包装后普通业务 SQL、配置链和嵌套事务自动记录增量", async () => {
  const [left, right] = await pair(),
    database = managedReplicaDatabase(left);
  const insert = database
    .prepare("INSERT INTO notes(title,body)VALUES(?,?)")
    .bind("自动捕获", "正文");
  insert.run();
  database.transaction(() => {
    database.prepare("UPDATE notes SET body='事务修改'").run();
    expect(() =>
      database.transaction(() => {
        database.prepare("INSERT INTO folders(title)VALUES('回滚')").run();
        throw new Error("nested");
      })()
    ).toThrow("nested");
  })();
  const returned = database.prepare("UPDATE notes SET body='返回值' RETURNING body").pluck().get();
  expect(returned).toBe("返回值");
  await exchange(left, right);
  expect(right.driver.db.prepare("SELECT title,body FROM notes").get()).toEqual({
    title: "自动捕获",
    body: "返回值",
  });
  expect(right.driver.db.prepare("SELECT * FROM folders").all()).toEqual([]);
  expect(left.frames()).toHaveLength(3);
});

it("两台设备同号新建后保留两份对象且引用不串绑", async () => {
  const [left, right] = await pair();
  for (const [store, title] of [
    [left, "电脑"],
    [right, "手机"],
  ] as const)
    store.write(db => {
      db.prepare("INSERT INTO folders(id,title) VALUES(42,?)").run(title);
      db.prepare("INSERT INTO notes(id,folder_id,title,body) VALUES(42,42,?,?)").run(
        title,
        title + "正文"
      );
      db.prepare("INSERT INTO links VALUES(42,'pin',1)").run();
    });
  await exchange(left, right, true);
  await exchange(right, left);
  expect(visible(left)).toEqual(visible(right));
  for (const store of [left, right])
    expect(
      store.driver.db
        .prepare(
          "SELECT n.title,f.title AS folder FROM notes n JOIN folders f ON f.id=n.folder_id ORDER BY n.title"
        )
        .all()
    ).toEqual([
      { title: "手机", folder: "手机" },
      { title: "电脑", folder: "电脑" },
    ]);
});

it("不同字段并发合并且完成状态原子组保持有效", async () => {
  const [left, right] = await pair();
  left.write(db => db.prepare("INSERT INTO notes(title,body) VALUES('初稿','原文')").run());
  await exchange(left, right);
  left.write(db => db.prepare("UPDATE notes SET title='改名' WHERE id=1").run());
  right.write(db =>
    db.prepare("UPDATE notes SET body='新正文',done=1,completed_at=12 WHERE id=1").run()
  );
  await exchange(left, right, true);
  await exchange(right, left, true);
  for (const store of [left, right])
    expect(store.driver.db.prepare("SELECT title,body,done,completed_at FROM notes").get()).toEqual(
      { title: "改名", body: "新正文", done: 1n, completed_at: 12n }
    );
});

it("同一字段不靠设备时间裁决并且保留双方事件", async () => {
  const [left, right] = await pair();
  left.write(db => db.prepare("INSERT INTO notes(title,body) VALUES('标题','原文')").run());
  await exchange(left, right);
  left.write(db => db.prepare("UPDATE notes SET body='左' WHERE id=1").run());
  right.write(db => db.prepare("UPDATE notes SET body='右' WHERE id=1").run());
  await exchange(left, right);
  await exchange(right, left);
  expect(visible(left)).toEqual(visible(right));
  expect(left.frames()).toHaveLength(3);
  expect(
    left
      .frames()
      .map(frame => new TextDecoder().decode(frame))
      .join()
  ).toContain("左");
  expect(
    left
      .frames()
      .map(frame => new TextDecoder().decode(frame))
      .join()
  ).toContain("右");
});

it("唯一约束冲突的结果与到达顺序无关且不阻塞同设备的独立数据", async () => {
  const [left, right] = await pair();
  left.write(db => db.prepare("INSERT INTO notes(title,body) VALUES('同名','左')").run());
  right.write(db => db.prepare("INSERT INTO notes(title,body) VALUES('同名','右')").run());
  right.write(db => db.prepare("INSERT INTO folders(title) VALUES('独立文件夹')").run());
  await exchange(left, right, true);
  await exchange(right, left, true);
  expect(visible(left)).toEqual(visible(right));
  expect(left.outcomes()).toEqual(right.outcomes());
  expect(left.outcomes().filter(row => row.status === "conflict")).toHaveLength(1);
  expect(left.driver.db.prepare("SELECT title FROM folders").all()).toEqual([
    { title: "独立文件夹" },
  ]);
});

it("乱序与重复收件等待前置创建并且只物化一次", async () => {
  const [left, right] = await pair();
  left.write(db => db.prepare("INSERT INTO notes(title,body) VALUES('一','原文')").run());
  left.write(db => db.prepare("UPDATE notes SET body='新' WHERE id=1").run());
  const frames = left.frames();
  const update = frames[1],
    creation = frames[0];
  if (!update || !creation) throw new Error("缺少测试增量");
  await right.receive(update);
  right.reconcile();
  expect(right.outcomes()[0]?.status).toBe("waiting");
  await right.receive(creation);
  right.reconcile();
  await right.receive(update);
  right.reconcile();
  expect(visible(left)).toEqual(visible(right));
  expect(right.frames()).toHaveLength(2);
  expect(right.driver.db.prepare("SELECT count(*) AS n FROM notes").get()).toEqual({ n: 1n });
});

it("删除阻止迟到更新复活且不会复用已删除的本机编号", async () => {
  const [left, right] = await pair();
  left.write(db => db.prepare("INSERT INTO notes(title,body) VALUES('一','原文')").run());
  await exchange(left, right);
  left.write(db => db.prepare("DELETE FROM notes WHERE id=1").run());
  right.write(db => db.prepare("UPDATE notes SET body='离线修改' WHERE id=1").run());
  await exchange(left, right);
  await exchange(right, left);
  expect(visible(left)).toEqual([]);
  expect(visible(right)).toEqual([]);
  left.write(db => db.prepare("INSERT INTO notes(title,body) VALUES('二','新')").run());
  expect(left.driver.db.prepare("SELECT id FROM notes").pluck().get()).toBe(2n);
});

it("旧复制状态按行升级后重开保留基线、事件和待发记录，坏包不污染数据", async () => {
  const directory = mkdtempSync(join(tmpdir(), "tau-replication-")),
    filename = join(directory, "main.db"),
    actor = randomUUID();
  directories.push(directory);
  const original = await peer(undefined, filename, actor, {
    initialize: db => {
      db.prepare("INSERT INTO folders(title)VALUES('共同基线')").run();
    },
  });
  original.write(db => db.prepare("INSERT INTO notes(title,body) VALUES('持久','正文')").run());
  const before = visible(original);
  const checkpoint = original.checkpoint(),
    materialized = original.logicalRows();
  original.driver.db.transaction(() => {
    original.driver.db
      .prepare("UPDATE replica_state SET checkpoint=?,materialized=? WHERE id='main'")
      .run(
        Buffer.from(encodeReplicaCheckpoint(checkpoint)),
        Buffer.from(canonicalJson(materialized))
      );
    original.driver.db.exec("DELETE FROM replica_rows");
  })();
  original.close();
  const reopened = await peer(undefined, filename, actor);
  owned.push(reopened);
  expect(visible(reopened)).toEqual(before);
  expect(reopened.checkpoint()).toEqual(checkpoint);
  expect(reopened.frames()).toHaveLength(1);
  expect(reopened.driver.db.prepare("SELECT count(*) AS n FROM replica_outbox").get()).toEqual({
    n: 1n,
  });
  const bytes = new TextEncoder().encode("not a replica frame");
  expect(await reopened.receive(bytes)).toBe("invalid");
  expect(visible(reopened)).toEqual(before);
});

it("原始 BLOB 与大整数跨设备保真，失败的写入不留下发件记录", async () => {
  const [left, right] = await pair();
  expect(() =>
    left.write(db => {
      db.prepare("INSERT INTO opaque(bits,wide) VALUES(?,?)").run(
        Buffer.from([0, 255]),
        9223372036854775806n
      );
      throw new Error("abort");
    })
  ).toThrow("abort");
  expect(left.frames()).toHaveLength(0);
  left.write(db =>
    db
      .prepare("INSERT INTO opaque(bits,wide,real_value,nullable) VALUES(?,?,?,NULL)")
      .run(Buffer.from([0, 255]), 9223372036854775806n, 1.25)
  );
  await exchange(left, right);
  expect(right.driver.db.prepare("SELECT bits,wide,real_value,nullable FROM opaque").get()).toEqual(
    { bits: Buffer.from([0, 255]), wide: 9223372036854775806n, real_value: 1.25, nullable: null }
  );
});

it("初次检查点中断后保留分页并恢复，引用重映射和二进制值完整，未就绪库不能误作新库", async () => {
  const source = await peer(undefined, ":memory:", undefined, {
    initialize: db => {
      db.prepare("INSERT INTO folders(id,title)VALUES(42,'基线分组')").run();
      db.prepare("INSERT INTO notes(id,folder_id,title,body)VALUES(42,42,'基线正文','保留')").run();
      db.prepare("INSERT INTO links VALUES(42,'链接',1)").run();
      db.prepare("INSERT INTO opaque(bits,wide)VALUES(?,?)").run(
        Buffer.from([0, 255]),
        9223372036854775806n
      );
    },
  });
  owned.push(source);
  const directory = mkdtempSync(join(tmpdir(), "tau-replica-bootstrap-")),
    filename = join(directory, "main.db"),
    actor = randomUUID();
  directories.push(directory);
  const snapshot = source.checkpointSource();
  const interrupted = {
    ...snapshot,
    pages: (async function* () {
      for await (const page of snapshot.pages) {
        yield page.slice(0, 1);
        throw new Error("模拟传输中断");
      }
    })(),
  };
  await expect(peer(interrupted, filename, actor)).rejects.toThrow("模拟传输中断");
  const inspect = new Database(filename, { nativeBinding: binding });
  try {
    expect(inspect.prepare("SELECT count(*) FROM replica_rows").pluck().get()).toBe(1);
    expect(inspect.prepare("SELECT count(*) FROM folders").pluck().get()).toBe(0);
    expect(inspect.prepare("SELECT count(*) FROM replica_state").pluck().get()).toBe(0);
  } finally {
    inspect.close();
  }
  await expect(peer(undefined, filename, actor)).rejects.toThrow("初始化尚未完成");
  const target = await peer(source.checkpointSource(), filename, actor);
  owned.push(target);
  expect(visible(target)).toEqual(visible(source));
  expect(
    target.driver.db
      .prepare("SELECT n.title,f.title AS parent FROM notes n JOIN folders f ON f.id=n.folder_id")
      .all()
  ).toEqual([{ title: "基线正文", parent: "基线分组" }]);
  expect(
    target.driver.db.prepare("SELECT n.title FROM links l JOIN notes n ON n.id=l.note_id").all()
  ).toEqual([{ title: "基线正文" }]);
  expect(target.driver.db.prepare("SELECT bits,wide FROM opaque").get()).toEqual({
    bits: Buffer.from([0, 255]),
    wide: 9223372036854775806n,
  });
});

it("旧表声明隐式引用后同号对象不会串联，空引用保留，缺失目标使本机事务回滚", async () => {
  const make = async (checkpoint?: ReplicaCheckpoint) => {
    const store = await peer(checkpoint, ":memory:", undefined, {
      initialize: db => {
        db.exec(
          "CREATE TABLE IF NOT EXISTS favorites(id INTEGER PRIMARY KEY AUTOINCREMENT,note_id INTEGER NOT NULL DEFAULT 0,caption TEXT NOT NULL)"
        );
      },
      policies: {
        ...policies,
        favorites: {
          references: [
            {
              columns: ["note_id"],
              targetTable: "notes",
              targetColumns: ["id"],
              emptyValues: [[{ kind: "integer", value: "0" }]],
            },
          ],
        },
      },
    });
    owned.push(store);
    return store;
  };
  const left = await make(),
    right = await make(left.checkpoint());
  left.write(db => {
    db.prepare("INSERT INTO notes(id,title,body)VALUES(42,'来源正文','内容')").run();
    db.prepare("INSERT INTO favorites(id,note_id,caption)VALUES(42,42,'来源收藏')").run();
  });
  right.write(db => {
    db.prepare("INSERT INTO notes(id,title,body)VALUES(42,'另一正文','内容')").run();
    db.prepare("INSERT INTO favorites(id,note_id,caption)VALUES(42,0,'空引用')").run();
  });
  await exchange(left, right);
  await exchange(right, left);
  for (const store of [left, right]) {
    expect(
      store.driver.db
        .prepare(
          "SELECT n.title FROM favorites f JOIN notes n ON n.id=f.note_id WHERE f.caption='来源收藏'"
        )
        .all()
    ).toEqual([{ title: "来源正文" }]);
    expect(
      store.driver.db.prepare("SELECT note_id FROM favorites WHERE caption='空引用'").pluck().get()
    ).toBe(0n);
  }
  const before = left.frames().length;
  expect(() =>
    left.write(db => db.prepare("INSERT INTO favorites(note_id,caption)VALUES(99999,'无效')").run())
  ).toThrow("目标不存在");
  expect(
    left.driver.db.prepare("SELECT count(*) FROM favorites WHERE caption='无效'").pluck().get()
  ).toBe(0n);
  expect(left.frames()).toHaveLength(before);
});

it("同一业务行的本机字段不进入基线或增量，接收修改保留本机值", async () => {
  const make = async (checkpoint?: ReplicaCheckpoint) => {
    const store = await peer(checkpoint, ":memory:", undefined, {
      initialize: db => {
        db.exec("ALTER TABLE notes ADD COLUMN device_key TEXT NOT NULL DEFAULT ''");
        if (!checkpoint)
          db.prepare(
            "INSERT INTO notes(id,title,body,device_key)VALUES(42,'基线正文','原文','来源设备私有值')"
          ).run();
      },
      policies: {
        ...policies,
        notes: { ...policies.notes, columnScopes: { device_key: "local" } },
      },
    });
    owned.push(store);
    return store;
  };
  const left = await make(),
    right = await make(left.checkpoint());
  expect(right.driver.db.prepare("SELECT device_key FROM notes").pluck().get()).toBe("");
  right.write(db => db.prepare("UPDATE notes SET device_key='接收设备私有值'").run());
  expect(right.frames()).toHaveLength(0);
  left.write(db => db.prepare("UPDATE notes SET body='远端修改'").run());
  await exchange(left, right);
  expect(right.driver.db.prepare("SELECT body,device_key FROM notes").get()).toEqual({
    body: "远端修改",
    device_key: "接收设备私有值",
  });
  expect(left.driver.db.prepare("SELECT device_key FROM notes").pluck().get()).toBe(
    "来源设备私有值"
  );
  expect(
    canonicalJson({
      checkpoint: left.checkpoint(),
      frames: left.frames().map(bytes => new TextDecoder().decode(bytes)),
    })
  ).not.toContain("来源设备私有值");
});

it("历史引用的目标缺失时保持未解析地址，不串到另一设备同号对象，也不被之后自动编号复用", async () => {
  const make = async (checkpoint?: ReplicaCheckpoint) => {
    const store = await peer(checkpoint, ":memory:", undefined, {
      initialize: db => {
        db.exec(
          "CREATE TABLE history_entries(id INTEGER PRIMARY KEY AUTOINCREMENT,note_id INTEGER NOT NULL,label TEXT NOT NULL)"
        );
      },
      policies: {
        ...policies,
        history_entries: {
          references: [
            { columns: ["note_id"], targetTable: "notes", targetColumns: ["id"], required: false },
          ],
        },
      },
    });
    owned.push(store);
    return store;
  };
  const left = await make(),
    right = await make(left.checkpoint());
  left.write(db =>
    db.prepare("INSERT INTO history_entries(note_id,label)VALUES(42,'已删除对象的历史')").run()
  );
  right.write(db =>
    db.prepare("INSERT INTO notes(id,title,body)VALUES(42,'另一个对象','不能串联')").run()
  );
  await exchange(left, right);
  expect(
    right.driver.db
      .prepare("SELECT count(*) FROM history_entries h JOIN notes n ON n.id=h.note_id")
      .pluck()
      .get()
  ).toBe(0n);
  const reserved = right.driver.db
    .prepare("SELECT note_id FROM history_entries")
    .pluck()
    .get() as bigint;
  expect(reserved).not.toBe(42n);
  right.write(db => db.prepare("INSERT INTO notes(title,body)VALUES('后续新增','新文')").run());
  expect(
    right.driver.db.prepare("SELECT id FROM notes WHERE title='后续新增'").pluck().get()
  ).toBeGreaterThan(reserved);
  expect(right.outcomes().every(outcome => outcome.status === "applied")).toBe(true);
});

it("同一编号按判别类型引用不同实体，接收后各指向正确对象，类型与地址作为原子组切换", async () => {
  const make = async (checkpoint?: ReplicaCheckpoint) => {
    const store = await peer(checkpoint, ":memory:", undefined, {
      initialize: db => {
        db.exec(
          "CREATE TABLE links_by_kind(id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL,target_id INTEGER NOT NULL,label TEXT NOT NULL)"
        );
      },
      policies: {
        ...policies,
        links_by_kind: {
          references: [
            {
              columns: ["target_id"],
              targetTable: "notes",
              targetColumns: ["id"],
              discriminator: "kind",
              variants: { note: "notes", folder: "folders" },
            },
          ],
        },
      },
    });
    owned.push(store);
    return store;
  };
  const left = await make(),
    right = await make(left.checkpoint());
  left.write(db => {
    db.prepare("INSERT INTO notes(id,title,body)VALUES(42,'原正文','原文')").run();
    db.prepare("INSERT INTO folders(id,title)VALUES(42,'原分组')").run();
    db.prepare(
      "INSERT INTO links_by_kind(kind,target_id,label)VALUES('note',42,'正文链接'),('folder',42,'分组链接')"
    ).run();
  });
  right.write(db =>
    db.prepare("INSERT INTO notes(id,title,body)VALUES(42,'无关正文','另一份')").run()
  );
  await exchange(left, right);
  expect(
    right.driver.db
      .prepare(
        "SELECT n.title FROM links_by_kind l JOIN notes n ON n.id=l.target_id WHERE l.kind='note'"
      )
      .pluck()
      .get()
  ).toBe("原正文");
  expect(
    right.driver.db
      .prepare(
        "SELECT f.title FROM links_by_kind l JOIN folders f ON f.id=l.target_id WHERE l.kind='folder'"
      )
      .pluck()
      .get()
  ).toBe("原分组");
  expect(() => left.write(db => db.prepare("DELETE FROM folders WHERE id=42").run())).toThrow(
    "目标不存在"
  );
  left.write(db =>
    db.prepare("UPDATE links_by_kind SET kind='folder',target_id=42 WHERE label='正文链接'").run()
  );
  await exchange(left, right);
  expect(
    right.driver.db
      .prepare(
        "SELECT f.title FROM links_by_kind l JOIN folders f ON f.id=l.target_id WHERE l.label='正文链接'"
      )
      .pluck()
      .get()
  ).toBe("原分组");
});
