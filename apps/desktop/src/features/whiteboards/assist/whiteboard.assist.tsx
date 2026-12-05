import { defineAssistView } from "@/app/assistViews";
import { WhiteboardDock } from "../components/WhiteboardDock";
import { WHITEBOARD_DOCK_ID } from "../openInDock";

export default defineAssistView({
  id: WHITEBOARD_DOCK_ID,
  label: "白板",
  component: WhiteboardDock,
  defaultWidthRatio: 0.5,
  maxWidthRatio: 0.6,
  hiddenOn: ({ key }) => key === "whiteboard-detail",
});
