import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Blob as NodeBlob } from "node:buffer";
import {
  BlobReader,
  BlobWriter,
  TextReader,
  Uint8ArrayReader,
  ZipReader,
  ZipWriter,
  type FileEntry,
} from "@zip.js/zip.js";
import { WHITEBOARD_FILE_LIMITS, type WhiteboardTransfer } from "@tau/collaboration";
import { readWhiteboardFile, writeWhiteboardFile } from "../transfer-file";

beforeEach(() => vi.stubGlobal("Blob", NodeBlob));
afterEach(() => vi.unstubAllGlobals());

const reference = "tau-collab-local:00000000-0000-4000-8000-000000000001";
const other = "tau-collab-asset:00000000-0000-4000-8000-000000000002";
const options = { useWebWorkers: false, useCompressionStream: false };
function bundle(resources: string[] = [reference]): WhiteboardTransfer {
  return {
    format: "whiteboard-transfer-v1",
    title: "白板",
    sourceDocumentId: "original",
    resources,
    contracts: {},
    pages: [],
    presentations: [],
  };
}
async function fixture(
  assets: { reference: string; path: string; name: string; mime: string; size: number }[],
  files: Record<string, Uint8Array>,
  data = bundle()
) {
  const zip = new ZipWriter(new BlobWriter("application/zip"), options);
  await zip.add(
    "manifest.json",
    new TextReader(JSON.stringify({ format: "tau-whiteboard-archive", version: 1, assets }))
  );
  await zip.add("board.json", new TextReader(JSON.stringify(data)));
  for (const [name, bytes] of Object.entries(files))
    await zip.add(name, new Uint8ArrayReader(bytes), { level: 0 });
  return zip.close();
}
const asset = {
  reference,
  path: "assets/00001.bin",
  name: "附件.bin",
  mime: "application/octet-stream",
  size: 3,
};

it("ZIP 保留同名附件的各自原始字节，重复引用只存一份，公网地址原样保留", async () => {
  const sources = new Map([
    [reference, new Uint8Array([0, 255, 1])],
    [other, new Uint8Array([200, 0, 100])],
  ]);
  const data = bundle([reference, other, reference, "https://media.test/image.png"]);
  const file = await writeWhiteboardFile(data, async ref => {
    const bytes = sources.get(ref);
    if (!bytes) throw new Error("缺失附件");
    return {
      name: "同名.bin",
      mime: "application/octet-stream",
      size: bytes.length,
      read: async (offset, length) => bytes.slice(offset, offset + length),
    };
  });
  const reader = new ZipReader(new BlobReader(file), options);
  try {
    const files = (await reader.getEntries()).filter(
      (entry): entry is FileEntry => !entry.directory && entry.filename.startsWith("assets/")
    );
    const contents = await Promise.all(
      files.map(async entry => [
        ...new Uint8Array(await entry.arrayBuffer({ ...options, checkSignature: true })),
      ])
    );
    expect(contents).toEqual([
      [0, 255, 1],
      [200, 0, 100],
    ]);
  } finally {
    await reader.close();
  }
  const restored = await readWhiteboardFile(file, () => undefined);
  try {
    expect(restored.bundle).toEqual(data);
    for (const [ref, bytes] of sources) {
      const resource = await restored.readResource?.(ref);
      expect(resource?.name).toBe("同名.bin");
      if (!resource) throw new Error("缺失附件");
      expect(new Uint8Array(await resource.blob.arrayBuffer())).toEqual(bytes);
    }
  } finally {
    await restored.close();
  }
});

it.each([
  { assets: [asset], files: {}, reason: /缺失/ },
  { assets: [asset, asset], files: { [asset.path]: new Uint8Array([1, 2, 3]) }, reason: /重复/ },
  {
    assets: [{ ...asset, size: 1 }],
    files: { [asset.path]: new Uint8Array([1, 2, 3]) },
    reason: /大小/,
  },
  {
    assets: [{ ...asset, path: "assets/../../outside.bin" }],
    files: { [asset.path]: new Uint8Array([1, 2, 3]) },
    reason: /清单/,
  },
  { assets: [], files: {}, reason: /清单/ },
])(
  "缺失、重复、越界路径和大小不符的附件在读取阶段拒绝：$reason",
  async ({ assets, files, reason }) => {
    await expect(readWhiteboardFile(await fixture(assets, files), () => undefined)).rejects.toThrow(
      reason
    );
  }
);

it("附件损坏时即使包内文件表仍然完整也不能通过校验", async () => {
  const payload = new Uint8Array([251, 252, 253]);
  const original = await fixture([asset], { [asset.path]: payload });
  const bytes = Buffer.from(await original.arrayBuffer()),
    offset = bytes.indexOf(payload);
  expect(offset).toBeGreaterThan(0);
  bytes[offset] ^= 1;
  await expect(readWhiteboardFile(new Blob([bytes]), () => undefined)).rejects.toThrow(/CRC32/);
});

it("超限附件在读取内容前拒绝，来源读取不完整时停止导出", async () => {
  let read = false;
  await expect(
    writeWhiteboardFile(bundle(), async () => ({
      name: "large.mp4",
      mime: "video/mp4",
      size: WHITEBOARD_FILE_LIMITS.asset + 1,
      read: async () => {
        read = true;
        return new Uint8Array();
      },
    }))
  ).rejects.toThrow(/预算/);
  expect(read).toBe(false);
  await expect(
    writeWhiteboardFile(bundle(), async () => ({
      name: "truncated.bin",
      mime: "application/octet-stream",
      size: 3,
      read: async () => new Uint8Array([1]),
    }))
  ).rejects.toThrow(/资源已变化/);
});

it("JSON 白板包超限时在读取正文前拒绝", async () => {
  const file = new Blob(["{}"], { type: "application/json" });
  Object.defineProperty(file, "size", { value: WHITEBOARD_FILE_LIMITS.data + 1 });
  const text = vi.spyOn(file, "text");
  await expect(readWhiteboardFile(file, () => undefined)).rejects.toThrow(/预算/);
  expect(text).not.toHaveBeenCalled();
});
