import { act, Profiler } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { afterEach, expect, it, vi } from "vitest";
import { EProjectItemType, type Project, type ProjectItem } from "@/types";
import { buildProjectTreeData } from "@/utils/projectTree";
import { ProjectTreeRows } from "../ProjectTreeRows";
import ProjectContext from "../../ProjectContext";
import { ProjectItemActionsProvider } from "../ProjectItem/ProjectItemActionsProvider";

const { push, getProjectItemById, getProjectItemsByIds } = vi.hoisted(() => ({
  push: vi.fn(),
  getProjectItemById: vi.fn(),
  getProjectItemsByIds: vi.fn(),
}));
vi.mock("electron");
vi.mock("@/page/PageProvider", () => ({ usePage: () => ({ navigator: { push } }) }));
vi.mock("@/commands", async importOriginal => ({
  ...(await importOriginal<typeof import("@/commands")>()),
  getProjectItemById,
  getProjectItemsByIds,
}));
vi.mock("@/commands/workspace-preferences", () => ({
  getWorkspacePreferences: async () => ({ disabledFeatures: [] }),
  saveWorkspacePreferences: vi.fn(),
}));

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  if (vi.isFakeTimers()) await act(async () => vi.runOnlyPendingTimersAsync());
  host?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.runIf(process.env.TAU_PROJECT_TREE_STRESS === "1")(
  "真实目录行在万条笔记下保持视口挂载，切换与滚动不逐节点回读",
  async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame"],
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement
    ) {
      return {
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 320,
        bottom: 600,
        width: 320,
        height: this.hasAttribute("data-project-tree-row") ? 34 : 600,
        toJSON: () => ({}),
      };
    });
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
      this: HTMLElement
    ) {
      return this.hasAttribute("data-project-tree-row") ? 34 : 600;
    });
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (
      this: HTMLElement
    ) {
      return Math.max(
        600,
        ...Array.from(this.children, child =>
          child instanceof HTMLElement ? Number.parseFloat(child.style.height) || 0 : 0
        )
      );
    });
    vi.stubGlobal(
      "ResizeObserver",
      class implements ResizeObserver {
        private active = true;
        constructor(private callback: ResizeObserverCallback) {}
        observe(target: Element) {
          queueMicrotask(() => {
            if (this.active)
              this.callback(
                [
                  {
                    target,
                    borderBoxSize: [
                      {
                        inlineSize: 320,
                        blockSize: target.hasAttribute("data-project-tree-row") ? 34 : 600,
                      },
                    ],
                    contentRect: target.getBoundingClientRect(),
                    contentBoxSize: [],
                    devicePixelContentBoxSize: [],
                  },
                ],
                this
              );
          });
        }
        unobserve() {}
        disconnect() {
          this.active = false;
        }
      }
    );
    HTMLElement.prototype.scrollTo = function (options: ScrollToOptions | number = {}) {
      this.scrollTop = typeof options === "number" ? options : (options.top ?? 0);
      this.dispatchEvent(new Event("scroll"));
    };
    const results = [];
    let referenceMounted = 0;
    for (const size of [500, 5000, 10000]) {
      const project: Project = {
        id: 7,
        title: "项目",
        children: Array.from({ length: size }, (_, i) => i + 1),
        createTime: 1,
        updateTime: 1,
        desc: [],
        archived: false,
        pinned: false,
      };
      const items = new Map<number, ProjectItem>(
        project.children.map(id => [
          id,
          {
            id,
            title: `文档 ${id}`,
            content: [],
            children: [],
            parents: [],
            projects: [7],
            contentId: id,
            createTime: 1,
            updateTime: 1,
            count: 0,
            refType: "",
            refId: 0,
            whiteboardContentId: 0,
            projectItemType: EProjectItemType.Document,
          },
        ])
      );
      getProjectItemById.mockImplementation(async (id: number) => items.get(id));
      getProjectItemsByIds.mockImplementation(async (ids: number[]) =>
        ids.flatMap(id => items.get(id) ?? [])
      );
      const treeData = buildProjectTreeData(project, items);
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const onProjectItemChange = vi.fn(),
        onOpenItem = vi.fn(),
        refreshProject = vi.fn();
      host = document.createElement("div");
      document.body.append(host);
      root = createRoot(host);
      const durations: number[] = [];
      const references = { cards: [], whiteboards: [] };
      const render = (activeItemId?: number) =>
        root!.render(
          <QueryClientProvider client={client}>
            <DndProvider backend={HTML5Backend}>
              <ProjectContext.Provider value={{ projectId: 7, itemId: activeItemId }}>
                <ProjectItemActionsProvider>
                  <Profiler
                    id="project-tree"
                    onRender={(_id, _phase, duration) => durations.push(duration)}
                  >
                    <ProjectTreeRows
                      projectId={7}
                      databaseName="stress"
                      treeData={treeData}
                      activeItemId={activeItemId}
                      cards={references.cards}
                      whiteboards={references.whiteboards}
                      onProjectItemChange={onProjectItemChange}
                      onOpenItem={onOpenItem}
                      refreshProject={refreshProject}
                    />
                  </Profiler>
                </ProjectItemActionsProvider>
              </ProjectContext.Provider>
            </DndProvider>
          </QueryClientProvider>
        );
      getProjectItemById.mockClear();
      const started = performance.now();
      await act(async () => render());
      await waitForViewport(async () => {
        expect(host!.querySelectorAll("[data-project-tree-item]").length).toBeGreaterThan(0);
      });
      const mounted = host.querySelectorAll("[data-project-tree-row]").length;
      if (!referenceMounted) referenceMounted = mounted;
      expect(mounted).toBeLessThanOrEqual(referenceMounted * 2);
      expect(getProjectItemById).not.toHaveBeenCalled();
      const mountedMs = performance.now() - started;
      await act(async () => {
        for (const id of [1, 2, 1, 2]) {
          const row = host?.querySelector<HTMLElement>(
            `[data-project-tree-item="${id}"] [role=treeitem]`
          );
          if (!row) throw new Error("快速导航目标未挂载");
          row.click();
        }
      });
      expect(onOpenItem.mock.calls.map(([id]) => id)).toEqual([1, 2, 1, 2]);
      expect(getProjectItemById).not.toHaveBeenCalled();
      const switching = performance.now();
      for (let round = 0; round < 100; round++) await act(async () => render((round % 2) + 1));
      expect(getProjectItemById).not.toHaveBeenCalled();
      const viewport = host.querySelector<HTMLElement>("[role=tree]")!;
      await act(async () => {
        viewport.scrollTo({ top: (size - 18) * 34 });
      });
      await waitForViewport(async () => {
        expect(host!.querySelector(`[data-project-tree-item="${size}"]`)).not.toBeNull();
      });
      expect(host.querySelectorAll("[data-project-tree-row]").length).toBeLessThanOrEqual(
        referenceMounted * 2
      );
      results.push({
        size,
        mounted,
        mountedMs,
        switchesAndScrollMs: performance.now() - switching,
        maxReactCommitMs: Math.max(...durations),
      });
      await act(async () => root!.unmount());
      root = undefined;
      host.remove();
      client.clear();
    }
    const { writeFile } = await import("node:fs/promises");
    await writeFile(
      "output/project-tree-performance/tree-runtime-stress.json",
      JSON.stringify(
        {
          runtime: process.version,
          environment: "jsdom with viewport geometry; actual production rows and dialogs",
          results,
        },
        null,
        2
      )
    );
  },
  120000
);

async function waitForViewport(assert: () => Promise<void>) {
  let error: unknown;
  for (let turn = 0; turn < 200; turn++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    try {
      await assert();
      return;
    } catch (reason) {
      error = reason;
    }
  }
  throw error;
}
