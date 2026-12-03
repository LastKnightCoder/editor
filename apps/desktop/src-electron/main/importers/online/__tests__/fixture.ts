import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { OnlineTransport, OnlineResponse } from "../http";

export const fixture = async (name: string) =>
  JSON.parse(
    await readFile(
      resolve(
        __dirname,
        "../../../../../src/importers/__tests__/fixtures/upstream/online-api",
        name
      ),
      "utf8"
    )
  );
export const response = (
  value: unknown,
  status = 200,
  headers: Record<string, string> = {}
): OnlineResponse => ({
  status,
  header: name => headers[name.toLowerCase()],
  body: (async function* () {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
    for (let offset = 0; offset < bytes.length; offset += 4096)
      yield bytes.subarray(offset, offset + 4096);
  })(),
  cancel() {},
});
export const rich = (content: string) => [
  { type: "text", plain_text: content, text: { content, link: null }, annotations: {} },
];
export const emptyList = () => ({
  object: "list",
  results: [],
  has_more: false,
  next_cursor: null,
});
export const nodes = (value: unknown, type: string): Record<string, unknown>[] => {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(child => nodes(child, type));
  const node = value as Record<string, unknown>;
  return [...(node.type === type ? [node] : []), ...nodes(node.children, type)];
};

/** Unchanged upstream protocol examples plus explicit pagination and media transport. */
export async function airtableFixture() {
  const source = await fixture("airtable-example-base.json");
  const requests: { url: URL; headers: Record<string, string> }[] = [];
  const transport: OnlineTransport = async (url, options) => {
    requests.push({ url, headers: options.headers });
    if (url.hostname !== "api.airtable.com")
      return response(Buffer.from("constructed-attachment-bytes"));
    if (url.pathname.endsWith("/tables")) return response(source.schema);
    const records = source.records[url.pathname.split("/").pop()!]?.records;
    if (!records) return response({}, 404);
    const offset = url.searchParams.get("offset") ? 2 : 0;
    const table = source.schema.tables.find(
      (table: { id: string }) => table.id === url.pathname.split("/").pop()
    );
    const selected = records
      .slice(offset, offset + 2)
      .map((record: { fields: Record<string, unknown> }) => ({
        ...record,
        fields: Object.fromEntries(
          Object.entries(record.fields).map(([name, value]) => [
            table.fields.find((field: { name: string }) => field.name === name).id,
            value,
          ])
        ),
      }));
    return response({
      records: selected,
      ...(offset + 2 < records.length ? { offset: "opaque / + = ? 中文" } : {}),
    });
  };
  return { source, transport, requests };
}

export async function notionFixture() {
  const page = await fixture("notion-example-page.json"),
    database = await fixture("notion-example-database.json");
  const root = page.pageId,
    child = "10000000-0000-4000-8000-000000000002",
    databaseId = "10000000-0000-4000-8000-000000000003",
    locked = "10000000-0000-4000-8000-000000000004",
    archived = "10000000-0000-4000-8000-000000000005";
  const rootPage = {
    object: "page",
    id: root,
    properties: { title: { type: "title", title: rich("复杂页面") } },
    created_time: "2024-01-01T01:00:00Z",
    last_edited_time: "2024-01-02T01:00:00Z",
  };
  const requests: { url: URL; options: Parameters<OnlineTransport>[1] }[] = [];
  const transport: OnlineTransport = async (url, options) => {
    requests.push({ url, options });
    if (url.hostname !== "api.notion.com") return response(Buffer.from("constructed-notion-image"));
    const part = url.pathname.split("/");
    if (part[2] === "pages") {
      if (part[3] === root) return response(rootPage);
      if (part[3] === child)
        return response({
          ...rootPage,
          id: child,
          properties: { title: { type: "title", title: rich("Child 中文") } },
        });
      if (part[3] === locked) return response({}, 403);
      if (part[3] === archived) return response({ ...rootPage, id: archived, in_trash: true });
      const row = database.rows.find((row: { id: string }) => row.id === part[3]);
      return response(row ?? {}, row ? 200 : 404);
    }
    if (part[2] === "databases" && part[3] === databaseId)
      return response({
        object: "database",
        id: databaseId,
        title: rich("Movies container"),
        data_sources: [{ id: database.dataSourceId }],
      });
    if (part[2] === "data_sources" && part[3] === database.dataSourceId) {
      if (part[4] === "query") {
        const cursor = JSON.parse(options.body ?? "{}").start_cursor;
        return response({
          object: "list",
          results: [database.rows[cursor ? 1 : 0]],
          has_more: !cursor,
          next_cursor: cursor ? null : "opaque:query/+中文",
        });
      }
      return response({
        object: "data_source",
        id: database.dataSourceId,
        title: rich(database.title),
        properties: database.properties,
      });
    }
    if (part[2] === "blocks") {
      const columnId = (index: number) => "60000000-0000-4000-8000-00000000000" + index;
      if (part[3] === columnId(0))
        return response({
          ...emptyList(),
          results: [1, 2].map(i => ({
            id: columnId(i),
            type: "column",
            has_children: true,
            column: { width_ratio: i === 1 ? 0.75 : 0.25 },
          })),
        });
      if (part[3] === columnId(1) || part[3] === columnId(2)) {
        const left = part[3] === columnId(1);
        return response({
          ...emptyList(),
          results: [
            {
              id: columnId(left ? 3 : 4),
              type: "paragraph",
              paragraph: { rich_text: rich(left ? "左栏" : "右栏") },
            },
          ],
        });
      }
      if (part[3] === root) {
        if (!url.searchParams.has("start_cursor"))
          return response({
            ...page.blocks[root],
            has_more: true,
            next_cursor: "opaque:blocks/+中文",
          });
        return response({
          ...emptyList(),
          results: [
            { id: columnId(0), type: "column_list", has_children: true, column_list: {} },
            { id: child, type: "child_page", child_page: { title: "Child 中文" } },
            {
              id: databaseId,
              type: "child_database",
              child_database: { title: "Movies container" },
            },
            { id: locked, type: "child_page", child_page: { title: "Restricted" } },
            { id: archived, type: "child_page", child_page: { title: "Trash" } },
            {
              id: "40000000-0000-0000-0000-000000000001",
              type: "image",
              image: {
                type: "external",
                external: { url: "https://media.example.com/image.png" },
                caption: rich("来源图片"),
              },
            },
          ],
        });
      }
      if (part[3] === child)
        return response({
          ...emptyList(),
          results: [
            {
              id: "40000000-0000-0000-0000-000000000002",
              type: "paragraph",
              paragraph: {
                rich_text: [
                  {
                    type: "mention",
                    mention: { type: "page", page: { id: root } },
                    plain_text: "Root",
                  },
                ],
              },
            },
          ],
        });
      return response(page.blocks[part[3]] ?? emptyList());
    }
    return response({}, 404);
  };
  return { transport, requests, root, child, databaseId, database, page };
}
