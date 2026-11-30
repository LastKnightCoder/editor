import { join } from "node:path";
import PathUtil from "../utils/PathUtil";
import { AgentArtifactStore } from "../modules/agent-runtime/artifacts";
import { AgentRuntimeModuleCatalog } from "../modules/agent-runtime/module-catalog";

let catalog: AgentRuntimeModuleCatalog | undefined;

export function getAgentRuntimeModules(): AgentRuntimeModuleCatalog {
  return (catalog ??= new AgentRuntimeModuleCatalog(
    new AgentArtifactStore(join(PathUtil.getAppDir(), "agent-runtime", "packages"))
  ));
}
