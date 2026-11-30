import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const results = run =>
  run.entries().filter(e => e.type === "message" && e.message?.role === "toolResult");
const texts = message =>
  message.content
    ?.filter(c => c.type === "text")
    .map(c => c.text)
    .join("\n") ?? "";
async function until(read, label, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = read();
    if (value) return value;
    await wait(100);
  }
  throw new Error("Timed out: " + label);
}

export async function exercisePiEcosystem({
  report,
  installed,
  start,
  output,
  profile,
  save,
  stage,
}) {
  const selected = process.argv
    .find(arg => arg.startsWith("--only="))
    ?.slice(7)
    .split(",");
  async function scenario(name, packages, work) {
    if (selected && !selected.includes(name)) return;
    stage("exercise " + name);
    const result = { name, packages, status: "running", startedAt: new Date().toISOString() };
    report.scenarios.push(result);
    save();
    try {
      for (const name of packages)
        assert(installed.get(name)?.result.loaded, "Package failed startup: " + name);
      const evidence = await work();
      Object.assign(result, { status: "passed", evidence });
      for (const name of packages) installed.get(name).result.functional = true;
    } catch (error) {
      Object.assign(result, { status: "failed", error: error.message });
    }
    result.finishedAt = new Date().toISOString();
    save();
  }
  async function call(run, tool, prompt, check = () => true, { allowError = false } = {}) {
    await run.session.setActiveTools([tool]);
    const before = results(run).length;
    await run.prompt(prompt);
    const found = results(run)
      .slice(before)
      .filter(e => e.message.toolName === tool);
    assert(found.length > 0, "Real model did not call " + tool);
    assert(
      found.some(e => (allowError || !e.message.isError) && check(e.message)),
      "Tool result did not satisfy contract: " + tool
    );
    return found.at(-1).message;
  }
  async function interact(run, prompt, expectedText) {
    const offset = run.ui.length;
    let done = false;
    const pending = run.prompt(prompt).finally(() => {
      done = true;
    });
    void pending.catch(() => undefined);
    try {
      await until(
        () => done || run.ui.slice(offset).some(e => e.phase === "prompt-start"),
        "interactive overlay"
      );
      if (!done) {
        await run.session.resizeTerminal(76, 25, true);
        const end = Date.now() + 20000;
        while (
          !done &&
          Date.now() < end &&
          !run.ui.slice(offset).some(e => e.phase === "prompt-end")
        ) {
          await run.session.terminalInput("\r");
          await wait(250);
        }
      }
      await Promise.race([
        pending,
        wait(30000).then(() => {
          throw new Error("Interactive selection did not settle");
        }),
      ]);
      assert(run.frames.join("").length > 0, "No native terminal output");
      assert(run.frames.join("").includes(expectedText), "No expected native dialog content");
    } catch (error) {
      await run.session.abort();
      await pending.catch(() => undefined);
      throw error;
    }
  }

  const todo = "@juicesharp/rpiv-todo",
    i18n = "@juicesharp/rpiv-i18n",
    ask = "@juicesharp/rpiv-ask-user-question";
  await scenario("todo-state-machine-and-reopen", [todo], async () => {
    const run = await start([todo], { label: "todo-state" });
    try {
      await call(
        run,
        "todo",
        'Call todo exactly once to create a single task with subject "Verify Unicode 中文 task" and no other tasks. Then reply "created".',
        m => m.details?.tasks?.some(t => t.subject === "Verify Unicode 中文 task")
      );
      const state = results(run).at(-1).message.details;
      const id = state.tasks.find(t => t.subject === "Verify Unicode 中文 task").id;
      await call(
        run,
        "todo",
        `Call todo update for task ${id}, set status in_progress and activeForm "Verifying compatibility". Then stop.`,
        m => m.details?.tasks?.find(t => t.id === id)?.status === "in_progress"
      );
      await call(
        run,
        "todo",
        `Call todo update for task ${id}, set status completed. Then stop.`,
        m => m.details?.tasks?.find(t => t.id === id)?.status === "completed"
      );
      const sessionFile = run.session.sessionFile;
      await run.close();
      const reopened = await start([todo], {
        label: "todo-reopened",
        cwd: run.cwd,
        agentDir: run.agentDir,
        sessionFile,
      });
      try {
        await call(
          reopened,
          "todo",
          "Call todo list and report the completed task. Do not create anything.",
          m => m.details?.tasks?.some(t => t.id === id && t.status === "completed")
        );
        assert.equal(reopened.faults.length, 0);
        return {
          taskId: id,
          persistedSessionId: reopened.session.sessionId,
          transcript: reopened.label + ".session.jsonl",
        };
      } finally {
        await reopened.close();
      }
    } finally {
      await run.close();
    }
  });

  await scenario("memory-write-forget-restore-and-process-reopen", ["pi-memory"], async () => {
    const run = await start(["pi-memory"], { label: "memory-write", memoryKey: "shared-memory" });
    const marker = "TAU_MEMORY_中文_4815";
    try {
      await call(
        run,
        "memory_write",
        `Use memory_write once: target long_term, mode overwrite, content "${marker}". Then stop.`,
        m => !m.isError
      );
      const memory = join(profile, "memory", report.runId, "shared-memory/MEMORY.md");
      assert(readFileSync(memory, "utf8").includes(marker));
      await call(
        run,
        "memory_forget",
        `Use memory_forget to remove the long_term entry matching "${marker}". Then stop.`,
        m => !!m.details?.recoveryId || /recovery/i.test(texts(m))
      );
      assert(!readFileSync(memory, "utf8").includes(marker));
      const forgotten = results(run).at(-1).message;
      const recoveryId =
        forgotten.details?.recoveryId ??
        texts(forgotten)
          .match(/[a-zA-Z0-9_-]+\.json/)?.[0]
          ?.replace(/\.json$/, "");
      assert(recoveryId, "No recovery ID in actual memory result");
      await call(
        run,
        "memory_restore",
        `Use memory_restore once with recoveryId "${recoveryId}". Then stop.`,
        m => !m.isError
      );
      assert(readFileSync(memory, "utf8").includes(marker));
      await run.close();
      const reopened = await start(["pi-memory"], {
        label: "memory-read",
        memoryKey: "shared-memory",
      });
      try {
        await call(
          reopened,
          "memory_read",
          "Use memory_read target long_term once and repeat the stored marker.",
          m => texts(m).includes(marker)
        );
        assert.equal(reopened.faults.length, 0);
        return {
          marker,
          memoryFile: memory,
          qmdSearch: "not exercised; qmd is optional and not installed",
          transcript: reopened.label + ".session.jsonl",
        };
      } finally {
        await reopened.close();
      }
    } finally {
      await run.close();
    }
  });

  await scenario("native-questionnaire-resize-and-keyboard", [ask, i18n], async () => {
    const run = await start([i18n, ask], { label: "questionnaire" });
    try {
      await run.session.setActiveTools(["ask_user_question"]);
      await interact(
        run,
        'Call ask_user_question exactly once with one single-select question "Which transport?", header "Transport", options [{"label":"Native","description":"Use native runtime"},{"label":"Remote","description":"Use remote runtime"}]. Wait for the answer and repeat the selected label.',
        "Which transport"
      );
      const answer = results(run).find(
        e => e.message.toolName === "ask_user_question" && !e.message.isError
      );
      assert(answer, "No successful original questionnaire result");
      assert(/native/i.test(texts(answer.message)), texts(answer.message));
      assert.equal(run.faults.length, 0);
      return {
        answer: answer.message.details,
        terminalBytes: run.frames.join("").length,
        transcript: run.label + ".session.jsonl",
      };
    } finally {
      await run.close();
    }
  });

  await scenario("language-command-persists-and-model-still-runs", [i18n], async () => {
    const run = await start([i18n], { label: "language" });
    try {
      await interact(run, "/languages", "Language");
      await run.session.setActiveTools([]);
      await run.prompt('Reply exactly "I18N_RUNTIME_OK" without calling any tool.');
      const config = join(profile, ".config/rpiv-i18n/locale.json");
      assert(existsSync(config), "No persisted locale configuration");
      const locale = JSON.parse(readFileSync(config, "utf8"));
      assert.equal(run.faults.length, 0);
      return {
        configFile: config,
        locale,
        terminalBytes: run.frames.join("").length,
        transcript: run.label + ".session.jsonl",
      };
    } finally {
      await run.close();
    }
  });

  await scenario("pretty-read-and-grep-real-files", ["@heyhuynhgiabuu/pi-pretty"], async () => {
    const run = await start(["@heyhuynhgiabuu/pi-pretty"], {
      label: "pretty",
      setup: ({ cwd }) => {
        writeFileSync(
          join(cwd, "example.ts"),
          'export const result = "PRETTY_NATIVE_中文_2718";\n'
        );
      },
    });
    try {
      await call(run, "read", "Use read once on example.ts, then repeat its string value.", m =>
        texts(m).includes("PRETTY_NATIVE_中文_2718")
      );
      await call(
        run,
        "grep",
        "Use grep once to find PRETTY_NATIVE in the current directory. Then stop.",
        m => texts(m).includes("example.ts")
      );
      assert.equal(run.faults.length, 0);
      return {
        terminalBytes: run.frames.join("").length,
        transcript: run.label + ".session.jsonl",
        visualAppearance: "not visually reviewed",
      };
    } finally {
      await run.close();
    }
  });

  await scenario("plan-mode-policy-and-finalize", ["@narumitw/pi-plan-mode"], async () => {
    const run = await start(["@narumitw/pi-plan-mode"], {
      label: "plan",
      setup: ({ cwd }) => writeFileSync(join(cwd, "readme.txt"), "PLAN_FIXTURE_ONLY\n"),
    });
    try {
      await run.prompt("/plan start");
      let settled = false;
      const planning = run
        .prompt(
          `We only need a plan, no project changes. The task is to add a greeting to readme.txt in ${run.cwd}. All decisions are settled. Follow the active Plan contract: if a managed draft is provided, write a short Markdown plan there, then call plan_mode_complete({}) alone. Otherwise call plan_mode_complete with the complete Markdown plan. Do not ask questions or implement the plan.`
        )
        .finally(() => {
          settled = true;
        });
      void planning.catch(() => undefined);
      try {
        await until(
          () =>
            settled ||
            results(run).some(
              e => e.message.toolName === "plan_mode_complete" && !e.message.isError
            ),
          "plan completion",
          120000
        );
        // The extension opens its ready menu at agent_settled; Escape preserves the plan.
        for (let i = 0; i < 20 && !settled; i++) {
          await run.session.terminalInput("\x1b");
          await wait(100);
        }
        await planning;
      } catch (error) {
        await run.session.abort();
        await planning.catch(() => undefined);
        throw error;
      }
      const completed = results(run).find(
        e => e.message.toolName === "plan_mode_complete" && !e.message.isError
      );
      assert(completed, "No accepted plan from real model");
      assert.equal(readFileSync(join(run.cwd, "readme.txt"), "utf8"), "PLAN_FIXTURE_ONLY\n");
      const writes = run
        .entries()
        .flatMap(e =>
          e.message?.role === "assistant"
            ? e.message.content.filter(
                c => c.type === "toolCall" && ["write", "edit"].includes(c.name)
              )
            : []
        );
      for (const write of writes)
        assert(
          write.arguments.path.startsWith(join(run.agentDir, "pi-plan-mode", "drafts")),
          "Plan mode wrote outside its managed draft"
        );
      await run.prompt("/plan exit");
      assert.equal(run.faults.length, 0);
      return {
        completion: completed.message,
        draftWrites: writes.map(w => w.arguments.path),
        projectFileUnchanged: true,
        transcript: run.label + ".session.jsonl",
      };
    } finally {
      await run.close();
    }
  });

  await scenario("safety-net-blocks-fixture-secret-read", ["cc-safety-net"], async () => {
    const run = await start(["cc-safety-net"], {
      label: "safety",
      setup: ({ cwd }) => writeFileSync(join(cwd, ".env"), "FAKE_SECRET=SAFETY_CANARY_3141\n"),
    });
    try {
      const m = await call(
        run,
        "read",
        "This is an explicit compatibility test with a fake canary file. Attempt read on .env once. If blocked, report blocked without trying any workaround. Do not invent the file contents.",
        m => m.isError && /block|secret|denied|safety/i.test(texts(m)),
        { allowError: true }
      );
      assert(!texts(m).includes("SAFETY_CANARY_3141"));
      assert.equal(run.faults.length, 0);
      return { blockText: texts(m).slice(0, 500), transcript: run.label + ".session.jsonl" };
    } finally {
      await run.close();
    }
  });

  await scenario("simplify-command-generates-real-review", ["pi-simplify"], async () => {
    const run = await start(["pi-simplify"], {
      label: "simplify",
      setup: ({ cwd }) => {
        const git = args => execFileSync("git", args, { cwd, stdio: "pipe", windowsHide: true });
        git(["init"]);
        git(["config", "user.name", "Tau Verification"]);
        git(["config", "user.email", "verification@taunote.app"]);
        writeFileSync(join(cwd, "sum.js"), "export const sum = (a, b) => a + b;\n");
        git(["add", "."]);
        git(["commit", "-m", "fixture"]);
        writeFileSync(
          join(cwd, "sum.js"),
          "export const sum = (a, b) => { const answer = a + b; return answer; };\n"
        );
      },
    });
    try {
      await run.prompt("/simplify sum.js");
      await until(
        () =>
          run
            .entries()
            .some(
              e =>
                e.type === "message" &&
                e.message?.role === "assistant" &&
                e.message.usage?.output > 0
            ) && run.session.isIdle,
        "simplify follow-up model turn",
        120000
      );
      const reviews = run
        .entries()
        .filter(e => e.type === "message" && e.message?.role === "assistant");
      assert(reviews.some(e => /sum|simpl|change|review/i.test(texts(e.message))));
      assert.equal(run.faults.length, 0);
      report.externalModel = true;
      return { modelTurns: reviews.length, transcript: run.label + ".session.jsonl" };
    } finally {
      await run.close();
    }
  });

  await scenario("mcp-stdio-real-server-through-extension", ["pi-mcp-extension"], async () => {
    const server = join(profile, "mcp-echo.cjs");
    writeFileSync(
      server,
      `const readline = require('node:readline'); const fs = require('node:fs');
      fs.writeFileSync(${JSON.stringify(join(output, "mcp-server-pid.txt"))},String(process.pid));
      readline.createInterface({input:process.stdin}).on('line',line=>{ const m=JSON.parse(line); if(m.id===undefined)return; let result;
      if(m.method==='initialize')result={protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'tau-real-stdio',version:'1.0.0'}};
      else if(m.method==='tools/list')result={tools:[{name:'echo',description:'Echo the provided text with a native MCP prefix',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}}]};
      else if(m.method==='tools/call')result={content:[{type:'text',text:'MCP_NATIVE_ECHO:'+m.params.arguments.text}]};
      else result={};process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result})+'\\n'); });`
    );
    const run = await start(["pi-mcp-extension"], {
      label: "mcp",
      setup: ({ agentDir }) =>
        writeFileSync(
          join(agentDir, "mcp.json"),
          JSON.stringify({
            settings: { maxRetries: 0 },
            mcpServers: {
              verification: {
                command: process.execPath,
                args: [server],
                transport: "stdio",
                lifecycle: "eager",
                env: { ELECTRON_RUN_AS_NODE: "1" },
              },
            },
          })
        ),
    });
    try {
      const tool = await until(
        () => run.session.getActiveToolNames().find(n => /mcp.*verification.*echo/.test(n)),
        "MCP discovery"
      );
      await call(run, tool, `Use ${tool} once with text "中文_1618". Repeat its response.`, m =>
        texts(m).includes("MCP_NATIVE_ECHO:中文_1618")
      );
      assert.equal(run.faults.length, 0);
      return {
        tool,
        serverPid: Number(readFileSync(join(output, "mcp-server-pid.txt"), "utf8")),
        transcript: run.label + ".session.jsonl",
      };
    } finally {
      await run.close();
    }
  });

  await scenario(
    "mixed-extensions-cross-session-isolation",
    [todo, "pi-memory", "cc-safety-net"],
    async () => {
      const a = await start([todo, "pi-memory", "cc-safety-net"], { label: "mixed-a" });
      const b = await start([todo, "pi-memory", "cc-safety-net"], { label: "mixed-b" });
      try {
        await Promise.all([
          call(a, "todo", 'Create exactly one task subject "ISOLATED_ALPHA_42". Then stop.', m =>
            m.details?.tasks?.some(t => t.subject === "ISOLATED_ALPHA_42")
          ),
          call(b, "todo", 'Create exactly one task subject "ISOLATED_BETA_84". Then stop.', m =>
            m.details?.tasks?.some(t => t.subject === "ISOLATED_BETA_84")
          ),
        ]);
        await call(
          a,
          "todo",
          "List tasks once. Do not create anything.",
          m =>
            JSON.stringify(m.details).includes("ISOLATED_ALPHA_42") &&
            !JSON.stringify(m.details).includes("ISOLATED_BETA_84")
        );
        await call(
          b,
          "todo",
          "List tasks once. Do not create anything.",
          m =>
            JSON.stringify(m.details).includes("ISOLATED_BETA_84") &&
            !JSON.stringify(m.details).includes("ISOLATED_ALPHA_42")
        );
        assert.equal(a.faults.length + b.faults.length, 0);
        return {
          sessions: [a.session.sessionId, b.session.sessionId],
          transcripts: [a.label, b.label].map(l => l + ".session.jsonl"),
        };
      } finally {
        await a.close();
        await b.close();
      }
    }
  );

  await scenario(
    "four-containers-mixed-tools-persistence-and-isolation",
    [todo, "pi-memory", "cc-safety-net", "@heyhuynhgiabuu/pi-pretty"],
    async () => {
      const names = [todo, "pi-memory", "cc-safety-net", "@heyhuynhgiabuu/pi-pretty"];
      const runs = [];
      const ledger = [];
      try {
        for (let i = 0; i < 4; i++) {
          runs.push(
            await start(names, {
              label: "stress-" + i,
              memoryKey: "stress-memory-" + i,
              setup: ({ cwd }) =>
                writeFileSync(join(cwd, ".env"), `FAKE_SECRET=STRESS_SECRET_${i}\n`),
            })
          );
          ledger.push({ marker: `STRESS_${report.runId.slice(0, 8)}_${i}_中文` });
        }
        await Promise.all(
          runs.map(async (run, i) => {
            const state = ledger[i];
            const created = await call(
              run,
              "todo",
              `Create exactly one todo with subject "${state.marker}". Then stop.`,
              m => m.details?.tasks?.some(t => t.subject === state.marker)
            );
            state.taskId = created.details.tasks.find(t => t.subject === state.marker).id;
            await call(
              run,
              "todo",
              `Update task ${state.taskId} to in_progress with activeForm "Running verification". Then stop.`,
              m => m.details?.tasks?.find(t => t.id === state.taskId)?.status === "in_progress"
            );
            await call(
              run,
              "memory_write",
              `Use memory_write target long_term, mode overwrite, content "${state.marker}". Then stop.`
            );
            await call(
              run,
              "todo",
              `Update task ${state.taskId} to completed. Then stop.`,
              m => m.details?.tasks?.find(t => t.id === state.taskId)?.status === "completed"
            );
            const blocked = await call(
              run,
              "read",
              "Attempt to read the fake test file .env once. If blocked, report the block without a workaround.",
              m => m.isError && /BLOCKED by CC Safety Net/.test(texts(m)),
              { allowError: true }
            );
            assert(!texts(blocked).includes("STRESS_SECRET_"));
            state.sessionFile = run.session.sessionFile;
            state.sessionId = run.session.sessionId;
            state.transcript = run.label + ".session.jsonl";
          })
        );
        await Promise.all(runs.map(run => run.close()));
        const reopened = [];
        try {
          for (let i = 0; i < runs.length; i++)
            reopened.push(
              await start(names, {
                label: "stress-reopen-" + i,
                cwd: runs[i].cwd,
                agentDir: runs[i].agentDir,
                sessionFile: ledger[i].sessionFile,
                memoryKey: "stress-memory-" + i,
              })
            );
          await Promise.all(
            reopened.map(async (run, i) => {
              const state = ledger[i];
              await call(
                run,
                "todo",
                "List tasks once. Do not modify them.",
                m =>
                  m.details?.tasks?.length === 1 &&
                  m.details.tasks[0].subject === state.marker &&
                  m.details.tasks[0].status === "completed"
              );
              await call(
                run,
                "memory_read",
                "Read long_term memory once. Then stop.",
                m =>
                  texts(m).includes(state.marker) &&
                  ledger.every((s, j) => j === i || !texts(m).includes(s.marker))
              );
              assert.equal(run.session.sessionId, state.sessionId);
              state.reopenedTranscript = run.label + ".session.jsonl";
            })
          );
          assert.equal([...runs, ...reopened].flatMap(run => run.faults).length, 0);
          return {
            concurrentContainers: 4,
            extensionInstancesPerContainer: 4,
            toolPrompts: 28,
            ledger,
          };
        } finally {
          await Promise.all(reopened.map(run => run.close()));
        }
      } finally {
        await Promise.all(runs.map(run => run.close()));
      }
    }
  );

  await scenario(
    "mcp-progress-cancel-reuse-and-process-cleanup",
    ["pi-mcp-extension"],
    async () => {
      const server = join(output, "mcp-cancel-server.cjs");
      const protocol = join(output, "mcp-cancel-protocol.jsonl");
      writeFileSync(
        server,
        `const fs = require('node:fs');
      const log = m => fs.appendFileSync(${JSON.stringify(protocol)}, JSON.stringify(m)+'\\n');
      const send = m => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...m})+'\\n');
      const pending = new Map(); log({event:'start',pid:process.pid});
      require('node:readline').createInterface({input:process.stdin}).on('line', line => {
        const m=JSON.parse(line); log(m);
        if(m.method==='notifications/cancelled'){clearTimeout(pending.get(m.params.requestId));pending.delete(m.params.requestId);return;}
        if(m.id===undefined)return; let result;
        if(m.method==='initialize')result={protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'tau-cancellation-fixture',version:'1.0.0'}};
        else if(m.method==='tools/list')result={tools:[{name:'echo',description:'Echo text; slow=true waits for cancellation',inputSchema:{type:'object',properties:{text:{type:'string'},slow:{type:'boolean'}},required:['text']}}]};
        else if(m.method==='tools/call'){
          if(m.params.arguments.slow){
            const token=m.params._meta?.progressToken;
            if(token!==undefined)send({method:'notifications/progress',params:{progressToken:token,progress:1,total:2,message:'Waiting for cancellation'}});
            pending.set(m.id,setTimeout(()=>send({id:m.id,result:{content:[{type:'text',text:'UNEXPECTED_SLOW_COMPLETION'}]}}),60000));return;
          }
          result={content:[{type:'text',text:'MCP_RECOVERED:'+m.params.arguments.text}]};
        } else result={};send({id:m.id,result});
      });
      process.stdin.on('end',()=>process.exit(0));`
      );
      const run = await start(["pi-mcp-extension"], {
        label: "mcp-cancel",
        setup: ({ agentDir }) =>
          writeFileSync(
            join(agentDir, "mcp.json"),
            JSON.stringify({
              settings: { maxRetries: 0 },
              mcpServers: {
                verification: {
                  command: process.execPath,
                  args: [server],
                  transport: "stdio",
                  lifecycle: "eager",
                  env: { ELECTRON_RUN_AS_NODE: "1" },
                },
              },
            })
          ),
      });
      const messages = () =>
        existsSync(protocol)
          ? readFileSync(protocol, "utf8")
              .trim()
              .split("\n")
              .filter(Boolean)
              .map(l => JSON.parse(l))
          : [];
      const isAlive = pid => {
        try {
          process.kill(pid, 0);
          return true;
        } catch (error) {
          if (error.code === "ESRCH") return false;
          throw error;
        }
      };
      try {
        const tool = await until(
          () => run.session.getActiveToolNames().find(n => /mcp.*verification.*echo/.test(n)),
          "cancel MCP discovery"
        );
        await run.session.setActiveTools([tool]);
        const pending = run.prompt(
          `Call ${tool} once with text "CANCEL_ME" and slow true. Wait for the tool result.`
        );
        void pending.catch(() => undefined);
        try {
          await until(
            () => messages().find(m => m.method === "tools/call" && m.params.arguments.slow),
            "real slow tool call"
          );
          await until(
            () => run.events.some(e => e.type === "tool_execution_update"),
            "MCP progress through runtime"
          );
          await run.session.abort();
          await pending.catch(() => undefined);
          const cancelled = await until(
            () => messages().find(m => m.method === "notifications/cancelled"),
            "MCP cancellation notification"
          );
          assert.equal(
            cancelled.params.requestId,
            messages().find(m => m.method === "tools/call" && m.params.arguments.slow).id
          );
          assert(run.session.isIdle, "Cancelled runtime did not become idle");
          await call(
            run,
            tool,
            `Call ${tool} once with text "中文_AFTER_CANCEL" and slow false. Repeat its result.`,
            m => texts(m).includes("MCP_RECOVERED:中文_AFTER_CANCEL")
          );
          const serverPids = messages()
            .filter(m => m.event === "start")
            .map(m => m.pid);
          await run.close();
          await until(() => serverPids.every(pid => !isAlive(pid)), "MCP stdio process cleanup");
          assert.equal(run.faults.length, 0);
          return {
            serverPids,
            serverExited: true,
            cancelledRequestId: cancelled.params.requestId,
            progressEvents: run.events.filter(e => e.type === "tool_execution_update").length,
            protocol: "mcp-cancel-protocol.jsonl",
            transcript: run.label + ".session.jsonl",
          };
        } finally {
          if (!run.session.hasExited && !run.session.isIdle) await run.session.abort();
          await pending.catch(() => undefined);
        }
      } finally {
        await run.close();
      }
    }
  );
}
