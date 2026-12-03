import { databaseFallbackT, type DatabaseMessageKey, type DatabaseT } from "../../databaseMessages";
import type { FormulaError } from "./types";

export function formulaFailure(
  code: FormulaError["code"],
  key: DatabaseMessageKey,
  values?: FormulaError["values"]
) {
  return {
    ok: false,
    error: { code, key, values, message: databaseFallbackT(key, values) },
  } as const;
}

export function formulaErrorText(error: FormulaError, t: DatabaseT = databaseFallbackT): string {
  return error.key ? t(error.key, error.values) : error.message;
}
