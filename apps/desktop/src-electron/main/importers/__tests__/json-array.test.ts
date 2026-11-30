// @vitest-environment node
import { expect, it } from "vitest";
import { readJsonObjects } from "../json-array";

async function collect(text: string, width: number, maxBytes?: number) {
  const bytes = new TextEncoder().encode(text),
    values = [];
  async function* input() {
    for (let offset = 0; offset < bytes.length; offset += width)
      yield bytes.subarray(offset, offset + width);
  }
  for await (const value of readJsonObjects(input(), () => undefined, maxBytes)) values.push(value);
  return values;
}

it("streams records across UTF-8, escaped quote and nested collection boundaries", async () => {
  const values = [
    {
      title: "中文🙂",
      text: 'quoted \\" }, [',
      children: [{ text: "one\ntwo", array: [1, null] }],
    },
    { end: true },
  ];
  for (const width of [1, 2, 7, 65536])
    expect(await collect("\ufeff" + JSON.stringify(values), width)).toEqual(values);
});

it("rejects malformed separators, truncation, invalid UTF-8 and oversized individual records", async () => {
  for (const text of ["", "{}", "[{},]", "[{} {}]", "[{]}", '[{"a":', "[{}]x", "[1]", "[[{}]]"])
    await expect(collect(text, 2)).rejects.toThrow();
  await expect(collect('[{"text":"longer than budget"}]', 1, 12)).rejects.toThrow("预算");
  async function* invalid() {
    yield new Uint8Array([91, 123, 34, 120, 34, 58, 34, 255, 34, 125, 93]);
  }
  await expect(async () => {
    for await (const value of readJsonObjects(invalid(), () => undefined)) void value;
  }).rejects.toThrow();
});

it("closes its source on cancellation and does not consume the next record early", async () => {
  let pulled = 0,
    closed = false;
  async function* source() {
    try {
      for (const text of ['[{"n":1}', ',{"n":2}]']) {
        pulled++;
        yield new TextEncoder().encode(text);
      }
    } finally {
      closed = true;
    }
  }
  for await (const value of readJsonObjects(source(), () => undefined)) {
    expect(value).toEqual({ n: 1 });
    break;
  }
  expect(pulled).toBe(1);
  expect(closed).toBe(true);
});
