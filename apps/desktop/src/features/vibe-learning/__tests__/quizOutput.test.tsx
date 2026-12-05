import { act, useState, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { VLQuizSet } from "@/types";
import { notebookTranslator } from "../i18n";

const state = vi.hoisted(() => ({ sets: [] as VLQuizSet[], fetching: false }));
vi.mock("../quizQueries", () => ({
  useQuizSets: () => ({ sets: state.sets, isSuccess: true, isFetching: state.fetching }),
  useQuizBestScores: () => ({ scores: {} }),
  useQuizRecords: () => ({ records: [] }),
  useQuizItems: () => ({
    isSuccess: true,
    isFetching: false,
    items: [
      {
        id: 1,
        type: "boolean",
        prompt: [],
        detail: [],
        data: { booleanAnswer: true },
        tags: [],
        difficulty: "standard",
        sortOrder: 0,
        createTime: 0,
        updateTime: 0,
      },
    ],
  }),
  useQuizMutations: () => ({ createRecord: save, deleteQuizSet: async () => undefined }),
}));
const save = async () => {
  throw new Error("已删除的测验不能交卷");
};
vi.mock("@/app/plugins/notebook-outputs", () => ({
  useNotebookOutputs: () => [],
  notebookOutputIcon: () => null,
}));
vi.mock("@/hooks/useTheme", () => ({ default: () => ({ isDark: false }) }));
vi.mock("../components/quiz/RichTextRenderer", () => ({ default: () => null }));
import { OutputGroup, type OutputGroupRef } from "../views/VibeLearningView/tree/OutputGroup";

it("挂起测验的查询暂时刷新不丢进度，确认测验集已删除后结束会话并移除恢复状态", async () => {
  const quiz: VLQuizSet = {
    id: 61,
    projectId: 9,
    name: "quiz",
    description: "",
    emoji: "",
    resourceIds: [],
    prompt: null,
    itemCount: 1,
    createTime: 0,
    updateTime: 0,
  };
  state.sets = [quiz];
  const ref = createRef<OutputGroupRef>();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  function Harness() {
    const [suspended, setSuspended] = useState(false);
    return (
      <>
        <output data-paused={suspended} />
        <OutputGroup
          ref={ref}
          projectId={9}
          mainDbName="main.db"
          notes={[]}
          resources={[]}
          hasResources
          activeNoteId={null}
          onOpenNote={() => undefined}
          onCreateNote={() => undefined}
          onNotesChange={() => undefined}
          onNoteDeleted={() => undefined}
          pluginOutputs={[]}
          activePluginOutputId={null}
          onOpenPluginOutput={() => undefined}
          onEditPPT={() => undefined}
          onEditReport={() => undefined}
          onPluginOutputDeleted={() => undefined}
          onGenerate={() => undefined}
          onGenerateOutput={() => undefined}
          onResourcesChange={() => undefined}
          activeTaskId={null}
          onOpenTask={() => undefined}
          quizSuspended={suspended}
          onSuspendQuiz={() => setSuspended(true)}
          onResumeQuiz={() => setSuspended(false)}
          onAskAiFromQuiz={() => undefined}
        />
      </>
    );
  }
  const button = (key: Parameters<typeof notebookTranslator.t>[0]) => {
    const found = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')
    ).find(node => node.textContent?.trim() === notebookTranslator.t(key));
    if (!found) throw new Error(`未找到操作：${key}`);
    return found;
  };
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => ref.current?.startQuiz(61));
    await act(async () => button("quiz.true").click());
    await act(async () => button("quiz.submit").click());
    await act(async () => button("quiz.askAi").click());
    expect(host.querySelector("output")?.getAttribute("data-paused")).toBe("true");
    state.sets = [];
    state.fetching = true;
    await act(async () => root.render(<Harness />));
    expect(host.querySelector("output")?.getAttribute("data-paused")).toBe("true");
    state.fetching = false;
    await act(async () => root.render(<Harness />));
    expect(host.querySelector("output")?.getAttribute("data-paused")).toBe("false");
    expect(document.querySelector('[role="dialog"][data-state="open"]')).toBeNull();
    state.sets = [quiz];
    await act(async () => root.render(<Harness />));
    await act(async () => ref.current?.startQuiz(61));
    expect(button("quiz.submit").disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    state.sets = [];
    state.fetching = false;
  }
});
