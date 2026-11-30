import { describe, expect, it } from "vitest";
import { readCsvRecords, readImportText, readImportSample } from "../stream.ts";

const signal = new AbortController().signal;
async function* chunks(text: string, size: number) {
  const bytes = new TextEncoder().encode(text);
  for (let offset = 0; offset < bytes.length; offset += size)
    yield bytes.slice(offset, offset + size);
}

describe("streamed source decoding", () => {
  it("rejects an extreme empty-field row before allocating an unbounded cell array", async () => {
    let records = 0;
    await expect(async () => {
      for await (const _record of readCsvRecords(chunks(",".repeat(20000), 256), signal)) records++;
    }).rejects.toThrow("column budget");
    expect(records).toBe(0);
  });
  it("preserves multibyte characters split between byte chunks", async () => {
    expect(await readImportText(chunks("目录🧭\n正文", 1), signal)).toBe("目录🧭\n正文");
  });

  it("stops reading at the document budget instead of buffering the entire source", async () => {
    let reads = 0;
    async function* source() {
      for (let i = 0; i < 100; i++) {
        reads++;
        yield new Uint8Array(16);
      }
    }
    await expect(readImportText(source(), signal, 32)).rejects.toThrow("budget");
    expect(reads).toBe(3);
  });

  it("parses quoted multiline CSV independently of byte boundaries", async () => {
    const input = '\uFEFF名称,说明\r\n甲,"第一行\r\n第二行"\r\n乙,"含""引号""与,逗号"';
    const expected = [
      ["名称", "说明"],
      ["甲", "第一行\r\n第二行"],
      ["乙", '含"引号"与,逗号'],
    ];
    for (const size of [1, 2, 7, 64]) {
      const rows = [];
      for await (const record of readCsvRecords(chunks(input, size), signal)) rows.push(record);
      expect(rows).toEqual(expected);
    }
  });

  it("rejects a truncated quoted record instead of silently importing damaged data", async () => {
    await expect(async () => {
      for await (const row of readCsvRecords(chunks('a,b\n1,"unfinished', 2), signal)) void row;
    }).rejects.toThrow("Unterminated");
  });

  it("cancellation closes the producer without consuming remaining bytes", async () => {
    const controller = new AbortController();
    let closed = false;
    async function* source() {
      try {
        yield new Uint8Array([65]);
        controller.abort();
        yield new Uint8Array([66]);
      } finally {
        closed = true;
      }
    }
    await expect(readImportText(source(), controller.signal)).rejects.toThrow();
    expect(closed).toBe(true);
  });
});

it("closes detection readers at a bounded prefix without fetching the rest", async () => {
  let closed = false,
    reads = 0;
  async function* source() {
    try {
      for (let index = 0; index < 1000; index++) {
        reads++;
        yield new Uint8Array(16384).fill(65);
      }
    } finally {
      closed = true;
    }
  }
  const sample = await readImportSample(source(), signal);
  expect(sample).toBe("A".repeat(65536));
  expect(reads).toBe(4);
  expect(closed).toBe(true);
});
