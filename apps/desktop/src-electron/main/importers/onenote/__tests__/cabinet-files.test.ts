// @vitest-environment node
import { expect, it } from "vitest";
import { mkdtemp, rm, readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { FileBytes } from "../file-bytes";
import { extractCabinetFiles } from "../cabinet-files";

const fixture = (name: string) =>
  resolve(__dirname, "../../../../../src/importers/__tests__/fixtures/upstream/onenote", name);
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

it.each([
  ["makecab-lzx-testOneNote2016.cab", "testOneNote2016.one"],
  ["makecab-lzx-testOneNoteFromOffice365-2.cab", "testOneNoteFromOffice365-2.one"],
])(
  "streams Microsoft's %s output back to the original section bytes",
  async (archive, original) => {
    const directory = await mkdtemp(join(tmpdir(), "tau-one-cab-")),
      reader = new FileBytes(fixture(archive));
    try {
      const entries = extractCabinetFiles(reader.view, directory, () => undefined);
      expect(entries).toHaveLength(1);
      expect(digest(await readFile(entries[0].disk))).toBe(
        digest(await readFile(fixture(original)))
      );
    } finally {
      reader.close();
      await rm(directory, { recursive: true, force: true });
    }
  }
);

it("handles the independently verified LZX word-boundary padding regression", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tau-one-padding-")),
    reader = new FileBytes(fixture("lzx-padding-repro.onepkg"));
  try {
    const [entry] = extractCabinetFiles(reader.view, directory, () => undefined);
    expect((await readFile(entry.disk)).toString("utf8")).toBe("ABABABPADDING!");
  } finally {
    reader.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(["", "15", "16", "17", "18", "19", "20"])(
  "preserves the makecab E8 oracle at window setting '%s'",
  async size => {
    const directory = await mkdtemp(join(tmpdir(), "tau-one-e8-")),
      reader = new FileBytes(fixture(`makecab-lzx${size}-e8.cab`));
    try {
      const [entry] = extractCabinetFiles(
          reader.view,
          directory,
          () => undefined,
          () => true
        ),
        bytes = await readFile(entry.disk);
      // These bytes are the independent makecab source pattern, not decoder-derived output.
      const expected = Buffer.alloc(4096),
        pattern = Buffer.from("OfficeIMO-LZX-E8-independent-oracle-");
      for (let index = 0; index < expected.length; index++)
        expected[index] = pattern[index % pattern.length];
      for (const [offset, displacement] of [
        [64, 500],
        [1024, -50],
        [2048, 1000000],
      ]) {
        expected[offset] = 0xe8;
        expected.writeInt32LE(displacement, offset + 1);
      }
      expect(digest(bytes)).toBe(digest(expected));
    } finally {
      reader.close();
      await rm(directory, { recursive: true, force: true });
    }
  }
);

it("does not create output entries after cancellation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tau-one-cancel-")),
    reader = new FileBytes(fixture("makecab-lzx-testOneNote2016.cab"));
  try {
    expect(() =>
      extractCabinetFiles(reader.view, directory, () => {
        throw new Error("cancelled");
      })
    ).toThrow("cancelled");
    expect(await readdir(directory)).toEqual([]);
  } finally {
    reader.close();
    await rm(directory, { recursive: true, force: true });
  }
});
