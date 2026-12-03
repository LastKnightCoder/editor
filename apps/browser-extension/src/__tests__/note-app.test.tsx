import { NoteQueue } from "../background/note-queue";
import type { PendingExcerpt } from "../shared/note-storage";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Transforms, type Descendant, type Editor as SlateEditor } from "slate";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getNoteKit } from "../note/kit";
import { I18nRuntimeProvider } from "@tau/i18n/react";
import { extensionI18n, bindExtensionLanguage } from "../shared/i18n";
import { noteTranslator } from "../note/i18n";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const store: Record<string, unknown> = {};
const listeners = new Set<
  (changes: Record<string, { newValue?: unknown }>, area: string) => void
>();
const sent: unknown[] = [];
const saveNote = vi.fn(async () => ({ cardId: 7 }));

const queue = new NoteQueue();
const setLocal = async (items: Record<string, unknown>) => {
  const old = { ...store };
  Object.assign(store, items);
  const changes = Object.fromEntries(
    Object.entries(items).map(([key, value]) => [key, { oldValue: old[key], newValue: value }])
  );
  listeners.forEach(listener => listener(changes, "local"));
};

vi.stubGlobal("chrome", {
  storage: {
    local: {
      get: async (key: string) => ({ [key]: store[key] }),
      set: setLocal,
      remove: async (key: string) => {
        delete store[key];
      },
    },
    onChanged: {
      addListener: (fn: never) => listeners.add(fn),
      removeListener: (fn: never) => listeners.delete(fn),
    },
  },
  runtime: {
    sendMessage: async (message: {
      method: string;
      params: { url: string; title: string; expected: PendingExcerpt[]; draft: Descendant[] };
    }) => {
      if (message.method === "note.commitPending")
        return {
          ok: true,
          result: await queue.commit(
            message.params.url,
            message.params.expected,
            message.params.draft,
            message.params.title
          ),
        };
      if (message.method === "note.clearSavedDraft")
        return {
          ok: true,
          result: await queue.clearSavedDraft(
            message.params.url,
            message.params.expected as unknown as Descendant[]
          ),
        };
      sent.push(message);
      return message.method === "note.save"
        ? { ok: true, result: await saveNote() }
        : { ok: true, result: null };
    },
  },
});

vi.stubGlobal("matchMedia", () => ({
  matches: false,
  addEventListener: () => {},
  removeEventListener: () => {},
}));

const URL_KEY = "https://a.com/post";
history.replaceState(
  null,
  "",
  `/note.html?url=${encodeURIComponent(URL_KEY)}&title=${encodeURIComponent("一篇文章")}`
);

let container: HTMLDivElement;
let root: Root;
let NoteApp: typeof import("../note/NoteApp").NoteApp;
let currentEditor: SlateEditor;
const captureGroup = {
  type: "test.capture",
  plugins: [
    (editor: SlateEditor) => {
      currentEditor = editor;
      return editor;
    },
  ],
};
const pluginGroups = getNoteKit().assembly.pluginGroups as {
  type: string;
  plugins: ((editor: SlateEditor) => SlateEditor)[];
}[];
beforeAll(async () => {
  pluginGroups.push(captureGroup);
  NoteApp = (await import("../note/NoteApp")).NoteApp;
});
afterAll(() => {
  pluginGroups.splice(pluginGroups.indexOf(captureGroup), 1);
});
const flush = () =>
  act(async () => {
    await Promise.resolve();
  });
const editorReady = () =>
  vi.waitFor(async () => {
    await flush();
    const editor = container.querySelector("[data-slate-editor]");
    expect(editor).not.toBeNull();
    return editor;
  });

beforeEach(() => {
  for (const key of Object.keys(store)) delete store[key];
  sent.length = 0;
  saveNote.mockReset().mockResolvedValue({ cardId: 7 });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("笔记页", () => {
  it("载入草稿；内容脚本追加的 Markdown 并入编辑器；保存把编辑器节点交给 Tau", async () => {
    const draft: Descendant[] = [
      { type: "header", level: 2, children: [{ type: "formatted", text: "旧草稿" }] },
    ];
    store[`note:${URL_KEY}`] = draft;
    store["companion.status"] = { state: "ready", appearance: { theme: "paper", mode: "light" } };
    await act(async () =>
      root.render(
        <I18nRuntimeProvider runtime={extensionI18n}>
          <NoteApp />
        </I18nRuntimeProvider>
      )
    );
    await editorReady();
    expect(container.querySelector("[data-slate-editor]")?.textContent).toContain("旧草稿");
    const editor = container.querySelector("[data-slate-editor]");
    const before = store[`note:${URL_KEY}`];
    const sentBeforeLocale = [...sent];
    const stopLanguage = bindExtensionLanguage(document.documentElement);
    for (const locale of ["zh-TW", "en-US"]) {
      await act(async () =>
        setLocal({
          "companion.status": {
            state: "ready",
            appearance: { theme: "paper", mode: "light", locale },
          },
        })
      );
      expect(container.querySelector("[data-slate-editor]")).toBe(editor);
      expect(store[`note:${URL_KEY}`]).toBe(before);
      expect(document.documentElement.lang).toBe(locale);
      expect(sent).toEqual(sentBeforeLocale);
    }
    stopLanguage();
    // 编辑器缺省只读，笔记页必须可编辑
    expect(container.querySelector("[data-slate-editor]")?.getAttribute("contenteditable")).toBe(
      "true"
    );

    await act(async () => setLocal({ [`note-pending:${URL_KEY}`]: ["> 摘录的一句"] }));
    await flush();
    expect(container.querySelector("[data-slate-editor]")?.textContent).toContain("摘录的一句");
    expect(store[`note-pending:${URL_KEY}`]).toEqual([]);

    const save = [...container.querySelectorAll("button")].find(
      button => button.textContent === noteTranslator.t("saveCard")
    )!;
    expect(save.disabled).toBe(false);
    await act(async () => save.click());
    await flush();
    const request = sent.find(item => (item as { method: string }).method === "note.save") as {
      params: { url: string; title: string; content: Array<{ type: string }> };
    };
    expect(request.params.url).toBe(URL_KEY);
    expect(request.params.title).toBe("一篇文章");
    expect(request.params.content.map(node => node.type)).toEqual(["header", "blockquote"]);
    expect(store[`notes-saved:${URL_KEY}`]).toMatchObject([{ cardId: 7, preview: "旧草稿" }]);
    const savedCard = [...container.querySelectorAll("button")].find(
      button => button.textContent?.trim() === "旧草稿"
    );
    if (!savedCard) throw new Error("保存后的卡片入口未挂载");
    await act(async () => savedCard.click());
    expect(sent.at(-1)).toMatchObject({ method: "note.open", params: { cardId: 7 } });
  });

  it("没连上 Tau 时不能保存", async () => {
    const draft: Descendant[] = [
      { type: "paragraph", children: [{ type: "formatted", text: "内容" }] },
    ];
    store[`note:${URL_KEY}`] = draft;
    store["companion.status"] = { state: "offline" };
    await act(async () =>
      root.render(
        <I18nRuntimeProvider runtime={extensionI18n}>
          <NoteApp />
        </I18nRuntimeProvider>
      )
    );
    await editorReady();
    expect(container.querySelector("[data-slate-editor]")?.textContent).toContain("内容");
    const save = [...container.querySelectorAll("button")].find(
      button => button.textContent === noteTranslator.t("saveCard")
    )!;
    expect(save.disabled).toBe(true);
  });
});

it("同页两处笔记编辑器只消费一次，新打开的编辑器读到已汇总的草稿", async () => {
  const secondHost = document.createElement("div");
  document.body.append(secondHost);
  const secondRoot = createRoot(secondHost);
  const app = (
    <I18nRuntimeProvider runtime={extensionI18n}>
      <NoteApp />
    </I18nRuntimeProvider>
  );
  try {
    await act(async () => {
      root.render(app);
      secondRoot.render(app);
    });
    await editorReady();
    await vi.waitFor(() => expect(secondHost.querySelector("[data-slate-editor]")).not.toBeNull());
    await act(async () => {
      await queue.append(URL_KEY + "#hash", "> 一段摘录");
    });
    await vi.waitFor(() => {
      for (const host of [container, secondHost]) {
        expect(
          host.querySelector("[data-slate-editor]")?.textContent?.match(/一段摘录/g)
        ).toHaveLength(1);
      }
    });
    await act(async () => {
      secondRoot.render(null);
    });
    await act(async () => {
      secondRoot.render(app);
    });
    await vi.waitFor(() =>
      expect(secondHost.querySelector("[data-slate-editor]")?.textContent).toContain("一段摘录")
    );
  } finally {
    act(() => secondRoot.unmount());
    secondHost.remove();
  }
});

it("保存进行中换语不重发或清草稿，结果仅按原页面标题和原节点保存", async () => {
  const draft: Descendant[] = [
    { type: "paragraph", children: [{ type: "formatted", text: "用户正文原文" }] },
  ];
  store[`note:${URL_KEY}`] = draft;
  store["companion.status"] = {
    state: "ready",
    appearance: { theme: "paper", mode: "light", locale: "zh-CN" },
  };
  let finish: ((value: { cardId: number }) => void) | undefined;
  saveNote.mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = resolve;
      })
  );
  await act(async () =>
    root.render(
      <I18nRuntimeProvider runtime={extensionI18n}>
        <NoteApp />
      </I18nRuntimeProvider>
    )
  );
  await editorReady();
  const editor = container.querySelector("[data-slate-editor]");
  const save = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    button => button.textContent === noteTranslator.t("saveCard")
  );
  if (!editor || !save) throw new Error("可保存笔记未就绪");
  await act(async () => save.click());
  const request = sent.find(item => (item as { method: string }).method === "note.save") as {
    params: { url: string; title: string; content: Descendant[] };
  };
  if (!request) throw new Error("保存请求未发出");
  const before = store[`note:${URL_KEY}`];
  for (const locale of ["zh-TW", "en-US"]) {
    await act(async () =>
      setLocal({
        "companion.status": {
          state: "ready",
          appearance: { theme: "paper", mode: "light", locale },
        },
      })
    );
    expect(container.querySelector("[data-slate-editor]")).toBe(editor);
    expect(store[`note:${URL_KEY}`]).toBe(before);
    expect(save.disabled).toBe(true);
    expect(sent.filter(item => (item as { method: string }).method === "note.save")).toEqual([
      request,
    ]);
    expect(request.params).toMatchObject({ url: URL_KEY, title: "一篇文章" });
    expect(JSON.stringify(request.params.content)).toContain("用户正文原文");
  }
  if (!finish) throw new Error("保存未启动");
  await act(async () => finish?.({ cardId: 17 }));
  expect(saveNote).toHaveBeenCalledTimes(1);
  expect(store[`notes-saved:${URL_KEY}`]).toMatchObject([{ cardId: 17, preview: "用户正文原文" }]);
});

it("保存请求进行中继续编辑时，新正文仍保留在草稿且不会误入已提交卡片", async () => {
  store[`note:${URL_KEY}`] = [
    { type: "paragraph", children: [{ type: "formatted", text: "提交前" }] },
  ];
  store["companion.status"] = { state: "ready" };
  const pending = Promise.withResolvers<{ cardId: number }>();
  saveNote.mockImplementationOnce(() => pending.promise);
  await act(async () =>
    root.render(
      <I18nRuntimeProvider runtime={extensionI18n}>
        <NoteApp />
      </I18nRuntimeProvider>
    )
  );
  await editorReady();
  const save = [...container.querySelectorAll("button")].find(
    button => button.textContent === noteTranslator.t("saveCard")
  );
  if (!save) throw new Error("笔记保存入口未挂载");
  await act(async () => save.click());
  await vi.waitFor(() => expect(saveNote).toHaveBeenCalledTimes(1));
  await act(async () => {
    Transforms.select(currentEditor, { path: [0, 0], offset: 3 });
    Transforms.insertText(currentEditor, "之后继续编辑");
  });
  await act(async () => pending.resolve({ cardId: 31 }));
  const request = sent.find(item => (item as { method: string }).method === "note.save") as {
    params: { content: Descendant[] };
  };
  expect(JSON.stringify(request.params.content)).not.toContain("之后继续编辑");
  expect(JSON.stringify(store[`note:${URL_KEY}`])).toContain("之后继续编辑");
  expect(container.querySelector("[data-slate-editor]")?.textContent).toContain("之后继续编辑");
});

it("视频消息限定父页面来源，普通时间戳点击只 seek，修饰键点击保留外部打开", async () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const parent = frame.contentWindow;
  if (!parent) throw new Error("父窗口尚未创建");
  const previousParent = Object.getOwnPropertyDescriptor(window, "parent");
  if (!previousParent) throw new Error("无法读取父窗口属性");
  Object.defineProperty(window, "parent", { configurable: true, value: parent });
  const post = vi.spyOn(parent, "postMessage").mockImplementation(() => undefined);
  const open = vi.spyOn(window, "open").mockImplementation(() => null);
  store[`note:${URL_KEY}`] = [
    {
      type: "paragraph",
      children: [
        { type: "formatted", text: "" },
        { type: "link", url: URL_KEY + "#t=30", children: [{ type: "formatted", text: "时间戳" }] },
        { type: "formatted", text: "" },
      ],
    },
  ];
  try {
    await act(async () =>
      root.render(
        <I18nRuntimeProvider runtime={extensionI18n}>
          <NoteApp />
        </I18nRuntimeProvider>
      )
    );
    await editorReady();
    const message = (origin: string, currentTime = 12) =>
      act(async () =>
        window.dispatchEvent(
          new MessageEvent("message", {
            source: parent,
            origin,
            data: { type: "tau:video-state", present: true, currentTime, duration: 100 },
          })
        )
      );
    await message("https://evil.example");
    const ignored = new KeyboardEvent("keydown", {
      altKey: true,
      code: "KeyT",
      key: "†",
      cancelable: true,
      bubbles: true,
    });
    window.dispatchEvent(ignored);
    expect(ignored.defaultPrevented).toBe(false);
    await message("https://a.com");
    const anchor = container.querySelector("a[href]");
    if (!anchor) throw new Error("时间链接未挂载");
    post.mockClear();
    await act(async () =>
      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
    );
    expect(open).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith({ type: "tau:video-seek", seconds: 30 }, "https://a.com");
    post.mockClear();
    await act(async () =>
      anchor.dispatchEvent(
        new MouseEvent("click", { metaKey: true, bubbles: true, cancelable: true })
      )
    );
    expect(open).toHaveBeenCalledWith(URL_KEY + "#t=30", "_blank", "noopener,noreferrer");
    expect(post).not.toHaveBeenCalled();
    const shortcut = new KeyboardEvent("keydown", {
      altKey: true,
      code: "KeyT",
      key: "†",
      cancelable: true,
      bubbles: true,
    });
    await act(async () => window.dispatchEvent(shortcut));
    expect(shortcut.defaultPrevented).toBe(true);
    expect(JSON.stringify(currentEditor.children)).toContain("#t=12");
    await act(async () =>
      window.dispatchEvent(
        new MessageEvent("message", {
          source: parent,
          origin: "https://a.com",
          data: { type: "tau:note-flush", id: "before-handoff" },
        })
      )
    );
    await vi.waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        { type: "tau:note-flushed", id: "before-handoff" },
        "https://a.com"
      )
    );
    expect(JSON.stringify(store[`note:${URL_KEY}`])).toContain("#t=12");
    await act(async () => root.render(null));
    expect(JSON.stringify(store[`note:${URL_KEY}`])).toContain("#t=12");
  } finally {
    Object.defineProperty(window, "parent", previousParent);
    post.mockRestore();
    open.mockRestore();
    frame.remove();
  }
});
