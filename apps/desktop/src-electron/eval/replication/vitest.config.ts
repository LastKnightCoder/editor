import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  test: {
    environment: "node",
    environmentMatchGlobs: [["**/ui.eval.test.tsx", "jsdom"]],
    include: ["src-electron/eval/replication/**/*.eval.test.{ts,tsx}"],
    testTimeout: 15000,
    maxWorkers: 1,
    fileParallelism: false,
  },
  resolve: {
    dedupe: ["react", "react-dom", "slate", "slate-react"],
    alias: { "@": fileURLToPath(new URL("../../../src", import.meta.url)) },
  },
});
