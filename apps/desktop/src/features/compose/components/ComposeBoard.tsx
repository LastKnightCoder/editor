import { insightActionText } from "@/services/insight-actions.i18n";
/**
 * 创作模式的白板栏：按正文取素材板（没有时先问写作意图再建），挂画布；建板时先把文章已关联的资料摆成一组，
 * 再召集资料并按组摆上白板，
 * 移走召集来的资料记为「不要」；写作时亮起的那张在视野外时给一个指路胶囊。
 */

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useMemoizedFn } from "ahooks";
import { ArrowUpRight, Loader2, Sparkles, X } from "lucide-react";
import { Loading, cn, toast } from "@tau/ui";
import {
  BoardUtil,
  PathUtil,
  ViewPortTransforms,
  useBoard,
  useViewPort,
  type BoardElement,
  type DocumentElement,
  defineWhiteboardExtension,
} from "@tau/whiteboard";
import { getWhiteboardDocument } from "@tau/whiteboard/collaboration";
import type { ContentEntityReference } from "@tau/db-schema/content-identities";
import { BoardCanvas, type BoardCanvasHandle } from "@/features/whiteboards/components/BoardCanvas";
import {
  DocumentHostContext,
  type DocumentHost,
} from "@/features/shared/whiteboard/components/Document/DocumentHostContext";
import { getEntityContext } from "@/commands/entity-context";
import { referenceWhiteboardEntity } from "@/commands/whiteboard-document";
import { useSettingsStore } from "@/app/settingsStore";
import useSettingStore from "@/stores/useSettingStore";
import { aiNotifyText } from "@/services/notifications/ai.i18n";
import {
  currentDatabaseName,
  isCurrentDatabase,
  isSurfaceActive,
  notifyAiTask,
  registerActiveSurface,
} from "@/services/notifications/aiNotify";
import { openEntity } from "@/services/open-content";
import { insightAction } from "@/commands/insight-actions";
import { captureInsightScope, type InsightScope } from "@/services/insight-scope";
import { entityRefKey, type EntityRef, type EntityRefKind } from "@/entity/ref";
import type { GatherGroup, GatherPhase, GatherResult } from "@/types/compose";
import {
  LINKED_GROUP_NAME,
  boundsOf,
  collectDocuments,
  isBoardDocumentRef,
  layoutGather,
  removedGatheredKeys,
} from "../model";
import {
  cancelGather,
  useComposeBoard,
  useGather,
  useGatherEnabled,
  useGatherPhase,
} from "../queries";
import { useComposeSession, useComposeSessionApi } from "../session";
import { ComposeCardAccessory } from "./ComposeCardAccessory";
import { IntentButton, IntentCard } from "./IntentCard";

import {
  useComposeBoardI18n,
  composeGatherFailure,
  type ComposeBoardTranslate,
} from "../board.i18n";

interface BoardActions {
  onRemoved(keys: string[]): void;
}

const BoardActionsContext = createContext<BoardActions>({ onRemoved: () => undefined });

const documentHost: DocumentHost = {
  allowDock: false,
  cardAccessory: (element: DocumentElement) => <ComposeCardAccessory element={element} />,
};

/** 画布容器内的层：登记白板实例、同步资料清单与识别移走 */
function ComposeCanvasLayer() {
  const board = useBoard();
  const session = useComposeSessionApi();
  const { onRemoved } = useContext(BoardActionsContext);

  useEffect(() => {
    session.setState({ board, documents: collectDocuments(board.children) });
    const onValueChange = (children: BoardElement[]) => {
      const before = session.getState().documents;
      const after = collectDocuments(children);
      session.setState({ documents: after });
      const removed = removedGatheredKeys(before, after);
      if (removed.length) onRemoved(removed);
    };
    board.on("value:change", onValueChange);
    return () => {
      board.off("value:change", onValueChange);
      if (session.getState().board === board) session.setState({ board: null, documents: [] });
    };
  }, [board, session, onRemoved]);

  return (
    <>
      <GlowPointer />
    </>
  );
}

/** 亮起的那张不在视野里时，画布顶部指路 */
function GlowPointer() {
  const { t } = useComposeBoardI18n();
  const board = useBoard();
  const viewPort = useViewPort();
  const glow = useComposeSession(state => state.glow);
  const documents = useComposeSession(state => state.documents);
  const element = glow ? BoardUtil.getElementById(board, glow.elementId) : null;
  if (!glow || !element) return null;
  const visible =
    element.x + element.width > viewPort.minX &&
    element.x < viewPort.minX + viewPort.width &&
    element.y + element.height > viewPort.minY &&
    element.y < viewPort.minY + viewPort.height;
  if (visible) return null;
  const title =
    documents.find(doc => doc.elementId === glow.elementId)?.title || t("board.relatedFallback");
  return (
    <button
      type="button"
      data-whiteboard-overlay=""
      onClick={() => ViewPortTransforms.centerElementsIfNotInViewPort(board, [element])}
      className="bg-surface shadow-float text-tau-meta text-ink-2 hover:text-ink-1 absolute top-3 left-1/2 z-[7] flex max-w-[70%] -translate-x-1/2 items-center gap-1.5 rounded-full py-1.5 pr-2.5 pl-3"
    >
      <span className="bg-accent size-1.5 shrink-0 rounded-full" />
      <span className="min-w-0 truncate">{t("board.related", { title })}</span>
      <ArrowUpRight className="size-3.5 shrink-0" strokeWidth={1.75} />
    </button>
  );
}

const extensions = [
  defineWhiteboardExtension({
    id: "tau.compose",
    create: () => ({
      layers: [{ id: "tau.compose.canvas", position: "canvas", component: ComposeCanvasLayer }],
    }),
  }),
];

type GatherStatus =
  | { state: "idle" }
  | { state: "running" }
  | { state: "done"; count: number; frameIds: string[] }
  | { state: "empty" };

function phaseText(phase: GatherPhase | null, locale: string, t: ComposeBoardTranslate) {
  if (!phase) return t("board.phase.intent");
  if (phase.phase === "candidates") {
    return t("board.phase.candidates", {
      notes: phase.notes.toLocaleString(locale),
      candidates: phase.candidates,
    });
  }
  return t("board.phase.thinking");
}

/** 文章已关联的资料（显式连接在前、正文里的引用在后），作为白板上的第一组 */
async function linkedGroup(hostRef: EntityRef): Promise<GatherGroup | null> {
  const context = await getEntityContext(hostRef).catch(() => null);
  const items = (context?.links ?? []).map(link => ({
    ref: link.entity.ref,
    contentId: link.contentId ?? 0,
    title: link.entity.title,
    why: "",
    heading: "",
    block: 0,
  }));
  return items.length ? { name: LINKED_GROUP_NAME, items } : null;
}

interface Placement {
  groups: GatherGroup[];
  gathered: boolean;
  seedId?: string;
}

interface QueuedPlacement extends Placement {
  databaseName: string;
  contentId: number;
  entities?: ReadonlyMap<string, ContentEntityReference>;
  scope: InsightScope;
}

export function ComposeBoard({
  contentId,
  hostRef,
  initialIntent,
}: {
  contentId: number;
  /** 正在写的那篇（取已关联的资料） */
  hostRef: EntityRef;
  /** 意图卡的预填（已有正文时为标题 + 首段） */
  initialIntent: string;
}) {
  const session = useComposeSessionApi();
  const databaseName = useSettingStore(state => state.setting.database.active);
  const placementContext = useRef({ databaseName, contentId });
  placementContext.current = { databaseName, contentId };
  const { board, loading, ensure, setIntent, dismiss } = useComposeBoard(contentId);
  const gather = useGather(contentId);
  const canGather = useGatherEnabled();
  const [status, setStatus] = useState<GatherStatus>({ state: "idle" });
  const phase = useGatherPhase(contentId, status.state === "running");
  /** 画布还没挂上时先排队，按到达顺序摆（已关联的总在召集结果之前） */
  const queue = useRef<QueuedPlacement[]>([]);
  const flushing = useRef(false);
  const canvasRef = useRef<BoardCanvasHandle>(null);
  const gatherController = useRef<AbortController | null>(null);

  const flush = useCallback(() => {
    if (flushing.current) return;
    const applyOne = (
      target: NonNullable<ReturnType<typeof session.getState>["board"]>,
      { groups, gathered, seedId }: Placement,
      entities?: ReadonlyMap<string, ContentEntityReference>
    ) => {
      const frames = layoutGather(groups, boundsOf(target.children), { gathered, entities });
      if (!frames.length) {
        if (gathered) setStatus({ state: "empty" });
        return;
      }
      if (seedId)
        frames.forEach(frame => {
          frame.id = seedId;
        });
      target.apply(
        frames.map((node, index) => ({
          type: "insert_node" as const,
          path: [target.children.length + index],
          node,
        }))
      );
      ViewPortTransforms.fitAllElements(target, 80, true);
      if (gathered) {
        setStatus({
          state: "done",
          count: frames.reduce((sum, frame) => sum + frame.children.length, 0),
          frameIds: frames.map(frame => frame.id),
        });
      }
    };

    const runQueue = async () => {
      flushing.current = true;
      try {
        while (queue.current.length) {
          const next = queue.current[0];
          const context = placementContext.current;
          if (
            !next.scope.isCurrent() ||
            next.databaseName !== context.databaseName ||
            next.databaseName !== useSettingStore.getState().setting.database.active ||
            next.contentId !== context.contentId
          ) {
            queue.current.shift();
            continue;
          }
          const target = session.getState().board;
          if (!target || !target.captureSubmission()() || !getWhiteboardDocument(target)) return;
          if (!next.entities && !(next.seedId && BoardUtil.getElementById(target, next.seedId))) {
            const refs = new Map<
              string,
              EntityRef & { kind: "card" | "article" | "project-item" | "diary-moment" | "pdf" }
            >();
            for (const group of next.groups) {
              for (const item of group.items) {
                if (isBoardDocumentRef(item.ref)) refs.set(entityRefKey(item.ref), item.ref);
              }
            }
            const entries = [...refs.entries()];
            const settled = await Promise.allSettled(
              entries.map(([, ref]) =>
                referenceWhiteboardEntity(next.databaseName, ref.kind, ref.id)
              )
            );
            if (queue.current[0] !== next) continue;
            if (!next.scope.isCurrent()) continue;
            const failure = settled.find(result => result.status === "rejected");
            if (failure?.status === "rejected") throw failure.reason;
            const entities = new Map<string, ContentEntityReference>();
            settled.forEach((result, index) => {
              if (result.status === "fulfilled") entities.set(entries[index][0], result.value);
            });
            next.entities = entities;
            continue;
          }
          if (!next.seedId || !BoardUtil.getElementById(target, next.seedId))
            applyOne(target, next, next.entities);
          if (next.seedId) {
            if (!canvasRef.current) return;
            await canvasRef.current.flush();
            if (
              !next.scope.isCurrent() ||
              session.getState().board !== target ||
              !target.captureSubmission()()
            )
              return;
            await insightAction(
              "seedApplied",
              { contentId: next.contentId, seedId: next.seedId },
              next.scope
            );
          }
          queue.current.shift();
        }
      } finally {
        flushing.current = false;
      }
    };

    if (!queue.current.length) return;
    void runQueue().catch(error => {
      console.error("创作素材放入白板失败", error);
      setStatus({ state: "idle" });
      toast.error(composeGatherFailure(error), {
        action: { label: insightActionText("retry"), onClick: flush },
      });
    });
  }, [session]);
  const place = useCallback(
    (placement: Placement) => {
      if (placement.seedId && queue.current.some(item => item.seedId === placement.seedId)) return;
      queue.current.push({ ...placement, databaseName, contentId, scope: captureInsightScope() });
      flush();
    },
    [flush, databaseName, contentId]
  );

  useEffect(() => {
    flush();
    return session.subscribe(state => {
      if (state.board) queueMicrotask(flush);
    });
  }, [session, flush]);
  useEffect(
    () => registerActiveSurface(`compose:${hostRef.kind}:${hostRef.id}`),
    [hostRef.kind, hostRef.id]
  );

  const run = useMemoizedFn((intent: string, kinds: EntityRefKind[], more = false) => {
    setStatus({ state: "running" });
    const dbName = currentDatabaseName();
    const controller = new AbortController();
    gatherController.current = controller;
    const isOnCompose = () =>
      !useSettingsStore.getState().open && isSurfaceActive(`compose:${hostRef.kind}:${hostRef.id}`);
    const openCompose = () => {
      useSettingsStore.getState().closeSettings();
      return openEntity(hostRef, { compose: true });
    };
    void gather
      .mutateAsync({
        intent,
        kinds,
        more,
        exclude: session.getState().documents.map(doc => doc.key),
      })
      .then(
        (result: GatherResult) => {
          if (controller.signal.aborted || !isCurrentDatabase(dbName)) return;
          place({ groups: result.groups, gathered: true });
          const count = result.groups.reduce((sum, group) => sum + group.items.length, 0);
          notifyAiTask({
            id: `compose-gather:${hostRef.kind}:${hostRef.id}`,
            title: aiNotifyText("compose.doneTitle"),
            body:
              count > 0
                ? aiNotifyText("compose.doneBody", { count })
                : aiNotifyText("compose.doneEmptyBody"),
            source: aiNotifyText("source.compose"),
            icon: "sparkles",
            tone: "ok",
            databaseName: dbName,
            isOnSurface: isOnCompose,
            actions: [
              {
                label: aiNotifyText("action.view"),
                primary: true,
                reveal: true,
                onClick: openCompose,
              },
            ],
          });
        },
        error => {
          if (controller.signal.aborted || !isCurrentDatabase(dbName)) return;
          setStatus({ state: "idle" });
          const message = composeGatherFailure(error);
          const notified = notifyAiTask({
            id: `compose-gather:${hostRef.kind}:${hostRef.id}`,
            title: aiNotifyText("compose.failedTitle"),
            body: message(),
            source: aiNotifyText("source.compose"),
            icon: "sparkles",
            tone: "danger",
            sticky: true,
            databaseName: dbName,
            isOnSurface: isOnCompose,
            actions: [
              {
                label: aiNotifyText("action.view"),
                primary: true,
                reveal: true,
                onClick: openCompose,
              },
            ],
          });
          if (!notified) toast.error(message);
        }
      );
  });

  const undoAll = useMemoizedFn((frameIds: string[]) => {
    const target = session.getState().board;
    if (!target) return;
    // 从后往前删，前面的路径不受影响
    const removals = frameIds
      .map(id => BoardUtil.getElementById(target, id))
      .flatMap(element => {
        const path = element ? PathUtil.getPathByElement(target, element) : null;
        return element && path ? [{ type: "remove_node" as const, path, node: element }] : [];
      })
      .sort((a, b) => b.path[0] - a.path[0]);
    target.apply(removals);
    setStatus({ state: "idle" });
  });

  // 「done」胶囊几秒后收起
  useEffect(() => {
    if (status.state !== "done" && status.state !== "empty") return;
    const timer = window.setTimeout(() => setStatus({ state: "idle" }), 8000);
    return () => window.clearTimeout(timer);
  }, [status]);

  const placeLinked = useMemoizedFn(async () => {
    const group = await linkedGroup(hostRef);
    if (group) place({ groups: [group], gathered: false });
  });

  // 从 AI 洞见「在创作模式起草文章」跳转进来时，自动把涉及笔记摆上白板
  useEffect(() => {
    if (!board) return;
    const scope = captureInsightScope();
    let cancelled = false;
    const load = () =>
      insightAction("composition", { contentId }, scope)
        .then(seed => {
          if (!cancelled && scope.isCurrent() && seed?.seedPending)
            place({ groups: seed.groups, gathered: false, seedId: seed.seedId });
        })
        .catch(error => {
          if (!cancelled && scope.isCurrent())
            toast.error(composeGatherFailure(error), {
              action: {
                label: insightActionText("retry"),
                onClick: () => {
                  void load();
                },
              },
            });
        });
    void load();
    return () => {
      cancelled = true;
    };
  }, [board, contentId, place]);

  const actions = useRef<BoardActions>({
    onRemoved: keys => dismiss.mutate(keys),
  }).current;

  if (loading) return <Loading />;

  return (
    <DocumentHostContext.Provider value={documentHost}>
      <BoardActionsContext.Provider value={actions}>
        <div className="relative h-full w-full">
          {board ? (
            <BoardCanvas ref={canvasRef} id={board.pageId} extensions={extensions} />
          ) : (
            <div className="bg-page h-full w-full bg-[radial-gradient(var(--tau-line-1)_1px,transparent_1.2px)] [background-size:20px_20px]" />
          )}
          {!board && (
            <IntentCard
              initialIntent={initialIntent}
              canGather={canGather}
              busy={ensure.isPending}
              onSkip={() => ensure.mutate("", { onSuccess: () => void placeLinked() })}
              onStart={(intent, kinds) =>
                ensure.mutate(intent, {
                  onSuccess: async () => {
                    await placeLinked();
                    if (canGather) run(intent, kinds);
                  },
                })
              }
            />
          )}
          {board && canGather && (
            <div className="absolute top-3 right-3 z-[6] flex items-center gap-1.5">
              <IntentButton intent={board.intent} onChange={intent => setIntent.mutate(intent)} />
              {status.state === "idle" && (
                <GatherMoreButton run={() => run(board.intent, [], true)} />
              )}
            </div>
          )}
          {status.state !== "idle" && (
            <GatherStatusPill
              status={status}
              phase={phase}
              cancel={() => {
                gatherController.current?.abort();
                queue.current = queue.current.filter(placement => !placement.gathered);
                void cancelGather(contentId);
                setStatus({ state: "idle" });
              }}
              undoAll={undoAll}
            />
          )}
        </div>
      </BoardActionsContext.Provider>
    </DocumentHostContext.Provider>
  );
}

function GatherMoreButton({ run }: { run(): void }) {
  const { t } = useComposeBoardI18n();
  return (
    <button
      type="button"
      onClick={run}
      title={t("board.moreHint")}
      className="bg-surface shadow-card text-tau-meta text-accent-text hover:bg-surface-hover inline-flex h-[30px] items-center gap-1.5 rounded-full px-3"
    >
      <Sparkles className="size-3.5" strokeWidth={1.75} />
      {t("board.more")}
    </button>
  );
}
function GatherStatusPill({
  status,
  phase,
  cancel,
  undoAll,
}: {
  status: GatherStatus;
  phase: GatherPhase | null;
  cancel(): void;
  undoAll(frameIds: string[]): void;
}) {
  const { t, locale } = useComposeBoardI18n();
  return (
    <div
      role="status"
      className={cn(
        "bg-surface shadow-float text-tau-meta text-ink-2 absolute left-1/2 top-3 z-[6] flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full py-1.5 pl-3 pr-2"
      )}
    >
      {status.state === "running" ? (
        <>
          <Loader2 className="text-accent size-3.5 animate-spin" strokeWidth={1.75} />
          {phaseText(phase, locale, t)}
          <button
            type="button"
            title={t("board.cancel")}
            onClick={cancel}
            className="text-ink-3 hover:text-ink-1 ml-1"
          >
            <X className="size-3.5" strokeWidth={1.75} />
          </button>
        </>
      ) : status.state === "done" ? (
        <>
          <span className="bg-ok size-2 rounded-full" />
          {t("board.placed", { count: status.state === "done" ? status.count : 0 })}
          <button
            type="button"
            onClick={() => undoAll(status.frameIds)}
            className="text-accent-text hover:underline"
          >
            {t("board.undoAll")}
          </button>
        </>
      ) : (
        <>
          <span className="bg-ink-3 size-2 rounded-full" />
          {t("board.empty")}
        </>
      )}
    </div>
  );
}
