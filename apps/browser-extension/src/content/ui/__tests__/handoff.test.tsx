import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { I18nRuntimeProvider } from "@tau/i18n/react";
import { Node } from "slate";
import {
  COMPANION_METHODS,
  type VideoImportParams,
  type VideoInspectResult,
} from "@tau/shared/browser-companion";
import { extensionI18n } from "../../../shared/i18n";
import { handoffTranslator } from "../../../handoff/i18n";
import { notePendingKey } from "../../../shared/note-storage";
import { useCompanion } from "../../state/store";
import { ControllerContext } from "../context";
import { VideoHandoffView } from "../HandoffViews";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const pageA = "https://www.bilibili.com/video/BV1xx411c7mD?p=1";
const pageB = "https://www.bilibili.com/video/BV1xx411c7mD?p=2";
const inspection = (
  connectionId: string,
  projectId: number,
  providerError?: string
): VideoInspectResult => ({
  connectionId,
  provider: providerError ? null : { id: "bilibili", name: "Bilibili" },
  ...(providerError ? { providerError } : {}),
  isDirectVideo: false,
  existing: [],
  projects: [
    {
      id: projectId,
      title: connectionId,
      itemCount: 0,
      webCount: 0,
      lastOpenTime: null,
      parents: [],
    },
  ],
});
let host: HTMLDivElement, root: Root;
let data: Record<string, unknown>;
let inspect: (url: string) => Promise<VideoInspectResult>;
let sent: VideoImportParams[];
const original = useCompanion.getState();
function View() {
  const page = useCompanion(state => state.pageUrl);
  return <VideoHandoffView key={page} onStartDrag={() => undefined} />;
}
const render = async () => {
  const controller = {
    closeHandoff: () => undefined,
    callRpc: async <T,>(method: string, params?: unknown): Promise<T> => {
      if (method === COMPANION_METHODS.videoInspect)
        return (await inspect((params as { url: string }).url)) as T;
      if (method === COMPANION_METHODS.videoImport) {
        const request = params as VideoImportParams;
        sent.push(request);
        return {
          videoNoteId: 1,
          projectId: request.projectId,
          itemId: 1,
          connectionId: request.connectionId,
          title: request.title,
        } as T;
      }
      throw new Error("unexpected method");
    },
  };
  await act(async () =>
    root.render(
      <I18nRuntimeProvider runtime={extensionI18n}>
        <ControllerContext.Provider value={controller as never}>
          <View />
        </ControllerContext.Provider>
      </I18nRuntimeProvider>
    )
  );
};
const button = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    value => value.textContent?.trim() === label
  );
const click = (label: string) => {
  const target = button(label);
  if (!target) throw new Error("交接操作尚未就绪");
  target.click();
};
beforeEach(() => {
  data = {};
  sent = [];
  inspect = async () => inspection("A", 1);
  vi.stubGlobal("chrome", {
    storage: {
      local: { get: async (key: string) => ({ [key]: data[key] }) },
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
  });
  useCompanion.setState({ status: { state: "ready" }, pageUrl: pageA });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useCompanion.setState(original);
  vi.unstubAllGlobals();
});

it("仅有待追加摘录时也能随视频复制，浏览器原队列保持可继续编辑", async () => {
  const pending = [{ id: "excerpt", markdown: "> 视频摘录" }];
  data[notePendingKey(pageA)] = pending;
  await render();
  await vi.waitFor(() => expect(button(handoffTranslator.t("video.submit"))?.disabled).toBe(false));
  await act(async () => click(handoffTranslator.t("video.submit")));
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ url: pageA, connectionId: "A", projectId: 1 });
  expect(sent[0].noteNodes?.map(node => Node.string(node as Node))).toEqual(["视频摘录"]);
  expect(data[notePendingKey(pageA)]).toEqual(pending);
});

it("换页后迟到的检查不能恢复旧目标，插件就绪后可重新检查并提交当前页面", async () => {
  const old = Promise.withResolvers<VideoInspectResult>();
  let checkedAgain = false;
  inspect = async url =>
    url === pageA
      ? old.promise
      : checkedAgain
        ? inspection("B", 2)
        : inspection("B", 2, "宿主尚未就绪");
  await render();
  await act(async () => useCompanion.setState({ pageUrl: pageB }));
  old.resolve(inspection("A", 1));
  await vi.waitFor(() => expect(button(handoffTranslator.t("recheck"))?.disabled).toBe(false));
  expect(button(handoffTranslator.t("video.openPlugins"))).toBeUndefined();
  expect(button(handoffTranslator.t("video.submit"))).toBeUndefined();
  checkedAgain = true;
  await act(async () => click(handoffTranslator.t("recheck")));
  await vi.waitFor(() => expect(button(handoffTranslator.t("video.submit"))?.disabled).toBe(false));
  await act(async () => click(handoffTranslator.t("video.submit")));
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ url: pageB, connectionId: "B", projectId: 2 });
});
