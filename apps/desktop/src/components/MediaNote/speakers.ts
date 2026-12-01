/** 分离程序输出的说话轮次（毫秒） */
export interface SpeakerTurn {
  startMs: number;
  endMs: number;
  speaker: string;
}

interface TimedSegment {
  start: number;
  end: number;
  speakerId?: string;
}

const overlap = (segment: TimedSegment, turn: SpeakerTurn) =>
  Math.max(0, Math.min(segment.end, turn.endMs) - Math.max(segment.start, turn.startMs));

/**
 * 每句归给与之时间重叠最长的说话人；与任何轮次都不重叠时沿用上一句的说话人。
 * 编号按首次出现顺序重排为 S1、S2…，与分离程序内部编号无关。
 */
export function assignSpeakers<T extends TimedSegment>(
  segments: T[],
  turns: SpeakerTurn[]
): Array<T & { speakerId?: string }> {
  const order = new Map<string, string>();
  let last: string | undefined;
  return segments.map(segment => {
    let best: SpeakerTurn | undefined;
    let bestOverlap = 0;
    for (const turn of turns) {
      const value = overlap(segment, turn);
      if (value > bestOverlap) {
        best = turn;
        bestOverlap = value;
      }
    }
    if (best) {
      if (!order.has(best.speaker)) order.set(best.speaker, `S${order.size + 1}`);
      last = order.get(best.speaker);
    }
    return { ...segment, speakerId: last };
  });
}
