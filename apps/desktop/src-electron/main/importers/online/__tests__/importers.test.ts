// @vitest-environment node
import { expect, it } from "vitest";
import { mkdtemp, rm, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ImportItem, ImportDocument } from "@tau/content-import";
import { assertContentNodes } from "@tau/plugins/content-input";
import type { OnlineImportRequest } from "../../../../../shared/content-import-online";
import { ImportWorkspace } from "../../../services/import-workspace";
import { OnlineHttp, type OnlineTransport } from "../http";
import { importAirtable } from "../airtable.native";
import { importNotion } from "../notion.native";
import { airtableFixture, notionFixture, nodes, response } from "./fixture";

async function convert(online: OnlineImportRequest, transport: OnlineTransport) {
  const root = await mkdtemp(join(tmpdir(), "tau-api-convert-")),
    source = new ImportWorkspace(root),
    items: ImportItem[] = [];
  await source.index();
  const outputDirectory = await source.parserDirectory();
  try {
    const context = {
      online,
      inputs: [],
      outputDirectory,
      checkpoint() {},
      emit: async (item: ImportItem) => {
        if (item.kind === "document" && "nodes" in item.body) assertContentNodes(item.body.nodes);
        items.push(item);
      },
      stage: (path: string, name: string) => source.registerParserAsset(path, name),
      locate: async () => undefined,
      progress() {},
    };
    const http = new OnlineHttp(
      online.provider,
      online.token,
      context.checkpoint,
      transport,
      async () => {},
      0
    );
    await (online.provider === "airtable"
      ? importAirtable(context, http)
      : importNotion(context, http));
    return {
      items,
      source,
      outputDirectory,
      documents: items.filter((item): item is ImportDocument => item.kind === "document"),
      close: async () => {
        await source.close();
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await source.close();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

it("reads every paged Airtable record, preserves false and zero, and resolves both directions across tables with source-scoped assets", async () => {
  const data = await airtableFixture();
  // Explicit boundary values supplement the unchanged upstream source fixture.
  data.source.records.tblBooks0000000001.records[0].fields.Pages = 0;
  data.source.records.tblBooks0000000001.records[0].fields.Read = false;
  const result = await convert(
    { provider: "airtable", source: data.source.baseId, token: "session-only" },
    data.transport
  );
  try {
    expect(result.documents).toHaveLength(6);
    expect(new Set(result.documents.map(doc => doc.sourceId)).size).toBe(6);
    expect(result.items.filter(item => item.kind === "table-row")).toHaveLength(6);
    const bodies = result.documents.map(doc => ("nodes" in doc.body ? doc.body.nodes : []));
    expect(
      bodies
        .flatMap(body => nodes(body, "link"))
        .filter(link => String(link.url).startsWith("tau-import-document:")).length
    ).toBeGreaterThan(4);
    expect(bodies.flatMap(body => nodes(body, "formatted")).some(leaf => leaf.text === "0")).toBe(
      true
    );
    expect(
      bodies.flatMap(body => nodes(body, "formatted")).some(leaf => leaf.text === "false")
    ).toBe(true);
    expect(
      result.documents
        .flatMap(doc => doc.diagnostics ?? [])
        .some(item => item.code === "airtable-computed")
    ).toBe(true);
    const resources = result.documents.flatMap(doc => doc.resources ?? []);
    expect(resources.length).toBeGreaterThan(0);
    expect(
      await result.source.bytes(
        { kind: "source", path: resources[0].path },
        1024,
        resources[0].version
      )
    ).toEqual(Buffer.from("constructed-attachment-bytes"));
    expect(
      data.requests
        .filter(item => item.url.hostname !== "api.airtable.com")
        .every(item => !("Authorization" in item.headers))
    ).toBe(true);
    for (const name of await readdir(result.outputDirectory))
      expect(
        (await readFile(join(result.outputDirectory, name))).includes(Buffer.from("session-only"))
      ).toBe(false);
  } finally {
    await result.close();
  }
});

it("reads nested Notion block and data-source pages, preserves styled native tables and tasks, and reports inaccessible children and outside relations", async () => {
  const data = await notionFixture(),
    result = await convert(
      { provider: "notion", source: data.root, token: "session-only" },
      data.transport
    );
  try {
    expect(result.documents).toHaveLength(6);
    const root = result.documents.find(doc => doc.sourceId === `notion:${data.root}`);
    if (!root || !("nodes" in root.body)) throw new Error("Missing root source");
    expect(nodes(root.body.nodes, "check-list-item").map(item => item.checked)).toEqual([
      true,
      false,
    ]);
    expect(nodes(root.body.nodes, "columns")).toMatchObject([
      {
        children: [
          { type: "column", weight: 1.5, children: [{ children: [{ text: "左栏" }] }] },
          { type: "column", weight: 0.5, children: [{ children: [{ text: "右栏" }] }] },
        ],
      },
    ]);
    expect(nodes(root.body.nodes, "table-cell")).toHaveLength(4);
    expect(nodes(root.body.nodes, "block-math")[0].tex).toBe("E = mc^2");
    expect(nodes(root.body.nodes, "formatted").some(item => item.bold)).toBe(true);
    expect(root.diagnostics?.filter(item => item.code === "notion-asset")).toEqual([]);
    expect(root.resources).toHaveLength(1);
    expect(
      result.documents.find(doc => doc.sourceId === `notion:${data.child}`)?.parentSourceId
    ).toBe(root.sourceId);
    expect(result.items.filter(item => item.kind === "table-row")).toHaveLength(2);
    expect(
      result.items.some(item => item.kind === "diagnostic" && item.code === "notion-access")
    ).toBe(true);
    expect(
      result.items.some(item => item.kind === "diagnostic" && item.code === "notion-archived")
    ).toBe(true);
    expect(
      result.documents
        .flatMap(doc => doc.diagnostics ?? [])
        .some(item => item.code === "notion-link")
    ).toBe(true);
    expect(
      data.requests.some(
        item => item.url.searchParams.get("start_cursor") === "opaque:blocks/+中文"
      )
    ).toBe(true);
    expect(data.requests.some(item => item.options.body?.includes("opaque:query/+中文"))).toBe(
      true
    );
  } finally {
    await result.close();
  }
});

it("stops a repeated provider cursor before emitting duplicate documents", async () => {
  const data = await airtableFixture();
  await expect(
    convert(
      { provider: "airtable", source: data.source.baseId, token: "token" },
      async (url, options) => {
        if (url.pathname.endsWith("/tables")) return data.transport(url, options);
        return response({ records: [], offset: "same-cursor" });
      }
    )
  ).rejects.toThrow("游标重复");
});

it("continues a truncated Notion relation property through opaque pagination instead of keeping only the page response prefix", async () => {
  const data = await notionFixture();
  const relations = Array.from({ length: 27 }, (_, index) => ({
    id: index % 2 ? data.child : data.root,
  }));
  const seen: string[] = [];
  const result = await convert(
    { provider: "notion", source: data.root, token: "read-only" },
    async (url, options) => {
      if (url.pathname.includes("/properties/")) {
        seen.push(url.pathname + url.search);
        const offset = url.searchParams.has("start_cursor") ? 25 : 0;
        return response({
          object: "list",
          results: relations
            .slice(offset, offset + 25)
            .map(relation => ({ object: "property_item", type: "relation", relation })),
          has_more: offset === 0,
          next_cursor: offset === 0 ? "property /+ 中文" : null,
        });
      }
      const source = await data.transport(url, options);
      if (url.pathname === `/v1/pages/${data.root}`) {
        const chunks = [];
        for await (const chunk of source.body) chunks.push(Buffer.from(chunk));
        const page = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        page.properties.Related = {
          id: "p%3Aq",
          type: "relation",
          has_more: true,
          relation: relations.slice(0, 25),
        };
        return response(page);
      }
      return source;
    }
  );
  try {
    const root = result.documents.find(doc => doc.sourceId === `notion:${data.root}`);
    if (!root || !("nodes" in root.body)) throw new Error("Missing converted page");
    const paragraph = root.body.nodes[0];
    expect(nodes(paragraph, "link")).toHaveLength(27);
    expect(seen).toHaveLength(2);
    expect(new URL(seen[1], "https://api.notion.com").searchParams.get("start_cursor")).toBe(
      "property /+ 中文"
    );
    expect(seen[0].split("?")[0]).toBe(`/v1/pages/${data.root}/properties/p%3Aq`);
  } finally {
    await result.close();
  }
});
