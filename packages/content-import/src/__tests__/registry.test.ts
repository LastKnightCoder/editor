import { expect, it } from "vitest";
import { defineImporter, ImporterRegistry } from "../registry.ts";
import type { ImportSource } from "../types.ts";

const source: ImportSource = {
  kind: "files",
  name: "notes.json",
  markers: [],
  async *files() {},
  async *read() {},
  readText: async () => "",
  stage: async () => {
    throw new Error("unused");
  },
};

it("disabling a plugin revokes its contribution and rejects late scan results", async () => {
  const registry = new ImporterRegistry();
  const activation = new AbortController();
  let finish: (() => void) | undefined;
  const pending = new Promise<void>(resolve => {
    finish = resolve;
  });
  const registration = registry.register(
    "example",
    defineImporter({
      id: "notes",
      name: "Notes",
      extensions: ["json"],
      detect: () => ({ confidence: "certain" }),
      async *scan() {
        await pending;
        yield {
          kind: "document",
          sourceId: "1",
          title: "One",
          folder: [],
          body: { markdown: "One" },
        };
      },
    }),
    activation.signal
  );
  const scan = registry.scan("example:notes", source, {
    signal: new AbortController().signal,
    progress() {},
  });
  const next = scan.next();
  activation.abort();
  finish?.();
  await expect(next).rejects.toThrow();
  expect(registry.getSnapshot()).toEqual([]);
  registration.dispose();
});

it("namespaces formats independently and requires selection for equally certain matches", async () => {
  const registry = new ImporterRegistry();
  for (const owner of ["first", "second"])
    registry.register(
      owner,
      {
        id: "json",
        name: owner,
        extensions: ["json"],
        detect: () => ({ confidence: "certain" }),
        async *scan() {},
      },
      new AbortController().signal
    );
  const matches = await registry.detect(
    {
      kind: "files",
      name: "notes.json",
      markers: [],
      paths: ["notes.json"],
      extensions: new Set(["json"]),
    },
    new AbortController().signal
  );
  expect(matches.map(match => match.importer.id)).toEqual(["first:json", "second:json"]);
});
