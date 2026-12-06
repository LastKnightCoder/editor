/**
 * 创作模式素材板（主库 compose_boards）：一份正文一页白板画布。
 *
 * 只建 white_board_contents 一页、不建 white_boards 行，所以不出现在任何白板列表（同项目白板条目）。
 * 按 contents.id 绑定：共用正文的身份（文章、项目文档…）共享同一块，正文释放后继续保留。
 * 正文已不存在的孤儿素材板在连库时对账清理。
 */

import type Database from "better-sqlite3";
import { isContentEntityReference } from "@tau/db-schema/content-identities";
import { reportStoredJsonFailure } from "../../utils/stored-json";
import type { ComposeBoard, ComposeBoardSummary } from "@/types/compose";
import { ContentIdentityTable } from "./content-identity";
import WhiteboardContentTable from "./white-board-content";

interface RawRow {
  content_id: number;
  page_id: number;
  intent: string;
  dismissed: string;
  create_time: number;
  update_time: number;
}

interface BoardNode {
  type?: string;
  entityRef?: { kind: string; id: number };
  entity?: unknown;
  children?: unknown;
}

const PAGE_NAME = "创作白板";
const EMPTY_PAGE = {
  children: [],
  viewPort: { zoom: 1, minX: 0, minY: 0, width: 0, height: 0 },
  selection: { selectArea: null, selectedElements: [] },
  presentationSequences: [],
};

function parseDismissed(raw: string, contentId?: number): string[] {
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value.filter(item => typeof item === "string") : [];
  } catch (error) {
    reportStoredJsonFailure("compose_boards.dismissed", error, contentId);
    return [];
  }
}

const toBoard = (row: RawRow): ComposeBoard => ({
  contentId: row.content_id,
  pageId: row.page_id,
  intent: row.intent,
  dismissed: parseDismissed(row.dismissed, row.content_id),
  createTime: row.create_time,
  updateTime: row.update_time,
});

const contentIdOf = (raw: unknown) => {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("正文 id 无效");
  return id;
};

export default class ComposeBoardTable {
  static getListenEvents() {
    return {
      "compose-board:get": this.get.bind(this),
      "compose-board:ensure": this.ensure.bind(this),
      "compose-board:set-intent": this.setIntent.bind(this),
      "compose-board:dismiss": this.dismiss.bind(this),
      "compose-board:summary": this.summary.bind(this),
    } as const;
  }

  static get(db: Database.Database, contentId: number): ComposeBoard | null {
    const row = db
      .prepare(`SELECT * FROM compose_boards WHERE content_id = ?`)
      .get(contentIdOf(contentId)) as RawRow | undefined;
    return row ? toBoard(row) : null;
  }

  /** 第一次进入创作模式时建板；已有则原样返回（意图不覆盖） */
  static ensure(db: Database.Database, contentId: number, intent = ""): ComposeBoard {
    const id = contentIdOf(contentId);
    const existing = this.get(db, id);
    if (existing) return existing;
    if (!db.prepare(`SELECT 1 FROM content_snapshots WHERE id = ?`).get(id))
      throw new Error("正文不存在");
    const page = WhiteboardContentTable.createWhiteboardContent(db, {
      name: PAGE_NAME,
      imgUrl: "",
      data: EMPTY_PAGE as never,
    });
    const now = Date.now();
    db.prepare(
      `INSERT INTO compose_boards (content_id, page_id, intent, dismissed, create_time, update_time)
       VALUES (?, ?, ?, '[]', ?, ?)`
    ).run(id, page.id, String(intent ?? "").trim(), now, now);
    const created = this.get(db, id);
    if (!created) throw new Error("创作板写入后读取失败");
    return created;
  }

  static setIntent(db: Database.Database, contentId: number, intent: string): ComposeBoard | null {
    db.prepare(`UPDATE compose_boards SET intent = ?, update_time = ? WHERE content_id = ?`).run(
      String(intent ?? "").trim(),
      Date.now(),
      contentIdOf(contentId)
    );
    return this.get(db, contentId);
  }

  /** 记下用户移走的召集资料；重复的只记一次 */
  static dismiss(db: Database.Database, contentId: number, keys: string[]): ComposeBoard | null {
    const board = this.get(db, contentId);
    if (!board) return null;
    const next = [...new Set([...board.dismissed, ...keys.filter(key => typeof key === "string")])];
    db.prepare(`UPDATE compose_boards SET dismissed = ?, update_time = ? WHERE content_id = ?`).run(
      JSON.stringify(next),
      Date.now(),
      board.contentId
    );
    return this.get(db, contentId);
  }

  /** 素材板上有几份资料（文档卡按实体去重，含 frame 里的）；没有素材板为 null */
  static summary(db: Database.Database, contentId: number): ComposeBoardSummary | null {
    const row = db
      .prepare(
        `SELECT w.data FROM compose_boards c JOIN white_board_contents w ON w.id = c.page_id
         WHERE c.content_id = ?`
      )
      .get(contentIdOf(contentId)) as { data: string } | undefined;
    if (!row) return null;
    const keys = new Set<string>();
    const visit = (elements: unknown) => {
      if (!Array.isArray(elements)) return;
      for (const element of elements as BoardNode[]) {
        if (element?.type === "document") {
          const ref = element.entityRef;
          if (ref) {
            keys.add(`${ref.kind}:${ref.id}`);
          } else if (isContentEntityReference(element.entity)) {
            const localId = ContentIdentityTable.resolve(db, element.entity);
            keys.add(
              localId !== null
                ? `${element.entity.kind}:${localId}`
                : `${element.entity.sourceId}:${element.entity.kind}:${element.entity.entityId}`
            );
          }
        }
        visit(element?.children);
      }
    };
    let parsed: { children?: unknown; recovery?: unknown } | null = null;
    try {
      parsed = JSON.parse(row.data) as { children?: unknown; recovery?: unknown };
    } catch {
      // 画布数据损坏：按空板算
      return { documents: 0 };
    }
    visit(parsed?.children);
    visit(parsed?.recovery);
    return { documents: keys.size };
  }

  /** 正文删除（引用归零）时释放素材板：删绑定并对页减计数（启动时清理，撤销可恢复） */
  static releaseContent(db: Database.Database, contentId: number): void {
    const row = db
      .prepare(`SELECT page_id FROM compose_boards WHERE content_id = ?`)
      .get(contentId) as { page_id: number } | undefined;
    if (!row) return;
    db.prepare(`DELETE FROM compose_boards WHERE content_id = ?`).run(contentId);
    WhiteboardContentTable.deleteWhiteboard(db, row.page_id);
  }

  /** 页 id → 绑定的正文；脉络「被使用」归属素材板用 */
  static contentIdsOfPages(db: Database.Database, pageIds: number[]): Map<number, number> {
    if (pageIds.length === 0) return new Map();
    const rows = db
      .prepare(
        `SELECT content_id, page_id FROM compose_boards WHERE page_id IN (${pageIds.map(() => "?").join(",")})`
      )
      .all(...pageIds) as Array<{ content_id: number; page_id: number }>;
    return new Map(rows.map(row => [row.page_id, row.content_id]));
  }

  /** 正文已不存在的绑定（旧端删除正文时没有释放）：一并释放 */
  static removeOrphans(db: Database.Database): number {
    const orphans = db
      .prepare(
        `SELECT content_id FROM compose_boards WHERE content_id NOT IN (SELECT id FROM content_snapshots)`
      )
      .all() as Array<{ content_id: number }>;
    if (orphans.length === 0) return 0;
    db.transaction(() => {
      for (const { content_id } of orphans) this.releaseContent(db, content_id);
    })();
    return orphans.length;
  }
}
