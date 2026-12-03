import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";

describe("数据库迁移对账", () => {
  it("有记录的旧数据库迁移保留提交和反馈且外键有效", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(
        readFileSync(new URL("../infra/migrations/0001_submissions.sql", import.meta.url), "utf8")
      );
      db.exec(
        "INSERT INTO publishers VALUES ('1','a',''); INSERT INTO submissions(id,publisher_id,client_request_id,status,created_at,updated_at,submitted_at) VALUES ('s','1','r','pending_review','now','now','now'); INSERT INTO submission_feedback VALUES ('f','s','1','r','author','已有意见','now')"
      );
      db.exec(
        readFileSync(
          new URL("../infra/migrations/0003_review_release.sql", import.meta.url),
          "utf8"
        )
      );
      expect(db.prepare("SELECT status FROM submissions WHERE id='s'").get()?.status).toBe(
        "pending_review"
      );
      expect(
        db.prepare("SELECT message FROM submission_feedback WHERE id='f'").get()?.message
      ).toBe("已有意见");
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      db.close();
    }
  });
  it("0008为已有发布记录回填分类与关键词", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const run = (name: string) =>
        db.exec(readFileSync(new URL(`../infra/migrations/${name}`, import.meta.url), "utf8"));
      run("0001_submissions.sql");
      run("0003_review_release.sql");
      run("0004_release_catalog.sql");
      db.exec("PRAGMA foreign_keys=OFF");
      const insert = db.prepare(
        "INSERT INTO releases(id,plugin_id,version,submission_id,package_upload_id,publisher_id,object_key,sha256,size,content_json,repository,source_commit,state,created_at) VALUES(?,'p',?,?,'u','42','k','h',1,?,'repo','c','published','t')"
      );
      insert.run("a", "1.0.0", "s1", JSON.stringify({ manifest: { categories: ["sync"] } }));
      insert.run("b", "1.1.0", "s2", JSON.stringify({ manifest: {} }));
      run("0008_release_categories.sql");
      expect(db.prepare("SELECT categories,keywords FROM releases ORDER BY id").all()).toEqual([
        { categories: '["sync"]', keywords: "[]" },
        { categories: "[]", keywords: "[]" },
      ]);
    } finally {
      db.close();
    }
  });
  it("0004为已有发布记录回填目录资料列", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const run = (name: string) =>
        db.exec(readFileSync(new URL(`../infra/migrations/${name}`, import.meta.url), "utf8"));
      run("0001_submissions.sql");
      run("0003_review_release.sql");
      db.exec("PRAGMA foreign_keys=OFF");
      db.prepare(
        "INSERT INTO releases(id,plugin_id,version,submission_id,package_upload_id,publisher_id,object_key,sha256,size,content_json,repository,source_commit,state,created_at) VALUES('r','p','1.0.0','s','u','42','k','h',1,?,'repo','c','published','t')"
      ).run(
        JSON.stringify({
          manifest: {
            name: "旧插件",
            description: "旧简介",
            minAppVersion: "0.58.0",
          },
        })
      );
      run("0004_release_catalog.sql");
      expect(db.prepare("SELECT name,description,min_app_version FROM releases").get()).toEqual({
        name: "旧插件",
        description: "旧简介",
        min_app_version: "0.58.0",
      });
    } finally {
      db.close();
    }
  });
  it("0016保留已有反馈与附件，按内部状态回填对外状态，忽略的回填为已收到", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const run = (name: string) =>
        db.exec(readFileSync(new URL(`../infra/migrations/${name}`, import.meta.url), "utf8"));
      run("0001_submissions.sql");
      for (const name of readdirSync(new URL("../infra/migrations/", import.meta.url)).sort())
        if (name > "0002" && name < "0016") run(name);
      db.exec(`PRAGMA foreign_keys=ON;
        INSERT INTO visitors(id,token_hash,created_at) VALUES('v','h','t');
        INSERT INTO app_feedback(id,visitor_id,client_request_id,kind,message,status,note,revision,created_at,updated_at) VALUES
          ('a','v','c1','bug','m1','ignored','内部',3,'2026-01-01','2026-01-05'),
          ('b','v','c2','idea','m2','doing','',1,'2026-01-02','2026-01-03'),
          ('c','v','c3','other','m3','done','',2,'2026-01-04','2026-01-06');
        INSERT INTO app_feedback_attachments VALUES('x','a','image','k','image/png',1,0);`);
      run("0016_app_feedback_replies.sql");
      expect(
        db
          .prepare(
            "SELECT id,status,note,revision,public_status,public_updated_at FROM app_feedback ORDER BY id"
          )
          .all()
      ).toEqual([
        {
          id: "a",
          status: "ignored",
          note: "内部",
          revision: 3,
          public_status: "received",
          public_updated_at: "2026-01-01",
        },
        {
          id: "b",
          status: "doing",
          note: "",
          revision: 1,
          public_status: "doing",
          public_updated_at: "2026-01-02",
        },
        {
          id: "c",
          status: "done",
          note: "",
          revision: 2,
          public_status: "done",
          public_updated_at: "2026-01-04",
        },
      ]);
      expect(
        db.prepare("SELECT id,feedback_id,reply_id,object_key FROM app_feedback_attachments").all()
      ).toEqual([{ id: "x", feedback_id: "a", reply_id: null, object_key: "k" }]);
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      db.close();
    }
  });
  it("0018扩展终态时保留提交、反馈、审核和发行，替代关系与外键仍有效", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const root = new URL("../infra/migrations/", import.meta.url);
      for (const name of readdirSync(root).sort())
        if (name.endsWith(".sql") && name < "0018" && !name.startsWith("0002"))
          db.exec(readFileSync(new URL(name, root), "utf8"));
      db.exec(`
        INSERT INTO publishers VALUES('p','author','');
        INSERT INTO plugins(id,publisher_id,repository_id,repository) VALUES('test.reader','p','repo','https://github.com/author/plugin');
        INSERT INTO uploads(id,publisher_id,status,file_name,size,sha256,created_at) VALUES('u','p','ready','p.zip',1,'hash','t');
        INSERT INTO submissions(id,publisher_id,client_request_id,status,plugin_id,plugin_version,package_upload_id,content_json,created_at,updated_at,submitted_at) VALUES
          ('old','p','old','pending_review','test.reader','1.0.0','u','{"readme":"原始说明"}','t','t','t'),
          ('new','p','new','approved','test.reader','1.1.0','u','{"readme":"新版说明"}','t','t','t');
        INSERT INTO submission_feedback VALUES('f','old','p','f','author','已有反馈','t');
        INSERT INTO submission_reviews(id,submission_id,reviewed_revision,package_upload_id,sha256,manifest_json,repository,source_commit,reviewer_id,decision,comment,created_at) VALUES('r','new',1,'u','hash','{}','repo','commit','p','approve','已有审核','t');
        INSERT INTO releases(id,plugin_id,version,submission_id,package_upload_id,publisher_id,object_key,sha256,size,content_json,repository,source_commit,state,created_at) VALUES('release','test.reader','1.1.0','new','u','p','key','hash',1,'{"manifest":{"formatVersion":1}}','repo','commit','published','t');
      `);
      const tables = [
        "submissions",
        "submission_feedback",
        "submission_reviews",
        "releases",
        "release_targets",
      ];
      const before = tables.map(table => db.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all());
      db.exec(
        `BEGIN;${readFileSync(new URL("0018_submission_supersession.sql", root), "utf8")}COMMIT;`
      );
      for (const [index, table] of tables.entries()) {
        const after = db.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all();
        expect(after).toEqual(
          table === "submissions"
            ? before[index].map(row => ({ ...row, superseded_by: null }))
            : before[index]
        );
      }
      db.exec(
        "UPDATE submissions SET status='superseded',superseded_by='new',revision=revision+1 WHERE id='old'"
      );
      expect(
        db.prepare("SELECT status,superseded_by FROM submissions WHERE id='old'").get()
      ).toEqual({ status: "superseded", superseded_by: "new" });
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
      expect(() => db.exec("DELETE FROM submissions WHERE id='new'")).toThrow();
    } finally {
      db.close();
    }
  });
  it("新库单步初始化得到当前结构，误重复初始化不会清空已有数据", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const schema = readFileSync(
        new URL("../infra/migrations/0001_submissions.sql", import.meta.url),
        "utf8"
      );
      db.exec(schema);
      const columns = db
        .prepare("PRAGMA table_info(submissions)")
        .all()
        .map(row => row.name);
      expect(columns).toContain("content_json");
      expect(columns).toContain("source_commit");
      expect(columns).not.toContain("listing_json");
      expect(
        db
          .prepare("PRAGMA table_info(uploads)")
          .all()
          .map(row => row.name)
      ).not.toContain("kind");
      expect(db.prepare("SELECT count(*) AS n FROM submission_feedback").get()?.n).toBe(0);
      db.exec(
        "INSERT INTO publishers VALUES ('1','a',''); INSERT INTO uploads(id,publisher_id,status,file_name,size,created_at) VALUES ('u','1','ready','a',1,'now')"
      );
      expect(() => db.exec(schema)).toThrow();
      expect(db.prepare("SELECT count(*) AS n FROM uploads").get()?.n).toBe(1);
    } finally {
      db.close();
    }
  });
});
