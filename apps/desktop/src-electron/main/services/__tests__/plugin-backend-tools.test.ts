// @vitest-environment node
import { expect, it, vi } from "vitest";
import { build } from "esbuild";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { must } from "../../test-support";

it("生产精简环境仍能按系统 PATH 启动 Node 并保留实际程序输出", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "tau-tool-path-"));
  try {
    const bundle = path.join(directory, "tools.cjs");
    await build({
      entryPoints: [path.resolve(import.meta.dirname, "../plugin-backend/tools.ts")],
      outfile: bundle,
      bundle: true,
      platform: "node",
      format: "cjs",
    });
    const { createRequire } = await import("node:module");
    const { runBackendTool } = createRequire(import.meta.url)(
      bundle
    ) as typeof import("../plugin-backend/tools");
    // Empty Git configuration values must survive the Windows Job launcher.
    const result = await runBackendTool(
      {
        cwd: directory,
        manifest: {
          backend: {
            entry: "backend.js",
            runtime: "node",
            apiVersion: 1,
            scope: "application",
            activation: "on-demand",
            lifetime: "persistent",
            reason: "Verify the normal external process environment",
            systemAccess: ["process"],
            tools: [{ id: "node", command: "node" }],
          },
        },
      },
      "node",
      [
        "-e",
        "process.stdout.write(JSON.stringify({ received: process.argv[1], empty: process.env.TAU_EMPTY_VALUE, unicode: process.env.TAU_UNICODE_VALUE }))",
        "original-input",
      ],
      new AbortController().signal,
      { env: { TAU_EMPTY_VALUE: "", TAU_UNICODE_VALUE: "中文 value" } }
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      received: "original-input",
      empty: "",
      unicode: "中文 value",
    });
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}, 25000);

it.each(["batch", "stdio"])(
  "宿主突然退出后，%s 工具与孙进程均被监督器回收",
  async mode => {
    const directory = await mkdtemp(path.join(tmpdir(), "tau-tool-tree-"));
    let processes: number[] = [];
    let parent: ReturnType<typeof spawn> | undefined;
    try {
      const bundle = path.join(directory, "tools.cjs");
      await build({
        entryPoints: [
          path.resolve(
            import.meta.dirname,
            mode === "batch" ? "../plugin-backend/tools.ts" : "../plugin-backend/mcp-tool.ts"
          ),
        ],
        outfile: bundle,
        bundle: true,
        platform: "node",
        format: "cjs",
      });
      const marker = path.join(directory, "processes.json");
      const script =
        "const child=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});require('node:fs').writeFileSync(process.argv[1],JSON.stringify([process.pid,child.pid]));setInterval(()=>{},1000);";
      const descriptor = {
        cwd: directory,
        manifest: {
          backend: {
            systemAccess: ["process"],
            tools: [{ id: "tree", command: process.execPath, args: ["-e", script, marker] }],
          },
        },
      };
      parent = spawn(
        process.execPath,
        [
          "-e",
          mode === "batch"
            ? "require(process.argv[1]).runBackendTool(JSON.parse(process.argv[2]),'tree',[],new AbortController().signal).catch(()=>process.exit(1));"
            : "const d=JSON.parse(process.argv[2]);const p=require(process.argv[1]).pluginMcpParameters(d,d.manifest.backend.tools[0]);require('node:child_process').spawn(p.command,p.args,{env:p.env,cwd:p.cwd,stdio:'ignore'}).once('error',()=>process.exit(1));",
          bundle,
          JSON.stringify(descriptor),
        ],
        { stdio: "ignore" }
      );
      await vi.waitFor(
        async () => {
          processes = JSON.parse(await readFile(marker, "utf8"));
          expect(processes).toHaveLength(2);
        },
        { timeout: 15_000, interval: 50 }
      );
      const exited = new Promise<void>(resolve =>
        must(parent, "parent").once("exit", () => resolve())
      );
      parent.kill("SIGKILL");
      await exited;
      await vi.waitFor(
        () => {
          for (const pid of processes) expect(() => process.kill(pid, 0)).toThrow();
        },
        { timeout: 5000, interval: 50 }
      );
    } finally {
      parent?.kill("SIGKILL");
      for (const pid of processes) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          /* 已回收。 */
        }
      }
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  },
  25_000
);
