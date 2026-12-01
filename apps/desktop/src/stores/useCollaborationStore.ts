/**
 * 协作状态镜像 —— 会话、成员、申请都在主进程，这里只镜像 `collaboration:state` 的广播。
 *
 * 监听在模块级常驻注册（首次 import 即接线，不随页面卸载或 Activity 停驻丢失）；
 * 每个渲染进程各有一份。UI 选中态不在这里：协作页的当前内容是页面参数。
 */

import { create } from "zustand";
import { getCollaborationState } from "@/commands/collaboration";
import { withModule } from "@/commands/module-init";
import { on } from "@/electron";
import {
  bindDatabaseCommands,
  getDatabaseConnection,
  getWindowDatabaseConnection,
  subscribeDatabaseConnections,
} from "@/services/command-context";
import useGlobalStateStore from "./useGlobalStateStore";
import useSettingStore from "./useSettingStore";
import type { DatabaseConnection } from "@/types/database-connection";
import { DEFAULT_COLLABORATION_URL, type CollaborationState } from "@tau/collaboration";

// 直接看桥是否注入（与 @/electron 的 isElectron 同一判据）；模块加载即接线，不读可被测试替身省略的导出
const hasBridge = typeof window !== "undefined" && Boolean(window.electron);

interface State extends CollaborationState {
  /** 首次读取已完成；失败由 error 表达，等待期间不显示占位空态。 */
  synced: boolean;
}

const useCollaborationStore = create<State>()(() => ({
  serverUrl: DEFAULT_COLLABORATION_URL,
  nickname: "",
  sessions: [],
  requests: [],
  // Web 端没有主进程协作模块：直接视为已同步，界面走空态而不是一直加载
  synced: !hasBridge,
}));

function connect() {
  let connection: DatabaseConnection | undefined;
  let revision = 0;
  on("collaboration:state", (_event, state: CollaborationState) => {
    if (!connection) return;
    revision++;
    useCollaborationStore.setState({ ...state, error: state.error, synced: true });
  });
  on(
    "collaboration:removed",
    (_event, { documentId, replaced }: { documentId: string; replaced?: boolean }) => {
      if (replaced) return;
      useCollaborationStore.setState(state => ({
        sessions: state.sessions.filter(session => session.id !== documentId),
        requests: state.requests.filter(request => request.documentId !== documentId),
      }));
    }
  );
  const load = () => {
    const { inited, setting } = useSettingStore.getState();
    const active = setting.database.active;
    const known =
      inited && useGlobalStateStore.getState().databaseStatus[active] === "ready"
        ? getDatabaseConnection(active)
        : undefined;
    const next =
      known?.connectionId === getWindowDatabaseConnection()?.connectionId ? known : undefined;
    if (connection?.connectionId === next?.connectionId) return;
    connection = next;
    const requestRevision = ++revision;
    useCollaborationStore.setState({
      sessions: [],
      requests: [],
      whiteboards: [],
      error: undefined,
      nickname: "",
      synced: false,
    });
    if (!next) return;
    const commands = bindDatabaseCommands({ getCollaborationState }, next);
    void withModule("collaboration", () => commands.getCollaborationState())
      .then(state => {
        if (requestRevision === revision)
          useCollaborationStore.setState({ ...state, error: state.error, synced: true });
      })
      .catch(error => {
        if (requestRevision !== revision) return;
        console.warn("[collaboration] 读取协作状态失败", error);
        useCollaborationStore.setState({
          error: error instanceof Error ? error.message : String(error),
          synced: true,
        });
      });
  };
  useSettingStore.subscribe(load);
  useGlobalStateStore.subscribe(load);
  subscribeDatabaseConnections(load);
  load();
}

if (hasBridge) connect();

export default useCollaborationStore;
