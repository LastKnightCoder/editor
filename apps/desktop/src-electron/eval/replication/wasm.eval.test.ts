// @vitest-environment node
import { expect, it } from "vitest";
import { WasmReplicaRuntime } from "@tau/database-replication/wasm";
import { ReplicaStore } from "@tau/database-replication/store";
import { ReplicaDriver } from "../../main/modules/database-replication/driver";
import { canonicalJson } from "@tau/db-schema/replication";

it("真实WASM的事务、类型、原始捕获和原生端口往返保留同一SQL观察", async () => {
  const runtime = await WasmReplicaRuntime.create(),
    wasm = runtime.open(),
    node = new ReplicaDriver({});
  const schema =
    "CREATE TABLE facts(id INTEGER PRIMARY KEY AUTOINCREMENT,label TEXT NOT NULL,bytes BLOB,wide INTEGER,real_value REAL,nullable TEXT);CREATE TABLE refs(id INTEGER PRIMARY KEY,owner INTEGER REFERENCES facts(id));";
  try {
    for (const driver of [node, wasm]) driver.db.exec(schema);
    wasm.start(["facts", "refs"]);
    wasm.db.transaction(() => {
      wasm.db
        .prepare("INSERT INTO facts(label,bytes,wide,real_value)VALUES(?,?,?,?)")
        .run("正文\0😀", Buffer.from([0, 255, 1]), 9007199254740993n, 1.25);
      wasm.db.prepare("INSERT INTO refs VALUES(1,1)").run();
      try {
        wasm.db.transaction(() => {
          wasm.db.prepare("UPDATE facts SET label='rolled back'").run();
          throw new Error("savepoint rollback");
        })();
      } catch {
        /* the outer accepted input remains */
      }
    })();
    const bytes = wasm.take();
    wasm.stop();
    expect(wasm.inspect(bytes)).toEqual(node.inspect(bytes));
    node.db.transaction(() => node.applyVerified(bytes, ["facts", "refs"]))();
    for (const table of ["facts", "refs"])
      expect(wasm.db.prepare(`SELECT * FROM ${table}`).all()).toEqual(
        node.db.prepare(`SELECT * FROM ${table}`).all()
      );
    for (const driver of [wasm, node]) {
      driver.db.exec("CREATE TABLE affinity_probe(value)");
      driver.db.prepare("INSERT INTO affinity_probe VALUES(?)").run(17);
    }
    expect(wasm.db.prepare("SELECT typeof(value) kind,value FROM affinity_probe").get()).toEqual(
      node.db.prepare("SELECT typeof(value) kind,value FROM affinity_probe").get()
    );
    const reopened = runtime.open(node.db.serialize());
    try {
      expect(reopened.db.prepare("SELECT * FROM facts").all()).toEqual(
        node.db.prepare("SELECT * FROM facts").all()
      );
    } finally {
      reopened.close();
    }
    const before = node.db.serialize();
    node.start(["facts"]);
    node.db.prepare("UPDATE facts SET label=?,nullable=? WHERE id=1").run("原生新增", "nullable");
    const delta = node.take();
    node.stop();
    wasm.db.transaction(() => wasm.applyVerified(delta, ["facts"]))();
    expect(wasm.db.prepare("SELECT * FROM facts").all()).toEqual(
      node.db.prepare("SELECT * FROM facts").all()
    );
    const difference = wasm.diff(before, ["facts"]);
    expect(node.inspect(difference)).toEqual(node.inspect(delta));
    const raw = runtime.open(),
      captured = new ReplicaDriver({});
    try {
      const contract =
        "CREATE TABLE fact(id INTEGER PRIMARY KEY);CREATE TABLE receipt(id INTEGER PRIMARY KEY,retired INTEGER);CREATE TRIGGER source_effect AFTER DELETE ON fact BEGIN UPDATE receipt SET retired=1 WHERE id=OLD.id;END;INSERT INTO fact VALUES(1);INSERT INTO receipt VALUES(1,0)";
      raw.db.exec(contract);
      captured.db.exec(contract);
      captured.start(["fact", "receipt"]);
      captured.db.prepare("DELETE FROM fact").run();
      const batch = captured.take();
      captured.stop();
      raw.db.transaction(() => raw.applyCaptured(batch))();
      expect(raw.db.prepare("SELECT retired FROM receipt").pluck().get()).toBe(1n);
      expect(() => raw.db.transaction(() => raw.applyCaptured(batch))()).toThrow();
      raw.db.exec(
        "INSERT INTO fact VALUES(2);INSERT INTO receipt VALUES(2,0);DELETE FROM fact WHERE id=2"
      );
      expect(raw.db.prepare("SELECT retired FROM receipt WHERE id=2").pluck().get()).toBe(1n);
    } finally {
      raw.close();
      captured.close();
    }
    const utf16 = new ReplicaDriver({});
    try {
      utf16.db.pragma("encoding='UTF-16le'");
      utf16.db.exec(
        "CREATE TABLE retained(id INTEGER PRIMARY KEY,label TEXT);INSERT INTO retained VALUES(1,'旧正文')"
      );
      expect(() => runtime.open(utf16.db.serialize())).toThrow("UTF-8");
      expect(utf16.db.prepare("SELECT label FROM retained").pluck().get()).toBe("旧正文");
    } finally {
      utf16.close();
    }
  } finally {
    node.close();
    wasm.close();
  }
});

it("WASM与Node共用复制引擎交换并发字段、乱序引用与删除并在映像重开后收敛", async () => {
  const runtime = await WasmReplicaRuntime.create(),
    driver = runtime.open();
  const schema =
    "CREATE TABLE facts(id INTEGER PRIMARY KEY AUTOINCREMENT,label TEXT NOT NULL,note TEXT NOT NULL);CREATE TABLE refs(id INTEGER PRIMARY KEY AUTOINCREMENT,owner INTEGER NOT NULL REFERENCES facts(id));CREATE TABLE details(owner INTEGER PRIMARY KEY REFERENCES facts(id) ON DELETE CASCADE,note TEXT NOT NULL,flag INTEGER NOT NULL DEFAULT 0);";
  driver.db.exec(schema);
  driver.db.exec(
    "INSERT INTO facts(label,note)VALUES('original','original');INSERT INTO details VALUES(1,'original',0)"
  );
  const left = await ReplicaStore.open(driver, { source: "wasm", epoch: "epoch", actor: "left" });
  const nodeDriver = new ReplicaDriver({});
  nodeDriver.db.exec(schema);
  const right = await ReplicaStore.open(
    nodeDriver,
    { source: "wasm", epoch: "epoch", actor: "right" },
    {},
    left.checkpoint()
  );
  try {
    left.write(db =>
      db.exec("UPDATE facts SET label='left edit';UPDATE details SET note='left detail'")
    );
    right.write(db => db.exec("UPDATE facts SET note='right edit';UPDATE details SET flag=1"));
    left.write(db => {
      db.prepare("INSERT INTO facts(label,note)VALUES('created','created')").run();
      const id = db.prepare("SELECT id FROM facts WHERE label='created'").pluck().get();
      db.prepare("INSERT INTO refs(owner)VALUES(?)").run(id);
      db.prepare("INSERT INTO details(owner,note)VALUES(?,'created detail')").run(id);
    });
    for (const frame of [...left.frames()].reverse()) await right.receive(frame);
    right.reconcile();
    for (const frame of [...right.frames()].reverse()) {
      await left.receive(frame);
      await left.receive(frame);
    }
    left.reconcile();
    expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
    expect(
      left.driver.db.prepare("SELECT label,note FROM facts WHERE note='right edit'").get()
    ).toEqual({ label: "left edit", note: "right edit" });
    expect(
      left.driver.db
        .prepare(
          "SELECT d.note,d.flag FROM details d JOIN facts f ON f.id=d.owner WHERE f.note='right edit'"
        )
        .get()
    ).toEqual({ note: "left detail", flag: 1n });
    right.write(db =>
      db.exec(
        "UPDATE details SET note='stale detail' WHERE owner IN(SELECT id FROM facts WHERE label='created');UPDATE facts SET note='late deleted input' WHERE label='created'"
      )
    );
    left.write(db => {
      db.prepare(
        "DELETE FROM refs WHERE owner IN(SELECT id FROM facts WHERE label='created')"
      ).run();
      db.prepare("DELETE FROM facts WHERE label='created'").run();
    });
    for (const frame of [...left.frames()].reverse()) await right.receive(frame);
    right.reconcile();
    for (const frame of [...right.frames()].reverse()) await left.receive(frame);
    left.reconcile();
    expect(canonicalJson(left.logicalRows())).toBe(canonicalJson(right.logicalRows()));
    expect(
      left.driver.db.prepare("SELECT count(*) FROM facts WHERE label='created'").pluck().get()
    ).toBe(0n);
    const image = left.driver.db.serialize();
    const reopened = await ReplicaStore.open(runtime.open(image), {
      source: "wasm",
      epoch: "epoch",
      actor: "left",
    });
    try {
      expect(canonicalJson(reopened.logicalRows())).toBe(canonicalJson(right.logicalRows()));
      expect(
        reopened.driver.db
          .prepare("SELECT d.note FROM details d JOIN facts f ON f.id=d.owner ORDER BY f.id")
          .pluck()
          .all()
      ).toEqual(["left detail"]);
    } finally {
      reopened.close();
    }
  } finally {
    left.close();
    right.close();
  }
});
