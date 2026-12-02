import type { TranscriptSegment } from "./video-note";

export interface SpeakerAssignmentsUpdate {
  id: number;
  expectedSegments: TranscriptSegment[];
  expectedSpeakers: Record<string, string>;
  speakerIds: Array<string | null>;
  speakers?: Record<string, string>;
}

export interface TranscriptSegmentUpdate {
  id: number;
  expectedSegments: TranscriptSegment[];
  segmentIndex: number;
  text: string;
}
