import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PdfCreateInput } from "@/types";
import type { CreateVLResource } from "@/types/vibe-learning";

const boundary = vi.hoisted(() => ({ invoke: vi.fn(), upload: vi.fn(), context: vi.fn() }));
vi.mock("@/electron", async original => ({
  ...(await original<typeof import("@/electron")>()),
  isElectron: true,
  invoke: boundary.invoke,
}));
vi.mock("@/commands/library-storage", async original => ({
  ...(await original<typeof import("@/commands/library-storage")>()),
  readLibraryFileContext: boundary.context,
}));
vi.mock("@/hooks/useUploadResource", () => ({ uploadResource: boundary.upload }));
vi.mock("@/features/pdfs/thumbnails", () => ({
  inspectPdfForImport: async () => ({ metadata: {}, image: null, pageCount: null }),
}));
vi.mock("@/hooks/useVideoProviders", () => ({
  useVideoProviders: () => ({ ready: true, providers: [] }),
}));
vi.mock("@/components/EntityPicker", () => ({ EntityPicker: () => null }));

import AddResourceModal from "../AddResourceModal";
import useSettingStore from "@/stores/useSettingStore";
import { invokingCommandScope, rememberDatabaseConnection } from "@/services/command-context";

const context = {
  databaseName: "upload.db",
  connectionId: "original",
  directory: "/library",
  home: "/home",
  locationId: "location",
};
let root: Root;
let host: HTMLDivElement;
let previousSetting: ReturnType<typeof useSettingStore.getState>["setting"];
let resources: Array<{
  params: CreateVLResource;
  database: string | undefined;
  connection: string | undefined;
}>;
let pdfs: Array<{
  params: PdfCreateInput;
  database: string | undefined;
  connection: string | undefined;
}>;
const onSuccess = vi.fn();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("crypto", webcrypto);
  vi.spyOn(webcrypto.subtle, "digest").mockResolvedValue(new ArrayBuffer(32));
  previousSetting = useSettingStore.getState().setting;
  useSettingStore.setState({
    setting: {
      ...previousSetting,
      database: { ...previousSetting.database, active: context.databaseName },
    },
  });
  rememberDatabaseConnection(context);
  resources = [];
  pdfs = [];
  boundary.context.mockResolvedValue(context);
  boundary.upload.mockResolvedValue("/library/resources/upload.pdf");
  boundary.invoke.mockImplementation(
    async (channel: string, params: CreateVLResource & PdfCreateInput) => {
      const scope = invokingCommandScope();
      if (channel === "pdf:import") {
        pdfs.push({ params, database: scope?.databaseName, connection: scope?.connectionId });
        return { pdf: { ...params, id: 42 }, created: true };
      }
      if (channel === "vl-create-resource") {
        resources.push({ params, database: scope?.databaseName, connection: scope?.connectionId });
        return { ...params, id: 10 };
      }
      if (channel === "vl-add-index-task") return { accepted: true, reason: "queued_new" };
      return {};
    }
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  useSettingStore.setState({ setting: previousSetting });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
async function upload(read: () => Promise<ArrayBuffer>) {
  await act(async () =>
    root.render(
      <AddResourceModal
        open
        projectId={1}
        mainDbName={context.databaseName}
        onClose={() => undefined}
        onSuccess={onSuccess}
      />
    )
  );
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("文件输入未就绪");
  const file = new File(["pdf"], "paper.pdf", { type: "application/pdf" });
  Object.defineProperty(file, "arrayBuffer", { value: read });
  Object.defineProperty(input, "files", { value: [file] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
}

it("上传 PDF 和创建 Notebook 资料使用同一库代次及文件上下文", async () => {
  await upload(async () => new Uint8Array([1, 2, 3]).buffer);
  await act(async () => {
    await vi.waitFor(() => expect(onSuccess).toHaveBeenCalledOnce());
  });
  expect(pdfs).toEqual([
    expect.objectContaining({ database: context.databaseName, connection: context.connectionId }),
  ]);
  expect(resources).toEqual([
    expect.objectContaining({
      database: context.databaseName,
      connection: context.connectionId,
      params: expect.objectContaining({
        sourceMetaInfo: JSON.stringify({ pdfId: 42, linkedFrom: "upload" }),
      }),
    }),
  ]);
  expect(boundary.upload.mock.calls[0]?.[2]).toEqual(context);
});

it("文件字节读取期间同名库重连后，不领取新代次继续导入或创建资料", async () => {
  const bytes = deferred<ArrayBuffer>();
  const read = vi.fn(() => bytes.promise);
  await upload(read);
  await act(async () => {
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  });
  await act(async () => rememberDatabaseConnection({ ...context, connectionId: "replacement" }));
  await act(async () => {
    bytes.resolve(new Uint8Array([1, 2, 3]).buffer);
    await bytes.promise;
  });
  expect(pdfs).toEqual([]);
  expect(resources).toEqual([]);
  expect(onSuccess).not.toHaveBeenCalled();
});

it("上传期间切库后，旧资源路径不能在新库创建资料", async () => {
  const uploaded = deferred<string>();
  boundary.upload.mockReturnValue(uploaded.promise);
  await upload(async () => new Uint8Array([1, 2, 3]).buffer);
  await act(async () => {
    await vi.waitFor(() => expect(boundary.upload).toHaveBeenCalledOnce());
  });
  await act(async () => {
    useSettingStore.setState({
      setting: {
        ...previousSetting,
        database: { ...previousSetting.database, active: "other.db" },
      },
    });
    rememberDatabaseConnection({ databaseName: "other.db", connectionId: "other" });
    uploaded.resolve("/library/resources/upload.pdf");
    await uploaded.promise;
  });
  expect(pdfs).toEqual([]);
  expect(resources).toEqual([]);
  expect(onSuccess).not.toHaveBeenCalled();
});
