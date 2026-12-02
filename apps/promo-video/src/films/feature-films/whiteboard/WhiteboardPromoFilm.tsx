/**
 * 白板宣传版：时间轴按配乐 Cat Walk 的小节排（script.ts），画面见 scenes.tsx。
 */
import { Sequence } from "remotion";
import { TRACKS } from "../../../brand/music";
import { Soundtrack } from "../../../kit/Soundtrack";
import { FeatureFrame } from "../shared/FeatureFrame";
import { layout, type Timeline } from "../shared/timeline.ts";
import { WB_BEATS, WB_CHAPTERS, WB_ENDING, WB_ENDING_AT, WB_INTRO, WB_INTRO_AT, WB_TAGS, WB_WINDOW_FROM } from "./script.ts";
import { createScenes } from "./scenes";

const TIMELINE: Timeline = layout(WB_CHAPTERS, WB_ENDING_AT);
const SCENES = createScenes(TIMELINE);
const { MUSIC_CLIPS } = WB_BEATS;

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

export function WhiteboardPromoFilm() {
  return (
    <FeatureFrame
      film={{
        intro: WB_INTRO,
        introAt: WB_INTRO_AT,
        windowFrom: WB_WINDOW_FROM,
        ending: WB_ENDING,
        chapters: WB_CHAPTERS,
        scenes: SCENES,
        sfx: "sfx/whiteboard-promo.mp3",
        tags: WB_TAGS,
        textDrags: ["quote"],
      }}
      timeline={TIMELINE}
      music={<PromoMusic />}
    />
  );
}

export const WHITEBOARD_PROMO_DURATION = TIMELINE.end;
