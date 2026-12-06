import type { JsonValue } from "@tau/plugins";
import { invoke } from "@/electron";
import { withModule } from "./module-init";
import type { AudioRendererRequest, AudioRendererResults } from "../../shared/audio-renderer";
import { createMediaProviderChannel } from "./plugin-media";

export const savePluginAudioConfig = (pluginId: string, config: JsonValue): Promise<void> =>
  withModule("plugin-local", () => invoke("plugin-local:audio-config", pluginId, config));

const audio = createMediaProviderChannel<AudioRendererRequest, AudioRendererResults>("audio");

export const callPluginAudio = audio.call;
export const subscribeAudioProviders = audio.subscribe;
export const getAudioProviders = audio.get;
