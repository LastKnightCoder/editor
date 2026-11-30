import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createServer, IncomingMessage } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { agentSessionControl } from "@tau/plugins/agent-submissions";
import type { Disposable } from "@tau/plugins";
import type {
  AgentRuntimeModule,
  AgentRuntimeContext,
  AgentPluginServiceRef,
} from "@tau/plugins/agent";
import {
  AgentProtocolError,
  agentJson,
  parseAgentProtocolError,
} from "@tau/plugins/agent-protocol";
import { agentHostServices } from "@tau/plugins/agent-services";
import {
  agentPluginServices,
  parseAgentPluginServiceRef,
} from "@tau/plugins/agent-plugin-services";
import {
  agentBlobs,
  parseAgentBlobReference,
  type AgentBlobHandle,
} from "@tau/plugins/agent-blobs";

interface NativePi {
  contributeResources(input: {
    extensionFactories: {
      name: string;
      factory(pi: {
        registerCommand(
          name: string,
          input: {
            description: string;
            handler(
              args: string,
              context: {
                signal?: AbortSignal;
                ui: { select(title: string, choices: string[]): Promise<string | undefined> };
              }
            ): Promise<void>;
          }
        ): void;
        on(event: "ui_prompt_start", handler: (event: { title?: string }) => void): () => void;
      }): void;
    }[];
  }): Disposable;
  onSessionReady(
    handler: (input: {
      session: { sessionManager: { appendCustomEntry(type: string, data: unknown): void } };
    }) => void
  ): Disposable;
}

function deferred() {
  let resolve: () => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function registerServiceChecks(
  context: AgentRuntimeContext,
  pi: NativePi,
  reference: AgentPluginServiceRef,
  originalActivation: string
) {
  const client = context.services.use(agentPluginServices).forSession(context.session);
  const control = context.services.use(agentSessionControl);
  const held = new Map<
    string,
    { entered: ReturnType<typeof deferred>; calls: number; canceled: boolean }
  >();
  const dialogs = new Map<
    string,
    { entered: ReturnType<typeof deferred>; closed: ReturnType<typeof deferred> }
  >();
  let manager: { appendCustomEntry(type: string, data: unknown): void } | undefined;
  context.register(
    pi.onSessionReady(({ session }) => {
      manager = session.sessionManager;
    })
  );
  const save = async (name: string, run: () => Promise<Record<string, unknown>>) => {
    const target = context.session;
    context.signal.throwIfAborted();
    let result: Record<string, unknown>;
    try {
      result = { status: "passed", ...(await run()) };
      context.signal.throwIfAborted();
    } catch (error) {
      await writeFile(
        join(target.cwd, name + ".json"),
        JSON.stringify({
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
        })
      );
      throw error;
    }
    await writeFile(join(target.cwd, name + ".json"), JSON.stringify(result, null, 2));
    manager?.appendCustomEntry(name, result);
  };
  context.register(
    pi.contributeResources({
      extensionFactories: [
        {
          name: "author-service-checks",
          factory(api) {
            api.on("ui_prompt_start", event => {
              if (event.title) dialogs.get(event.title)?.entered.resolve();
            });
            api.registerCommand("author-input-dialog", {
              description: "Wait on an actual native Pi dialog",
              async handler(id, command) {
                const gate = dialogs.get(id);
                if (!gate) throw new Error("Original dialog request is missing");
                try {
                  await command.ui.select(id, ["Continue waiting"]);
                } finally {
                  gate.closed.resolve();
                }
              },
            });
            api.registerCommand("author-input-hold", {
              description: "Wait for directed submission cancellation",
              async handler(id, command) {
                const gate = held.get(id);
                if (!gate || !command.signal) throw new Error("Original command signal is missing");
                gate.calls++;
                gate.entered.resolve();
                const signal = command.signal;
                await new Promise<void>((_resolve, reject) => {
                  const canceled = () => {
                    gate.canceled = true;
                    reject(signal.reason);
                  };
                  if (signal.aborted) canceled();
                  else signal.addEventListener("abort", canceled, { once: true });
                });
              },
            });
            api.registerCommand("author-input-error", {
              description: "Preserve native command failure",
              async handler() {
                throw new Error("author native command failure");
              },
            });
            api.registerCommand("author-submit-checks", {
              description: "Exercise the installed public session service",
              handler: () =>
                save("submission-service", async () => {
                  const identity = await control.context();
                  const stamp = () => ({
                    ...identity,
                    requestId: randomUUID(),
                    inputId: randomUUID(),
                  });
                  const execution = stamp();
                  const gateId = randomUUID();
                  const gate = { entered: deferred(), calls: 0, canceled: false };
                  const updates: unknown[] = [];
                  const subscription = control.subscribe(update => {
                    if (update.receipt.requestId === execution.requestId) updates.push(update);
                  });
                  held.set(gateId, gate);
                  try {
                    const input = {
                      inputId: execution.inputId,
                      text: "/author-input-hold " + gateId,
                      attachments: [],
                      delivery: "normal" as const,
                    };
                    const receipt = await control.submit(input, execution);
                    if (
                      receipt.requestId !== execution.requestId ||
                      receipt.inputId !== input.inputId ||
                      receipt.disposition !== "accepted"
                    )
                      throw new Error("Public submission lost its original attribution");
                    await gate.entered.promise;
                    const pending = await control.status(receipt.requestId, stamp());
                    if (pending.terminal || pending.state !== "command")
                      throw new Error("Receipt incorrectly claims command completion");
                    const duplicate = await control.submit(input, execution);
                    if (duplicate.requestId !== receipt.requestId || gate.calls !== 1)
                      throw new Error("Replayed submission executed twice");
                    const canceled = await control.cancel(receipt.requestId, stamp());
                    if (
                      !gate.canceled ||
                      canceled.target.state !== "canceled" ||
                      !canceled.target.terminal
                    )
                      throw new Error(
                        "Directed cancellation did not reach the original native command"
                      );
                    const dialogId = randomUUID(),
                      dialogExecution = stamp();
                    const dialog = { entered: deferred(), closed: deferred() };
                    dialogs.set(dialogId, dialog);
                    try {
                      const waiting = await control.submit(
                        {
                          inputId: dialogExecution.inputId,
                          text: "/author-input-dialog " + dialogId,
                          attachments: [],
                          delivery: "normal",
                        },
                        dialogExecution
                      );
                      await dialog.entered.promise;
                      const ended = await control.cancel(waiting.requestId, stamp());
                      await dialog.closed.promise;
                      if (ended.target.state !== "canceled")
                        throw new Error("Original native dialog was not canceled");
                    } finally {
                      dialogs.delete(dialogId);
                    }
                    const failedExecution = stamp();
                    const failed = await control.submit(
                      {
                        inputId: failedExecution.inputId,
                        text: "/author-input-error",
                        attachments: [],
                        delivery: "normal",
                      },
                      failedExecution
                    );
                    const outcome = await control.wait(failed.requestId, stamp(), {
                      signal: context.signal,
                    });
                    if (
                      outcome.state !== "failed" ||
                      outcome.failure?.message !== "author native command failure"
                    )
                      throw new Error(
                        "Native command error was reported as a successful handled input"
                      );
                    if (!updates.length)
                      throw new Error("Public native submission updates were not observable");
                    return {
                      sameRequestReplayedOnce: gate.calls === 1,
                      originalCommandObservedCancel: gate.canceled,
                      nativeFailurePreserved: true,
                      originalNativeDialogClosedByDirectedCancel: true,
                      observedUpdates: updates.length,
                      runtime: context.runtime,
                    };
                  } finally {
                    subscription.dispose();
                    held.delete(gateId);
                  }
                }),
            });
            api.registerCommand("author-service-pressure", {
              description: "Runs actual concurrent service calls and cancellation",
              handler: args =>
                save("service-pressure", async () => {
                  const settings = agentJson(JSON.parse(args));
                  if (
                    !settings ||
                    typeof settings !== "object" ||
                    Array.isArray(settings) ||
                    typeof settings.concurrentCalls !== "number" ||
                    !Number.isSafeInteger(settings.concurrentCalls) ||
                    settings.concurrentCalls < 1 ||
                    typeof settings.cancelCalls !== "number" ||
                    !Number.isSafeInteger(settings.cancelCalls) ||
                    settings.cancelCalls < 1
                  )
                    throw new Error("Service pressure requires positive whole call counts");
                  const progressErrors: string[] = [];
                  const durations: number[] = [];
                  const started = performance.now();
                  const requests = Array.from(
                    { length: settings.concurrentCalls },
                    (_value, index) => {
                      const source = `concurrent-${index}`;
                      const began = performance.now();
                      let progress = 0;
                      return client
                        .call(
                          reference,
                          { source },
                          {
                            signal: AbortSignal.any([context.signal, AbortSignal.timeout(30000)]),
                            onProgress: event => {
                              progress++;
                              const payload = event.payload;
                              if (
                                !payload ||
                                typeof payload !== "object" ||
                                Array.isArray(payload) ||
                                payload.source !== source ||
                                event.payloadVersion.major !== 3
                              )
                                progressErrors.push(source);
                            },
                          }
                        )
                        .then(value => {
                          if (
                            !value ||
                            typeof value !== "object" ||
                            Array.isArray(value) ||
                            typeof value.markdown !== "string" ||
                            value.markdown.trimEnd() !== "original-closure:" + source ||
                            value.activation !== originalActivation ||
                            !value.execution ||
                            typeof value.execution !== "object" ||
                            Array.isArray(value.execution) ||
                            value.execution.runtimeId !== context.runtime.runtimeId ||
                            value.execution.sessionId !== context.session.sessionId ||
                            !progress
                          )
                            throw new Error(
                              "Concurrent callback result or identity crossed requests: " +
                                JSON.stringify({
                                  source,
                                  progress,
                                  value,
                                  expectedRuntime: context.runtime,
                                  expectedSession: context.session,
                                })
                            );
                          durations.push(performance.now() - began);
                        });
                    }
                  );
                  const completedRequests = await Promise.allSettled(requests);
                  const failedRequest = completedRequests.find(
                    result => result.status === "rejected"
                  );
                  if (failedRequest?.status === "rejected") throw failedRequest.reason;
                  if (progressErrors.length)
                    throw new Error("Concurrent callback progress crossed requests");
                  const waits = Array.from({ length: settings.cancelCalls }, () => {
                    const controller = new AbortController();
                    const ready = deferred();
                    const id = crypto.randomUUID();
                    const pending = client.call(
                      reference,
                      { action: "wait", id },
                      {
                        signal: AbortSignal.any([
                          controller.signal,
                          context.signal,
                          AbortSignal.timeout(30000),
                        ]),
                        onProgress: event => {
                          const payload = event.payload;
                          if (
                            payload &&
                            typeof payload === "object" &&
                            !Array.isArray(payload) &&
                            payload.id === id &&
                            payload.phase === "waiting"
                          )
                            ready.resolve();
                          else
                            ready.reject(new Error("Waiting callback progress crossed requests"));
                        },
                      }
                    );
                    void pending.catch(ready.reject);
                    const canceled = pending.then(
                      () => {
                        throw new Error("Canceled callback unexpectedly succeeded");
                      },
                      error => {
                        if (parseAgentProtocolError(error).code !== "ABORTED") throw error;
                      }
                    );
                    void canceled.catch(() => {});
                    return { id, controller, ready, canceled };
                  });
                  await Promise.all(waits.map(wait => wait.ready.promise));
                  for (const wait of waits) wait.controller.abort();
                  await Promise.all(waits.map(wait => wait.canceled));
                  const completed = await Promise.all(
                    waits.map(wait =>
                      client.call(
                        reference,
                        { action: "await-canceled", id: wait.id },
                        { signal: AbortSignal.timeout(30000) }
                      )
                    )
                  );
                  for (const value of completed)
                    if (
                      !value ||
                      typeof value !== "object" ||
                      Array.isArray(value) ||
                      value.canceled !== true ||
                      value.activation !== originalActivation
                    )
                      throw new Error("Renderer did not observe the original cancellation");
                  durations.sort((first, second) => first - second);
                  return {
                    concurrentCalls: requests.length,
                    actualCanceledCallbacks: completed.length,
                    elapsedMs: performance.now() - started,
                    medianMs: durations[Math.floor(durations.length / 2)],
                    p95Ms: durations[Math.floor(durations.length * 0.95)],
                    rss: process.memoryUsage().rss,
                  };
                }),
            });
            api.registerCommand("author-service-lifecycle", {
              description: "Checks original references after plugin reactivation",
              handler: args =>
                save("service-lifecycle", async () => {
                  const next = parseAgentPluginServiceRef(JSON.parse(args));
                  if (next.generation === reference.generation)
                    throw new Error("Service generation did not change");
                  let rejected = false;
                  try {
                    await client.call(reference, { source: "old instance" });
                  } catch (error) {
                    if (parseAgentProtocolError(error).code !== "SERVICE_UNAVAILABLE") throw error;
                    rejected = true;
                  }
                  if (!rejected) throw new Error("Old service reference was silently retargeted");
                  const value = await client.call(next, { source: "new instance" });
                  if (
                    !value ||
                    typeof value !== "object" ||
                    Array.isArray(value) ||
                    typeof value.activation !== "string" ||
                    value.activation === originalActivation ||
                    typeof value.markdown !== "string" ||
                    value.markdown.trimEnd() !== "original-closure:new instance"
                  )
                    throw new Error(
                      "New callback did not execute in its own original activation: " +
                        JSON.stringify({ value, originalActivation })
                    );
                  return {
                    originalReferenceRejected: rejected,
                    originalActivation,
                    newActivation: value.activation,
                    oldGeneration: reference.generation,
                    newGeneration: next.generation,
                  };
                }),
            });
          },
        },
      ],
    })
  );
}

export default {
  apiVersion: 1,
  async configure(context) {
    const services = context.services.use(agentHostServices).forSession(context.session);
    const source = context.bundle.source;
    if (!source || typeof source !== "object" || Array.isArray(source))
      throw new AgentProtocolError("INVALID_FIXTURE_SOURCE", "作者模块缺少服务配置");
    let gitPublished = false;
    if (source.git) {
      const git = source.git;
      if (
        !git ||
        typeof git !== "object" ||
        Array.isArray(git) ||
        typeof git.publicationId !== "string" ||
        typeof git.remote !== "string"
      )
        throw new AgentProtocolError("INVALID_GIT_FIXTURE", "Git 检查配置无效");
      await services.request(
        {
          domain: "tau.git",
          method: "publishSnapshot",
          payloadVersion: { major: 1, minor: 0 },
          payload: {
            publicationId: git.publicationId,
            remote: git.remote,
            branch: "verification",
            author: { name: "Agent verification", email: "agent-verification@example.invalid" },
            authentication: { username: "fixture", password: "fixture-not-secret" },
          },
        },
        { signal: context.signal }
      );
      gitPublished = true;
    }
    const markdownSource = "# Heading\n\n[真实链接](https://example.com)";
    const markdownRequest = (method: string, payload: unknown) =>
      services.request(
        {
          domain: "tau.markdown",
          method,
          payloadVersion: { major: 1, minor: 0 },
          payload: agentJson(payload),
        },
        { signal: context.signal }
      );
    const parsed = await markdownRequest("deserialize", { source: markdownSource });
    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed) ||
      !Array.isArray(parsed.nodes)
    )
      throw new AgentProtocolError("INVALID_MARKDOWN_RESULT", "实际 Markdown 解析没有返回正文节点");
    const serialized = await markdownRequest("serialize", { nodes: parsed.nodes });
    const rendered = await markdownRequest("render", { source: markdownSource, theme: "light" });
    if (
      !serialized ||
      typeof serialized !== "object" ||
      Array.isArray(serialized) ||
      typeof serialized.markdown !== "string" ||
      !serialized.markdown.includes("真实链接") ||
      !serialized.markdown.includes("https://example.com") ||
      !rendered ||
      typeof rendered !== "object" ||
      Array.isArray(rendered) ||
      typeof rendered.html !== "string" ||
      !rendered.html.includes('href="https://example.com"') ||
      !rendered.html.includes("真实链接")
    )
      throw new AgentProtocolError(
        "INVALID_MARKDOWN_RESULT",
        "实际 Markdown 往返或 HTML 渲染缺少链接语义"
      );
    const callbackProgress: unknown[] = [];
    const custom = await context.services
      .use(agentPluginServices)
      .forSession(context.session)
      .call(
        parseAgentPluginServiceRef(source.markdownService),
        { source: "同步闭包" },
        { signal: context.signal, onProgress: event => callbackProgress.push(event.payload) }
      );
    if (
      !custom ||
      typeof custom !== "object" ||
      Array.isArray(custom) ||
      typeof custom.markdown !== "string" ||
      custom.markdown.trim() !== "original-closure:同步闭包" ||
      !callbackProgress.length
    )
      throw new AgentProtocolError(
        "INVALID_MARKDOWN_RESULT",
        "自定义 codec 没有在原插件中执行同步闭包"
      );
    if (typeof custom.activation !== "string")
      throw new Error("Original callback activation is missing");
    const pi = context.native.use<NativePi>({
      id: "tau.engine.pi",
      major: 1,
      minMinor: 0,
      is: (candidate): candidate is NativePi =>
        !!candidate &&
        typeof candidate === "object" &&
        "onSessionReady" in candidate &&
        typeof candidate.onSessionReady === "function" &&
        "contributeResources" in candidate &&
        typeof candidate.contributeResources === "function",
    });
    registerServiceChecks(
      context,
      pi,
      parseAgentPluginServiceRef(source.markdownService),
      custom.activation
    );
    await writeFile(join(context.session.cwd, "converted.md"), serialized.markdown);
    await writeFile(join(context.session.cwd, "rendered.html"), rendered.html);
    await writeFile(join(context.session.cwd, "custom-codec.md"), custom.markdown);
    const compiled = await services.request(
      {
        domain: "tau.compiler",
        method: "tailwind.compile",
        payloadVersion: { major: 1, minor: 0 },
        payload: { source: '<div class="w-[37px]"></div>', language: "html" },
      },
      { signal: context.signal }
    );
    if (
      !compiled ||
      typeof compiled !== "object" ||
      Array.isArray(compiled) ||
      typeof compiled.css !== "string" ||
      !/width:\s*37px/.test(compiled.css)
    )
      throw new AgentProtocolError("INVALID_COMPILE_RESULT", "宿主没有生成请求的宽度规则");
    await writeFile(join(context.session.cwd, "compiled.css"), compiled.css);
    const blobs = context.services.use(agentBlobs).forSession(context.session);
    const pcm = new Uint8Array(8000 * 2 * 5);
    const input = await blobs.put(
      new File([pcm], "input.pcm", { type: "application/octet-stream" }),
      { signal: context.signal }
    );
    let output: AgentBlobHandle | undefined;
    const progress: number[] = [];
    let videoProbeRequests = 0;
    try {
      const result = await services.request(
        {
          domain: "tau.compiler",
          method: "ffmpeg.run",
          payloadVersion: { major: 1, minor: 0 },
          payload: agentJson({
            files: [{ name: "input.pcm", blob: input.reference }],
            args: [
              "-f",
              "s16le",
              "-ar",
              "8000",
              "-ac",
              "1",
              "-i",
              "input.pcm",
              "-codec:a",
              "pcm_s16le",
              "output.wav",
            ],
            outputs: [{ name: "output.wav", mimeType: "audio/wav" }],
          }),
        },
        {
          signal: context.signal,
          onProgress: event => {
            const value = event.payload;
            if (
              value &&
              typeof value === "object" &&
              !Array.isArray(value) &&
              typeof value.time === "number"
            )
              progress.push(value.time);
          },
        }
      );
      if (
        !result ||
        typeof result !== "object" ||
        Array.isArray(result) ||
        !Array.isArray(result.files)
      )
        throw new AgentProtocolError("INVALID_MEDIA_RESULT", "宿主媒体结果无效");
      const first = result.files[0];
      if (!first || typeof first !== "object" || Array.isArray(first))
        throw new AgentProtocolError("INVALID_MEDIA_RESULT", "宿主媒体文件缺失");
      output = await blobs.adopt(parseAgentBlobReference(first.blob), { signal: context.signal });
      const native = await output.toBlob({ signal: context.signal });
      const wave = new Uint8Array(await native.arrayBuffer());
      const text = (start: number, end: number) =>
        new TextDecoder().decode(wave.subarray(start, end));
      if (text(0, 4) !== "RIFF" || text(8, 12) !== "WAVE")
        throw new AgentProtocolError("INVALID_MEDIA_RESULT", "媒体结果不是有效 WAV");
      let data: Uint8Array | undefined;
      for (let offset = 12; offset + 8 <= wave.length;) {
        const size = new DataView(wave.buffer, wave.byteOffset + offset + 4, 4).getUint32(0, true);
        if (offset + 8 + size > wave.length)
          throw new AgentProtocolError("INVALID_MEDIA_RESULT", "WAV 分块被截断");
        if (text(offset, offset + 4) === "data")
          data = wave.subarray(offset + 8, offset + 8 + size);
        offset += 8 + size + (size % 2);
      }
      if (
        !data ||
        data.length !== pcm.length ||
        data.some(value => value !== 0) ||
        !progress.length
      )
        throw new AgentProtocolError("INVALID_MEDIA_RESULT", "WAV 字节或进度不符合请求");
      await writeFile(join(context.session.cwd, "converted.wav"), wave);
      const server = createServer((request, response) => {
        if (request.url === "/slow") return;
        videoProbeRequests++;
        response.writeHead(200, { "Content-Type": "audio/wav", "Content-Length": wave.length });
        response.end(request.method === "HEAD" ? undefined : wave);
      });
      try {
        await new Promise<void>((resolve, reject) => {
          server.once("error", reject);
          server.listen(0, "127.0.0.1", resolve);
        });
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("视频检查服务器未就绪");
        const origin = `http://127.0.0.1:${address.port}`;
        const request = (method: string, url: string, signal = context.signal) =>
          services.request(
            {
              domain: "tau.videoExtractor",
              method,
              payloadVersion: { major: 1, minor: 0 },
              payload: { url, proxy: "" },
            },
            { signal }
          );
        const [first, second, captions] = await Promise.all([
          request("probe", origin + "/media.wav"),
          request("probe", origin + "/media.wav"),
          request("getCaptions", origin + "/media.wav"),
        ]);
        for (const probe of [first, second]) {
          if (
            !probe ||
            typeof probe !== "object" ||
            Array.isArray(probe) ||
            typeof probe.title !== "string" ||
            !Array.isArray(probe.formats) ||
            !probe.formats.length
          )
            throw new AgentProtocolError("INVALID_VIDEO_RESULT", "真实媒体没有返回可用格式");
        }
        if (captions !== null || videoProbeRequests < 3)
          throw new AgentProtocolError("INVALID_VIDEO_RESULT", "视频解析没有读取实际媒体");
        const controller = new AbortController();
        const entered = once(server, "request");
        const canceled = request("probe", origin + "/slow", controller.signal).then(
          () => {
            throw new Error("已取消的视频解析仍然成功");
          },
          error => {
            if (parseAgentProtocolError(error).code !== "ABORTED") throw error;
          }
        );
        const [slow] = await entered;
        if (!(slow instanceof IncomingMessage)) throw new Error("视频检查缺少实际请求");
        const disconnected = once(slow.socket, "close");
        controller.abort();
        await canceled;
        await disconnected;
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) =>
          server.close(error => (error ? reject(error) : resolve()))
        );
      }
    } finally {
      await output?.dispose();
      await input.dispose();
    }
    const value: unknown = JSON.parse(
      await readFile(new URL("./插件 依赖/answer.json", import.meta.url), "utf8")
    );
    if (
      !value ||
      typeof value !== "object" ||
      !("answer" in value) ||
      typeof value.answer !== "number"
    )
      throw new AgentProtocolError("INVALID_ASSET", "作者资源缺少 answer");
    const answer = value.answer;
    context.register(
      pi.onSessionReady(({ session }) => {
        session.sessionManager.appendCustomEntry("author-package-runtime", {
          answer,
          compilerFile: "compiled.css",
          mediaFile: "converted.wav",
          mediaProgress: progress.length,
          videoProbeRequests,
          gitPublished,
          markdownFile: "converted.md",
          markdownHtml: "rendered.html",
          customCodecFile: "custom-codec.md",
          reference: context.bundle.runtimeModule,
        });
      })
    );
  },
} satisfies AgentRuntimeModule;
