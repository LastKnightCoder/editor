import type { ResourceRuntimeHost } from "./content-resource-fixture";
import { contentResourceFixture } from "./content-resource-fixture";
import { executeDatabaseCommand } from "../../main/modules/database-command";
import CardTable from "../../main/modules/tables/card";
import ArticleTable from "../../main/modules/tables/article";
import ContentTable from "../../main/modules/tables/content";
import { ContentDocumentTable } from "../../main/modules/tables/content-document";
import type { Descendant } from "slate";

export function resourceInputFixture(
  host: ResourceRuntimeHost,
  cleanup: (() => void | Promise<void>)[]
) {
  const base = contentResourceFixture(host, cleanup, true);
  type Peer = Awaited<ReturnType<typeof base.peer>>;
  async function input(path: string) {
    const { image, paragraph } = await base.contracts();
    const content = [
      {
        type: "image" as const,
        collabId: "image",
        tauContract: image.id,
        url: path,
        untyped: path,
        children: [{ type: "formatted" as const, text: "" }],
      },
      {
        type: "paragraph" as const,
        collabId: "paragraph",
        tauContract: paragraph.id,
        children: [{ type: "formatted" as const, text: "冷写共同正文" }],
      },
    ];
    return {
      content,
      contracts: { [image.id]: image.contract, [paragraph.id]: paragraph.contract },
      count: 0,
      tags: [],
      isTop: false,
    };
  }
  async function create(side: Peer, path: string, kind: "card" | "article" = "card") {
    host.directory = side.directory;
    const body = await input(path);
    const created =
      kind === "card"
        ? await executeDatabaseCommand(
            side.db,
            CardTable.getListenEvents()["create-card"],
            side.db,
            body
          )
        : await executeDatabaseCommand(
            side.db,
            ArticleTable.getListenEvents()["create-article"],
            side.db,
            {
              ...body,
              title: "冷写文章",
              author: "",
              links: [],
              bannerBg: "",
              bannerPosition: "center",
              isDelete: false,
            }
          );
    return {
      kind,
      id: created.id,
      contentId: created.contentId,
      document: base.documentId(side, created.contentId),
    };
  }
  function stored(side: Peer, contentId: number) {
    const value = ContentDocumentTable.read(side.db, contentId);
    if (!value) throw new Error("cold body missing");
    return value;
  }
  async function write(side: Peer, contentId: number, path: string, mark: string) {
    host.directory = side.directory;
    const current = stored(side, contentId),
      content = structuredClone(current.content);
    if (!content[0] || !content[1]) throw new Error("cold nodes missing");
    content[0].url = path;
    const leaf = content[1].children?.[0];
    if (!leaf) throw new Error("cold text missing");
    leaf.text = String(leaf.text ?? "") + mark;
    return ContentTable.writeContent(side.db, contentId, {
      content: content as Descendant[],
      contracts: current.contracts,
      expectedRevision: current.revision,
    });
  }
  async function prepareAndClose(side: Peer, contentId: number) {
    host.directory = side.directory;
    let ready = false;
    for (let page = 0; page < 8; page++) {
      const result = await side.runtime.prepareContent({ db: side.db, name: side.name }, contentId);
      if (result.status !== "prepared") throw new Error("cold preparation failed");
      if (!result.pending) {
        ready = true;
        break;
      }
    }
    if (!ready) throw new Error("cold preparation did not finish");
    const session = side.runtime.findContent(side.name, contentId);
    if (session) await side.runtime.removeSession(session);
  }
  return { ...base, input, create, stored, write, prepareAndClose };
}
