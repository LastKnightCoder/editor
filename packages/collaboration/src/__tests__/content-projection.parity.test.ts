import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { contentProjectionsEqual } from "../content-projection";

const cases = JSON.parse(
  readFileSync(
    new URL("../../../db-schema/fixtures/content-projection-equality-v1.json", import.meta.url),
    "utf8"
  )
) as {
  name: string;
  previous: unknown[];
  next: unknown[];
  equal: boolean;
}[];
if (!cases.length) throw new Error("正文投影对账样本为空");

it.each(cases)("正文投影比较遵循跨端契约：$name", ({ previous, next, equal }) => {
  expect(contentProjectionsEqual(previous, next)).toBe(equal);
  expect(contentProjectionsEqual(next, previous)).toBe(equal);
});
