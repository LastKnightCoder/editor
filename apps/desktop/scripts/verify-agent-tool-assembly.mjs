import assert from "node:assert/strict";
import { basename } from "node:path";
import { randomUUID } from "node:crypto";
import { SessionManager } from "@earendil-works/pi-coding-agent";

export async function verifyApplicationToolAssembly({ application, window, modelRef, workspace }) {
  const originalId = randomUUID(),
    targetId = randomUUID();
  const originalKey = `author-check\u0000main-chat:${originalId}`;
  const targetKey = `tool-assembly-target\u0000main-chat:${targetId}`;
  const target = SessionManager.create(
    workspace,
    application.chatSessionDirOf("tool-assembly-target"),
    { id: targetId }
  );
  target.appendMessage({ role: "user", content: "target seed", timestamp: Date.now() });
  const connection = await application.database.ensureCommandConnection("tool-assembly-target");
  const targetDatabase = application.database.getDatabase(connection.databaseName);
  application.ChatSessionTable.create(targetDatabase, {
    id: targetId,
    scope: "main-chat",
    sessionFile: basename(target.getSessionFile()),
    cwd: workspace,
    title: "target before write",
  });
  await window.webContents.executeJavaScript(
    `TauAgentVerification.connectDatabaseByName('author-check', { mode: 'normal' })`
  );
  const settings = await application.settings.getSettingSnapshot();
  const provider = settings.llmProviders.find(value => value.id === modelRef.providerId);
  const model = provider.models.find(value => value.id === modelRef.modelId);
  const selectedBefore = application.database.getCurrentDatabaseName();
  let hostId, finalId;
  const calls = [];
  const ownerCalls = [];
  const services = application.createApplicationAgentServices(window.webContents);
  const invoke = (channel, payload) =>
    window.webContents.executeJavaScript(
      `require('electron').ipcRenderer.invoke(${JSON.stringify(channel)}, ${JSON.stringify(payload)})`
    );
  const control = async () => {
    const reply = await invoke("pi-session:control-context", { sessionId: hostId });
    assert.equal(reply.ok, true, reply.error);
    return reply.context;
  };
  const operate = async (domain, method, payload) => {
    const execution = { ...(await control()), requestId: randomUUID() };
    const outcome = await invoke("pi-session:operate", {
      sessionId: hostId,
      operation: { domain, method, payloadVersion: { major: 1, minor: 0 }, payload },
      execution,
    });
    assert.equal(outcome.ok, true, outcome.error);
    return outcome.value;
  };
  const callOwner = async reference => {
    const { revision, ...identity } = await control();
    assert.equal(typeof revision, "string");
    const execution = { ...identity, requestId: randomUUID() };
    const payload = { marker: randomUUID() };
    const progress = [];
    const value = await services.invoke(
      {
        domain: "tau.plugins.services",
        method: "call",
        payloadVersion: { major: 1, minor: 0 },
        payload: { reference, payload },
      },
      {
        execution,
        signal: new AbortController().signal,
        payloadVersion: { major: 1, minor: 0 },
        report: async event => {
          progress.push(event.payload);
        },
      }
    );
    assert.deepEqual(value.execution, execution);
    assert.deepEqual(value.payload, payload);
    assert.deepEqual(progress, [{ marker: payload.marker, owner: value.owner }]);
    ownerCalls.push(value);
    return value;
  };
  try {
    await window.webContents.executeJavaScript(`(() => {
      const api = TauAgentVerification;
      window.assemblyCalls = [];
      window.setAssemblyVersion = version => api.toolRegistry.registerTools('assembly-verifier', [{
        name: 'session_assembly_write', description: 'Write the bound session title', parameters: { type: 'object', properties: { marker: { type: 'string' } }, required: ['marker'] }, risk: 'write', executionIdentity: 'assembly-' + version,
        executor: async (args, context) => {
          const execution = context?.toolContext?.agentExecution;
          if (!execution || !context.databaseName) throw new Error('Actual native tool execution identity missing');
          const connection = api.getDatabaseConnection(context.databaseName);
          if (!connection?.connectionId) throw new Error('Target command connection missing');
          const title = version + ':' + args.marker;
          const row = await api.updateChatSession(execution.sessionId, { title, titleDirty: true }, context.databaseName);
          if (!row || row.title !== title) throw new Error('Real database command did not update target row');
          const proof = { version, databaseName: context.databaseName, execution, title, connection };
          window.assemblyCalls.push(proof);
          return { content: JSON.stringify(proof) };
        }
      }]);
      window.setAssemblyVersion('v1');
      api.toolRegistry.registerTools('assembly-owned', [{ databaseName: 'author-check', name: 'source_library_only', description: 'Original library tool', parameters: { type: 'object', properties: {} }, risk: 'read', executor: async () => 'original' }]);
    })()`);
    const opened = await window.webContents.executeJavaScript(`(async () => {
      const pending = TauAgentVerification.piChatSessionManager.ensureChatSession(${JSON.stringify({ databaseName: "author-check", chatId: originalId, chatScope: "main-chat", provider, model, systemPrompt: "Application tool assembly proof", cwd: workspace, persist: true, interactive: false, extensions: [] })});
      window.setAssemblyVersion('v2');
      return pending;
    })()`);
    hostId = opened.sessionId;
    await window.webContents.executeJavaScript(
      `TauAgentVerification.createChatSession(${JSON.stringify({ id: originalId, scope: "main-chat", sessionFile: opened.sessionFile, cwd: workspace, title: "original before write" })}, 'author-check')`
    );
    const initialContext = await control();
    const initialRecovery = await invoke("pi-session:find-by-scope", { scope: originalKey });
    assert.equal(typeof initialRecovery.toolSetId, "string");
    assert.equal((await application.host.prompt(hostId, "assembly-registry:initial")).ok, true);
    const first = await window.webContents.executeJavaScript("assemblyCalls.at(-1)");
    assert.equal(first.version, "v1", "Initial async preparation replaced the captured executor");
    assert.equal(first.execution.sessionId, originalId);
    calls.push(first);
    await operate("session", "switch", { path: target.getSessionFile() });
    const targetContext = await control();
    assert.equal(targetContext.generation, initialContext.generation);
    assert.equal(targetContext.workspaceId, "tool-assembly-target");
    const targetRecovery = await invoke("pi-session:find-by-scope", { scope: targetKey });
    assert.notEqual(targetRecovery.toolSetId, initialRecovery.toolSetId);
    const tools = await operate("tools", "list", null);
    assert(
      !tools.all.some(tool => tool.name === "source_library_only"),
      "Original workspace-bound tool leaked into target assembly"
    );
    await window.webContents.executeJavaScript("window.setAssemblyVersion('v3')");
    assert.equal((await application.host.prompt(hostId, "assembly-registry:target")).ok, true);
    const second = await window.webContents.executeJavaScript("assemblyCalls.at(-1)");
    assert.equal(second.version, "v2", "Target tool was resolved by name after native readiness");
    assert.equal(second.execution.sessionId, targetId);
    assert.equal(second.databaseName.replace(/\.db$/, ""), "tool-assembly-target");
    assert.equal(
      application.ChatSessionTable.getById(
        application.database.getDatabase("author-check"),
        originalId
      ).title,
      first.title
    );
    assert.equal(
      application.ChatSessionTable.getById(targetDatabase, targetId).title,
      second.title
    );
    assert.equal(application.database.getCurrentDatabaseName(), selectedBefore);
    assert.equal(
      await window.webContents.executeJavaScript(
        "TauAgentVerification.currentCommandScope().databaseName"
      ),
      "author-check"
    );
    calls.push(second);
    await window.webContents.executeJavaScript(`(async () => {
      const api = TauAgentVerification;
      window.resourceOwnerReferences = {};
      window.resourceOwnerInvocations = [];
      window.installResourceOwner = async (host, owner) => {
        host.registerTrusted(api.definePlugin({
          id: 'fixture.resource-owner', name: 'Resource owner verification', version: '1.0.0',
          create: () => ({ activate(context) {
            resourceOwnerReferences[owner] = context.agentExtensions.expose({
              domain: 'fixture.owner', method: 'call', payloadVersion: { major: 1, minor: 0 },
              async execute(payload, call) {
                resourceOwnerInvocations.push(owner);
                await call.report({ domain: 'fixture.owner', method: 'progress', payloadVersion: { major: 1, minor: 0 }, payload: { marker: payload.marker, owner } });
                return { owner, payload, execution: call.execution };
              }
            }).reference;
          } })
        }));
        await host.enable('fixture.resource-owner');
      };
      await installResourceOwner(pluginHost, 'original');
      globalThis.toolTargetServices = TauAgentVerification.connectAgentServiceRenderer({
        databaseName: 'tool-assembly-target', workspaceId: 'tool-target-workspace',
        services: TauAgentVerification.desktopPluginServices
      });
      await toolTargetServices.ready;
      globalThis.toolTargetHost = new api.PluginHost({
        workspaceId: 'tool-target-workspace', storage: api.createMemoryStorage(),
        agentExtensions: {
          register: () => ({ dispose() {} }),
          expose: (owner, reference, definition) => toolTargetServices.directory.expose(owner, reference, definition)
        }
      });
      await installResourceOwner(toolTargetHost, 'target');
    })()`);
    const references = await window.webContents.executeJavaScript("resourceOwnerReferences");
    assert.equal((await callOwner(references.original)).owner, "original");
    assert.deepEqual(await window.webContents.executeJavaScript("resourceOwnerInvocations"), [
      "original",
    ]);
    await window.webContents.executeJavaScript(`(async () => {
      await agentServices.dispose();
      await TauAgentVerification.connectDatabaseByName('tool-assembly-target', { mode: 'normal' });
    })()`);
    await assert.rejects(
      application.agentRendererServices.call(
        window.webContents,
        {
          domain: "tau.markdown",
          method: "render",
          payloadVersion: { major: 1, minor: 0 },
          payload: { source: "retired-owner" },
        },
        {
          execution: { ...(await control()), requestId: randomUUID() },
          signal: new AbortController().signal,
          payloadVersion: { major: 1, minor: 0 },
          report: async () => {},
        },
        { databaseName: "author-check" }
      ),
      error => error.code === "SERVICE_UNAVAILABLE"
    );
    await assert.rejects(
      callOwner(references.original),
      error => error.code === "SERVICE_UNAVAILABLE"
    );
    assert.equal((await callOwner(references.target)).owner, "target");
    await operate("history", "fork", {
      entryId: target.getEntries().find(entry => entry.type === "message").id,
      position: "at",
    });
    finalId = (await control()).sessionId;
    assert.notEqual(finalId, targetId);
    assert.equal((await application.host.prompt(hostId, "assembly-registry:fork")).ok, true);
    const third = await window.webContents.executeJavaScript("assemblyCalls.at(-1)");
    assert.equal(third.version, "v3");
    assert.equal(third.execution.sessionId, finalId);
    assert.equal(
      application.ChatSessionTable.getById(targetDatabase, targetId).title,
      second.title
    );
    calls.push(third);
    assert.equal((await callOwner(references.target)).execution.sessionId, finalId);
    return {
      status: "passed",
      calls,
      capturedBeforeFirstAwait: true,
      nativeTargetUsesPreparedExecutor: true,
      sameNameReplacementDoesNotRetargetCurrentScope: true,
      nextForkDiscoversNewExecutor: true,
      workspaceBoundDefinitionsDoNotMoveToAnotherLibrary: true,
      actualDatabaseWritesStayWithOriginalAndTarget: true,
      backgroundCommandConnectionDoesNotChangeSelectedWindow: true,
      workspaceRendererReplacementDoesNotRemoveApplicationAssembler: true,
      resourceReferenceKeepsOriginalOwnerAndActualNativeCaller: {
        status: "passed",
        calls: ownerCalls,
      },
    };
  } finally {
    services.dispose();
    if (hostId) await application.host.dispose(hostId);
    await window.webContents.executeJavaScript(`(() => {
      TauAgentVerification.toolRegistry.unregisterSource('assembly-verifier');
      TauAgentVerification.toolRegistry.unregisterSource('assembly-owned');
      TauAgentVerification.piChatRuntime.disposeConversation(${JSON.stringify(originalKey)});
    })()`);
    await window.webContents.executeJavaScript(
      "(async () => { await pluginHost.unregister('fixture.resource-owner'); await globalThis.toolTargetHost?.dispose(); await globalThis.toolTargetServices?.dispose(); })()"
    );
  }
}
