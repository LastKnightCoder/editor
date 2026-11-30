import { act } from "react";
import { File as NodeFile } from "node:buffer";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pdf } from "@/types";
import type { LibraryFileContext } from "@/commands/contracts/library-storage";
import type { CommandScope } from "@/services/command-context";
import { getDatabaseConnection, rememberDatabaseConnection } from "@/services/command-context";
import { usePdfActions } from "../queries";

const state = vi.hoisted(() => ({
  active: "A.db",
  stage: "reading",
  entered: () => undefined as void,
  resume: Promise.resolve(),
  records: new Map<string, Pdf>(),
  revealed: [] as string[],
  uploadedBytes: [] as number[],
  contexts: {} as Record<string, LibraryFileContext>,
  invoke: async (channel: string, pdf: Pdf, scope?: CommandScope): Promise<unknown> => {
    throw new Error(`Unexpected ${channel} for PDF ${pdf.id} in ${scope?.databaseName}`);
  },
}));
vi.mock("@/electron", async () => {
  const { invokingCommandScope } = await import("@/services/command-context");
  return {
    invoke: (channel: string, pdf: Pdf) => state.invoke(channel, pdf, invokingCommandScope()),
  };
});
vi.mock("@/commands/file", async () => {
  const { currentCommandScope } = await import("@/services/command-context");
  return {
    readBinaryFile: async () => {
      const owner = currentCommandScope()?.databaseName ?? state.active;
      if (state.stage === "reading") {
        state.entered();
        await state.resume;
      }
      return new Uint8Array([owner === "A.db" ? 1 : 2]);
    },
    showInFolder: async (filename: string) => {
      state.revealed.push(filename);
    },
    selectFile: async () => null,
    convertFileSrc: async (value: string) => value,
    getDirectoryName: async () => "",
    getFileExtension: async () => "pdf",
    getHomeDir: async () => "C:/fixture-home",
    compressImage: vi.fn(),
  };
});
vi.mock("@/commands", async () => ({
  ...(await import("@/commands/pdf")),
  ...(await import("@/commands/file")),
}));
vi.mock("@/commands/library-storage", async () => {
  const { currentCommandScope } = await import("@/services/command-context");
  return {
    readLibraryFileContext: async (scope = currentCommandScope()) =>
      state.contexts[scope?.databaseName ?? state.active],
  };
});
vi.mock("@/commands/extra", () => ({ resolvePath: async (...parts: string[]) => parts.join("/") }));
vi.mock("@/commands/plugin-local", () => ({
  uploadPluginResource: async (request: { file: { content: Uint8Array } }) => {
    state.uploadedBytes.push(...request.file.content);
    if (state.stage === "uploading") {
      state.entered();
      await state.resume;
    }
    return "https://upload.test/a.pdf";
  },
}));
vi.mock("@/stores/useSettingStore", () => ({
  default: Object.assign(
    (selector: (value: { setting: { database: { active: string } } }) => unknown) =>
      selector({ setting: { database: { active: state.active } } }),
    {
      getState: () => ({
        setting: {
          imageBed: {
            active: "plugin",
            plugin: { id: "fixture", configurations: { fixture: {} } },
          },
        },
      }),
    }
  ),
  EImageBed: { Local: "local", Plugin: "plugin" },
}));
vi.mock("@/stores/useGlobalStateStore", () => ({ default: vi.fn() }));
vi.mock("@/utils", () => ({ remoteResourceToLocal: vi.fn() }));
vi.mock("@/utils/resouce", () => ({ copyFileToLocal: vi.fn() }));
vi.mock("../thumbnails", () => ({ saveThumbnailFromBytes: vi.fn() }));
vi.mock("../i18n", () => ({
  pdfText: (value: string) => value,
  pdfValue: (value: unknown) => value,
}));
vi.mock("@/app/settingsStore", () => ({
  useSettingsStore: { getState: () => ({ closeSettings: vi.fn() }) },
}));
vi.mock("@/services/notifications/ai.i18n", () => ({ aiNotifyText: vi.fn() }));
vi.mock("@/services/notifications/aiNotify", () => ({
  isViewingPage: vi.fn(),
  notifyAiTask: vi.fn(),
}));
vi.mock("@/services/page-navigation", () => ({ openPage: vi.fn() }));
vi.mock("@tau/ui", () => ({
  toast: { loading: vi.fn(), resolve: vi.fn(), dismiss: vi.fn(), error: vi.fn() },
}));

let root: Root;
let host: HTMLDivElement;
let query: QueryClient;
let currentActions: ReturnType<typeof usePdfActions>;
const row = (name: string): Pdf => ({
  id: 1,
  fileName: `${name}.pdf`,
  filePath: "~/.editor/resources/a.pdf",
  isLocal: true,
  remoteUrl: "",
  tags: [],
  category: "",
  createTime: 1,
  updateTime: 1,
});
const entry = () =>
  ({ id: 1, title: "A", raw: row("A") }) as Parameters<typeof currentActions.uploadToCloud>[0];
function Harness() {
  currentActions = usePdfActions();
  return null;
}
beforeEach(async () => {
  vi.stubGlobal("File", NodeFile);
  state.active = "A.db";
  state.revealed = [];
  state.uploadedBytes = [];
  state.records = new Map([
    ["A.db", row("A")],
    ["B.db", row("B")],
  ]);
  state.contexts = Object.fromEntries(
    ["A", "B"].map(name => [
      `${name}.db`,
      {
        databaseName: `${name}.db`,
        connectionId: `connection-${name}`,
        locationId: `location-${name}`,
        directory: `D:/资料 ${name}`,
        historicalDirectories: [],
        home: "C:/fixture-home",
      },
    ])
  );
  for (const name of ["A", "B"])
    rememberDatabaseConnection({ databaseName: `${name}.db`, connectionId: `connection-${name}` });
  rememberDatabaseConnection({ databaseName: "A.db", connectionId: "connection-A" });
  state.invoke = async (channel, pdf, scope) => {
    if (channel !== "update-pdf") throw new Error("Unexpected IPC channel");
    const owner = scope?.databaseName ?? state.active;
    if (scope && getDatabaseConnection(owner)?.connectionId !== scope.connectionId)
      throw new Error("DATABASE_CONNECTION_CHANGED");
    state.records.set(owner, pdf);
    return pdf;
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  query = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={query}>
        <Harness />
      </QueryClientProvider>
    )
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  query.clear();
  host.remove();
  vi.unstubAllGlobals();
});
describe("PDF操作的发起库归属", () => {
  it.each(["reading", "uploading"])(
    "%s 期间切库只更新发起库，其他库同编号PDF保持原样",
    async stage => {
      state.stage = stage;
      let ready!: () => void, release!: () => void;
      const entered = new Promise<void>(resolve => {
        ready = resolve;
      });
      state.resume = new Promise<void>(resolve => {
        release = resolve;
      });
      state.entered = ready;
      const pending = currentActions.uploadToCloud(entry());
      await entered;
      state.active = "B.db";
      rememberDatabaseConnection({ databaseName: "B.db", connectionId: "connection-B" });
      release();
      await pending;
      expect(state.uploadedBytes).toEqual([1]);
      expect(state.records.get("A.db")).toMatchObject({
        isLocal: false,
        remoteUrl: "https://upload.test/a.pdf",
      });
      expect(state.records.get("B.db")).toEqual(row("B"));
    }
  );
  it("选择系统文件定位前按库展开托管标识，外部路径保持原意", async () => {
    await currentActions.reveal(entry());
    const external = entry();
    external.raw.filePath = "E:/外部资料/original.pdf";
    await currentActions.reveal(external);
    expect(state.revealed).toEqual(["D:/资料 A/resources/a.pdf", "E:/外部资料/original.pdf"]);
  });
});
