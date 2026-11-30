// @vitest-environment node
import { expect, it } from "vitest";
import { mkdtemp, rm, writeFile, readFile, open, mkdir } from "node:fs/promises";
import { getHeapStatistics } from "node:v8";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FileBytes } from "../file-bytes";
import { byteChunks } from "../vendor/onestore/byte-data";
import { readRevisionStore } from "../vendor/onestore/revision-store";
import { readFileHeader } from "../vendor/onestore/file-header";
import { DEFAULT_READER_OPTIONS } from "../vendor/onestore/options";
import { mapSection } from "../vendor/semantic/map";

const fixture = (name: string) =>
  resolve(__dirname, "../../../../../src/importers/__tests__/fixtures/upstream/onenote", name);

it("reads crossing-page slices and byte streams without retaining evicted input pages", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tau-file-bytes-")),
    file = join(directory, "data.bin");
  await writeFile(
    file,
    Buffer.concat(Array.from({ length: 8 }, (_, index) => Buffer.alloc(65536, index)))
  );
  const reader = new FileBytes(file, 65536);
  try {
    expect([...reader.view.subarray(65533, 65540)]).toEqual([0, 0, 0, 1, 1, 1, 1]);
    const slice = reader.view.subarray(65533, 65540).subarray(1, 5);
    expect([...slice.copy()]).toEqual([0, 0, 1, 1]);
    const chunks = [...byteChunks(reader.view, 32768)];
    expect(chunks.reduce((size, chunk) => size + chunk.length, 0)).toBe(8 * 65536);
    expect(chunks.at(-1)?.[0]).toBe(7);
    expect([...reader.view.subarray(-4).copy()]).toEqual([7, 7, 7, 7]);
    expect(reader.peakCacheBytes).toBeLessThanOrEqual(65536);
    reader.close();
    expect(() => reader.view.byteAt(0)).toThrow("closed");
  } finally {
    reader.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  ["testOneNote2016.one", ["So good"]],
  ["testOneNote.one", ["Note-ssn-test-mmmm"]],
  ["testOneNoteEmbeddedWordDoc.one", ["Embedded doc sheet"]],
  ["handwriting_recognition.one", ["Test Page", "Test Page"]],
] as const)("maps actual %s through bounded random file reads", (name, titles) => {
  const reader = new FileBytes(fixture(name), 65536);
  try {
    const store = readRevisionStore(reader.view),
      section = mapSection(store);
    const metadata = [...section.pages(false)],
      pages = [...section.pages()];
    expect(metadata.every(page => !page.outlines.length && !page.directContent.length)).toBe(true);
    expect(new Set(metadata.map(page => page.id)).size).toBe(metadata.length);
    expect(pages.map(page => page.title).sort()).toEqual([...titles].sort());
    expect(pages.every(page => !page.isDeleted)).toBe(true);
    expect(reader.peakCacheBytes).toBeLessThanOrEqual(65536);
    if (name.includes("EmbeddedWord"))
      expect(JSON.stringify(pages, (key, value) => (key === "data" ? undefined : value))).toContain(
        ".docx"
      );
  } finally {
    reader.close();
  }
});

it.each(["testOneNoteFromOffice365.one", "testOneNoteFromOffice365-2.one"])(
  "reports the actual unsupported file-sync encoding in %s",
  name => {
    const reader = new FileBytes(fixture(name));
    try {
      expect(readFileHeader(reader.view, reader.length, DEFAULT_READER_OPTIONS).storageFormat).toBe(
        "file-synchronization-package"
      );
      expect(() => readRevisionStore(reader.view)).toThrow("MS-ONESTORE");
    } finally {
      reader.close();
    }
  }
);

it.runIf(process.env.TAU_ONENOTE_STRESS === "1")(
  "parses the real section with a one-GiB uncommitted tail through a bounded byte cache",
  async () => {
    const output = resolve("output/import-scale");
    await mkdir(output, { recursive: true });
    const directory = await mkdtemp(join(output, "onenote-file-")),
      file = join(directory, "large.one");
    await writeFile(file, await readFile(fixture("testOneNote2016.one")));
    const handle = await open(file, "r+");
    await handle.truncate(1024 * 1024 * 1024);
    await handle.close();
    const reader = new FileBytes(file),
      started = performance.now();
    try {
      expect(getHeapStatistics().heap_size_limit / 1048576).toBeLessThan(200);
      const section = mapSection(readRevisionStore(reader.view));
      expect([...section.pages()].map(page => page.title)).toEqual(["So good"]);
      expect(reader.bytesRead).toBeLessThan(1024 * 1024);
      const report = {
        sourceBytes: reader.length,
        bytesRead: reader.bytesRead,
        peakCacheBytes: reader.peakCacheBytes,
        heapLimitMiB: getHeapStatistics().heap_size_limit / 1048576,
        heapAfterMiB: process.memoryUsage().heapUsed / 1048576,
        maxRssMiB: process.resourceUsage().maxRSS / 1024,
        seconds: (performance.now() - started) / 1000,
      };
      await writeFile(join(output, "onenote-file-backed.json"), JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report));
      expect(report.maxRssMiB).toBeLessThan(256);
    } finally {
      reader.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  120_000
);
