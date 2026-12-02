import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, unlinkSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export async function verifyApplicationChildAssembly({
  application,
  window,
  modelRef,
  workspace,
  record,
}) {
  const chatId = randomUUID();
  const parentKey = `author-check\u0000main-chat:${chatId}`;
  const extensionDirectory = join(workspace, ".pi/extensions");
  mkdirSync(extensionDirectory, { recursive: true });
  const extension = join(extensionDirectory, "managed-child-verification.js");
  const startupGate = join(workspace, "managed-child-startup-gate.json");
  writeFileSync(
    extension,
    `import { existsSync, readFileSync } from 'node:fs';
    export default function(pi) {
    pi.on('session_start', async (_event, ctx) => {
      const file = ${JSON.stringify(startupGate)};
      if (!existsSync(file)) return;
      const { title } = JSON.parse(readFileSync(file, 'utf8'));
      pi.appendEntry('managed-child-startup', { title, pid: process.pid });
      await ctx.ui.select(title, ['continue']);
    });
    pi.registerTool({ name: 'managed_child_native_probe', label: 'Managed child probe', description: 'Calls the original inherited host snapshot', parameters: { type: 'object', properties: { marker: { type: 'string' } }, required: ['marker'] },
      async execute(_id, args, _signal, _update, ctx) {
        const outcome = await ctx.executeTool('managed_child_host_probe', args);
        if (!outcome.result) throw new Error(JSON.stringify(outcome));
        return outcome.result;
      }
    });
  }`,
    { flag: "wx" }
  );
  const settings = await application.settings.getSettingSnapshot();
  const provider = settings.llmProviders.find(value => value.id === modelRef.providerId);
  const model = provider.models.find(value => value.id === modelRef.modelId);
  let parentHost;
  const runtime = application.host.subagents();
  const bounded = async (promise, label) => {
    let timer;
    try {
      return await Promise.race([
        promise,
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("Timed out waiting for " + label)), 25000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  const invoke = (channel, payload) =>
    window.webContents.executeJavaScript(
      `require('electron').ipcRenderer.invoke(${JSON.stringify(channel)}, ${JSON.stringify(payload)})`
    );
  const recovery = async () => {
    const reply = await invoke("pi-session:find-by-scope", { scope: parentKey });
    assert.equal(reply.ok, true, reply.error);
    assert.equal(reply.sessionId, parentHost);
    return reply;
  };
  const childRun = async (toolCallId, agentId) => {
    const run = runtime.service.submit(parentHost, toolCallId, {
      ...(agentId ? { agentId } : { title: "captured child" }),
      message: "managed-child-run:" + toolCallId,
      mode: "sync",
    });
    const result = await runtime.service.wait(run, toolCallId, undefined, 40000);
    record({ stage: toolCallId, run, result });
    assert.equal(result.reason, "terminal", JSON.stringify(result));
    assert.equal(result.outcome.status, "completed", JSON.stringify(result));
    const child = runtime
      .snapshot(window.webContents)
      .agents.find(item => item.agent.agentId === run.agentId);
    assert.equal(typeof child?.hostId, "string");
    runtime.service.toolResult(run.origin.parentKey, toolCallId, true);
    return { run, result, hostId: child.hostId };
  };
  try {
    await window.webContents.executeJavaScript(`(() => {
      window.childAssemblyExecutions = [];
      window.childLegacyInheritanceNotifications = 0;
      window.childLegacyListener = () => childLegacyInheritanceNotifications++;
      require('electron').ipcRenderer.on('pi-subagents:inherit-tools', childLegacyListener);
      window.setChildAssemblyVersion = version => TauAgentVerification.toolRegistry.registerTools('managed-child-verifier', [{
        name: 'managed_child_host_probe', description: 'Inherited snapshot tool', executionIdentity: 'stable-tool-definition',
        risk: 'read', parameters: { type: 'object', properties: { marker: { type: 'string' } }, required: ['marker'] },
        executor: async (args, context) => {
          const execution = context?.toolContext?.agentExecution;
          if (!execution) throw new Error('Inherited native execution missing');
          const proof = { version, marker: args.marker, databaseName: context.databaseName, conversationKey: context.conversationKey, agentTitle: context.toolContext.agentTitle, execution };
          childAssemblyExecutions.push(proof);
          return { content: JSON.stringify(proof) };
        }
      }]);
      setChildAssemblyVersion('v1');
    })()`);
    const parent = await window.webContents.executeJavaScript(
      `TauAgentVerification.piChatSessionManager.ensureChatSession(${JSON.stringify({ databaseName: "author-check", chatScope: "main-chat", chatId, provider, model, cwd: workspace, systemPrompt: "Parent snapshot verification", interactive: false, extensions: [] })})`
    );
    parentHost = parent.sessionId;
    assert.equal((await application.host.prompt(parentHost, "managed parent seed")).ok, true);
    const initial = await recovery();
    assert.equal(typeof initial.toolSetId, "string");
    await window.webContents.executeJavaScript("setChildAssemblyVersion('v2')");
    const first = await childRun("first-child", undefined);
    const firstExecutions = await window.webContents.executeJavaScript("childAssemblyExecutions");
    assert.equal(firstExecutions.length, 1);
    assert.equal(firstExecutions[0].version, "v1");
    assert.equal(firstExecutions[0].execution.runtimeId, first.hostId);
    assert.equal(firstExecutions[0].execution.sessionId, first.run.agentId);
    assert.equal(firstExecutions[0].conversationKey, `${parentKey}:subagent:${first.run.agentId}`);
    assert.equal(firstExecutions[0].agentTitle, "captured child");
    assert.equal(firstExecutions[0].databaseName.replace(/\.db$/, ""), "author-check");
    const captured = await invoke("pi-session:control-context", { sessionId: parentHost });
    assert.equal(captured.ok, true, captured.error);
    const switched = await invoke("pi-session:operate", {
      sessionId: parentHost,
      execution: { ...captured.context, requestId: randomUUID() },
      operation: {
        domain: "session",
        method: "switch",
        payloadVersion: { major: 1, minor: 0 },
        payload: { path: join(application.chatSessionDirOf("author-check"), parent.sessionFile) },
      },
    });
    assert.equal(switched.ok, true, switched.error);
    const refreshed = await recovery();
    assert.notEqual(refreshed.toolSetId, initial.toolSetId);
    assert.deepEqual(
      refreshed.toolSpecs.find(tool => tool.name === "managed_child_host_probe"),
      initial.toolSpecs.find(tool => tool.name === "managed_child_host_probe")
    );
    const second = await childRun("second-child", first.run.agentId);
    assert.notEqual(second.hostId, first.hostId);
    const executions = await window.webContents.executeJavaScript("childAssemblyExecutions");
    assert.equal(executions.length, 2);
    assert.equal(executions[1].version, "v2");
    assert.equal(executions[1].execution.runtimeId, second.hostId);
    assert.equal(executions[1].execution.sessionId, first.run.agentId);
    assert.notEqual(executions[1].execution.generation, executions[0].execution.generation);
    await window.webContents.executeJavaScript("setChildAssemblyVersion('v3')");
    const beforeStartup = await invoke("pi-session:control-context", { sessionId: parentHost });
    assert.equal(beforeStartup.ok, true, beforeStartup.error);
    const reopen = await invoke("pi-session:operate", {
      sessionId: parentHost,
      execution: { ...beforeStartup.context, requestId: randomUUID() },
      operation: {
        domain: "session",
        method: "switch",
        payloadVersion: { major: 1, minor: 0 },
        payload: { path: join(application.chatSessionDirOf("author-check"), parent.sessionFile) },
      },
    });
    assert.equal(reopen.ok, true, reopen.error);
    const title = "managed-child-startup-" + randomUUID();
    await window.webContents.executeJavaScript(`(() => {
      window.managedChildStartupReady = new Promise(resolve => { window.managedChildStartupResolve = resolve; });
      window.managedChildStartupListener = (_event, packet) => {
        if (packet.phase === 'prompt-start' && packet.event.title === ${JSON.stringify(title)}) managedChildStartupResolve(packet);
      };
      require('electron').ipcRenderer.on('pi-session-ui', managedChildStartupListener);
    })()`);
    writeFileSync(startupGate, JSON.stringify({ title }), { flag: "wx" });
    const startup = runtime.service.submit(parentHost, "cancel-native-startup", {
      agentId: first.run.agentId,
      message: "must not start a model run",
      mode: "sync",
    });
    const terminal = runtime.service.wait(startup, "cancel-native-startup", undefined, 40000);
    const packet = await bounded(
      window.webContents.executeJavaScript("managedChildStartupReady"),
      "native startup dialog"
    );
    const file = join(
      runtime.service.repository.directory(startup.origin.parentKey),
      `${startup.agentId}.jsonl`
    );
    const entries = () =>
      readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map(line => JSON.parse(line));
    const proof = entries().findLast(
      entry =>
        entry.type === "custom" &&
        entry.customType === "managed-child-startup" &&
        entry.data.title === title
    );
    assert(Number.isSafeInteger(proof?.data?.pid) && proof.data.pid !== process.pid);
    const alive = () => {
      try {
        process.kill(proof.data.pid, 0);
        return true;
      } catch (error) {
        if (error.code === "ESRCH") return false;
        throw error;
      }
    };
    assert.equal(alive(), true, "The observed native process already exited");
    record({
      stage: "native-startup-dialog",
      childHostId: packet.sessionId,
      pid: proof.data.pid,
      run: startup,
    });
    await runtime.service.cancel(startup);
    const cancelled = await terminal;
    assert.equal(cancelled.outcome.status, "cancelled", JSON.stringify(cancelled));
    const deadline = Date.now() + 20000;
    while (alive()) {
      if (Date.now() >= deadline)
        throw new Error("Canceled native startup process is still running");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    const afterCancel = entries();
    const start = afterCancel.findLastIndex(entry => entry.id === proof.id);
    assert(start >= 0);
    assert(
      !afterCancel.slice(start + 1).some(entry => entry.type === "message"),
      "Canceled startup began a model input"
    );
    runtime.service.toolResult(startup.origin.parentKey, "cancel-native-startup", true);
    unlinkSync(startupGate);
    const retry = await childRun("after-startup-cancel", first.run.agentId);
    const afterRetry = await window.webContents.executeJavaScript("childAssemblyExecutions");
    assert.equal(afterRetry.length, 3);
    assert.equal(afterRetry[2].version, "v3");
    assert.notEqual(retry.hostId, packet.sessionId);
    assert.equal(
      await window.webContents.executeJavaScript("childLegacyInheritanceNotifications"),
      0
    );
    return {
      status: "passed",
      realRendererParentAndNativeChildren: true,
      pinnedSnapshotUsedWithoutLegacyNotification: true,
      sameDefinitionNewParentSnapshotRebuildsNativeChild: true,
      actualChildIdentityAndOriginalConversationContext: true,
      cancellationStopsActualNativeStartupProcessBeforeInference: {
        status: "passed",
        pid: proof.data.pid,
      },
      originalChildFileCanReopenAfterStartupCancel: true,
      initialToolSetId: initial.toolSetId,
      nextToolSetId: refreshed.toolSetId,
      children: [first, second, retry],
      executions: afterRetry,
    };
  } finally {
    if (parentHost) await application.host.dispose(parentHost);
    await window.webContents.executeJavaScript(`(async () => {
      await TauAgentVerification.piChatSessionManager.disposeByKey(${JSON.stringify(parentKey)});
      TauAgentVerification.toolRegistry.unregisterSource('managed-child-verifier');
      if (window.childLegacyListener) require('electron').ipcRenderer.removeListener('pi-subagents:inherit-tools', childLegacyListener);
      if (window.managedChildStartupListener) require('electron').ipcRenderer.removeListener('pi-session-ui', managedChildStartupListener);
    })()`);
    unlinkSync(extension);
    if (existsSync(startupGate)) unlinkSync(startupGate);
  }
}
