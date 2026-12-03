import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CompanionController } from "../content/state/controller";
import { getState, initialChat, setState } from "../content/state/store";
import type { BackgroundToContent, ContentToBackground } from "../shared/messages";

let controller: CompanionController;
let host: HTMLElement;
let receive: (message: BackgroundToContent) => void;
let sent: ContentToBackground[];

beforeEach(() => {
  sent = [];
  vi.stubGlobal("chrome", {
    storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } },
    runtime: {
      connect: () => ({
        postMessage: (message: ContentToBackground) => sent.push(message),
        onMessage: {
          addListener: (listener: typeof receive) => {
            receive = listener;
          },
        },
        onDisconnect: { addListener: () => {} },
      }),
    },
  });
  host = document.createElement("tau-companion");
  document.body.append(host);
  controller = new CompanionController(host);
  controller.chat.setPage("https://a.com/");
  setState({
    status: { state: "ready" },
    chat: { ...initialChat("a"), loaded: true },
    editingNoteId: null,
    selection: {
      text: "选区",
      rect: { top: 0, left: 0, right: 10, bottom: 10, width: 10, height: 10 },
      annotationId: null,
      block: null,
    },
    readingPrefs: { selectionShortcuts: true, imageHoverPill: true },
  });
});
afterEach(() => {
  controller.dispose();
  host.remove();
  vi.unstubAllGlobals();
});

it("closed Shadow DOM 内输入和修饰键不被选区快捷键截获", () => {
  const shadow = host.attachShadow({ mode: "closed" });
  const input = document.createElement("textarea");
  shadow.append(input);
  const handle = (event: KeyboardEvent) =>
    Reflect.apply(Reflect.get(controller, "onSelectionShortcut"), controller, [event]);
  document.addEventListener("keydown", handle, true);
  try {
    input.focus();
    const inside = new KeyboardEvent("keydown", {
      key: "1",
      bubbles: true,
      composed: true,
      cancelable: true,
    });
    input.dispatchEvent(inside);
    expect(inside.defaultPrevented).toBe(false);
    const shifted = new KeyboardEvent("keydown", {
      key: "N",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(shifted);
    expect(shifted.defaultPrevented).toBe(false);
    const outside = new KeyboardEvent("keydown", { key: "1", bubbles: true, cancelable: true });
    document.body.dispatchEvent(outside);
    expect(outside.defaultPrevented).toBe(true);
  } finally {
    document.removeEventListener("keydown", handle, true);
  }
});

function imageCalls() {
  return sent.filter(
    (message): message is Extract<ContentToBackground, { kind: "call" }> =>
      message.kind === "call" && message.method === "image.fetch"
  );
}
function completeImage(id: number) {
  receive({
    kind: "result",
    id,
    result: { dataUrl: "data:image/png;base64,aGVsbG8=", mimeType: "image/png", bytes: 5 },
  });
}

it("图片下载期间切换会话会丢弃旧附件", async () => {
  const asking = controller.askImage("https://images.test/old.png", "旧图");
  const call = imageCalls()[0];
  controller.chat.newSession();
  completeImage(call.id);
  await asking;
  expect(getState().chat.attachedImage).toBeNull();
});

it("并行图片请求以后一次选择为准，迟到图片不覆盖它", async () => {
  const first = controller.askImage("https://images.test/first.png", "第一张");
  const second = controller.askImage("https://images.test/second.png", "第二张");
  const calls = imageCalls();
  completeImage(calls[1].id);
  await second;
  completeImage(calls[0].id);
  await first;
  expect(getState().chat.attachedImage?.url).toBe("https://images.test/second.png");
});
