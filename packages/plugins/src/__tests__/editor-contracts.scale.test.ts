import { expect, it } from "vitest";
import { ElementContractCatalog } from "../editor-contracts";
import type { Descendant } from "slate";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

it.runIf(process.env.TAU_CONTRACT_STRESS === "1")(
  "creates and repairs a deep payload without retaining a full copy at each ancestor",
  async () => {
    const catalog = await ElementContractCatalog.prepare([
      { owner: "host.paragraph", elements: [{ type: "paragraph", dataVersion: 1, kind: "block" }] },
    ]);
    const literal = "原始文字😀".repeat(512 * 1024);
    let nested: unknown = { type: "formatted", text: literal };
    for (let depth = 0; depth < 60; depth++)
      nested = { type: "paragraph", metadata: { opaque: "x".repeat(65536) }, children: [nested] };
    const input = [nested] as Descendant[];
    const baseline = process.memoryUsage();
    let heap = baseline.heapUsed;
    const sample = () => {
      heap = Math.max(heap, process.memoryUsage().heapUsed);
    };
    const created = await catalog.createDocument(input);
    sample();
    const repaired = await catalog.repairDocument(created.content, created.contracts);
    sample();
    expect(repaired.repaired).toBe(false);
    let leaf = repaired.content[0] as unknown as Record<string, unknown>;
    let depth = 0;
    while (Array.isArray(leaf.children)) {
      depth++;
      leaf = leaf.children[0] as Record<string, unknown>;
    }
    expect(depth).toBe(60);
    expect(leaf.text).toBe(literal);
    expect(heap / 1048576).toBeLessThan(100);
    const output = resolve(__dirname, "../../../../apps/desktop/output/import-scale");
    await mkdir(output, { recursive: true });
    const report = {
      status: "passed",
      depth,
      textUtf8Bytes: Buffer.byteLength(literal),
      nodeMetadataBytes: 60 * 65536,
      baselineHeapMiB: baseline.heapUsed / 1048576,
      sampledHeapMiB: heap / 1048576,
      processMaxRssMiB: process.resourceUsage().maxRSS / 1024,
      heapOldSpaceMiB: 128,
    };
    await writeFile(resolve(output, "contract-deep-body.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  }
);
