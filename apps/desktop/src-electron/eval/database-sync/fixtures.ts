import { DatabaseSync } from "./native";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Replica } from "./replica";

export const fixtureSql = `
CREATE TABLE records(id TEXT PRIMARY KEY NOT NULL,title TEXT NOT NULL UNIQUE,done INTEGER NOT NULL DEFAULT 0,payload BLOB,amount INTEGER,optional TEXT);
CREATE TABLE bundles(id TEXT PRIMARY KEY NOT NULL,label TEXT NOT NULL);
CREATE TABLE links(bundle_id TEXT NOT NULL,record_id TEXT NOT NULL,PRIMARY KEY(bundle_id,record_id),FOREIGN KEY(bundle_id) REFERENCES bundles(id) DEFERRABLE INITIALLY DEFERRED,FOREIGN KEY(record_id) REFERENCES records(id) DEFERRABLE INITIALLY DEFERRED);
CREATE TABLE totals(id INTEGER PRIMARY KEY,total INTEGER NOT NULL);
INSERT INTO totals VALUES(1,0);
CREATE TRIGGER records_insert AFTER INSERT ON records BEGIN UPDATE totals SET total=total+1 WHERE id=1; END;
CREATE TRIGGER records_delete AFTER DELETE ON records BEGIN UPDATE totals SET total=total-1 WHERE id=1; END;
INSERT INTO records(id,title) VALUES('base','原有条目');
`;
export const migration = `ALTER TABLE records ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal'; CREATE TABLE additions(key TEXT PRIMARY KEY NOT NULL,value TEXT NOT NULL);`;
export const output = resolve(process.cwd(), "../../output/database-sync-spike");
export class Evidence {
  readonly rows: { name: string; outcome: "verified" | "observed-gap"; detail: unknown }[] = [];
  constructor(readonly file: string) {}
  record(name: string, outcome: "verified" | "observed-gap", detail: unknown) {
    this.rows.push({ name, outcome, detail });
  }
  save() {
    mkdirSync(output, { recursive: true });
    writeFileSync(
      join(output, this.file),
      JSON.stringify({ runtime: process.version, observations: this.rows }, null, 2)
    );
  }
}
export function createFixture(sql = fixtureSql) {
  const root = mkdtempSync(join(tmpdir(), "tau-generic-db-spike-"));
  const seed = join(root, "seed.db"),
    pathA = join(root, "a.db"),
    pathB = join(root, "b.db");
  const db = new DatabaseSync(seed);
  db.exec(sql);
  db.close();
  copyFileSync(seed, pathA);
  copyFileSync(seed, pathB);
  const identity = { library: "shared-library" };
  const a = new Replica(pathA, { ...identity, device: "a" }),
    b = new Replica(pathB, { ...identity, device: "b" });
  return {
    root,
    pathA,
    pathB,
    a,
    b,
    cleanup: () => {
      a.close();
      b.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
export function required<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new Error("实验缺少必需值");
  return value;
}
export function forward(source: Replica, target: Replica, bytes: Uint8Array) {
  const reply = target.receiveBytes(bytes);
  source.acknowledge(reply);
  return JSON.parse(Buffer.from(reply).toString("utf8")) as { applied: boolean; code: string };
}
