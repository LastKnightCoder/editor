// @vitest-environment node
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import schema from "@tau/db-schema/schema/main.sql?raw";
import linkedTags from "@tau/db-schema/schema/main/92_linked_tags.sql?raw";

let db: Database.Database;
let directory: string;
let path: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "tau-linked-tags-"));
  path = join(directory, "main.db");
  db = new Database(path);
  db.exec(schema);
});
afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

const body = () =>
  Number(
    db
      .prepare("INSERT INTO contents(create_time,update_time,content,ref_count) VALUES(1,1,'[]',1)")
      .run().lastInsertRowid
  );
const card = (contentId: number, tags: string[]) =>
  Number(
    db
      .prepare("INSERT INTO cards(create_time,update_time,content_id,tags) VALUES(1,1,?,?)")
      .run(contentId, JSON.stringify(tags)).lastInsertRowid
  );
const article = (contentId: number, tags: string[]) =>
  Number(
    db
      .prepare(
        "INSERT INTO articles(title,create_time,update_time,content_id,tags) VALUES('原文章',1,1,?,?)"
      )
      .run(contentId, JSON.stringify(tags)).lastInsertRowid
  );
const document = (contentId: number, tags: string[], boardId?: number) =>
  Number(
    db
      .prepare(
        "INSERT INTO project_item(title,create_time,update_time,content_id,tags,children,parents,projects,project_item_type,ref_type,ref_id) VALUES('关联文档',1,1,?,?,'[]','[]','[]',?,?,?)"
      )
      .run(
        contentId,
        JSON.stringify(tags),
        boardId ? "white-board" : "document",
        boardId ? "white-board" : "",
        boardId ?? 0
      ).lastInsertRowid
  );
const board = (tags: string[]) =>
  Number(
    db
      .prepare(
        "INSERT INTO white_boards(title,description,create_time,update_time,tags,white_board_content_ids) VALUES('白板','',1,1,?,'[]')"
      )
      .run(JSON.stringify(tags)).lastInsertRowid
  );
const read = (table: string, id: number) =>
  JSON.parse(
    (db.prepare(`SELECT tags FROM ${table} WHERE id=?`).get(id) as { tags: string }).tags
  ) as string[];
const write = (table: string, id: number, tags: string[]) =>
  db
    .prepare(`UPDATE ${table} SET tags=?,update_time=update_time+1 WHERE id=?`)
    .run(JSON.stringify(tags), id);
const state = () =>
  ["cards", "articles", "project_item", "white_boards", "contents", "operation"].map(table =>
    db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()
  );
const check = (owners: [string, number][], tags: string[]) => {
  for (const [table, id] of owners) expect(read(table, id)).toEqual(tags);
};

it("首次共用正文合并标签，从任意一处增删、排序或清空后其余入口一致，独立正文不受影响", () => {
  const content = body();
  const c = card(content, ["学习", "共同"]);
  const a = article(content, ["文章", "共同"]);
  const p = document(content, ["项目"]);
  const separate = card(body(), ["独立"]);
  const owners: [string, number][] = [
    ["cards", c],
    ["articles", a],
    ["project_item", p],
  ];
  for (const [table, id] of owners)
    expect(new Set(read(table, id))).toEqual(new Set(["学习", "共同", "文章", "项目"]));
  for (const [table, id] of owners) {
    write(table, id, ["更新", table]);
    check(owners, ["更新", table]);
    write(table, id, [table, "更新"]);
    check(owners, [table, "更新"]);
    write(table, id, []);
    check(owners, []);
  }
  expect(read("cards", separate)).toEqual(["独立"]);
});

it("关联白板合并原标签和挂载标签，双向更新只影响同一块白板", () => {
  const b = board(["白板标签"]);
  const first = document(0, ["项目标签"], b);
  const second = document(0, [], b);
  const other = board(["其他白板"]);
  const unrelated = document(0, ["独立文档"]);
  const owners: [string, number][] = [
    ["white_boards", b],
    ["project_item", first],
    ["project_item", second],
  ];
  check(owners, ["白板标签", "项目标签"]);
  for (const [table, id] of owners) {
    write(table, id, ["同步", String(id)]);
    check(owners, ["同步", String(id)]);
  }
  write("project_item", first, []);
  check(owners, []);
  expect(read("white_boards", other)).toEqual(["其他白板"]);
  expect(read("project_item", unrelated)).toEqual(["独立文档"]);
});

it("正文身份切换先合并新关联组，后续改动不串回旧正文，零编号记录保持独立", () => {
  const first = body(),
    next = body();
  const old = card(first, ["旧正文"]);
  const moving = article(first, ["文章"]);
  const target = card(next, ["目标"]);
  db.prepare("UPDATE articles SET content_id=? WHERE id=?").run(next, moving);
  expect(new Set(read("articles", moving))).toEqual(new Set(["旧正文", "文章", "目标"]));
  write("articles", moving, ["新组"]);
  expect(read("cards", target)).toEqual(["新组"]);
  expect(read("cards", old)).toEqual(["旧正文", "文章"]);
  const zeroA = card(0, ["零一"]),
    zeroB = card(0, ["零二"]);
  write("cards", zeroA, []);
  expect(read("cards", zeroB)).toEqual(["零二"]);
});

it("关联组内写入失败时标签和操作流水整体回滚，解除故障可安全重试", () => {
  const content = body();
  const c = card(content, ["原标签"]);
  const a = article(content, []);
  document(content, []);
  const before = state();
  db.exec(
    "CREATE TEMP TRIGGER fail_tags BEFORE UPDATE OF tags ON articles BEGIN SELECT RAISE(ABORT,'标签写入中断'); END"
  );
  expect(() => write("cards", c, ["新标签"])).toThrow("标签写入中断");
  expect(state()).toEqual(before);
  db.exec("DROP TRIGGER fail_tags");
  write("cards", c, ["新标签"]);
  expect(read("articles", a)).toEqual(["新标签"]);
});

it("旧库首次升级合并已有标签且不改正文，重开和再次初始化不重复写入", () => {
  db.close();
  rmSync(path);
  db = new Database(path);
  if (!schema.includes(linkedTags.trim())) throw new Error("共享 Schema 未包含标签规则");
  db.exec(schema.replace(linkedTags.trim(), ""));
  const content = body();
  const c = card(content, ["卡片旧标签"]);
  const a = article(content, ["文章旧标签"]);
  const p = document(content, ["文档旧标签"]);
  const b = board(["白板旧标签"]);
  const ref = document(0, ["挂载旧标签"], b);
  const independent = card(body(), ["不动", "不动"]);
  const malformed = card(content, []);
  db.prepare("UPDATE cards SET tags=? WHERE id=?").run('{"legacy":"原始数据保留"}', malformed);
  const contents = db.prepare("SELECT * FROM contents ORDER BY id").all();
  db.transaction(() => db.exec(linkedTags))();
  const expected = new Set(["卡片旧标签", "文章旧标签", "文档旧标签"]);
  for (const [table, id] of [
    ["cards", c],
    ["articles", a],
    ["project_item", p],
  ] as const)
    expect(new Set(read(table, id))).toEqual(expected);
  check(
    [
      ["white_boards", b],
      ["project_item", ref],
    ],
    ["白板旧标签", "挂载旧标签"]
  );
  expect(read("cards", independent)).toEqual(["不动", "不动"]);
  expect(db.prepare("SELECT tags FROM cards WHERE id=?").pluck().get(malformed)).toBe(
    '{"legacy":"原始数据保留"}'
  );
  expect(db.prepare("SELECT * FROM contents ORDER BY id").all()).toEqual(contents);
  const after = state();
  db.close();
  db = new Database(path);
  db.transaction(() => db.exec(linkedTags))();
  expect(state()).toEqual(after);
});

it.runIf(process.env.TAU_LINKED_TAG_STRESS === "1").each([17, 913])(
  "大量关联组在混合修改、失败重试和磁盘重开后保持标签隔离（种子 %i）",
  seed => {
    let random = seed;
    const pick = (n: number) => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return Math.floor((random / 0x100000000) * n);
    };
    const groups: { owners: [string, number][]; tags: string[] }[] = [];
    db.transaction(() => {
      for (let i = 0; i < 100; i++) {
        const content = body();
        const owners: [string, number][] = [
          ["cards", card(content, ["初始"])],
          ["articles", article(content, [])],
        ];
        for (let j = 0; j < (i === 0 ? 1000 : 10); j++)
          owners.push(["project_item", document(content, [])]);
        groups.push({ owners, tags: ["初始"] });
      }
      for (let i = 0; i < 40; i++) {
        const b = board(["初始"]);
        const owners: [string, number][] = [["white_boards", b]];
        for (let j = 0; j < 8; j++) owners.push(["project_item", document(0, [], b)]);
        groups.push({ owners, tags: ["初始"] });
      }
    })();
    const start = performance.now();
    for (let round = 0; round < 800; round++) {
      const group = groups[pick(groups.length)];
      const [table, id] = group.owners[pick(group.owners.length)];
      const tags = round % 9 ? [`种子${seed}`, `轮次${round}`] : [];
      if (round % 37 === 0) {
        expect(() =>
          db.transaction(() => {
            write(table, id, ["未提交"]);
            throw new Error("中断");
          })()
        ).toThrow("中断");
        check(group.owners, group.tags);
      }
      write(table, id, tags);
      group.tags = tags;
      check(group.owners, tags);
      if (round % 100 === 99) {
        db.close();
        db = new Database(path);
        for (const item of groups) check(item.owners, item.tags);
      }
    }
    for (const group of groups) check(group.owners, group.tags);
    console.info(
      "[linked-tags-stress]",
      JSON.stringify({
        seed,
        groups: groups.length,
        owners: groups.reduce((n, g) => n + g.owners.length, 0),
        writes: 800,
        elapsedMs: Math.round(performance.now() - start),
        integrity: db.pragma("integrity_check", { simple: true }),
      })
    );
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
  },
  120000
);
