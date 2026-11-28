import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "@tau/ui";
import ContentSelectorModal from "@/components/ContentSelectorModal";
import { mutateProjectDocument, getProjectItemById } from "@/commands/project";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import { defaultProjectItemEventBus } from "@/utils";
import { getDatabaseConnection } from "@/services/command-context";
import { useProjectsI18n } from "@/features/projects/i18n";
import type { SearchResult } from "@/types";

const commands = { mutateProjectDocument, getProjectItemById };

interface Props {
  sourceType: "article" | "document";
  databaseName: string;
  projectId: number;
  parentId: number;
  onClose(): void;
  onLinked(): void;
}

export function LinkProjectContentDialog({
  sourceType,
  databaseName,
  projectId,
  parentId,
  onClose,
  onLinked,
}: Props) {
  const { t } = useProjectsI18n();
  const client = useQueryClient();
  const { commands: bound, connectionId } = useDatabaseCommands(commands, databaseName);
  const originalConnectionId = useRef(connectionId);
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const isCurrent = () =>
    active.current &&
    getDatabaseConnection(databaseName)?.connectionId === originalConnectionId.current;

  const select = async (selected: SearchResult | SearchResult[]) => {
    const source = Array.isArray(selected) ? selected[0] : selected;
    if (!source) return;
    try {
      if (!isCurrent()) {
        const error = new Error(t("link.connectionChanged"));
        if (active.current) toast.error(error.message);
        throw error;
      }
      await bound.mutateProjectDocument({
        action: "link",
        position: { projectId, parentId },
        sourceType,
        sourceId: source.id,
      });
      if (!isCurrent()) return;
      if (parentId) {
        const parent = await bound.getProjectItemById(parentId);
        if (!isCurrent()) return;
        if (parent)
          defaultProjectItemEventBus
            .createEditor()
            .publishProjectItemEvent("project-item:updated", parent);
      }
      await client.invalidateQueries({ queryKey: ["projects"] });
      if (isCurrent()) onLinked();
    } catch (error) {
      console.error("关联项目内容失败", error);
      if (isCurrent())
        toast.error(
          t("link.failed", { message: error instanceof Error ? error.message : String(error) })
        );
      throw error;
    }
  };

  return (
    <ContentSelectorModal
      title={t(sourceType === "article" ? "select.article" : "select.document")}
      open
      onCancel={onClose}
      onSelect={select}
      contentType={sourceType === "article" ? "article" : "project-item"}
      excludeIds={sourceType === "document" && parentId ? [parentId] : []}
    />
  );
}
