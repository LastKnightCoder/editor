import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "@tau/ui";
import type {
  LibraryLocation,
  LibraryCatalogSnapshot,
  LibraryMoveState,
} from "@/commands/contracts/library-storage";
import useSettingStore from "@/stores/useSettingStore";
import { LIBRARY_CATALOG_QUERY, useLibraryMoveDialogs } from "../catalog";
import { CreateLibraryForm } from "../CreateLibraryForm";
import { LibraryGate } from "../LibraryGate";
import { LibraryUnavailable } from "../LibraryUnavailable";

const transport = vi.hoisted(() => ({
  read: vi.fn(),
  create: vi.fn(),
  open: vi.fn(),
  select: vi.fn(),
  exists: vi.fn(),
  moves: vi.fn(),
}));
vi.mock("@/commands/library-storage", () => ({
  readLibraryCatalog: transport.read,
  readLibraryMoves: transport.moves,
  createLibrary: transport.create,
  openLibraryDirectory: transport.open,
  relocateLibraryDirectory: vi.fn(),
}));
vi.mock("@/commands/file", () => ({ selectFile: transport.select, pathExists: transport.exists }));
vi.mock("../i18n", () => ({ useLibraryStorageI18n: () => ({ t: (key: string) => key }) }));
vi.mock("@/app/WindowControls", () => ({
  MacTrafficLights: () => null,
  WindowControls: () => null,
}));

let host: HTMLDivElement;
let root: Root;
let query: QueryClient;
const original = useSettingStore.getState();
const location: LibraryLocation = {
  id: "library-id",
  name: "研究.db",
  root: "D:/资料/研究",
  locationId: "location-id",
  sourceId: "source-id",
  layout: "directory",
  historicalRoots: [],
  modelDirectories: {},
};
const catalog = (libraries: LibraryLocation[]): LibraryCatalogSnapshot => ({
  version: 1,
  revision: 1,
  libraries,
  defaultParent: "D:/资料",
});
const button = (text: string, container: ParentNode = host) => {
  const match = [...container.querySelectorAll("button")].find(item =>
    item.textContent?.includes(text)
  );
  if (!match) throw new Error("Missing action " + text);
  return match;
};
async function name(value: string, container: ParentNode = host) {
  const input = container.querySelector<HTMLInputElement>("#library-name");
  if (!input) throw new Error("Missing library name input");
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!set) throw new Error("Missing native input setter");
    set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function submit(container: ParentNode = host) {
  const form = container.querySelector("form");
  if (!form) throw new Error("Missing library creation form");
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  transport.read.mockReset();
  transport.create.mockReset();
  transport.open.mockReset();
  transport.exists.mockReset();
  transport.moves.mockReset().mockResolvedValue({ blocking: false, operations: [] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  query = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  useSettingStore.setState({
    inited: true,
    setting: { ...original.setting, database: { active: "", databases: [] } },
  });
});

describe("迁移结果提示", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    useLibraryMoveDialogs.getState().close();
    vi.restoreAllMocks();
  });

  it("查看遗留文件后重开应用不再提示，同一资料库的新迁移仍会提示", async () => {
    // 已提示回执曾只存于会话，导致每次重开应用都再次提醒原位置的遗留文件。
    const success = vi.spyOn(toast, "success").mockReturnValue(0);
    const operation: LibraryMoveState = {
      request: {
        id: "move-first",
        name: location.name,
        locationId: "before",
        target: location.root,
      },
      sourceRoot: "C:/旧资料",
      status: "complete",
      phase: "complete",
      copiedBytes: 0,
      totalBytes: 0,
      locationChanged: true,
      retainedSource: ["C:/旧资料"],
      retainedCandidates: [],
    };
    transport.moves.mockResolvedValue({ blocking: false, operations: [operation] });
    useSettingStore.setState({
      setting: { ...original.setting, database: { active: location.name, databases: [] } },
    });
    const enter = async () => {
      query.setQueryData(LIBRARY_CATALOG_QUERY, catalog([location]));
      await act(async () =>
        root.render(
          <QueryClientProvider client={query}>
            <LibraryGate>
              <div />
            </LibraryGate>
          </QueryClientProvider>
        )
      );
    };
    const restart = async () => {
      await act(async () => root.unmount());
      query.clear();
      root = createRoot(host);
      sessionStorage.clear();
      await enter();
    };
    await enter();
    expect(success).toHaveBeenCalledTimes(1);
    const action = success.mock.calls[0][1]?.action;
    if (!action) throw new Error("Missing migration result action");
    await act(async () => action.onClick());
    expect(useLibraryMoveDialogs.getState().view).toBe("result");
    await act(async () => useLibraryMoveDialogs.getState().close());
    await restart();
    expect(success).toHaveBeenCalledTimes(1);

    transport.moves.mockResolvedValue({
      blocking: false,
      operations: [operation, { ...operation, request: { ...operation.request, id: "move-next" } }],
    });
    await restart();
    expect(success).toHaveBeenCalledTimes(2);
  });
});

const other: LibraryLocation = {
  ...location,
  id: "other-id",
  name: "其他.db",
  root: "E:/其他",
  locationId: "other-location",
};

/** 库文件夹不在；parentExists 决定上级文件夹在不在（被删 / 磁盘没接）。 */
async function showUnavailable(
  layout: LibraryLocation["layout"] = "directory",
  { parentExists = true } = {}
) {
  const missing = { ...location, layout };
  transport.read.mockResolvedValue(catalog([missing, other]));
  transport.exists.mockImplementation(async (path: string) => parentExists && path === "D:/资料");
  useSettingStore.setState({
    setting: {
      ...original.setting,
      database: { active: missing.name, databases: [{ name: missing.name, version: 1 }] },
    },
  });
  await act(async () =>
    root.render(
      <QueryClientProvider client={query}>
        <LibraryGate>
          <LibraryUnavailable
            onRetry={() => undefined}
            onEnterAnyway={() => undefined}
            enterAnywayDisabled={false}
          >
            <div data-fallback="true" />
          </LibraryUnavailable>
        </LibraryGate>
      </QueryClientProvider>
    )
  );
  await vi.waitFor(() => expect(host.querySelector("main")).not.toBeNull());
  return missing;
}
afterEach(async () => {
  await act(async () => root.unmount());
  query.clear();
  host.remove();
  useSettingStore.setState({ inited: original.inited, setting: original.setting });
});

describe("首次建库的真实提交与重试交互", () => {
  it.each(["legacy", "directory"] as const)(
    "%s 旧库被删后可沿用原名新建并替换旧登记，失败仍停在原库，成功才切换",
    async layout => {
      const missing = await showUnavailable(layout);
      await vi.waitFor(() => expect(host.querySelector("form")).not.toBeNull());
      expect(transport.create).not.toHaveBeenCalled();
      await name("其他");
      expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
      await name("研究");
      transport.create.mockRejectedValueOnce(new Error("disk unavailable"));
      await submit();
      expect(useSettingStore.getState().setting.database.active).toBe(missing.name);
      const rebuilt = { ...location, id: "new-id", locationId: "new-location" };
      transport.create.mockResolvedValue({ location: rebuilt, retainedCandidates: [] });
      transport.read.mockResolvedValue(catalog([other, rebuilt]));
      await submit();
      expect(transport.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          name: "研究",
          parent: layout === "directory" ? "D:/资料" : catalog([]).defaultParent,
          replaces: { name: missing.name, locationId: missing.locationId },
        })
      );
      await vi.waitFor(() =>
        expect(
          query.getQueryData<LibraryCatalogSnapshot>(["library-storage", "catalog"])?.libraries
        ).toContainEqual(rebuilt)
      );
      expect(useSettingStore.getState().setting.database.active).toBe(rebuilt.name);
      expect(transport.open).not.toHaveBeenCalled();
    }
  );

  it("磁盘没接时新建收起，展开后默认放到本机默认位置", async () => {
    await showUnavailable("directory", { parentExists: false });
    await vi.waitFor(() =>
      expect(host.querySelector('button[aria-expanded="false"]')).not.toBeNull()
    );
    expect(host.querySelector("form")).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>("button[aria-expanded]")?.click());
    transport.create.mockResolvedValue({ location, retainedCandidates: [] });
    await submit();
    expect(transport.create.mock.calls[0][0].parent).toBe(catalog([]).defaultParent);
  });

  it("旧库丢失时可从恢复入口打开另一个已有库，取消选择不改变当前库", async () => {
    const missing = await showUnavailable();
    await vi.waitFor(() => expect(host.querySelector("form")).not.toBeNull());
    transport.select.mockResolvedValueOnce([]);
    await act(async () => button("action.open").click());
    expect(useSettingStore.getState().setting.database.active).toBe(missing.name);
    const opened = { ...other, id: "third-id", name: "第三.db", locationId: "third-location" };
    transport.select.mockResolvedValue([opened.root]);
    transport.open.mockResolvedValue(opened);
    transport.read.mockResolvedValue(catalog([missing, other, opened]));
    await act(async () => button("action.open").click());
    expect(useSettingStore.getState().setting.database.active).toBe(opened.name);
    expect(transport.create).not.toHaveBeenCalled();
  });

  it("名称位置提交成功前不激活主界面，创建请求携带用户选择的位置", async () => {
    transport.read.mockResolvedValue(catalog([]));
    let finish!: (value: { location: LibraryLocation; retainedCandidates: string[] }) => void;
    transport.create.mockImplementation(
      () =>
        new Promise(resolve => {
          finish = resolve;
        })
    );
    transport.select.mockResolvedValue(["D:/用户选择"]);
    await act(async () =>
      root.render(
        <QueryClientProvider client={query}>
          <LibraryGate>
            <div data-main="true" />
          </LibraryGate>
        </QueryClientProvider>
      )
    );
    await vi.waitFor(() => expect(host.querySelector("#library-name")).not.toBeNull());
    expect(transport.create).not.toHaveBeenCalled();
    expect(host.querySelector("[data-main]")).toBeNull();
    await name("研究");
    await act(async () => button("location.change").click());
    await submit();
    expect(transport.create.mock.calls[0][0]).toMatchObject({
      name: "研究",
      parent: "D:/用户选择",
    });
    expect(useSettingStore.getState().setting.database.active).toBe("");
    expect(host.querySelector("[data-main]")).toBeNull();
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
    transport.read.mockResolvedValue(catalog([location]));
    await act(async () => finish({ location, retainedCandidates: [] }));
    await vi.waitFor(() => expect(host.querySelector("[data-main]")).not.toBeNull());
    expect(useSettingStore.getState().setting.database.active).toBe(location.name);
  });

  it("写盘失败后允许重试相同意图，改变名称才更换幂等请求身份", async () => {
    transport.create.mockRejectedValue(new Error("write failed"));
    const created = vi.fn();
    await act(async () =>
      root.render(<CreateLibraryForm defaultParent="D:/资料" onCreated={created} />)
    );
    await name("研究");
    await submit();
    expect(created).not.toHaveBeenCalled();
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
    const first = transport.create.mock.calls[0][0];
    await submit();
    expect(transport.create.mock.calls[1][0]).toEqual(first);
    await name("另一个库");
    await submit();
    expect(transport.create.mock.calls[2][0].id).not.toBe(first.id);
    expect(created).not.toHaveBeenCalled();
  });

  it("已有库暂不可读时保留恢复入口，重试读回登记后打开原库而不创建空库", async () => {
    transport.read.mockRejectedValue(new Error("drive unavailable"));
    await act(async () =>
      root.render(
        <QueryClientProvider client={query}>
          <LibraryGate>
            <div data-main="true" />
          </LibraryGate>
        </QueryClientProvider>
      )
    );
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
    expect(host.querySelector("form")).toBeNull();
    expect(transport.create).not.toHaveBeenCalled();
    transport.read.mockResolvedValue(catalog([location]));
    await act(async () => button("action.retry").click());
    await vi.waitFor(() => expect(host.querySelector("[data-main]")).not.toBeNull());
    expect(useSettingStore.getState().setting.database.active).toBe(location.name);
    expect(transport.create).not.toHaveBeenCalled();
  });
});
