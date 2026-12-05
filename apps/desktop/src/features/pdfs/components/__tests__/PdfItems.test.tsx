import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CoverTile, type PdfItemActions } from "../PdfItems";
import { toEntry } from "../../model";
import { pdfText } from "../../i18n";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("首次打开标签面板即聚焦搜索框，Esc 关闭后将焦点还给更多按钮", async () => {
  const entry = toEntry({
    id: 1,
    createTime: 1,
    updateTime: 1,
    fileName: "paper.pdf",
    filePath: "/tmp/paper.pdf",
    remoteUrl: "",
    isLocal: true,
    category: "",
    tags: [],
    annotationCount: 0,
    thumbnailPath: null,
    thumbnailVersion: null,
    fileMissing: false,
  });
  const actions: PdfItemActions = {
    onOpen: vi.fn(),
    onInfo: vi.fn(),
    onCopyLink: vi.fn(),
    onReveal: vi.fn(),
    onBuildIndex: vi.fn(),
    onRelocate: vi.fn(),
    onDelete: vi.fn(),
    onSetStatus: vi.fn(),
    onToggleTag: vi.fn(),
    onCopyBibtex: vi.fn(),
  };
  await act(async () =>
    root.render(
      <CoverTile
        entry={entry}
        actions={actions}
        selection={{ selected: new Set(), onToggle: vi.fn() }}
        tree={[]}
      />
    )
  );
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
  if (!trigger) throw new Error("更多菜单未挂载");
  await act(async () => trigger.click());
  const tagAction = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    item => item.textContent === pdfText("batch.tag")
  );
  if (!tagAction) throw new Error("缺少标签动作");
  await act(async () => tagAction.click());
  const input = document.querySelector<HTMLInputElement>("input[data-autofocus]");
  if (!input) throw new Error("标签搜索框未打开");
  expect(document.activeElement).toBe(input);
  const panel = input.closest('[role="dialog"]');
  if (!panel) throw new Error("标签面板未挂载");
  await act(async () =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
  );
  expect(panel.hasAttribute("inert")).toBe(true);
  expect(document.activeElement).toBe(trigger);
});
