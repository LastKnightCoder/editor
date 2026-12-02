// @vitest-environment node
import { expect, it } from "vitest";
import { createReadStream } from "node:fs";
import { mkdtemp, mkdir, writeFile, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { OnlineHttp, type OnlineTransport, type OnlineResponse } from "../http";
import { importAirtable } from "../airtable.native";
import { importNotion } from "../notion.native";
import { ImportWorkspace } from "../../../services/import-workspace";
import { response, rich, emptyList, nodes } from "./fixture";
import type { ImportItem } from "@tau/content-import";
import type { OnlineImportProvider } from "../../../../../shared/content-import-online";

const enabled = process.env.TAU_ONLINE_IMPORT_STRESS === "1";
const number = (key: string, fallback: number) => {
  const value = Number(process.env[key] ?? fallback);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid ${key}`);
  return value;
};
const noteId = (index: number) => `aaaaaaaa-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;
const rootId = "11111111-1111-4111-8111-111111111111";

for (const provider of ["airtable", "notion"] as const)
  it.runIf(enabled)(
    `${provider} stages generated paged API data and a referenced streamed WAV under a limited heap`,
    async () => {
      const count = number(
        provider === "airtable" ? "TAU_AIRTABLE_STRESS_RECORDS" : "TAU_NOTION_STRESS_PAGES",
        provider === "airtable" ? 20000 : 5000
      );
      const size = number("TAU_ONLINE_STRESS_ASSET_MIB", 64) * 1024 * 1024;
      const root = await mkdtemp(join(tmpdir(), "tau-online-scale-")),
        source = new ImportWorkspace(root);
      await source.index();
      const outputDirectory = await source.parserDirectory();
      const start = performance.now();
      const baseline = process.memoryUsage();
      let heap = baseline.heapUsed,
        rss = baseline.rss,
        documents = 0,
        rows = 0,
        downloads = 0,
        assetPath = "";
      const sample = () => {
        const usage = process.memoryUsage();
        heap = Math.max(heap, usage.heapUsed);
        rss = Math.max(rss, usage.rss);
      };
      const timer = setInterval(sample, 50);
      const expectedHash = createHash("sha256");
      const header = Buffer.alloc(44);
      header.write("RIFF");
      header.writeUInt32LE(size - 8, 4);
      header.write("WAVEfmt ", 8);
      header.writeUInt32LE(16, 16);
      header.writeUInt16LE(1, 20);
      header.writeUInt16LE(1, 22);
      header.writeUInt32LE(8000, 24);
      header.writeUInt32LE(16000, 28);
      header.writeUInt16LE(2, 32);
      header.writeUInt16LE(16, 34);
      header.write("data", 36);
      header.writeUInt32LE(size - 44, 40);
      expectedHash.update(header);
      for (let offset = 44; offset < size; offset += 65536)
        expectedHash.update(Buffer.alloc(Math.min(65536, size - offset)));
      const literal = "真实格式的生成容量负载 **literal** :note[x] 😀\n".repeat(100);
      const assetUrl = "https://media.example.com/large.wav";
      const fields = [
        { id: "fldTitle", name: "Title", type: "singleLineText" },
        { id: "fldBody", name: "Body", type: "multilineText" },
        { id: "fldLink", name: "Related", type: "multipleRecordLinks" },
        { id: "fldFile", name: "Audio", type: "multipleAttachments" },
      ];
      const transport: OnlineTransport = async (url, options) => {
        if (url.hostname === "media.example.com") {
          downloads++;
          return {
            status: 200,
            header: key => (key === "content-length" ? String(size) : undefined),
            cancel() {},
            body: (async function* () {
              yield header;
              for (let offset = 44; offset < size; offset += 65536)
                yield Buffer.alloc(Math.min(65536, size - offset));
            })(),
          } satisfies OnlineResponse;
        }
        if (provider === "airtable") {
          if (url.pathname.endsWith("/tables"))
            return response({
              tables: [{ id: "tblRecords", name: "Records", primaryFieldId: "fldTitle", fields }],
            });
          const after = Number(url.searchParams.get("offset") ?? 0),
            end = Math.min(after + 100, count);
          const records = [];
          for (let index = after; index < end; index++)
            records.push({
              id: `rec${index}`,
              createdTime: "2024-01-01T00:00:00Z",
              fields: {
                fldTitle: `Record ${index}`,
                fldBody: literal,
                fldLink: [`rec${(index + 1) % count}`],
                fldFile: [
                  { id: "attShared", filename: "large.wav", url: assetUrl, type: "audio/wav" },
                ],
              },
            });
          return response({ records, ...(end < count ? { offset: String(end) } : {}) });
        }
        const part = url.pathname.split("/"),
          id = part[3];
        if (["pages", "databases"].includes(part[2]) && id === rootId) return response({}, 404);
        if (part[2] === "data_sources") {
          if (part[4] !== "query")
            return response({
              object: "data_source",
              id: rootId,
              title: rich("Pages"),
              properties: { Title: { type: "title" } },
            });
          const after = Number(JSON.parse(options.body ?? "{}").start_cursor ?? 0),
            end = Math.min(after + 100, count);
          return response({
            ...emptyList(),
            results: Array.from({ length: end - after }, (_, index) => ({
              object: "page",
              id: noteId(after + index),
            })),
            has_more: end < count,
            next_cursor: end < count ? String(end) : null,
          });
        }
        const index = Number.parseInt(id.slice(-12), 16);
        if (part[2] === "pages")
          return response({
            object: "page",
            id,
            properties: { Title: { type: "title", title: rich(`Page ${index}`) } },
          });
        return response({
          ...emptyList(),
          results: [
            {
              id: `bbbbbbbb-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
              type: "paragraph",
              paragraph: {
                rich_text: [
                  ...rich(literal),
                  {
                    type: "mention",
                    mention: { type: "page", page: { id: noteId((index + 1) % count) } },
                    plain_text: "Next",
                  },
                ],
              },
            },
            {
              id: `cccccccc-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
              type: "audio",
              audio: { type: "external", external: { url: assetUrl } },
            },
          ],
        });
      };
      try {
        const online = {
          provider: provider as OnlineImportProvider,
          token: "generated-load-token",
          source: provider === "airtable" ? "appScale00000001" : rootId,
        };
        const context = {
          online,
          inputs: [],
          outputDirectory,
          checkpoint: sample,
          progress: sample,
          locate: async () => undefined,
          stage: async (path: string, name: string) => {
            assetPath = path;
            return source.registerParserAsset(path, name);
          },
          emit: async (item: ImportItem) => {
            if (item.kind === "document") {
              documents++;
              const content = "nodes" in item.body ? item.body.nodes : [];
              if (provider === "airtable" || item.sourceId !== `notion:${rootId}`) {
                expect(nodes(content, "formatted").some(leaf => leaf.text === literal)).toBe(true);
                expect(item.resources).toHaveLength(1);
                expect(
                  nodes(content, "link").some(link =>
                    String(link.url).startsWith("tau-import-document:")
                  )
                ).toBe(true);
              }
            } else if (item.kind === "table-row") rows++;
            else if (item.kind === "diagnostic" && item.severity === "error")
              throw new Error(item.message);
            sample();
          },
        };
        // Capacity runs remove the provider's wall-clock quota, retaining real pagination and conversion.
        const http = new OnlineHttp(provider, online.token, sample, transport, async () => {}, 0);
        await (provider === "airtable"
          ? importAirtable(context, http)
          : importNotion(context, http));
        expect(documents).toBe(count + (provider === "notion" ? 1 : 0));
        expect(rows).toBe(count);
        expect(downloads).toBe(1);
        expect((await stat(assetPath)).size).toBe(size);
        const actual = createHash("sha256");
        for await (const chunk of createReadStream(assetPath)) actual.update(chunk);
        expect(actual.digest("hex")).toBe(expectedHash.digest("hex"));
        sample();
        expect(heap / 1048576).toBeLessThan(240);
        const output = resolve(__dirname, "../../../../../output/import-scale");
        await mkdir(output, { recursive: true });
        const report = {
          status: "passed",
          provider,
          count,
          documents,
          rows,
          assetMiB: size / 1048576,
          downloads,
          seconds: (performance.now() - start) / 1000,
          baselineHeapMiB: baseline.heapUsed / 1048576,
          peakHeapMiB: heap / 1048576,
          peakRssMiB: rss / 1048576,
          data: "generated API-shaped pages and referenced streamed PCM WAV; not live account data",
          scope:
            "native acquisition, disk index, conversion and emitted records; business persistence covered separately in production host tests",
        };
        await writeFile(
          join(output, `${provider}-native-${count}.json`),
          JSON.stringify(report, null, 2)
        );
        console.log(JSON.stringify(report));
      } finally {
        clearInterval(timer);
        await source.close();
        await rm(root, { recursive: true, force: true });
      }
    },
    600_000
  );
