import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import cases from "../../../../../packages/db-schema/fixtures/library-names.json";
import { databaseNameKey, databaseDisplayName, validateDatabaseName } from "../database-name";

describe("mobile database naming contract", () => {
  it("agrees with desktop on the UTF-8 bytes used to locate cloud objects", () => {
    for (const { input, name, hash } of cases) {
      const result = validateDatabaseName(input);
      if (name === null) {
        expect(result.ok).toBe(false);
      } else {
        expect(databaseNameKey(input)).toBe(name.toLowerCase());
        expect(result.ok && createHash("sha256").update(result.normalized).digest("hex")).toBe(
          hash
        );
      }
    }
    expect(validateDatabaseName("Work", ["work"])).toMatchObject({ error: "duplicate" });
  });

  it("strips a single trailing .db suffix case-insensitively for display", () => {
    expect(databaseDisplayName("工作资料.db")).toBe("工作资料");
    expect(databaseDisplayName("data.DB")).toBe("data");
    expect(databaseDisplayName("archive.db.db")).toBe("archive.db");
    expect(databaseDisplayName("")).toBe("");
    expect(databaseDisplayName(null)).toBe("");
  });

  it("normalizes unicode NFC, spaces, and .db suffix identically to desktop", () => {
    expect(validateDatabaseName("  工作资料.DB ")).toEqual({
      ok: true,
      display: "工作资料",
      normalized: "工作资料.db",
    });
    expect(validateDatabaseName("My Notes 2026")).toEqual({
      ok: true,
      display: "My Notes 2026",
      normalized: "My Notes 2026.db",
    });
    const decomposed = validateDatabaseName("Cafe\u0301");
    const composed = validateDatabaseName("Café.db");
    expect(decomposed).toEqual(composed);
  });

  it("rejects invalid characters, trailing dot/space, reserved names, and case-insensitive duplicates", () => {
    expect(validateDatabaseName("   ")).toMatchObject({ ok: false, error: "empty" });
    expect(validateDatabaseName(".db")).toMatchObject({ ok: false, error: "empty" });
    expect(validateDatabaseName("a".repeat(121))).toMatchObject({ ok: false, error: "too_long" });

    for (const invalid of [
      ".",
      "..",
      "工作/笔记",
      "a\\b",
      "a:b",
      "a*b",
      "a?b",
      'a"b',
      "a<b",
      "a>b",
      "a|b",
      "a\u0000b",
    ]) {
      expect(validateDatabaseName(invalid)).toMatchObject({ ok: false, error: "invalid_chars" });
    }

    expect(validateDatabaseName("notes.")).toMatchObject({
      ok: false,
      error: "trailing_dot_or_space",
    });
    expect(validateDatabaseName("notes .db")).toMatchObject({
      ok: false,
      error: "trailing_dot_or_space",
    });

    for (const reserved of ["CON", "con.txt", "prn", "aux", "nul", "com1", "lpt³"]) {
      expect(validateDatabaseName(reserved)).toMatchObject({ ok: false, error: "reserved" });
    }

    expect(validateDatabaseName("DATA", ["data.db"])).toMatchObject({
      ok: false,
      error: "duplicate",
    });
    expect(validateDatabaseName("工作资料", ["工作资料.db"])).toMatchObject({
      ok: false,
      error: "duplicate",
    });
  });
});
