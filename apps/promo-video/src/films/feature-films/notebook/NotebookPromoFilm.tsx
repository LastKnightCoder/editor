/**
 * Notebook 宣传版：时间轴按配乐 Cat Walk 的小节排（script.ts），画面见 scenes.tsx。
 */
import { Sequence } from "remotion";
import { TRACKS } from "../../../brand/music";
import { Soundtrack } from "../../../kit/Soundtrack";
import { FeatureFrame } from "../shared/FeatureFrame";
import { layout, type Timeline } from "../shared/timeline.ts";
import { NB_BEATS, NB_CHAPTERS, NB_ENDING, NB_ENDING_AT, NB_INTRO, NB_INTRO_AT, NB_TAGS, NB_WINDOW_FROM } from "./script.ts";
import { createScenes } from "./scenes";

const TIMELINE: Timeline = layout(NB_CHAPTERS, NB_ENDING_AT);
const SCENES = createScenes(TIMELINE);
const { MUSIC_CLIPS } = NB_BEATS;

/** 配乐分段接起来：剪口落在小节线上，接缝处两段各淡 2 帧免得爆音 */
function PromoMusic() {
  return (
    <>
      {MUSIC_CLIPS.map((clip, i) => {
        const to = MUSIC_CLIPS[i + 1]?.from ?? TIMELINE.end;
        const last = i === MUSIC_CLIPS.length - 1;
        return (
          <Sequence key={clip.from} from={clip.from} durationInFrames={to - clip.from} layout="none">
            <Soundtrack track={TRACKS.catWalk} startAt={clip.startAt} volume={1} fadeIn={i === 0 ? 0.2 : 2 / 60} fadeOut={last ? 1.5 : 2 / 60} />
          </Sequence>
        );
      })}
    </>
  );
}

export function NotebookPromoFilm() {
  return (
    <FeatureFrame
      film={{
        intro: NB_INTRO,
        introAt: NB_INTRO_AT,
        windowFrom: NB_WINDOW_FROM,
        ending: NB_ENDING,
        chapters: NB_CHAPTERS,
        scenes: SCENES,
        sfx: "sfx/notebook-promo.mp3",
        tags: NB_TAGS,
      }}
      timeline={TIMELINE}
      music={<PromoMusic />}
    />
  );
}

export const NOTEBOOK_PROMO_DURATION = TIMELINE.end;
