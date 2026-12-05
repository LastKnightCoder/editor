// 协作编辑页：screen 层，按 documentId 去重，同一文档只保留一份编辑实例。
import { lazy, Suspense, useEffect, useState } from "react";
import { useAppContext } from "../../../app/AppContext";
import { MobileConfirmDialog } from "../../../components/MobileConfirmDialog";
import { createPageSchema, definePage, paramString, useNavigator, usePage } from "../../../router";
import { useCollaborationStore } from "../core/store";
import { CollaborationLoading } from "../components/CollaborationLoading";
import { leaveCollabText, runLeaveCollab } from "../leaveCollab";
import { useCollaborationRuntime } from "../hooks/useCollaborationRuntime";
import { useRoomI18n, roomTranslator } from "../room.i18n";

const CollabEditorPage = lazy(() =>
  import("../CollabEditorPage").then(module => ({ default: module.CollabEditorPage }))
);

const collabEditorSchema = createPageSchema({ documentId: paramString() });
type CollabEditorParams = typeof collabEditorSchema.type;

function CollabEditorScreen() {
  const context = useRoomI18n();
  const { params, entryId } = usePage<CollabEditorParams>();
  const navigator = useNavigator();
  const app = useAppContext();
  const session = useCollaborationStore(state =>
    state.sessions.find(item => item.id === params.documentId)
  );
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sessionEverSeen, setSessionEverSeen] = useState(false);
  const isOwner = session?.role === "owner";
  const ended = sessionEverSeen && !session;
  const activeScreen = navigator.getActiveScreen();
  const overlay = navigator.getTopOverlay();
  const isTopPage =
    activeScreen?.id === entryId && (!overlay || overlay.createdAt < activeScreen.createdAt);
  useCollaborationRuntime();

  // 等上层页面完成退场与结果回传后再退出自身，避免抢先弹掉成员面板。
  useEffect(() => {
    if (session) {
      setSessionEverSeen(true);
      return;
    }
    if (ended && !busy && isTopPage) void navigator.goBackBypassed("code");
  }, [session, ended, busy, isTopPage, navigator]);

  const exit = async () => {
    setBusy(true);
    try {
      // 动态引入：本页由 eager glob 注册，静态引用会把协作运行时拖进主 bundle
      const { collaborationManager } = await import("../core/manager");
      await runLeaveCollab(
        documentId => collaborationManager.leave(documentId),
        params.documentId,
        isOwner
      );
    } catch (error) {
      app.presentError(
        error,
        roomTranslator.t(isOwner ? "leave.owner.error" : "leave.member.error")
      );
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  };

  const text = leaveCollabText(isOwner, context);
  return (
    <>
      {ended ? (
        <CollaborationLoading />
      ) : (
        <Suspense fallback={<CollaborationLoading />}>
          <CollabEditorPage
            documentId={params.documentId}
            onBack={() => void navigator.goBack("ui")}
            onExit={() => setConfirming(true)}
          />
        </Suspense>
      )}
      <MobileConfirmDialog
        open={confirming}
        danger
        loading={busy}
        title={text.title}
        description={text.description}
        confirmText={text.confirmText}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void exit()}
      />
    </>
  );
}

export default definePage({
  key: "collabEditor",
  match: "params",
  getId: params => params.documentId,
  params: collabEditorSchema.schema,
  component: CollabEditorScreen,
});
