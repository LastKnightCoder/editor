import { dependencies } from "../package.json";
import type { AgentEngineVersions } from "@tau/plugins/agent";

export const desktopAgentEngines: AgentEngineVersions = Object.freeze({
  pi: dependencies["@earendil-works/pi-coding-agent"],
});
