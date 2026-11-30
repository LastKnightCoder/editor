import { ipcMain, type WebContents } from "electron";
import { join } from "node:path";
import { readApplicationPluginManifest } from "@tau/plugins/unified";
import type { JsonValue } from "@tau/plugins";
import { AgentRuntimePackagePreparations } from "./package-preparations";
import { getAgentRuntimeModules } from "../../services/agent-runtime-modules";
import { installAgentRendererServicesIpc } from "../../services/agent-renderer-services";
import { observeAgentClientClosure } from "../../services/agent-client-lifecycle";

export function installAgentRuntimePackageIpc(directory: string): void {
  installAgentRendererServicesIpc();
  const packages = new AgentRuntimePackagePreparations(getAgentRuntimeModules());
  const owners = new WeakSet<WebContents>();
  ipcMain.handle(
    "plugin-local:agent-runtime-prepare",
    (
      event,
      request: {
        id: string;
        pluginId: string;
        entry: string;
        manifest: JsonValue;
      }
    ) => {
      if (event.sender.isDestroyed()) throw new Error("插件窗口已关闭");
      const manifest = readApplicationPluginManifest(request.manifest);
      if (manifest.id !== request.pluginId) throw new Error("运行模块插件身份不一致");
      if (!owners.has(event.sender)) {
        owners.add(event.sender);
        const release = () => packages.release(event.sender.id);
        observeAgentClientClosure(event.sender, release);
        event.sender.on("did-navigate", release);
      }
      return packages.prepare(
        event.sender.id,
        request.id,
        {
          directory: join(directory, manifest.id),
          manifest,
        },
        request.entry
      );
    }
  );
  ipcMain.handle("plugin-local:agent-runtime-release", (event, id: string) =>
    packages.release(event.sender.id, id)
  );
}
