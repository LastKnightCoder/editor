import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { setCommandBridge } from "@tau/rpc";

const transport = vi.hoisted(() => {
  const state = {
    database: "library-a",
    held: "",
    finish: undefined as (() => void) | undefined,
    calls: [] as Array<{ channel: string; database: string }>,
  };
  window.electron = {
    platform: "darwin",
    invoke: async (channel: string, ...args: unknown[]) => {
      const scope = args.at(-1) as { toolDatabaseName?: string } | undefined;
      state.calls.push({ channel, database: scope?.toolDatabaseName ?? state.database });
      if (channel === state.held && !state.finish)
        await new Promise<void>(resolve => {
          state.finish = resolve;
        });
      return channel === "lineage:record" ? undefined : { id: 7 };
    },
    on: () => undefined,
    off: () => undefined,
    send: () => undefined,
    sendLog: () => undefined,
    getZoomFactor: () => 1,
  } as ElectronAPI;
  return state;
});
vi.mock("@/features/content-dock/openInDock", () => ({ openContentInDock: vi.fn() }));
vi.mock("@/features/whiteboards/openInDock", () => ({ openWhiteboardInDock: vi.fn() }));

import { invoke } from "@/electron";
import { queryClient } from "@/queryClient";
import { rememberDatabaseConnection } from "@/services/command-context";
import useSettingStore from "@/stores/useSettingStore";
import useDynamicExtensionsStore from "@/stores/useDynamicExtensionsStore";
import { usePdfRelatedActions } from "../pdfRelated";
import { openContentInDock } from "@/features/content-dock/openInDock";
import { openWhiteboardInDock } from "@/features/whiteboards/openInDock";

function switchLibrary(database: string, connectionId = database) {
  transport.database = database;
  rememberDatabaseConnection({ databaseName: database, connectionId });
  useSettingStore.setState(state => ({
    setting: { ...state.setting, database: { ...state.setting.database, active: database } },
  }));
}

async function setup() {
  vi.clearAllMocks();
  transport.calls = [];
  transport.finish = undefined;
  switchLibrary("library-a");
  useDynamicExtensionsStore.setState({ initialized: true, extensions: [] });
  setCommandBridge({ call: (channel, args) => invoke(channel, ...args) });
  let actions!: ReturnType<typeof usePdfRelatedActions>;
  function Probe() {
    actions = usePdfRelatedActions(3, "论文");
    return null;
  }
  const host = document.createElement("div"),
    root = createRoot(host);
  await act(async () =>
    root.render(createElement(QueryClientProvider, { client: queryClient }, createElement(Probe)))
  );
  return {
    actions,
    close: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}
afterEach(() => {
  queryClient.clear();
  setCommandBridge(null);
});

it.each([
  ["cards:create-scoped", "createAndOpenCard"],
  ["create-article", "createAndOpenArticle"],
  ["create-white-board", "createAndOpenWhiteboard"],
] as const)("%s 创建返回前切库，血缘固定原库且不打开新库同号实体", async (channel, action) => {
  transport.held = channel;
  const { actions, close } = await setup();
  try {
    const request = actions[action]();
    await vi.waitFor(() => expect(transport.finish).toBeTypeOf("function"), { timeout: 10000 });
    await act(async () => {
      switchLibrary("library-b");
      const finish = transport.finish;
      if (!finish) throw new Error("异步创建未开始");
      finish();
      await request;
    });
    expect(
      transport.calls.filter(call => call.channel === "lineage:record").map(call => call.database)
    ).toEqual(["library-a"]);
    expect(openContentInDock).not.toHaveBeenCalled();
    expect(openWhiteboardInDock).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});

it("批量关联等待期间切库，后续写入仍固定来源库", async () => {
  transport.held = "lineage:record";
  const { actions, close } = await setup();
  try {
    const request = actions.linkExistingDocs([
      { kind: "card", id: 7 },
      { kind: "project_item", id: 9 },
    ] as Parameters<typeof actions.linkExistingDocs>[0]);
    await act(async () => {
      switchLibrary("library-b");
      const finish = transport.finish;
      if (!finish) throw new Error("异步创建未开始");
      finish();
      await request;
    });
    expect(
      transport.calls.filter(call => call.channel === "lineage:record").map(call => call.database)
    ).toEqual(["library-a", "library-a"]);
    expect(openContentInDock).not.toHaveBeenCalled();
  } finally {
    await close();
  }
});
