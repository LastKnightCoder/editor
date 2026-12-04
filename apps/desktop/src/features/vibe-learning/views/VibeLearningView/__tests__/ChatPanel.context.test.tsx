import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { VLResource } from "@/types/vibe-learning";
import type { NotebookChatScope } from "../useNotebookChatScope";
import ChatPanel from "../ChatPanel";

interface CapturedProps {
  customSystemPrompt: string;
  getTurnContext: () => string | null;
  composerAccessory: ReactNode;
}
const boundary = vi.hoisted(() => ({ props: null as CapturedProps | null }));
vi.mock("@/features/vibe-learning/i18n", () => ({
  notebookTranslator: { t: (key: string) => key },
  notebookCount: (key: string) => key,
  notebookNumber: String,
  useNotebookI18n: () => undefined,
}));
vi.mock("@/hooks/useTheme", () => ({ default: () => ({ isDark: false }) }));
vi.mock("@/hooks/useDatabaseConnected", () => ({ default: () => false }));
vi.mock("@/hooks/useScopedChat", () => ({
  useScopedChat: () => ({
    rows: [],
    loaded: true,
    currentChat: { id: "chat" },
    select: vi.fn(),
    newChat: vi.fn(),
    rename: vi.fn(),
    remove: vi.fn(),
  }),
}));
vi.mock("../useVibeLearningChat", () => ({ useVibeLearningChat: () => "notebook" }));
vi.mock("@/components/ChatDropdownSelector", () => ({ default: () => null }));
vi.mock("@/components/ChatUI", () => ({ useChatMarkdownComponents: () => ({}) }));
vi.mock("@/components/ChatSidebar/MarkdownContext", () => ({
  MarkdownProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/ChatSidebar/ChatContainer", () => ({
  default: (props: CapturedProps) => {
    boundary.props = props;
    return props.composerAccessory;
  },
}));

const host = document.createElement("div");
const root = createRoot(host);
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const resources: VLResource[] = [1, 2].map(id => ({
  id,
  projectId: 1,
  sortIndex: id,
  createTime: 0,
  updateTime: 0,
  name: `资料${id}`,
  originalPath: `${id}.md`,
  markdownPath: `${id}.md`,
  resourceType: "md",
  fileSize: null,
  duration: null,
  sourceType: null,
  sourceMetaInfo: null,
}));
const props = () => {
  if (!boundary.props) throw new Error("聊天尚未挂载");
  return boundary.props;
};

it("切换阅读、忽略阅读和调整范围只改变回合上下文，系统提示及回调保持稳定", async () => {
  document.body.append(host);
  const scope = (selected: number[]): NotebookChatScope => ({
    readyResources: resources,
    selectedResources: resources.filter(item => selected.includes(item.id)),
    selectedResourceIds: selected,
    isScoped: selected.length < resources.length,
    isEmptySelection: selected.length === 0,
    isSelected: id => selected.includes(id),
    isReady: () => true,
    toggle: vi.fn(),
    selectAll: vi.fn(),
    clearAll: vi.fn(),
  });
  const render = async (id: number, selected: number[]) => {
    await act(async () => {
      root.render(
        <ChatPanel
          isVisible
          projectId={1}
          mainDbName="main.db"
          title="稳定课题"
          resources={resources}
          scope={scope(selected)}
          activeReading={{ kind: "resource", id, title: `阅读${id}` }}
          onCitationClick={() => undefined}
        />
      );
    });
  };
  await render(1, [1, 2]);
  const system = props().customSystemPrompt;
  const getContext = props().getTurnContext;
  expect(getContext()).toContain("阅读1");
  await render(2, [2]);
  expect(props().customSystemPrompt).toBe(system);
  expect(props().getTurnContext).toBe(getContext);
  expect(getContext()).toContain("阅读2");
  expect(getContext()).not.toContain('"资料1"');
  const ignore = host.querySelector<HTMLButtonElement>('button[aria-label="reading.ignore"]');
  if (!ignore) throw new Error("缺少忽略阅读入口");
  await act(async () => ignore.click());
  expect(getContext()).not.toContain("当前正在阅读");
  expect(props().customSystemPrompt).toBe(system);
});
