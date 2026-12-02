import type { AudioRendererRequest, AudioRendererResults } from "../../shared/audio-renderer";
import { createMediaProviderChannel } from "./plugin-media";

const audio = createMediaProviderChannel<AudioRendererRequest, AudioRendererResults>("audio");

export const callPluginAudio = audio.call;
export const subscribeAudioProviders = audio.subscribe;
export const getAudioProviders = audio.get;
