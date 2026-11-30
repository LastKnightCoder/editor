import type { BackgroundSoundType } from "@/types/pomodoro";

import brookAudio from "@/assets/audio/brook.ogg";
import birdsAudio from "@/assets/audio/birds.ogg";
import autumnAudio from "@/assets/audio/autumn.ogg";
import tideAudio from "@/assets/audio/tide.ogg";
import summerAudio from "@/assets/audio/summer.ogg";
import cafeAudio from "@/assets/audio/cafe.ogg";
import bonfireAudio from "@/assets/audio/bonfire.ogg";
import rainAudio from "@/assets/audio/rain.ogg";

const BACKGROUND_SOUND_NAMES: Record<Exclude<BackgroundSoundType, null>, string> = {
  brook: "小溪",
  birds: "小鸟",
  autumn: "秋风",
  tide: "潮汐",
  summer: "夏夜",
  cafe: "咖啡馆",
  bonfire: "篝火",
  rain: "大雨",
};

export const BACKGROUND_SOUND_FILES: Record<Exclude<BackgroundSoundType, null>, string> = {
  brook: brookAudio,
  birds: birdsAudio,
  autumn: autumnAudio,
  tide: tideAudio,
  summer: summerAudio,
  cafe: cafeAudio,
  bonfire: bonfireAudio,
  rain: rainAudio,
};

export const BACKGROUND_SOUND_OPTIONS: Array<{
  value: BackgroundSoundType;
  label: string;
}> = [
  { value: null, label: "无背景音" },
  { value: "brook", label: BACKGROUND_SOUND_NAMES.brook },
  { value: "birds", label: BACKGROUND_SOUND_NAMES.birds },
  { value: "autumn", label: BACKGROUND_SOUND_NAMES.autumn },
  { value: "tide", label: BACKGROUND_SOUND_NAMES.tide },
  { value: "summer", label: BACKGROUND_SOUND_NAMES.summer },
  { value: "cafe", label: BACKGROUND_SOUND_NAMES.cafe },
  { value: "bonfire", label: BACKGROUND_SOUND_NAMES.bonfire },
  { value: "rain", label: BACKGROUND_SOUND_NAMES.rain },
];
