import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useMemoizedFn } from "ahooks";
import { ListChecks } from "lucide-react";
import { toast } from "@tau/ui";
import { useProjectsI18n } from "@/features/projects/i18n";
import { useListI18n } from "@/features/shared/list/i18n";
import { useFeatureEnabled } from "@/app/featureQueries";
import useContentShared from "@/hooks/useContentShared";
import { usePublicShareMenuLabel } from "@/features/public-share/views/PublicShareEntry";
import { defaultProjectItemEventBus } from "@/utils/event-bus";
import { EProjectItemType, type ProjectItem, type ProjectTreeItem } from "@/types/project";
import { getProjectItemById } from "@/commands";
import { bindDatabaseCommands, currentCommandScope } from "@/services/command-context";
import { useProjectContext } from "../../ProjectContext";
import { usePluginMenuEntries } from "../../shared/menuEntries";
import { getProjectItemMoreMenuItems, projectItemActionTarget } from "./projectItemMoreMenuItems";
import { preparedProjectTreeItem, projectTreeItem } from "../projectTreeItem";
import useProjectItemMoreActions, {
  type UseProjectItemMoreActionsOptions,
} from "./useProjectItemMoreActions";

interface ActionRequest {
  target: UseProjectItemMoreActionsOptions;
  key: string;
  sequence: number;
  connectionId?: string;
}
type ActionTarget = Omit<UseProjectItemMoreActionsOptions, "projectItem"> & {
  projectItem?: ProjectTreeItem;
  onStartMultiSelect?: () => void;
};
type DispatchAction = (target: ActionTarget, key: string) => void;
const ActionsContext = createContext<DispatchAction | null>(null);

export function ProjectItemActionsProvider({ children }: { children: ReactNode }) {
  const { projectId, itemId } = useProjectContext();
  const [request, setRequest] = useState<ActionRequest>();
  const sequence = useRef(0);
  const handled = useRef(0);
  const preparing = useRef<{ id: number; latest?: ProjectItem } | null>(null);
  const queued = useRef<ActionRequest | null>(null);
  const ready = useRef(true);
  const dispatch = useMemoizedFn<DispatchAction>((target, key) => {
    if (!target.projectItem) return;
    const ticket = ++sequence.current;
    const preparation = { id: target.projectItem.id, latest: undefined as ProjectItem | undefined };
    preparing.current = preparation;
    const scope = currentCommandScope();
    const deletion = {
      databaseName: scope?.databaseName,
      projectId: target.projectId,
      itemId: target.projectItem.id,
      parentId: target.isRoot ? 0 : target.parentProjectItemId,
    };
    if (key === "remove") console.info("[project-item-delete] target.read.start", deletion);
    const commands = bindDatabaseCommands({ getProjectItemById }, scope);
    void commands
      .getProjectItemById(target.projectItem.id)
      .then(projectItem => {
        if (
          sequence.current !== ticket ||
          currentCommandScope()?.connectionId !== scope?.connectionId
        ) {
          if (key === "remove") console.info("[project-item-delete] target.discarded", deletion);
          return;
        }
        if (!projectItem) throw new Error("CONTENT_NOT_FOUND");
        const latest = preparation.latest;
        const next = {
          target: {
            ...target,
            projectItem: latest
              ? preparedProjectTreeItem(projectTreeItem(latest), projectItem)
              : projectItem,
          },
          key,
          sequence: ticket,
          connectionId: scope?.connectionId,
        };
        if (key === "remove")
          console.info("[project-item-delete] target.ready", {
            ...deletion,
            queued: !ready.current,
          });
        if (ready.current) setRequest(next);
        else queued.current = next;
      })
      .catch(error => {
        if (
          sequence.current !== ticket ||
          currentCommandScope()?.connectionId !== scope?.connectionId
        )
          return;
        if (key === "remove") console.error("[project-item-delete] target.failed", deletion, error);
        else console.error("读取项目条目操作目标失败:", error);
        if (error instanceof Error) toast.error(error.message);
      });
  });
  useEffect(
    () => () => {
      sequence.current++;
      queued.current = null;
    },
    []
  );
  const { handleMoreMenuClick, moreActionModals, canRetarget } = useProjectItemMoreActions({
    projectId,
    parentProjectItemId: projectId,
    ...request?.target,
    activeItemId: itemId,
  });
  ready.current = canRetarget;
  useEffect(() => {
    const next = queued.current;
    if (!canRetarget || !next) return;
    queued.current = null;
    if (
      sequence.current === next.sequence &&
      currentCommandScope()?.connectionId === next.connectionId
    )
      setRequest(next);
  }, [canRetarget]);
  useEffect(() => {
    if (!request || handled.current === request.sequence) return;
    handled.current = request.sequence;
    if (currentCommandScope()?.connectionId !== request.connectionId) return;
    void handleMoreMenuClick(request.key).catch(error => {
      if (currentCommandScope()?.connectionId !== request.connectionId) return;
      console.error("项目条目操作失败:", error);
      if (error instanceof Error) toast.error(error.message);
    });
  }, [request, handleMoreMenuClick]);
  useEffect(
    () =>
      defaultProjectItemEventBus.subscribe("project-item:updated", ({ projectItem }) => {
        if (
          preparing.current?.id === projectItem.id &&
          (preparing.current.latest?.metadataUpdateTime ??
            preparing.current.latest?.updateTime ??
            0) <= (projectItem.metadataUpdateTime ?? projectItem.updateTime)
        )
          preparing.current.latest = projectItem;
        if (
          queued.current?.target.projectItem?.id === projectItem.id &&
          (queued.current.target.projectItem.metadataUpdateTime ??
            queued.current.target.projectItem.updateTime) <=
            (projectItem.metadataUpdateTime ?? projectItem.updateTime)
        )
          queued.current = {
            ...queued.current,
            target: {
              ...queued.current.target,
              projectItem: preparedProjectTreeItem(
                projectTreeItem(projectItem),
                queued.current.target.projectItem
              ),
            },
          };
        setRequest(current =>
          current?.target.projectItem?.id === projectItem.id &&
          (current.target.projectItem.metadataUpdateTime ??
            current.target.projectItem.updateTime) <=
            (projectItem.metadataUpdateTime ?? projectItem.updateTime)
            ? {
                ...current,
                target: {
                  ...current.target,
                  projectItem: preparedProjectTreeItem(
                    projectTreeItem(projectItem),
                    current.target.projectItem
                  ),
                },
              }
            : current
        );
      }),
    []
  );
  return (
    <ActionsContext.Provider value={dispatch}>
      {children}
      {moreActionModals}
    </ActionsContext.Provider>
  );
}

export function useProjectItemActions(options: ActionTarget) {
  const dispatch = useContext(ActionsContext);
  const { t } = useProjectsI18n();
  const { t: tList } = useListI18n();
  const shared = useContentShared(options.projectItem?.contentId);
  const flashcardsEnabled = useFeatureEnabled("review");
  const publicShareMenu = usePublicShareMenuLabel(
    options.projectItem?.projectItemType === EProjectItemType.Document
      ? { kind: "project-item", id: options.projectItem.id }
      : null
  );
  const plugins = usePluginMenuEntries(projectItemActionTarget(options.projectItem));
  const builtin = useMemo(
    () =>
      getProjectItemMoreMenuItems(
        t,
        options.projectItem,
        shared,
        flashcardsEnabled,
        Boolean(publicShareMenu),
        publicShareMenu?.label
      ),
    [
      t,
      options.projectItem?.projectItemType,
      options.projectItem?.refType,
      shared,
      flashcardsEnabled,
      publicShareMenu,
    ]
  );
  const withPlugins = plugins.insert(builtin);
  const multiSelectLabel = tList("batch.multiSelect");
  const hasMultiSelect = Boolean(options.onStartMultiSelect);
  const moreMenuItems = useMemo(() => {
    if (!hasMultiSelect) return withPlugins;
    const entry = {
      key: "multi-select",
      label: multiSelectLabel,
      icon: <ListChecks className="size-[15px] shrink-0" strokeWidth={1.75} />,
    };
    const dividerIndex = withPlugins.findIndex(item => item.key === "remove-divider");
    if (dividerIndex >= 0) {
      return [...withPlugins.slice(0, dividerIndex), entry, ...withPlugins.slice(dividerIndex)];
    }
    const removeIndex = withPlugins.findIndex(item => item.key === "remove");
    if (removeIndex >= 0) {
      return [...withPlugins.slice(0, removeIndex), entry, ...withPlugins.slice(removeIndex)];
    }
    return [...withPlugins, entry];
  }, [withPlugins, hasMultiSelect, multiSelectLabel]);
  const handleMoreMenuClick = useMemoizedFn((key: string) => {
    if (plugins.select(key)) return;
    if (key === "multi-select" && options.onStartMultiSelect) {
      options.onStartMultiSelect();
      return;
    }
    if (key === "edit-title" && options.onRequestInlineTitleEdit) {
      options.onRequestInlineTitleEdit();
      return;
    }
    if (!dispatch) throw new Error("项目条目操作宿主尚未就绪");
    dispatch(options, key);
  });
  return { moreMenuItems, handleMoreMenuClick };
}
