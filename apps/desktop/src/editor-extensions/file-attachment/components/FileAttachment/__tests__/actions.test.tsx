import { act, createRef, type ComponentRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Editor, createEditorKit } from "@tau/editor";
import {
  defineElement,
  defineExtension,
  IEditorInteraction,
  IEditorNotifier,
} from "@tau/editor/api";
import { getPlatformLabels } from "@/platform/i18n";
import { fileAttachmentElementDefinition } from "@/editor-extensions/element-definitions";
import { fileAttachmentTranslator } from "../../../i18n";
import type { FileAttachmentElement } from "../../../types";
import FileAttachment from "..";

const io = vi.hoisted(() => ({
  open: vi.fn(),
  reveal: vi.fn(),
  fetch: vi.fn(),
  files: new Map<string, Uint8Array>(),
  mappings: new Map<string, string>(),
}));

vi.mock("@/commands", () => ({
  openFileWithDefaultApp: io.open,
  showInFolder: io.reveal,
  desktopFetch: io.fetch,
  generateCacheKey: async () => "attachment-cache",
  getFileBaseName: async () => "download",
  inspectMissingResourceFile: async () => null,
  downloadSingleResourceFile: vi.fn(),
}));
vi.mock("@/commands/file", () => ({
  pathExists: async (path: string) => io.files.has(path),
  createDir: async () => undefined,
  writeBinaryFile: async (path: string, bytes: Uint8Array) => {
    io.files.set(path, bytes);
  },
  readBinaryFile: async (path: string) => {
    const bytes = io.files.get(path);
    if (!bytes) throw new Error("File missing");
    return bytes;
  },
  getSep: async () => "/",
  getHomeDir: async () => "/home/test",
  getDirectoryName: async () => "/notes",
  getFileExtension: async () => ".pdf",
  convertFileSrc: async (path: string) => path,
}));
vi.mock("@/commands/extra", () => ({ resolvePath: async (path: string) => path }));
vi.mock("@/commands/library-storage", () => ({
  getRemoteResourceMapping: async (url: string) => io.mappings.get(url) ?? null,
  rememberRemoteResource: async (url: string, path: string) => {
    io.mappings.set(url, path);
  },
  readLibraryFileContext: async () => ({
    directory: "/library",
    home: "/home/test",
    locationId: "test-location",
    databaseName: "test.db",
    connectionId: "test-connection",
  }),
}));

type Notice = { kind: "success" | "error" | "loading" };
let root: Root;
let host: HTMLDivElement;
let notices: Notice[];
const editorRef = createRef<ComponentRef<typeof Editor>>();

beforeEach(() => {
  vi.clearAllMocks();
  io.files.clear();
  io.mappings.clear();
  io.open.mockResolvedValue("");
  io.reveal.mockResolvedValue(undefined);
  io.fetch.mockImplementation(async () => new Response(Uint8Array.of(37, 80, 68, 70)));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  notices = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function mount({ remote = false, readOnly = false, touch = false } = {}) {
  const kit = createEditorKit({
    extensions: [
      defineExtension({
        id: "test.file-attachment",
        elements: [
          defineElement<FileAttachmentElement>({
            ...fileAttachmentElementDefinition,
            frame: true,
            render: FileAttachment,
          }),
        ],
        commands: [{ id: "test.attachment.action", run: () => undefined }],
        menu: [
          {
            id: "test.attachment.action",
            title: "Attachment action",
            command: "test.attachment.action",
          },
        ],
      }),
    ],
    services: [
      register => {
        register(IEditorInteraction, { touch });
        register(IEditorNotifier, {
          success: () => {
            notices.push({ kind: "success" });
          },
          error: () => {
            notices.push({ kind: "error" });
          },
          warning: () => undefined,
          loading: () => {
            const notice: Notice = { kind: "loading" };
            notices.push(notice);
            return {
              success: () => {
                notice.kind = "success";
              },
              error: () => {
                notice.kind = "error";
              },
            };
          },
          confirm: async () => false,
          prompt: async () => null,
        });
      },
    ],
  });
  const attachment: FileAttachmentElement = {
    type: "file-attachment",
    fileName: "report.pdf",
    filePath: remote ? "https://files.test/download?id=42" : "/tmp/report.pdf",
    isLocal: !remote,
    uuid: "attachment-test",
    children: [{ type: "formatted", text: "" }],
  };
  await act(async () =>
    root.render(
      <Editor
        ref={editorRef}
        kit={kit}
        readonly={readOnly}
        initValue={[
          attachment,
          { type: "paragraph", children: [{ type: "formatted", text: "after" }] },
        ]}
      />
    )
  );
}

function button(label: string) {
  const found = [...host.querySelectorAll("button")].find(
    node => node.getAttribute("aria-label") === label
  );
  if (!found) throw new Error(`Attachment action unavailable: ${label}`);
  return found;
}
function mainButton() {
  const found = host.querySelector<HTMLButtonElement>('button[title="report.pdf"]');
  if (!found) throw new Error("Attachment unavailable");
  return found;
}
async function activate(target: HTMLButtonElement, key: "Enter" | " ") {
  await act(async () => {
    target.focus();
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    // JSDOM 不合成按钮的键盘 click，显式执行未被拦截的原生默认动作。
    target.click();
  });
}

it.each(["Enter", " "] as const)("辅助按钮用 %s 激活自身动作，不打开文件", async key => {
  await mount();
  const main = mainButton();
  const reveal = button(getPlatformLabels().revealInFileManagerLabel);
  const more = button(fileAttachmentTranslator.t("action.more"));
  expect(main.contains(reveal)).toBe(false);
  await activate(reveal, key);
  expect(io.reveal).toHaveBeenCalledExactlyOnceWith("/tmp/report.pdf");
  expect(io.open).not.toHaveBeenCalled();
  await activate(more, key);
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  expect(io.open).not.toHaveBeenCalled();
});

it("点选后的 Escape 与删除按键继续由块外框处理", async () => {
  await mount();
  const main = mainButton();
  await act(async () => main.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  await act(async () =>
    main.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  );
  await act(async () =>
    main.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }))
  );
  expect(editorRef.current?.getEditor().children[0].type).toBe("file-attachment");
  await act(async () => main.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  await act(async () =>
    main.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true }))
  );
  expect(editorRef.current?.getEditor().children[0].type).toBe("paragraph");
  expect(io.open).not.toHaveBeenCalled();
});

it("编辑态触屏点击只选中，显式打开动作仍可使用", async () => {
  await mount({ touch: true });
  await act(async () => mainButton().click());
  expect(io.open).not.toHaveBeenCalled();
  await act(async () => button(fileAttachmentTranslator.t("action.open")).click());
  expect(io.open).toHaveBeenCalledExactlyOnceWith("/tmp/report.pdf");
});

it("只读触屏可以直接打开，块菜单不出现", async () => {
  await mount({ touch: true, readOnly: true });
  await act(async () => mainButton().click());
  expect(io.open).toHaveBeenCalledExactlyOnceWith("/tmp/report.pdf");
  expect(
    [...host.querySelectorAll("button")].some(
      node => node.getAttribute("aria-label") === fileAttachmentTranslator.t("action.more")
    )
  ).toBe(false);
});

it.each(["download", "open", "open-result", "reveal"] as const)(
  "%s 失败只提示一次，并恢复可重试状态",
  async failure => {
    await mount({ remote: true });
    if (failure === "download") io.fetch.mockRejectedValueOnce(new Error("offline"));
    if (failure === "open") io.open.mockRejectedValueOnce(new Error("IPC failed"));
    if (failure === "open-result") io.open.mockResolvedValueOnce("No application");
    if (failure === "reveal") io.reveal.mockRejectedValueOnce(new Error("IPC failed"));
    const target =
      failure === "reveal" ? button(getPlatformLabels().revealInFileManagerLabel) : mainButton();
    await act(async () => target.click());
    expect(notices).toEqual([{ kind: "error" }]);
    expect(mainButton().disabled).toBe(false);
    await act(async () => target.click());
    expect(notices).toEqual([{ kind: "error" }, { kind: "success" }]);
  }
);

it("下载途中卸载后只保留缓存，不打开文件或发送过期提示", async () => {
  let finish: ((response: Response) => void) | undefined;
  const pending = new Promise<Response>(resolve => {
    finish = resolve;
  });
  io.fetch.mockReturnValueOnce(pending);
  await mount({ remote: true });
  await act(async () => mainButton().click());
  expect(mainButton().disabled).toBe(true);
  await act(async () => mainButton().click());
  expect(io.fetch).toHaveBeenCalledTimes(1);
  await act(async () => root.render(null));
  await act(async () => finish?.(new Response(Uint8Array.of(37, 80, 68, 70))));
  expect([...io.files.values()]).toEqual([Uint8Array.of(37, 80, 68, 70)]);
  expect(io.open).not.toHaveBeenCalled();
  expect(io.reveal).not.toHaveBeenCalled();
  expect(notices).toEqual([]);
});
