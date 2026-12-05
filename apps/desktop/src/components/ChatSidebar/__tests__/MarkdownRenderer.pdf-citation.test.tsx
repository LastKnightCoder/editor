import Database from "better-sqlite3";
import EntityLineageTable from "../../../../src-electron/main/modules/tables/entity-lineage";
import ChatSessionTable from "../../../../src-electron/main/modules/tables/chat-session";
import { act } from "react";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import MarkdownRenderer from "../MarkdownRenderer";
import { MarkdownProvider } from "../MarkdownContext";
import { PageProvider, usePage, type Navigator } from "@/page/PageProvider";
import { registerPageMeta } from "@/page/core/pageMeta";
import { paramNumber, paramOptional } from "@/page/core/paramsSchema";
import { useChatMarkdownComponents } from "@/components/ChatUI/useChatMarkdownComponents";
import {
  useActivePageChatContext,
  resetActivePageChatContexts,
} from "@/services/active-page-chat-context";
import { setChatDatabase } from "@/services/chatDatabase";

vi.mock("@/commands", () => ({
  getProjectItemById: vi.fn(),
}));

vi.mock("@/commands/diary", () => ({
  getDiaryEntryById: vi.fn(),
}));

const mount = async (node: ReactNode) => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(node);
  });
  return { root, container };
};

const unmount = async (root: Root, container: HTMLElement) => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
};

const clickCitation = async (container: HTMLElement) => {
  const button = container.querySelector("button");
  if (!button) throw new Error("缺少引用定位入口");
  await act(async () => button.click());
};

describe("ChatSidebar MarkdownRenderer PDF 引用", () => {
  it("应将 pdfref 语法渲染为行内自定义引用节点", async () => {
    const { root, container } = await mount(
      <MarkdownProvider isDark={false} isVisible={true}>
        <MarkdownRenderer
          content={"这是结论段落 :pdfref[第12页｜证据摘要]{page=12 charStart=10 charEnd=20}"}
          markdownComponents={{
            span: ({
              children,
              className,
              ...props
            }: {
              children?: ReactNode;
              className?: string;
            } & Record<string, unknown>) => (
              <span className={className} data-page={String(props["data-page"] || "")}>
                {children}
              </span>
            ),
          }}
          shouldRender={true}
        />
      </MarkdownProvider>
    );

    const paragraphs = container.querySelectorAll("p");
    expect(paragraphs).toHaveLength(1);

    const citation = container.querySelector('.pdf-citation[data-page="12"]');
    expect(citation).toBeTruthy();
    expect(paragraphs[0]?.textContent).toContain("这是结论段落");
    expect(paragraphs[0]?.textContent).toContain("第12页｜证据摘要");

    await unmount(root, container);
  });
});

const wire = vi.hoisted(() => {
  const fixture = {
    nodes: [] as Array<{ kind: string; id: number }>,
  };
  window.electron = {
    platform: "darwin",
    invoke: async (channel: string) => (channel === "lineage:find-src" ? fixture.nodes : undefined),
    on: () => undefined,
    off: () => undefined,
    send: () => undefined,
    sendLog: () => undefined,
    getZoomFactor: () => 1,
  } as ElectronAPI;
  return fixture;
});
registerPageMeta({
  key: "pdf-detail",
  match: "params",
  getId: params => `pdf-${params.pdfId}`,
  label: "PDF",
  fields: {
    pdfId: paramNumber(),
    page: paramOptional(paramNumber()),
    charStart: paramOptional(paramNumber()),
    charEnd: paramOptional(paramNumber()),
  },
});
registerPageMeta({ key: "citation-test-other", match: "single", label: "Other", fields: {} });
let navigation: Navigator;
const jumpCurrent = vi.fn(() => true);
function Citation({ content, currentPdf }: { content: string; currentPdf?: number }) {
  const page = usePage();
  navigation = page.navigator;
  useActivePageChatContext(
    currentPdf
      ? {
          pageKey: "pdf-detail",
          databaseName: "",
          entityKey: `pdf:${currentPdf}`,
          lineageNode: { kind: "pdf", id: currentPdf },
          kind: "pdf",
          entityId: currentPdf,
          title: "PDF",
          badgeLabel: "PDF",
          buildTurnContext: () => null,
          onNavigatePdfCitation: jumpCurrent,
        }
      : null
  );
  const components = useChatMarkdownComponents({ isDark: false });
  return (
    <MarkdownProvider isDark={false} isVisible messageMeta={{ chatId: "legacy-chat" }}>
      <MarkdownRenderer content={content} markdownComponents={components} shouldRender />
    </MarkdownProvider>
  );
}
beforeEach(() => {
  wire.nodes = [];
  jumpCurrent.mockClear();
  setChatDatabase("");
});
afterEach(() => {
  resetActivePageChatContexts();
  setChatDatabase("");
});

it.each([undefined, 99])(
  "旧引用即使只有一个关联 PDF 也不猜测来源，当前 PDF %s",
  async currentPdf => {
    wire.nodes = [{ kind: "pdf", id: 42 }];
    const mounted = await mount(
      <PageProvider
        initialKey={currentPdf ? "pdf-detail" : "citation-test-other"}
        initialParams={currentPdf ? { pdfId: currentPdf } : undefined}
      >
        <Citation
          content=":pdfref[第12页｜原文]{page=12 charStart=10 charEnd=20}"
          currentPdf={currentPdf}
        />
      </PageProvider>
    );
    await clickCitation(mounted.container);
    expect(jumpCurrent).not.toHaveBeenCalled();
    expect(navigation.current()?.key).toBe(currentPdf ? "pdf-detail" : "citation-test-other");
    expect(navigation.current()?.params).toEqual(currentPdf ? { pdfId: currentPdf } : {});
    await unmount(mounted.root, mounted.container);
  }
);
it("明确来源的引用在同一 PDF 页内定位，无来源旧引用保留当前页面", async () => {
  const mounted = await mount(
    <PageProvider initialKey="pdf-detail" initialParams={{ pdfId: 42 }}>
      <Citation content=":pdfref[第3页]{pdfId=42 page=3}" currentPdf={42} />
    </PageProvider>
  );
  await clickCitation(mounted.container);
  expect(jumpCurrent).toHaveBeenCalledWith(expect.objectContaining({ pdfId: 42, pageNumber: 3 }));
  wire.nodes = [
    { kind: "pdf", id: 1 },
    { kind: "pdf", id: 2 },
  ];
  await act(async () =>
    mounted.root.render(
      <PageProvider initialKey="pdf-detail" initialParams={{ pdfId: 42 }}>
        <Citation content=":pdfref[第3页]{page=3}" currentPdf={42} />
      </PageProvider>
    )
  );
  await clickCitation(mounted.container);
  expect(jumpCurrent).toHaveBeenCalledTimes(1);
  expect(navigation.current()?.params).toEqual({ pdfId: 42 });
  await unmount(mounted.root, mounted.container);
});
// 讨论关系可以增删，唯一剩余来源不代表历史消息的原始出处。
it("删除原 PDF 后旧无 ID 引用不能跳到后来讨论的 PDF", async () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE chat_session (id TEXT PRIMARY KEY,scope TEXT NOT NULL,domain_ref TEXT,session_file TEXT NOT NULL,cwd TEXT NOT NULL DEFAULT '',title TEXT NOT NULL DEFAULT '',title_dirty INTEGER NOT NULL DEFAULT 0,group_id INTEGER,order_num INTEGER,archived INTEGER NOT NULL DEFAULT 0,source TEXT NOT NULL DEFAULT 'desktop',message_count INTEGER NOT NULL DEFAULT 0,create_time INTEGER NOT NULL,update_time INTEGER NOT NULL);
  CREATE TABLE entity_lineage (id INTEGER PRIMARY KEY AUTOINCREMENT,src_kind TEXT NOT NULL,src_id TEXT NOT NULL,src_anchor TEXT,dst_kind TEXT NOT NULL,dst_id TEXT NOT NULL,relation TEXT NOT NULL,create_time INTEGER NOT NULL,UNIQUE(src_kind,src_id,dst_kind,dst_id,relation));`);
  ChatSessionTable.create(db, {
    id: "legacy-chat",
    scope: "pdf-chat",
    domainRef: "42",
    sessionFile: "legacy.jsonl",
  });
  ChatSessionTable.mergeLegacyReadingScopes(db);
  const dst = { kind: "chat-session" as const, id: "legacy-chat" };
  EntityLineageTable.record(db, { src: { kind: "pdf", id: 99 }, dst, relation: "discussed_in" });
  EntityLineageTable.removeFromSrc(db, { kind: "pdf", id: 42 }, "discussed_in");
  wire.nodes = EntityLineageTable.findSrc(db, dst, "discussed_in").filter(
    n => n.kind === "pdf"
  ) as Array<{ kind: string; id: number }>;
  expect(wire.nodes).toEqual([{ kind: "pdf", id: 99 }]);
  const mounted = await mount(
    <PageProvider initialKey="citation-test-other">
      <Citation content=":pdfref[第3页｜A 中的引用]{page=3}" />
    </PageProvider>
  );
  try {
    await clickCitation(mounted.container);
    expect(navigation.current()?.key).toBe("citation-test-other");
  } finally {
    await unmount(mounted.root, mounted.container);
    db.close();
  }
});
