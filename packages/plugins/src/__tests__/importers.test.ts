import { expect, it } from "vitest";
import { ImporterRegistry } from "@tau/content-import";
import { defineImporter, definePlugin } from "../index";
import { createMemoryStorage, PluginHost } from "../host";

it("activates a real SDK importer contribution and disposes it with the plugin scope", async () => {
  const registry = new ImporterRegistry();
  const host = new PluginHost({
    workspaceId: "fixture",
    storage: createMemoryStorage(),
    importers: {
      register: (context, definition) =>
        registry.register(context.pluginId, definition, context.signal),
    },
  });
  host.registerTrusted(
    definePlugin({
      id: "example.import",
      name: "Import",
      version: "1.0.0",
      create: () => ({
        activate(context) {
          context.importers?.register(
            defineImporter({
              id: "json",
              name: "Personal JSON",
              extensions: ["json"],
              detect: () => ({ confidence: "certain" }),
              async *scan(source, { signal }) {
                for await (const file of source.files(signal))
                  yield {
                    kind: "document",
                    sourceId: file.path,
                    title: file.path,
                    folder: [],
                    body: { markdown: await source.readText(file.path, signal) },
                  };
              },
            })
          );
        },
      }),
    })
  );
  await host.enable("example.import");
  const importer = registry.get("example.import:json");
  const matches = await registry.detect(
    {
      name: "notes.json",
      kind: "files",
      paths: ["notes.json"],
      extensions: new Set(["json"]),
      markers: [],
    },
    new AbortController().signal
  );
  expect(matches[0].importer.id).toBe(importer.id);
  await host.disable("example.import");
  expect(importer.signal.aborted).toBe(true);
  expect(registry.getSnapshot()).toEqual([]);
  await host.dispose();
});
