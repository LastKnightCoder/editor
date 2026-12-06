import { projectsTranslator } from "@/features/projects/i18n";
import { useState, useEffect } from "react";
import EditProject from "../EditProjectItem";

import { getProjectItemById } from "@/commands";
import { useDatabaseCommands } from "@/hooks/useDatabaseCommands";
import useSettingStore from "@/stores/useSettingStore";
import { EProjectItemType, ProjectItem } from "@/types";
import { useProjectContext } from "../ProjectContext";
import VideoNoteView from "../VideoNoteView";
import AudioNoteView from "../AudioNoteView";
import { BoardCanvas } from "@/features/whiteboards/components/BoardCanvas";
import WebViewProjectItemView from "../WebViewProjectItemView";
import TableProjectItemView from "../TableProjectItemView";
import PdfProjectItemView from "../PdfProjectItemView";
import { toast } from "@tau/ui";

const itemCommands = { getProjectItemById };

const EditProjectView = () => {
  const { itemId: activeProjectItemId } = useProjectContext();

  const database = useSettingStore(state => state.setting.database.active);
  const { commands, connectionId } = useDatabaseCommands(itemCommands, database);
  const [loaded, setLoaded] = useState<{ item: ProjectItem | null; connectionId?: string }>({
    item: null,
  });
  const projectItem = loaded.connectionId === connectionId ? loaded.item : null;

  useEffect(() => {
    let active = true;
    if (activeProjectItemId) {
      commands
        .getProjectItemById(activeProjectItemId)
        .then(item => {
          if (active) setLoaded({ item, connectionId });
        })
        .catch(e => {
          if (!active) return;
          console.error(e);
          toast.error(t("read.failed"));
        });
    }

    return () => {
      active = false;
      setLoaded({ item: null });
    };
  }, [activeProjectItemId, commands, connectionId]);

  if (!projectItem || projectItem.id !== activeProjectItemId) return null;

  if (projectItem.projectItemType === EProjectItemType.VideoNote) {
    return (
      <div className="h-full w-full">
        <VideoNoteView key={`${projectItem.id}:${connectionId}`} videoNoteId={projectItem.refId} />
      </div>
    );
  }

  if (projectItem.projectItemType === EProjectItemType.AudioNote) {
    return (
      <div className="h-full w-full">
        <AudioNoteView key={`${projectItem.id}:${connectionId}`} audioNoteId={projectItem.refId} />
      </div>
    );
  }

  if (projectItem.projectItemType === EProjectItemType.Pdf) {
    return (
      <div className="h-full w-full">
        <PdfProjectItemView key={projectItem.id} projectItemId={projectItem.id} />
      </div>
    );
  }

  if (projectItem.projectItemType === EProjectItemType.Whiteboard) {
    return (
      <div className="h-full w-full">
        <BoardCanvas key={projectItem.whiteboardContentId} id={projectItem.whiteboardContentId} />
      </div>
    );
  }

  if (projectItem.projectItemType === EProjectItemType.TableView) {
    return (
      <div className="h-full w-full">
        <TableProjectItemView key={projectItem.id} projectItemId={projectItem.id} />
      </div>
    );
  }

  if (projectItem.projectItemType === EProjectItemType.WebView) {
    return (
      <div className="h-full w-full">
        <WebViewProjectItemView key={projectItem.id} projectItemId={projectItem.id} />
      </div>
    );
  }

  if (projectItem.projectItemType === EProjectItemType.Document) {
    return (
      <div className="h-full w-full">
        <EditProject key={projectItem.id} projectItemId={projectItem.id} />
      </div>
    );
  }

  return null;
};

export default EditProjectView;

const t = projectsTranslator.t;
