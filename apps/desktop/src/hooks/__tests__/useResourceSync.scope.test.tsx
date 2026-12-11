import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import useResourceSync from "../useResourceSync";
import useSettingStore, { ESync } from "@/stores/useSettingStore";
import { listLocalSkipDownloads, addLocalSkipDownloads } from "@/commands";
import { invokingCommandScope } from "@/services/command-context";

const wire = vi.hoisted(() => ({
  read: vi.fn(),
  start: vi.fn(),
  retry: vi.fn(),
  refresh: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("@/commands", () => ({
  getResourceSyncSnapshot: wire.read,
  startResourceSync: wire.start,
  retryFailedResourceSync: wire.retry,
  refreshResourceSyncStatuses: wire.refresh,
  cancelResourceSync: wire.cancel,
  scanLocalLargeResources: vi.fn(async () => ({
    thresholdMB: 50,
    normalUploadCount: 0,
    normalTotalBytes: 0,
    largePending: [],
  })),
  planResourceSync: vi.fn(async () => ({
    thresholdMB: 50,
    normalUploadCount: 0,
    normalDownloadCount: 0,
    normalTotalBytes: 0,
    largePending: [],
  })),
  downloadSingleResourceFile: vi.fn(async () => ({ ok: true })),
  listLocalSkipDownloads: vi.fn(async () => []),
  addLocalSkipDownloads: vi.fn(async () => []),
  removeLocalSkipDownloads: vi.fn(async () => []),
}));
let root: Root, host: HTMLDivElement, query: QueryClient, hook: ReturnType<typeof useResourceSync>;
const original = useSettingStore.getState().setting;
function Probe() {
  hook = useResourceSync();
  return null;
}
const gate = () => {
  let release!: () => void;
  const promise = new Promise<void>(resolve => {
    release = resolve;
  });
  return { promise, release };
};
beforeEach(async () => {
  vi.clearAllMocks();
  useSettingStore.setState({
    setting: {
      ...original,
      database: {
        active: "A.db",
        databases: [
          { name: "A.db", version: 1 },
          { name: "B.db", version: 1 },
        ],
      },
      sync: {
        ...original.sync,
        active: ESync.Plugin,
        plugin: { id: "fixture.sync", configurations: { "fixture.sync": {} } },
      },
    },
  });
  wire.read.mockImplementation(async () => ({
    progress: { status: "idle", currentFile: invokingCommandScope()?.databaseName },
    statusFile: { provider: "plugin", config: {}, lastSyncTime: null, files: {} },
  }));
  wire.cancel.mockResolvedValue({ ok: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  query = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={query}>
        <Probe />
      </QueryClientProvider>
    )
  );
  await vi.waitFor(() => expect(hook.progress.currentFile).toBe("A.db"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  query.clear();
  host.remove();
  useSettingStore.setState({ setting: original });
});

it("A的迟到回执不会清除B的进行中状态，切库后B可独立启动和停止", async () => {
  const enteredA = gate(),
    enteredB = gate(),
    resumeA = gate(),
    resumeB = gate();
  const calls: string[] = [],
    stopped: string[] = [];
  wire.start.mockImplementation(async () => {
    const database = invokingCommandScope()?.databaseName ?? "missing";
    calls.push(database);
    if (database === "A.db") {
      enteredA.release();
      await resumeA.promise;
    } else {
      enteredB.release();
      await resumeB.promise;
    }
    return { ok: true };
  });
  wire.cancel.mockImplementation(async () => {
    stopped.push(invokingCommandScope()?.databaseName ?? "missing");
    return { ok: true };
  });
  let a: ReturnType<typeof hook.run> | undefined, b: ReturnType<typeof hook.run> | undefined;
  try {
    await act(async () => {
      a = hook.run("sync");
      await enteredA.promise;
    });
    await act(async () =>
      useSettingStore.setState(state => ({
        setting: { ...state.setting, database: { ...state.setting.database, active: "B.db" } },
      }))
    );
    await vi.waitFor(() => expect(hook.progress.currentFile).toBe("B.db"));
    await act(async () => {
      b = hook.run("sync");
      await enteredB.promise;
    });
    expect(hook.submitting).toBe(true);
    await act(async () => {
      resumeA.release();
      await a;
    });
    expect(hook.submitting).toBe(true);
    expect(hook.progress.currentFile).toBe("B.db");
    await act(async () => {
      await hook.cancel();
    });
    expect(stopped).toEqual(["B.db"]);
    await act(async () => {
      resumeB.release();
      await b;
    });
    expect(hook.submitting).toBe(false);
    expect(calls).toEqual(["A.db", "B.db"]);
  } finally {
    resumeA.release();
    resumeB.release();
    await Promise.allSettled([a, b]);
  }
});

it("切库后排除名单的迟到读取与写入回执均不污染当前库", async () => {
  const readGate = gate(),
    writeGate = gate();
  vi.mocked(listLocalSkipDownloads).mockImplementation(async () => {
    if (invokingCommandScope()?.databaseName === "A.db") {
      await readGate.promise;
      return [{ fileName: "a-only.pdf", updatedAt: 1 }];
    }
    return [{ fileName: "b-only.pdf", updatedAt: 1 }];
  });
  vi.mocked(addLocalSkipDownloads).mockImplementation(async () => {
    await writeGate.promise;
    return [{ fileName: "a-added.pdf", updatedAt: 1 }];
  });
  let writing: Promise<void> | undefined;
  try {
    await act(async () =>
      useSettingStore.setState(state => ({
        setting: {
          ...state.setting,
          sync: {
            ...state.setting.sync,
            plugin: { id: "fixture.sync", configurations: { "fixture.sync": { changed: true } } },
          },
        },
      }))
    );
    await act(async () => {
      writing = hook.addSkipDownloads([{ fileName: "a-added.pdf" }]);
    });
    await act(async () =>
      useSettingStore.setState(state => ({
        setting: { ...state.setting, database: { ...state.setting.database, active: "B.db" } },
      }))
    );
    await vi.waitFor(() =>
      expect(hook.localSkipDownloads.map(item => item.fileName)).toEqual(["b-only.pdf"])
    );
    await act(async () => {
      readGate.release();
      writeGate.release();
      await writing;
    });
    expect(hook.localSkipDownloads.map(item => item.fileName)).toEqual(["b-only.pdf"]);
  } finally {
    readGate.release();
    writeGate.release();
    await writing;
  }
});
