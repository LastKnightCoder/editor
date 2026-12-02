import { expect, it } from "vitest";
import { xmlEvents, resourceBytes } from "../enex-xml";

const signal = () => new AbortController().signal;
async function* bytes(text: string) {
  yield new TextEncoder().encode(text);
}

it("keeps a long resource text bounded even when the source supplies one chunk", async () => {
  // A production pressure run exposed a whole-resource SAX buffer before explicit flushing.
  const text = "dXV1".repeat(64 * 1024);
  const events = xmlEvents(bytes(`<data>${text}</data>`), signal())[Symbol.asyncIterator]();
  expect((await events.next()).value).toMatchObject({ kind: "open", name: "data" });
  let total = 0,
    largest = 0;
  for await (const chunk of resourceBytes(events, signal())) {
    total += chunk.length;
    largest = Math.max(largest, chunk.length);
  }
  expect(total).toBe(192 * 1024);
  expect(largest).toBeLessThanOrEqual(16 * 1024);
});

it.each(["<data>!!!!</data>", "<data>dQ=</data>", "<data>dQ==AAAA</data>", "<data>dXV1"])(
  "rejects corrupt resource data: %s",
  async text => {
    const events = xmlEvents(bytes(text), signal())[Symbol.asyncIterator]();
    await events.next();
    await expect(
      (async () => {
        for await (const _ of resourceBytes(events, signal())) {
          /* consume */
        }
      })()
    ).rejects.toThrow();
  }
);
