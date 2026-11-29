import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { useMemoizedFn } from "ahooks";
import type { Project } from "../../src/types/project";
import { collectAncestorItemIds } from "../../src/utils/projectTree";
import { rememberDatabaseConnection } from "../../src/services/command-context";
import useSettingStore from "../../src/stores/useSettingStore";
import ProjectContext from "../../src/features/projects/components/ProjectView/ProjectContext";
import { useProjectTreeData } from "../../src/features/projects/components/ProjectView/ProjectList/useProjectTreeData";
import { ProjectTreeRows } from "../../src/features/projects/components/ProjectView/ProjectList/ProjectTreeRows";
import { ProjectItemActionsProvider } from "../../src/features/projects/components/ProjectView/ProjectList/ProjectItem/ProjectItemActionsProvider";
import { useProjectTreeExpandedStore } from "../../src/features/projects/projectTreeExpandedStore";
import "../../src/tailwind.css";
import "../../src/app/base.css";
import "../../src/app/text-decorations.css";

const client = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
});
const references = { cards: [], whiteboards: [] };
const setting = useSettingStore.getState().setting;
useSettingStore.setState({
  setting: { ...setting, database: { ...setting.database, active: "bench" } },
});
rememberDatabaseConnection({ databaseName: "bench", connectionId: "bench-connection" });
const project = await window.electron.invoke<Project>("bench:project");
function Harness() {
  const [active, setActive] = useState<number>();
  const { treeData, updateItem, error } = useProjectTreeData(project);
  const ancestors = useMemo(
    () => (active == null ? undefined : collectAncestorItemIds(treeData, active)),
    [treeData, active]
  );
  const open = useMemoizedFn((id: number) => setActive(id));
  const refresh = useMemoizedFn(() => {
    throw new Error("读取基准不应修改项目");
  });
  if (error) throw error;
  return (
    <ProjectContext.Provider value={{ projectId: 7, itemId: active }}>
      <ProjectItemActionsProvider>
        <div style={{ display: "flex", flexDirection: "column", width: 420, height: "100vh" }}>
          <ProjectTreeRows
            projectId={7}
            databaseName="bench"
            treeData={treeData}
            activeItemId={active}
            activeAncestorIds={ancestors}
            cards={references.cards}
            whiteboards={references.whiteboards}
            onProjectItemChange={updateItem}
            onOpenItem={open}
            refreshProject={refresh}
          />
        </div>
      </ProjectItemActionsProvider>
    </ProjectContext.Provider>
  );
}
const root = document.getElementById("root");
if (!root) throw new Error("缺少基准挂载节点");
createRoot(root).render(
  <QueryClientProvider client={client}>
    <DndProvider backend={HTML5Backend}>
      <Harness />
    </DndProvider>
  </QueryClientProvider>
);
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
async function until(predicate: () => boolean) {
  const start = performance.now();
  while (!predicate()) {
    if (performance.now() - start > 10000) throw new Error("原生目录基准等待超时");
    await frame();
  }
}
const mounted = () => document.querySelectorAll("[data-project-tree-row]").length;
const bodyCacheSize = () =>
  Math.max(
    0,
    ...client
      .getQueryCache()
      .getAll()
      .filter(query => query.queryKey[1] === "tree-rows")
      .map(query => (query.state.data instanceof Map ? query.state.data.size : 0))
  );
const longTasks: PerformanceEntry[] = [];
if (PerformanceObserver.supportedEntryTypes.includes("longtask"))
  new PerformanceObserver(list => longTasks.push(...list.getEntries())).observe({
    type: "longtask",
  });
async function run() {
  await until(() => Boolean(document.querySelector('[data-project-tree-item="3"]')));
  await document.fonts.ready;
  const initialMounted = mounted();
  let maxMounted = initialMounted;
  const before = await window.electron.invoke<{
    bulkCalls: number;
    metadataCalls: number;
    singleCalls: number;
  }>("bench:stats");
  const samples: number[] = [];
  const started = performance.now();
  for (let index = 0; index < 35; index++) {
    const id = (index % 2) + 2;
    const row = document.querySelector<HTMLElement>(
      `[data-project-tree-item="${id}"] [role=treeitem]`
    );
    if (!row) throw new Error("点击目标未挂载");
    const at = performance.now();
    row.click();
    await until(() => row.getAttribute("aria-selected") === "true");
    await frame();
    if (index >= 5) samples.push(performance.now() - at);
    maxMounted = Math.max(maxMounted, mounted());
  }
  const after = await window.electron.invoke<{
    bulkCalls: number;
    metadataCalls: number;
    singleCalls: number;
  }>("bench:stats");
  const warmEnded = performance.now();
  if (
    before.bulkCalls !== after.bulkCalls ||
    before.metadataCalls !== after.metadataCalls ||
    before.singleCalls !== after.singleCalls
  )
    throw new Error("切换笔记触发了目录或可见正文重读");
  const viewport = document.querySelector<HTMLElement>('[role="tree"]');
  if (!viewport) throw new Error("缺少目录视口");
  viewport.scrollTop = viewport.scrollHeight;
  await until(() =>
    Boolean(
      document.querySelector(
        `[data-project-tree-item="${new URL(location.href).searchParams.get("size")}"]`
      )
    )
  );
  maxMounted = Math.max(maxMounted, mounted());
  const cacheAtBottom = bodyCacheSize();
  viewport.scrollTop = 0;
  await until(() => Boolean(document.querySelector('[data-project-tree-item="1"]')));
  useProjectTreeExpandedStore.getState().setOpen("bench", 1, false);
  await until(() => mounted() === 1);
  await frame();
  const collapsedCacheSize = bodyCacheSize();
  useProjectTreeExpandedStore.getState().setOpen("bench", 1, true);
  await until(() => Boolean(document.querySelector('[data-project-tree-item="3"]')));
  maxMounted = Math.max(maxMounted, mounted());
  samples.sort((a, b) => a - b);
  return {
    initialMounted,
    maxMounted,
    cacheAtBottom,
    collapsedCacheSize,
    samples,
    p50Ms: samples[Math.floor(samples.length * 0.5)],
    p95Ms: samples[Math.floor(samples.length * 0.95)],
    maxMs: samples.at(-1),
    warmLongTasks: longTasks
      .filter(entry => entry.startTime >= started && entry.startTime < warmEnded)
      .map(entry => entry.duration),
    stats: await window.electron.invoke("bench:stats"),
  };
}
Object.assign(window, { projectTreeBenchmark: { run } });
void run()
  .then(result => window.electron.invoke("bench:complete", result))
  .catch(error =>
    window.electron.invoke("bench:failed", {
      message: String(error),
      stack: error instanceof Error ? error.stack : undefined,
    })
  );
