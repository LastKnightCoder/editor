import { File as NodeFile } from "node:buffer";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rememberDatabaseConnection } from "@/services/command-context";
import { FolderImportDialog } from "../FolderImportDialog";
import type { ScannedPdf } from "../../import-scan";

const boundary = vi.hoisted(() => ({
  lookups: [] as { database: string | undefined; hashes: string[] }[],
}));
vi.mock("@/electron", async importOriginal => {
  const { invokingCommandScope } = await import("@/services/command-context");
  return {
    ...(await importOriginal<typeof import("@/electron")>()),
    on: vi.fn(),
    invoke: async (channel: string, input: { hashes: string[] }) => {
      if (channel !== "pdf:find-by-hash") throw new Error(`Unexpected ${channel}`);
      boundary.lookups.push({
        database: invokingCommandScope()?.databaseName,
        hashes: input.hashes,
      });
      return [];
    },
  };
});
vi.mock("../../queries", async importOriginal => ({
  ...(await importOriginal<typeof import("../../queries")>()),
  useDatabaseReady: () => ({ database: "A.db", ready: true }),
}));

let root: Root;
let host: HTMLDivElement;
const render = (files: ScannedPdf[] | null) =>
  root.render(
    <FolderImportDialog
      files={files}
      inherit={null}
      onClose={() => undefined}
      onImport={() => undefined}
    />
  );
beforeEach(() => {
  vi.stubGlobal("File", NodeFile);
  boundary.lookups = [];
  rememberDatabaseConnection({ databaseName: "A.db", connectionId: "connection-A" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("文件夹预览逐份读取文件，哈希期间切库后仍在发起库查重", async () => {
  const first = new File([Uint8Array.of(1)], "first.pdf");
  const second = new File([Uint8Array.of(2)], "second.pdf");
  let release!: (bytes: ArrayBuffer) => void;
  vi.spyOn(first, "arrayBuffer").mockImplementation(
    () =>
      new Promise(resolve => {
        release = resolve;
      })
  );
  const readSecond = vi.spyOn(second, "arrayBuffer");
  await act(async () =>
    render([
      { file: first, dirs: ["课程"] },
      { file: second, dirs: ["课程"] },
    ])
  );
  expect(readSecond).not.toHaveBeenCalled();
  rememberDatabaseConnection({ databaseName: "B.db", connectionId: "connection-B" });
  await act(async () => release(Uint8Array.of(1).buffer));
  await vi.waitFor(() => expect(boundary.lookups.map(lookup => lookup.database)).toEqual(["A.db"]));
  const hashes = boundary.lookups[0].hashes;
  expect(new Set(hashes).size).toBe(2);
});

it("取消预览后不再读取后续文件或提交查重", async () => {
  const first = new File([Uint8Array.of(1)], "first.pdf");
  const second = new File([Uint8Array.of(2)], "second.pdf");
  let release!: (bytes: ArrayBuffer) => void;
  vi.spyOn(first, "arrayBuffer").mockImplementation(
    () =>
      new Promise(resolve => {
        release = resolve;
      })
  );
  const readSecond = vi.spyOn(second, "arrayBuffer");
  await act(async () =>
    render([
      { file: first, dirs: ["课程"] },
      { file: second, dirs: ["课程"] },
    ])
  );
  await act(async () => render(null));
  await act(async () => release(Uint8Array.of(1).buffer));
  expect(readSecond).not.toHaveBeenCalled();
  expect(boundary.lookups).toEqual([]);
});
