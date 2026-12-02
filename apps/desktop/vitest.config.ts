import { configDefaults, defineConfig } from "vitest/config";
import { createRequire } from "node:module";
import path from "path";

const emojiPicker = createRequire(
  path.resolve(__dirname, "../../packages/editor/package.json")
).resolve("@emoji-mart/react");

export default defineConfig({
  test: {
    environment: "jsdom",
    environmentMatchGlobs: [["src-electron/main/modules/__tests__/pi-*.test.ts", "node"]],
    setupFiles: ["./src/test-setup.ts"],
    // e2e spec 由 Playwright 独立执行（test:collaboration:e2e），vitest 不收集；
    // eval 评测脚本由 vitest.eval.config.ts 单独承载
    exclude: [...configDefaults.exclude, "e2e/**", "src-electron/eval/**"],
    deps: {
      optimizer: {
        web: {
          include: ["vitest-canvas-mock"],
        },
      },
    },
    poolOptions: {
      threads: {
        singleThread: true,
      },
    },
    environmentOptions: {
      jsdom: {
        resources: "usable",
      },
    },
  },
  resolve: {
    dedupe: ["react", "react-dom", "slate", "slate-react", "react-dnd", "react-dnd-html5-backend"],
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@tau/rpc": path.resolve(__dirname, "../../packages/rpc"),
      "@tau/shared": path.resolve(__dirname, "../../packages/shared"),
      "@tau/editor-collab": path.resolve(__dirname, "../../packages/editor-collab"),
      "@tau/db-schema": path.resolve(__dirname, "../../packages/db-schema"),
      "@tau/share-cloudflare/contracts": path.resolve(
        __dirname,
        "../share-cloudflare/contracts/index.ts"
      ),
      "@emoji-mart/react": emojiPicker,
    },
  },
});
