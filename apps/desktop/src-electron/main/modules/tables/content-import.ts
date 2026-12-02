import type Database from "better-sqlite3";
import type {
  ImportCreateRequest,
  ImportDocumentReceipt,
  ImportObjectReceipt,
} from "@/commands/contracts/content-import";
import { EProjectItemType } from "@/types/project";
import ArticleTable from "./article";
import CardTable from "./card";
import ProjectTable from "./project";
import DatabaseItemTable from "./database-item";
import ContentTable from "./content";
import { writeContentImportOrigin } from "./content-import-origin";
import { ContentDocumentTable } from "./content-document";
import { ContentIdentityTable } from "./content-identity";
import {
  openImportTable,
  appendImportRows,
  closeImportTable,
  getImportTable,
} from "../../services/import-table-stage";
import { asynchronousDatabaseCommand } from "../database-command";
import { importHistory } from "../../services/import-history";

const entityTables = {
  article: "articles",
  card: "cards",
  project: "project",
  "project-item": "project_item",
  database: "database_item",
} as const;

export default class ContentImportTable {
  static getListenEvents() {
    return {
      "content-import:identity": this.identity.bind(this),
      "content-import:create": asynchronousDatabaseCommand(
        async (db: Database.Database, input: ImportCreateRequest) => {
          const runId = input.runId;
          if (!runId) throw new Error("缺少导入运行身份");
          importHistory(db).assert(runId, this.identity(db));
          return db.transaction(() => {
            const receipt = this.create(db, input);
            importHistory(db).add(runId, receipt);
            return receipt;
          })();
        }
      ),
      "content-import:create-project": asynchronousDatabaseCommand(
        async (db: Database.Database, title: string, runId: string) => {
          importHistory(db).assert(runId, this.identity(db));
          return db.transaction(() => {
            const receipt = this.createProject(db, title);
            importHistory(db).add(runId, receipt);
            return receipt;
          })();
        }
      ),
      "content-import:table-open": openImportTable,
      "content-import:table-rows": appendImportRows,
      "content-import:table-close": closeImportTable,
      "content-import:table-finish": asynchronousDatabaseCommand(
        async (db: Database.Database, id: string, runId: string) => {
          if (!runId) throw new Error("缺少导入运行身份");
          return this.finishTable(db, id, runId);
        }
      ),
      "content-import:history-begin": (db: Database.Database, runId: string) =>
        importHistory(db).begin(runId, this.identity(db)),
      "content-import:history-page": (db: Database.Database, runId: string, after: number) =>
        importHistory(db).page(runId, this.identity(db), after),
      "content-import:history-count": (db: Database.Database, runId: string) =>
        importHistory(db).count(runId, this.identity(db)),
      "content-import:history-undo": asynchronousDatabaseCommand(
        async (
          db: Database.Database,
          runId: string,
          entry: { id: number; receipt: ImportObjectReceipt }
        ) => {
          const receipt = importHistory(db).receipt(runId, this.identity(db), entry.id);
          this.undo(db, receipt);
          importHistory(db).remove(runId, entry.id);
        }
      ),
    };
  }

  static identity(db: Database.Database): string {
    return ContentIdentityTable.establishBaseline(db).sourceId;
  }

  private static receipt(
    db: Database.Database,
    kind: ImportObjectReceipt["kind"],
    id: number
  ): ImportObjectReceipt {
    const row = db.prepare(`SELECT create_time FROM ${entityTables[kind]} WHERE id=?`).get(id) as
      | { create_time: number }
      | undefined;
    if (!row) throw new Error("导入对象未创建");
    return { kind, id, createdAt: row.create_time, sourceId: this.identity(db) };
  }

  static create(db: Database.Database, input: ImportCreateRequest): ImportDocumentReceipt {
    return db.transaction(() => {
      let created: { id: number; contentId: number };
      const kind = input.target === "project" ? "project-item" : input.target;
      if (input.target === "article")
        created = ArticleTable.createArticle(db, {
          title: input.title,
          content: input.content,
          contracts: input.contracts,
          tags: input.tags,
          author: "",
          links: [],
          bannerBg: "",
          isTop: false,
          isDelete: false,
          count: 0,
        });
      else if (input.target === "card")
        created = CardTable.createCard(db, {
          content: input.content,
          contracts: input.contracts,
          tags: input.tags,
          count: 0,
          isTop: false,
        });
      else {
        if (input.projectId === undefined) throw new Error("缺少导入目标项目");
        if (
          input.parentItemId !== undefined &&
          !db
            .prepare(
              "SELECT 1 FROM project_item p,json_each(p.projects) j WHERE p.id=? AND j.value=?"
            )
            .get(input.parentItemId, input.projectId)
        )
          throw new Error("导入目标目录不属于所选项目");
        const item = {
          title: input.title,
          content: input.content,
          contracts: input.contracts,
          children: [],
          refType: "",
          refId: 0,
          projectItemType: EProjectItemType.Document,
          count: 0,
          whiteboardContentId: 0,
        };
        const result =
          input.parentItemId === undefined
            ? ProjectTable.addRootProjectItem(db, input.projectId, item)
            : ProjectTable.addChildProjectItem(db, input.parentItemId, item);
        if (!result?.[1]) throw new Error("目标项目目录不存在");
        created = result[1];
      }
      if (input.origin) writeContentImportOrigin(db, created.contentId, input.origin);
      const content = ContentTable.getContentById(db, created.contentId);
      const document = ContentDocumentTable.read(db, created.contentId);
      if (!content?.revision || !document) throw new Error("导入正文缺少提交身份");
      return {
        ...this.receipt(db, kind, created.id),
        id: created.id,
        contentId: created.contentId,
        revision: content.revision,
        documentId: document.documentId,
      };
    })();
  }

  static createProject(db: Database.Database, title: string) {
    return db.transaction(() => {
      const project = ProjectTable.createProject(db, {
        title,
        desc: [],
        children: [],
        archived: false,
        pinned: false,
      });
      return this.receipt(db, "project", project.id);
    })();
  }

  static async finishTable(
    db: Database.Database,
    id: string,
    runId?: string
  ): Promise<ImportObjectReceipt> {
    if (runId) importHistory(db).assert(runId, this.identity(db));
    const stage = getImportTable(db, id);
    db.prepare("ATTACH DATABASE ? AS tau_import_rows").run(stage.file);
    try {
      const receipt = db.transaction(() => {
        const item = DatabaseItemTable.create(db, {
          title: stage.title,
          initialTable: { headers: stage.headers, columnIds: stage.columnIds, rows: [] },
        });
        db.prepare(
          "UPDATE data_tables SET rows=(SELECT '[' || coalesce(group_concat(value,','),'') || ']' FROM tau_import_rows.rows) WHERE id=?"
        ).run(item.dataTableId);
        const receipt = this.receipt(db, "database", item.id);
        if (runId) importHistory(db).add(runId, receipt);
        return receipt;
      })();
      return receipt;
    } finally {
      db.exec("DETACH DATABASE tau_import_rows");
      closeImportTable(db, id);
    }
  }

  static undo(db: Database.Database, receipt: ImportObjectReceipt) {
    return db.transaction(() => {
      if (ContentIdentityTable.library(db)?.sourceId !== receipt.sourceId)
        throw new Error("导入记录属于另一份资料库");
      if (!Object.hasOwn(entityTables, receipt.kind)) throw new Error("无效的导入对象类型");
      const row = db
        .prepare(`SELECT create_time FROM ${entityTables[receipt.kind]} WHERE id=?`)
        .get(receipt.id) as { create_time: number } | undefined;
      if (!row) return;
      if (row.create_time !== receipt.createdAt) throw new Error("导入对象身份已变化，不能删除");
      if (
        receipt.documentId &&
        receipt.contentId &&
        ContentDocumentTable.read(db, receipt.contentId)?.documentId !== receipt.documentId
      )
        throw new Error("导入正文身份已变化，不能删除");
      if (receipt.kind === "project") ProjectTable.deleteProject(db, receipt.id);
      else if (receipt.kind === "project-item") ProjectTable.deleteProjectItem(db, receipt.id);
      else if (receipt.kind === "article") ArticleTable.deleteArticleById(db, receipt.id);
      else if (receipt.kind === "card") CardTable.deleteCard(db, receipt.id);
      else DatabaseItemTable.remove(db, receipt.id);
    })();
  }
}
