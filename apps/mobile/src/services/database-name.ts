/**
 * 移动端数据库名称显示与校验规则：与桌面端 normalizeLibraryName 和移动端 Rust 后端保持字节级一致。
 */

export type DatabaseNameValidationError =
  | "empty"
  | "too_long"
  | "invalid_chars"
  | "trailing_dot_or_space"
  | "reserved"
  | "duplicate";

export type DatabaseNameValidationResult =
  | {
      ok: true;
      display: string;
      normalized: string;
    }
  | {
      ok: false;
      error: DatabaseNameValidationError;
      display?: string;
      normalized?: string;
    };

const INVALID_CHARS = /[<>:"/\\|?*]/;
const RESERVED_NAME = /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;

/** 界面展示名去掉 .db 后缀（例如 "工作资料.db" -> "工作资料"）。 */
export function databaseDisplayName(name: string | null | undefined): string {
  if (!name) return "";
  return name.replace(/\.db$/i, "");
}

export function databaseNameKey(name: string): string {
  return (databaseDisplayName(name.trim().normalize("NFC")) + ".db").toLowerCase();
}

export function validateDatabaseName(
  raw: string,
  existingNames: readonly string[] = []
): DatabaseNameValidationResult {
  const trimmed = raw.trim().normalize("NFC");
  const base = trimmed.replace(/\.db$/i, "");
  if (!base) {
    return { ok: false, error: "empty" };
  }
  if (base === "." || base === "..") {
    return { ok: false, error: "invalid_chars" };
  }
  if (base.length > 120) {
    return { ok: false, error: "too_long" };
  }
  if (
    INVALID_CHARS.test(base) ||
    [...base].some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)
  ) {
    return { ok: false, error: "invalid_chars" };
  }
  if (/[. ]$/.test(base)) {
    return { ok: false, error: "trailing_dot_or_space" };
  }
  if (RESERVED_NAME.test(base)) {
    return { ok: false, error: "reserved" };
  }
  const normalized = `${base}.db`;
  const key = normalized.toLowerCase();
  if (existingNames.some(item => databaseNameKey(item) === key)) {
    return { ok: false, error: "duplicate", display: base, normalized };
  }
  return { ok: true, display: base, normalized };
}
