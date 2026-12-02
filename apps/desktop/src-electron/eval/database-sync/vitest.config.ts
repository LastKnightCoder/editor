import { configDefaults, defineConfig } from "vitest/config";
import base from "../../../vitest.config";

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ["src-electron/eval/database-sync/**/*.eval.test.{ts,tsx}"],
    exclude: configDefaults.exclude,
  },
});
