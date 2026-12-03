import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import type { ContentCollaborationBinding } from "@tau/editor-collab";
import type { EditTextHandle } from "@tau/ui";

vi.mock("@/hooks/useContentSession", () => ({ default: vi.fn() }));
vi.mock("@/hooks/useCollaborationDocument", () => ({ default: vi.fn() }));
vi.mock("@/hooks/useCollaborationPresence", () => ({
  default: () => ({ onFocus: () => undefined, onBlur: () => undefined }),
}));

import { CollaborativeTitleField } from "..";

it("正文快照尚未发布或晚到时，标题仍跟随实时文档且不会被旧快照覆盖", async () => {
  vi.useFakeTimers();
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  const binding: ContentCollaborationBinding = {
    doc,
    awareness,
    origin: {},
    uploadResource: async () => "",
    resolveResource: async url => url,
  };
  doc.getText("title").insert(0, "原题");
  const article = { title: "原题", bannerBg: "", bannerPosition: "center", content: [] };
  const ref = createRef<EditTextHandle>();
  const root = createRoot(document.createElement("div"));
  const render = () =>
    root.render(
      <CollaborativeTitleField ref={ref} binding={binding} article={article} contentEditable />
    );
  try {
    await act(async () => render());
    await act(async () => doc.getText("title").insert(2, "新字"));
    expect(ref.current?.getValue()).toBe("原题新字");
    await act(async () => render());
    expect(ref.current?.getValue()).toBe("原题新字");
  } finally {
    await act(async () => root.unmount());
    awareness.destroy();
    doc.destroy();
    vi.useRealTimers();
  }
});
