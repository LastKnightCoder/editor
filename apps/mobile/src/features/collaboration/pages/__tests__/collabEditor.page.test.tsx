import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CollaborationSession } from "@tau/collaboration";
import {
  RouterProvider,
  PageHost,
  OverlayHost,
  definePage,
  getNavigator,
} from "../../../../router";
import { clearPageDefinitionsForTest, registerPageDefinition } from "../../../../router/registry";
import { clearPageMetasForTest, registerPageMeta } from "../../../../router/core/pageMeta";
import { mobileLocaleSource } from "../../../../services/i18n";
import { useCollaborationStore } from "../../core/store";
import { roomTranslator } from "../../room.i18n";
import collabEditorPage from "../collabEditor.page";
import memberSheetPage from "../memberSheet.page";

const transport = vi.hoisted(() => ({
  leave: vi.fn(),
  retain: vi.fn(),
  release: vi.fn(),
  start: vi.fn(async () => undefined),
}));
const presentError = vi.hoisted(() => vi.fn());
vi.mock("../../core/manager", () => ({ collaborationManager: transport }));
vi.mock("../../../../app/AppContext", () => ({
  useAppContext: () => ({ syncSettings: { safeSetting: {} }, presentError }),
}));
// 正文编辑器不参与退栈契约；保留真实页面、成员面板、确认框、会话订阅和 router。
vi.mock("../../CollabEditorPage", () => ({
  CollabEditorPage: (props: { documentId: string; onExit: () => void }) => (
    <button type="button" data-testid="leave-editor" onClick={props.onExit} />
  ),
}));

let root: Root;
let host: HTMLDivElement;
let originalState: ReturnType<typeof useCollaborationStore.getState>;
let originalLocale: string;

function session(): CollaborationSession {
  return {
    id: "document-1",
    title: "共享正文",
    ownerId: "owner",
    role: "owner",
    status: "active",
    members: [],
    updatedAt: 0,
    serverUrl: "https://collab.example",
    connection: "connected",
    pending: false,
    leaving: false,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  transport.leave.mockReset();
  originalState = useCollaborationStore.getState();
  originalLocale = mobileLocaleSource.getSnapshot();
  mobileLocaleSource.setLocale("zh-CN");
  useCollaborationStore.setState({ sessions: [session()], notices: [], requests: [] });
  clearPageDefinitionsForTest();
  clearPageMetasForTest();
  window.history.replaceState(null, "");
  for (const key of ["home", "origin", "other"]) {
    definePage({ key, params: {}, component: () => null });
  }
  for (const page of [collabEditorPage, memberSheetPage]) {
    registerPageMeta(page.meta);
    registerPageDefinition(page);
  }
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  useCollaborationStore.setState(originalState);
  mobileLocaleSource.setLocale(originalLocale);
  host.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function settle() {
  await act(async () => vi.dynamicImportSettled());
  await act(async () => vi.advanceTimersByTimeAsync(500));
}

async function mount() {
  await act(async () =>
    root.render(
      <RouterProvider rootKey="home">
        <PageHost rootContent={null} />
        <OverlayHost />
      </RouterProvider>
    )
  );
  await act(async () => getNavigator().push("origin"));
  await act(async () => getNavigator().push("collabEditor", { documentId: "document-1" }));
  await settle();
}

async function click(button: HTMLButtonElement | null) {
  if (!button) throw new Error("协作动作未挂载");
  await act(async () => button.click());
}

function leaveButton() {
  return (
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      button => button.textContent?.trim() === roomTranslator.t("leave.owner.label")
    ) ?? null
  );
}

async function confirm() {
  const buttons = [...document.querySelectorAll<HTMLButtonElement>("button")];
  await click(
    buttons
      .filter(button => button.textContent?.trim() === roomTranslator.t("leave.owner.confirm"))
      .at(-1) ?? null
  );
}

it("成员面板结束共享后先提交面板结果，再退回协作页的来源页", async () => {
  // 事故回归：会话先消失时，协作页曾抢先弹掉面板，随后 finish 被并发返回丢弃。
  let complete: (() => void) | undefined;
  transport.leave.mockImplementation(async () => {
    useCollaborationStore.setState({ sessions: [] });
    await new Promise<void>(resolve => {
      complete = resolve;
    });
  });
  await mount();
  let result: Promise<unknown> | undefined;
  await act(async () => {
    result = getNavigator()
      .pushForResult<string>("memberSheet", { documentId: "document-1" })
      .then(
        value => ({ value }),
        error => ({ error })
      );
  });
  await settle();
  await click(leaveButton());
  await confirm();
  await settle();
  expect(getNavigator().getTopOverlay()?.key).toBe("memberSheet");
  expect(getNavigator().getActiveScreen()?.key).toBe("collabEditor");

  await act(async () => complete?.());
  await settle();
  await expect(result).resolves.toEqual({ value: "ended" });
  expect(getNavigator().getTopOverlay()).toBeNull();
  expect(
    getNavigator()
      .getScreenStack()
      .entries.map(entry => entry.key)
  ).toEqual(["home", "origin"]);
  expect(presentError).not.toHaveBeenCalled();
});

it("协作页直接结束共享成功后返回来源页", async () => {
  transport.leave.mockImplementation(async () => {
    useCollaborationStore.setState({ sessions: [] });
  });
  await mount();
  await click(document.querySelector('[data-testid="leave-editor"]'));
  await confirm();
  await settle();
  expect(
    getNavigator()
      .getScreenStack()
      .entries.map(entry => entry.key)
  ).toEqual(["home", "origin"]);
  expect(presentError).not.toHaveBeenCalled();
});

it("结束共享失败时保留协作页并允许重试", async () => {
  const failure = new Error("network unavailable");
  transport.leave.mockRejectedValueOnce(failure).mockImplementationOnce(async () => {
    useCollaborationStore.setState({ sessions: [] });
  });
  await mount();
  await click(document.querySelector('[data-testid="leave-editor"]'));
  await confirm();
  await settle();
  expect(getNavigator().getActiveScreen()?.key).toBe("collabEditor");
  expect(presentError.mock.calls[0][0]).toBe(failure);
  await click(document.querySelector('[data-testid="leave-editor"]'));
  await confirm();
  await settle();
  expect(getNavigator().getActiveScreen()?.key).toBe("origin");
});

it("会话消失不关闭覆盖其上的其他页面，返回协作页时再退出", async () => {
  await mount();
  await act(async () => getNavigator().push("other"));
  await settle();
  await act(async () => useCollaborationStore.setState({ sessions: [] }));
  await settle();
  expect(getNavigator().getActiveScreen()?.key).toBe("other");
  await act(async () => {
    await getNavigator().goBack("ui");
  });
  await settle();
  expect(getNavigator().getActiveScreen()?.key).toBe("origin");
});
