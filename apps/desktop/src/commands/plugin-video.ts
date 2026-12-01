import type { JsonValue } from "@tau/plugins";
import { invoke } from "@/electron";
import { withModule } from "./module-init";
import type { VideoRendererRequest, VideoRendererResults } from "../../shared/video-renderer";
import { createMediaProviderChannel } from "./plugin-media";

export const savePluginVideoConfig = (pluginId: string, config: JsonValue): Promise<void> =>
  withModule("plugin-local", () => invoke("plugin-local:video-config", pluginId, config));

const video = createMediaProviderChannel<VideoRendererRequest, VideoRendererResults>("video");

export const callPluginVideo = video.call;
export const subscribeVideoProviders = video.subscribe;
export const getVideoProviders = video.get;
