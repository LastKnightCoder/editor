import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { editTranscriptSegment, updateSpeakerAssignments } from "../media-note-transcript";

describe.each(["video_notes", "audio_note_sources"] as const)("%s 转录并发写入", table => {
  const segments = [{ start: 0, end: 1000, text: "原字幕", speakerId: "S1" }];
  function database() {
    const db = new Database(":memory:");
    db.exec(
      `CREATE TABLE ${table}(id INTEGER PRIMARY KEY, update_time INTEGER, transcript TEXT, transcript_segments TEXT, transcript_word_segments TEXT, speakers TEXT)`
    );
    db.prepare(`INSERT INTO ${table} VALUES(1,1,?,?,?,?)`).run(
      "完整字幕",
      JSON.stringify(segments),
      '[{"text":"原词级时间戳","start":0,"end":500}]',
      '{"S1":"原名"}'
    );
    return db;
  }
  const patch = {
    id: 1,
    expectedSegments: segments,
    expectedSpeakers: { S1: "原名" },
    speakerIds: ["S2"],
    speakers: {},
  };

  it("只改变归属和名字，保留原文、句界与词级时间戳", () => {
    const db = database();
    try {
      const before = db.prepare(`SELECT * FROM ${table}`).get() as Record<string, unknown>;
      expect(updateSpeakerAssignments(db, table, patch)).toBe(true);
      const after = db.prepare(`SELECT * FROM ${table}`).get() as Record<string, unknown>;
      expect(after.transcript).toBe(before.transcript);
      expect(after.transcript_word_segments).toBe(before.transcript_word_segments);
      expect(JSON.parse(String(after.transcript_segments))).toEqual([
        { start: 0, end: 1000, text: "原字幕", speakerId: "S2" },
      ]);
      expect(JSON.parse(String(after.speakers))).toEqual({});
    } finally {
      db.close();
    }
  });

  it.each(["transcript_segments", "speakers"])(
    "%s 已被修改时拒绝迟到结果，两个字段都不覆盖",
    field => {
      const db = database();
      try {
        const replacement =
          field === "speakers" ? '{"S1":"新名字"}' : '[{"text":"新导入","start":0,"end":5000}]';
        db.prepare(`UPDATE ${table} SET ${field}=?`).run(replacement);
        const before = db.prepare(`SELECT * FROM ${table}`).get();
        expect(updateSpeakerAssignments(db, table, patch)).toBe(false);
        expect(db.prepare(`SELECT * FROM ${table}`).get()).toEqual(before);
      } finally {
        db.close();
      }
    }
  );

  it("编辑一句保留句界和说话人，并拒绝再次使用旧字幕编辑", () => {
    const db = database();
    try {
      const edit = { id: 1, expectedSegments: segments, segmentIndex: 0, text: "纠正文字" };
      expect(editTranscriptSegment(db, table, edit)).toBe(true);
      expect(editTranscriptSegment(db, table, { ...edit, text: "过期编辑" })).toBe(false);
      const after = db
        .prepare(`SELECT transcript, transcript_segments, speakers FROM ${table}`)
        .get() as { transcript: string; transcript_segments: string; speakers: string };
      expect(after.transcript).toBe("纠正文字");
      expect(JSON.parse(after.transcript_segments)).toEqual([
        { start: 0, end: 1000, text: "纠正文字", speakerId: "S1" },
      ]);
      expect(JSON.parse(after.speakers)).toEqual({ S1: "原名" });
    } finally {
      db.close();
    }
  });
});
