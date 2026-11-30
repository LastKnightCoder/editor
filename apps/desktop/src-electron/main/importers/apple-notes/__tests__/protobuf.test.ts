// @vitest-environment node
import { expect, it } from "vitest";
import { readFile, readdir, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { getHeapStatistics } from "node:v8";
import { Root } from "protobufjs";
import { decodeAppleNote, decodeAppleProtobuf } from "../protobuf";
import { descriptor } from "../vendor/descriptor";

const directory = resolve(
  __dirname,
  "../../../../../src/importers/__tests__/fixtures/upstream/apple-notes"
);

it("reads the unchanged public note bodies and CRDT table blobs with their original wire types", async () => {
  const files = (await readdir(directory)).filter(name => name.endsWith(".bin"));
  expect(files.length).toBeGreaterThan(0);
  for (const name of files) {
    const bytes = await readFile(resolve(directory, name));
    if (/table/.test(name)) {
      const decoded = decodeAppleProtobuf(bytes, "MergableDataProto") as unknown as {
        mergableDataObject?: { mergeableDataObjectData?: { mergeableDataObjectEntry?: unknown[] } };
      };
      expect(
        decoded.mergableDataObject?.mergeableDataObjectData?.mergeableDataObjectEntry?.length,
        name
      ).toBeGreaterThan(0);
    } else {
      const note = decodeAppleNote(bytes, name !== "simple_note_protobuf.bin");
      expect(note.noteText.length, name).toBeGreaterThan(0);
      expect(note.attributeRun.length, name).toBeGreaterThan(0);
      expect(
        note.attributeRun.every(run => run.length >= 0),
        name
      ).toBe(true);
    }
  }
  const plain = decodeAppleNote(
    await readFile(resolve(directory, "simple_note_protobuf.bin")),
    false
  );
  const compressed = decodeAppleNote(
    await readFile(resolve(directory, "simple_note_protobuf_gzipped.bin"))
  );
  expect(compressed.noteText).toBe(plain.noteText);
  expect(compressed.attributeRun.map(run => run.length)).toEqual(
    plain.attributeRun.map(run => run.length)
  );
});

it("rejects truncated fields, groups, overflowing tags and records without a body", () => {
  for (const values of [
    [0],
    [0x0b],
    [0x7a, 4, 1],
    [0xff, 0xff, 0xff, 0xff, 0x1f],
    [0xf8, 1, ...new Array(11).fill(0x80)],
  ])
    expect(() => decodeAppleProtobuf(new Uint8Array(values), "Document", false)).toThrow();
  expect(() => decodeAppleNote(new Uint8Array(), false)).toThrow("正文");
  expect(() => decodeAppleNote(new Uint8Array([31, 139, 0]))).toThrow();
});

it.skipIf(process.env.TAU_APPLE_NOTES_STRESS !== "1")(
  "stops decompression and repeated-field expansion at the bounded record boundary",
  async () => {
    const type = Root.fromJSON(descriptor).lookupType("ciofecaforensics.Document");
    const bomb = type
      .encode(type.create({ note: { noteText: "x".repeat(20 * 1024 * 1024), attributeRun: [] } }))
      .finish();
    expect(() => decodeAppleNote(gzipSync(bomb))).toThrow("预算");
    const fields = type
      .encode(
        type.create({
          note: {
            noteText: "x",
            attributeRun: Array.from({ length: 120_000 }, () => ({ length: 0 })),
          },
        })
      )
      .finish();
    expect(() => decodeAppleNote(gzipSync(fields))).toThrow("预算");
    const output = resolve("output/import-scale");
    await mkdir(output, { recursive: true });
    const report = {
      decodedOversizedBytes: bomb.length,
      repeatedAttributes: 120_000,
      heapLimitMiB: getHeapStatistics().heap_size_limit / 1048576,
      heapUsedMiB: process.memoryUsage().heapUsed / 1048576,
      maxRssMiB: process.resourceUsage().maxRSS / 1024,
    };
    await writeFile(
      resolve(output, "apple-notes-wire-budget.json"),
      JSON.stringify(report, null, 2)
    );
    console.log(JSON.stringify(report));
  }
);
