export * from "./src/pomodoro-calendar-plan";

export interface PomodoroNote {
  eventId: number;
  contentId: number;
  title: string;
  startDate: number;
  startTime: number | null;
  endTime: number | null;
  hidden: boolean;
}

export interface PomodoroNotePage {
  items: PomodoroNote[];
  nextAfter: number | null;
}

export interface PomodoroNoteRequest {
  sessionId: number;
  after?: number;
  limit?: number;
}
