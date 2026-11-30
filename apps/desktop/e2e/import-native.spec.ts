import { expect, test, type ElectronApplication } from "@playwright/test";
import { appendFile, copyFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createSandbox, availablePort, launch, disposeSandbox } from "./content-production/harness";
import type { ImportFile } from "@tau/content-import";
import type { NativeImportEvent } from "../shared/content-import-native";

test("closing a native scan releases staged ink and readers, and a fresh session still completes", async () => {
  test.setTimeout(120_000);
  const directory = await createSandbox("tau-native-cancel-");
  let running: ElectronApplication | undefined;
  try {
    const source = resolve(
      "src/importers/__tests__/fixtures/upstream/onenote/handwriting_recognition.one"
    );
    const { page } = await launch(directory, await availablePort(), value => {
      running = value;
    });
    const result = await page.evaluate(async source => {
      const invoke = <T>(channel: string, ...args: unknown[]) =>
        window.electron!.invoke<T>(channel, ...args);
      const session = await invoke<string>("import:open", [source]);
      await invoke("import:index", session);
      const { entries } = await invoke<{ entries: ImportFile[] }>("import:paths", session, 0);
      const reader = await invoke<string>("import:native-open", session, {
        importer: "onenote-file",
        files: entries,
      });
      let event: NativeImportEvent | null;
      let stagedDirectory: string | undefined;
      do {
        event = await invoke<NativeImportEvent | null>("import:native-next", session, reader);
        if (event?.kind === "item" && event.item.kind === "document") {
          const resource = event.item.resources?.[0];
          if (resource)
            stagedDirectory = await invoke<string>("import:directory", session, resource.path);
          break;
        }
      } while (event);
      const pending = invoke("import:native-next", session, reader);
      const settled = Promise.allSettled([pending]);
      await invoke("import:native-close", session, reader);
      await settled;
      let closed = false;
      try {
        await invoke("import:native-next", session, reader);
      } catch {
        closed = true;
      }
      await invoke("import:close", session);
      const fresh = await invoke<string>("import:open", [source]);
      await invoke("import:index", fresh);
      const nextFiles = await invoke<{ entries: ImportFile[] }>("import:paths", fresh, 0);
      const nextReader = await invoke<string>("import:native-open", fresh, {
        importer: "onenote-file",
        files: nextFiles.entries,
      });
      let documents = 0;
      for (;;) {
        const next = await invoke<NativeImportEvent | null>(
          "import:native-next",
          fresh,
          nextReader
        );
        if (!next) break;
        if (next.kind === "item" && next.item.kind === "document") documents++;
      }
      await invoke("import:close", fresh);
      return { closed, stagedDirectory, documents };
    }, source);
    expect(result.closed).toBe(true);
    expect(result.documents).toBe(2);
    if (!result.stagedDirectory)
      throw new Error("The real ink fixture did not stage an asset before cancellation");
    await expect(stat(result.stagedDirectory)).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    await disposeSandbox(directory, running);
  }
});

test("native parsing refuses a source changed after indexing before consuming its body", async () => {
  const directory = await createSandbox("tau-native-mutation-");
  let running: ElectronApplication | undefined;
  try {
    const file = join(directory, "changed.one");
    await copyFile(
      resolve("src/importers/__tests__/fixtures/upstream/onenote/testOneNote2016.one"),
      file
    );
    const { page } = await launch(directory, await availablePort(), value => {
      running = value;
    });
    const indexed = await page.evaluate(async file => {
      const session = await window.electron!.invoke<string>("import:open", [file]);
      await window.electron!.invoke("import:index", session);
      const files = await window.electron!.invoke<{ entries: ImportFile[] }>(
        "import:paths",
        session,
        0
      );
      return { session, files: files.entries };
    }, file);
    await appendFile(file, "changed");
    const failure = await page.evaluate(async ({ session, files }) => {
      try {
        const reader = await window.electron!.invoke<string>("import:native-open", session, {
          importer: "onenote-file",
          files,
        });
        await window.electron!.invoke("import:native-next", session, reader);
        return "unexpected success";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      } finally {
        await window.electron!.invoke("import:close", session);
      }
    }, indexed);
    expect(failure).toContain("变化");
  } finally {
    await disposeSandbox(directory, running);
  }
});
