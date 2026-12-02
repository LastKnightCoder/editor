// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import * as archives from "../import-archive";
import { mkdtemp, rm, writeFile, appendFile, mkdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHash } from "node:crypto";
import AdmZip from "adm-zip";
import { ImportWorkspace } from "../import-workspace";

const directories: string[] = [];
const workspaces: ImportWorkspace[] = [];
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "tau-import-test-"));
  directories.push(directory);
  return directory;
}
afterEach(async () => {
  for (const workspace of workspaces.splice(0)) await workspace.close();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

it("streams a selected file in bounded chunks and rejects edits made after indexing", async () => {
  const directory = await fixture();
  const path = join(directory, "复杂.enex");
  const bytes = Buffer.alloc(1024 * 1024, 173);
  await writeFile(path, bytes);
  const workspace = new ImportWorkspace([path]);
  workspaces.push(workspace);
  expect((await workspace.index()).kind).toBe("files");
  const entry = workspace.paths(0).entries[0];
  const reader = await workspace.openReader({ kind: "source", path: entry.path }, entry.version);
  const digest = createHash("sha256");
  let count = 0;
  for (;;) {
    const chunk = await workspace.readChunk(reader);
    if (!chunk) break;
    expect(chunk.byteLength).toBeLessThanOrEqual(64 * 1024);
    digest.update(chunk);
    count += chunk.byteLength;
  }
  expect(count).toBe(bytes.length);
  expect(digest.digest("hex")).toBe(createHash("sha256").update(bytes).digest("hex"));
  await appendFile(path, "changed");
  await expect(
    workspace.openReader({ kind: "source", path: entry.path }, entry.version)
  ).rejects.toThrow("变化");
});

it("stages generated resources without retaining their bytes and exposes their actual digest", async () => {
  const directory = await fixture();
  await writeFile(join(directory, "note.md"), "正文");
  const workspace = new ImportWorkspace(directory);
  workspaces.push(workspace);
  await workspace.index();
  const writer = await workspace.beginStage("图片.png");
  const digest = createHash("md5");
  for (let index = 0; index < 100; index++) {
    const chunk = Buffer.alloc(8192, index);
    digest.update(chunk);
    await workspace.writeStage(writer, chunk);
  }
  const resource = await workspace.finishStage(writer);
  expect(resource.contentHash).toBe(digest.digest("hex"));
  const reader = await workspace.openReader(
    { kind: "source", path: resource.path },
    resource.version
  );
  let count = 0;
  for (;;) {
    const chunk = await workspace.readChunk(reader);
    if (!chunk) break;
    count += chunk.length;
  }
  expect(count).toBe(819200);
  workspace.close();
  await expect(workspace.readChunk(reader)).rejects.toThrow();
});

it("opens TextPack containers and retains nested relative resource paths", async () => {
  const directory = await fixture();
  const path = join(directory, "笔记.textpack");
  const zip = new AdmZip();
  zip.addFile("笔记.textbundle/info.json", Buffer.from('{"type":"net.daringfireball.markdown"}'));
  zip.addFile("笔记.textbundle/text.md", Buffer.from("![图](assets/pic.png)"));
  zip.addFile("笔记.textbundle/assets/pic.png", Buffer.from([1, 2, 3]));
  zip.writeZip(path);
  const workspace = new ImportWorkspace(path);
  workspaces.push(workspace);
  expect((await workspace.index()).kind).toBe("zip");
  expect(workspace.paths(0).files).toContain("assets/pic.png");
  expect(await workspace.bytes({ kind: "source", path: "assets/pic.png" }, 100)).toEqual(
    Buffer.from([1, 2, 3])
  );
});

it("rejects archive paths outside the selected root and corrupt archive files", async () => {
  const directory = await fixture();
  const archive = new AdmZip();
  archive.addFile("safe/note.md", Buffer.from("正文"));
  const invalid = Buffer.from(
    archive.toBuffer().toString("latin1").replaceAll("safe/note.md", "../x/note.md"),
    "latin1"
  );
  const path = join(directory, "unsafe.zip");
  await writeFile(path, invalid);
  const workspace = new ImportWorkspace(path);
  workspaces.push(workspace);
  await expect(workspace.index()).rejects.toThrow(/path|越界/i);
  const corrupt = join(directory, "corrupt.zip");
  await writeFile(corrupt, "not a ZIP");
  const other = new ImportWorkspace(corrupt);
  workspaces.push(other);
  await expect(other.index()).rejects.toThrow();
});

it("rejects oversized archive index metadata before sending it to the renderer", async () => {
  const directory = await fixture(),
    path = join(directory, "index-budget.zip"),
    archive = new AdmZip();
  archive.addFile("a".repeat(17000) + "/note.md", Buffer.from("small body"));
  archive.writeZip(path);
  const workspace = new ImportWorkspace(path);
  workspaces.push(workspace);
  await expect(workspace.index()).rejects.toThrow("索引超过容量预算");
  await workspace.close();
  await rm(path);
});

it("closes indexed nested archives and lazily reopens their entries instead of retaining one descriptor per source", async () => {
  const directory = await fixture(),
    file = join(directory, "many.zip"),
    outer = new AdmZip();
  for (let index = 0; index < 32; index++) {
    const inner = new AdmZip();
    inner.addFile("note.txt", Buffer.from(`note ${index}`));
    outer.addFile(`${index}.zip`, inner.toBuffer());
  }
  outer.writeZip(file);
  let active = 0,
    peak = 0;
  const original = archives.openImportArchive;
  const observe = vi.spyOn(archives, "openImportArchive").mockImplementation(async (...args) => {
    const zip = await original(...args);
    peak = Math.max(peak, ++active);
    zip.once("close", () => active--);
    return zip;
  });
  const workspace = new ImportWorkspace(file);
  workspaces.push(workspace);
  try {
    await workspace.index();
    const selected = workspace.paths(0).entries;
    const entries: { path: string; version: string }[] = [];
    for (const entry of selected) {
      const scope = await workspace.expandArchive(entry.path, entry.version);
      entries.push(...workspace.archivePaths(scope, 0).entries);
      expect(active).toBe(0);
    }
    for (const [index, entry] of entries.entries()) {
      const bytes = await workspace.bytes({ kind: "source", path: entry.path }, 100, entry.version);
      const ordinal = Number(selected[index].path.replace(/\.zip$/, ""));
      expect(bytes.toString()).toBe(`note ${ordinal}`);
    }
    await workspace.close();
    expect(active).toBe(0);
    expect(peak).toBeLessThanOrEqual(2);
  } finally {
    observe.mockRestore();
  }
});

it("closing while an archive is opening waits for its late handle and revokes the pending reader", async () => {
  const directory = await fixture(),
    file = join(directory, "late-open.zip"),
    archive = new AdmZip();
  archive.addFile("note.txt", Buffer.from("source"));
  archive.writeZip(file);
  const workspace = new ImportWorkspace(file);
  workspaces.push(workspace);
  await workspace.index();
  const original = archives.openImportArchive;
  let release!: () => void,
    opened!: () => void,
    closed = false;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const ready = new Promise<void>(resolve => {
    opened = resolve;
  });
  const observe = vi.spyOn(archives, "openImportArchive").mockImplementation(async (...args) => {
    const zip = await original(...args);
    zip.once("close", () => {
      closed = true;
    });
    opened();
    await gate;
    return zip;
  });
  try {
    const pending = workspace.openReader({ kind: "source", path: "note.txt" });
    const rejected = expect(pending).rejects.toHaveProperty("name", "AbortError");
    await ready;
    const closing = workspace.close();
    release();
    await rejected;
    await closing;
    expect(closed).toBe(true);
    await rm(file);
  } finally {
    release();
    observe.mockRestore();
  }
});

it("revokes open readers and staged writers when the selected source closes", async () => {
  const directory = await fixture();
  await writeFile(join(directory, "note.md"), "正文");
  const workspace = new ImportWorkspace(directory);
  workspaces.push(workspace);
  await workspace.index();
  const reader = await workspace.openReader({ kind: "source", path: "note.md" });
  const writer = await workspace.beginStage("file.bin");
  await workspace.writeStage(writer, Buffer.from([1, 2, 3]));
  workspace.close();
  await expect(workspace.readChunk(reader)).rejects.toThrow();
  await expect(workspace.writeStage(writer, Buffer.from([4]))).rejects.toThrow();
  await expect(workspace.finishStage(writer)).rejects.toThrow();
});

it("bounds concurrent generated-resource writers and permits a new writer after one is released", async () => {
  const directory = await fixture(),
    workspace = new ImportWorkspace(directory);
  workspaces.push(workspace);
  await workspace.index();
  const writers = await Promise.all(
    Array.from({ length: 16 }, (_, index) => workspace.beginStage(`${index}.bin`))
  );
  await expect(workspace.beginStage("overflow.bin")).rejects.toThrow("并发");
  await workspace.discardStage(writers[0]);
  const next = await workspace.beginStage("replacement.bin");
  await workspace.writeStage(next, Buffer.from("source"));
  const resource = await workspace.finishStage(next);
  expect(
    await workspace.bytes({ kind: "source", path: resource.path }, 100, resource.version)
  ).toEqual(Buffer.from("source"));
});

it("closing before a generated-resource open settles waits for cancellation cleanup", async () => {
  const directory = await fixture(),
    workspace = new ImportWorkspace(directory);
  workspaces.push(workspace);
  await workspace.index();
  const opening = workspace.beginStage("pending.bin");
  const rejected = expect(opening).rejects.toHaveProperty("name", "AbortError");
  await workspace.close();
  await rejected;
  await expect(workspace.beginStage("late.bin")).rejects.toHaveProperty("name", "AbortError");
});

it("keeps same-named files from different selected directories and their resource bases distinct", async () => {
  const directory = await fixture();
  const selected: string[] = [];
  for (const name of ["甲", "乙"]) {
    const folder = join(directory, name);
    await mkdir(folder);
    const path = join(folder, "note.html");
    selected.push(path);
    await writeFile(path, `<p>${name}</p>`);
    await writeFile(join(folder, "same.png"), name);
  }
  const workspace = new ImportWorkspace(selected);
  workspaces.push(workspace);
  await workspace.index();
  expect(workspace.paths(0).files).toEqual(["甲/note.html", "乙/note.html"]);
  for (const path of workspace.paths(0).files) {
    const text = new TextDecoder().decode(await workspace.bytes({ kind: "source", path }, 1024));
    expect(text).toContain(path.split("/")[0]);
    expect(workspace.directoryOf(path)).toBe(join(directory, path.split("/")[0]));
  }
});

it("recognizes a ZIP container by bytes for source-specific archive extensions", async () => {
  const directory = await fixture();
  const file = join(directory, "export.bear2bk");
  const archive = new AdmZip();
  archive.addFile("note.textbundle/text.md", Buffer.from("正文"));
  archive.writeZip(file);
  const workspace = new ImportWorkspace([file]);
  workspaces.push(workspace);
  expect((await workspace.index()).kind).toBe("zip");
  const path = workspace.paths(0).entries[0].path;
  expect(new TextDecoder().decode(await workspace.bytes({ kind: "source", path }, 100))).toBe(
    "正文"
  );
});

it("resolves related file resources only inside the selected document directory", async () => {
  const directory = await fixture(),
    notes = join(directory, "notes");
  await mkdir(join(notes, "assets"), { recursive: true });
  await writeFile(join(notes, "note.json"), "{}");
  await writeFile(join(notes, "assets", "image.png"), "image");
  await writeFile(join(directory, "private.txt"), "private");
  const workspace = new ImportWorkspace([join(notes, "note.json")]);
  workspaces.push(workspace);
  await workspace.index();
  expect((await workspace.relativeResource("note.json", "assets/image.png"))?.fileName).toBe(
    "image.png"
  );
  for (const target of [
    "../private.txt",
    "..%2fprivate.txt",
    "file:///private.txt",
    "C%3a%5cprivate.txt",
    "/private.txt",
  ])
    expect(await workspace.relativeResource("note.json", target)).toBeNull();
});

it("indexes the real nested Notion ZIP lazily and invalidates child readers when the outer file changes", async () => {
  const directory = await fixture(),
    path = join(directory, "notion.zip");
  await writeFile(
    path,
    await readFile(
      resolve(
        __dirname,
        "../../../../src/importers/__tests__/fixtures/upstream/notion-testspace.zip"
      )
    )
  );
  const workspace = new ImportWorkspace(path);
  workspaces.push(workspace);
  await workspace.index();
  const nested = workspace.paths(0).entries.find(file => file.path.endsWith(".zip"));
  if (!nested) throw new Error("Missing nested ZIP");
  const scope = await workspace.expandArchive(nested.path, nested.version);
  expect(await workspace.expandArchive(nested.path, nested.version)).toBe(scope);
  const entries = workspace.archivePaths(scope, 0).entries;
  expect(entries.filter(file => file.path.endsWith(".jpg"))).toHaveLength(5);
  const html = entries.find(
    file => file.path.endsWith(".html") && !file.path.endsWith("index.html")
  );
  if (!html) throw new Error("Missing HTML page");
  expect(
    new TextDecoder().decode(
      await workspace.bytes({ kind: "source", path: html.path }, 1024 * 1024, html.version)
    )
  ).toContain('<article id="');
  await appendFile(path, "changed");
  await expect(
    workspace.openReader({ kind: "source", path: html.path }, html.version)
  ).rejects.toThrow("变化");
});

it("strips a Unicode child root correctly and rejects nested traversal without exposing partial entries", async () => {
  const directory = await fixture(),
    path = join(directory, "nested.zip");
  const child = new AdmZip();
  child.addFile("项目🙂/note.md", Buffer.from("正文"));
  const unsafe = new AdmZip();
  unsafe.addFile("safe/note.md", Buffer.from("正文"));
  const damaged = Buffer.from(
    unsafe.toBuffer().toString("latin1").replaceAll("safe/note.md", "../x/note.md"),
    "latin1"
  );
  const outer = new AdmZip();
  outer.addFile("child.zip", child.toBuffer());
  outer.addFile("unsafe.zip", damaged);
  outer.writeZip(path);
  const workspace = new ImportWorkspace(path);
  workspaces.push(workspace);
  await workspace.index();
  const scope = await workspace.expandArchive("child.zip");
  expect(workspace.archivePaths(scope, 0).entries.map(file => file.path)).toEqual([
    `${scope}/note.md`,
  ]);
  await expect(workspace.expandArchive("unsafe.zip")).rejects.toThrow(/path|越界/i);
  expect(
    workspace
      .paths(0)
      .files.filter(file => file.startsWith("@archives/"))
      .every(file => file.startsWith(scope + "/"))
  ).toBe(true);
});

it("bounds nested archive depth and revokes all child sources on close", async () => {
  const directory = await fixture(),
    path = join(directory, "nested.zip");
  let payload = Buffer.from("body");
  for (let index = 0; index < 7; index++) {
    const zip = new AdmZip();
    zip.addFile(index ? "child.zip" : "note.md", payload);
    payload = zip.toBuffer();
  }
  await writeFile(path, payload);
  const workspace = new ImportWorkspace(path);
  workspaces.push(workspace);
  await workspace.index();
  let child = "child.zip",
    scope = "";
  for (let index = 0; index < 4; index++) {
    scope = await workspace.expandArchive(child);
    child = workspace.archivePaths(scope, 0).entries[0].path;
  }
  await expect(workspace.expandArchive(child)).rejects.toThrow("四层");
  workspace.close();
  expect(() => workspace.archivePaths(scope, 0)).toThrow();
});

it("awaits unopened readers and staged archive handles before removing its temporary directory", async () => {
  const directory = await fixture(),
    file = join(directory, "note.md");
  await writeFile(file, "source");
  const workspace = new ImportWorkspace([file]);
  workspaces.push(workspace);
  await workspace.index();
  const zip = new AdmZip();
  zip.addFile("note.md", Buffer.from("body"));
  const writer = await workspace.beginStage("child.zip");
  await workspace.writeStage(writer, zip.toBuffer());
  const staged = await workspace.finishStage(writer);
  const temporary = workspace.directoryOf(staged.path),
    scope = await workspace.expandArchive(staged.path);
  const child = workspace.archivePaths(scope, 0).entries[0];
  await workspace.openReader({ kind: "source", path: child.path });
  await workspace.close();
  await expect(stat(temporary)).rejects.toMatchObject({ code: "ENOENT" });
});

it("accepts the original sized S-Pen footer only for SDOCX and rejects an arbitrary or damaged trailer", async () => {
  const directory = await fixture();
  const original = await readFile(
    resolve(
      __dirname,
      "../../../../src/importers/__tests__/fixtures/upstream/samsung/03-image-placement.sdocx"
    )
  );
  for (const [name, data] of [
    ["generic.zip", original],
    ["damaged.sdocx", Buffer.concat([original, Buffer.from("bad")])],
  ] as const) {
    const path = join(directory, name);
    await writeFile(path, data);
    const workspace = new ImportWorkspace(path);
    workspaces.push(workspace);
    await expect(workspace.index()).rejects.toThrow();
  }
  const path = join(directory, "real.sdocx");
  await writeFile(path, original);
  const workspace = new ImportWorkspace([path]);
  workspaces.push(workspace);
  await workspace.index();
  const image = workspace.paths(0).entries.find(file => file.path.endsWith(".png"));
  if (!image) throw new Error("Expected the actual corpus PNG");
  const bytes = await workspace.bytes(
    { kind: "source", path: image.path },
    1024 * 1024,
    image.version
  );
  expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
});

it("rejects a ZIP payload changed without changing its declared size or compression validity", async () => {
  const directory = await fixture(),
    path = join(directory, "changed.zip");
  const zip = new AdmZip();
  zip.addFile("payload.bin", Buffer.alloc(8192, 37));
  const entry = zip.getEntry("payload.bin");
  if (!entry) throw new Error("Missing fixture entry");
  entry.header.method = 0;
  const bytes = zip.toBuffer();
  if (bytes.readUInt16LE(8) !== 0)
    throw new Error("The corruption fixture must use a stored ZIP entry");
  const start = 30 + bytes.readUInt16LE(26) + bytes.readUInt16LE(28);
  bytes[start] ^= 1;
  await writeFile(path, bytes);
  const workspace = new ImportWorkspace(path);
  workspaces.push(workspace);
  await workspace.index();
  const file = workspace.paths(0).entries[0];
  await expect(
    workspace.bytes({ kind: "source", path: file.path }, 16 * 1024, file.version)
  ).rejects.toThrow("CRC");
});
