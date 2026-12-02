import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { SessionManager } from "@earendil-works/pi-coding-agent";

export async function verifyNativeSessionAdoption({ application, window, modelRef, workspace }) {
  const hostId = randomUUID(),
    originalId = randomUUID(),
    targetId = randomUUID();
  const targetLibrary = "adoption-target";
  const originalKey = `author-check\u0000main-chat:${originalId}`;
  const targetKey = `${targetLibrary}\u0000main-chat:${targetId}`;
  const targetCwd = join(workspace, "目标 资料库");
  mkdirSync(targetCwd, { recursive: true });
  const targetDirectory = application.chatSessionDirOf(targetLibrary);
  const target = SessionManager.create(targetCwd, targetDirectory, { id: targetId });
  target.appendMessage({
    role: "user",
    content: "Target seed question",
    inputId: "target-seed",
    timestamp: Date.now(),
  });
  target.appendSessionInfo("Native file title");
  const targetFile = target.getSessionFile();
  assert.equal(typeof targetFile, "string");
  const database = application.database.openDatabase(targetLibrary, "normal");
  const targetRow = application.ChatSessionTable.create(database, {
    id: targetId,
    scope: "main-chat",
    sessionFile: basename(targetFile),
    cwd: targetCwd,
    title: "保留的目标标题",
    titleDirty: true,
    source: "mobile",
  });
  database.close();
  let live = false,
    reopened;
  const hash = file => createHash("sha256").update(readFileSync(file)).digest("hex");
  const readCatalog = id => {
    const connection = application.database.openDatabase(targetLibrary, "normal");
    try {
      return application.ChatSessionTable.getById(connection, id);
    } finally {
      connection.close();
    }
  };
  const ipc = (channel, payload) =>
    window.webContents.executeJavaScript(
      `require('electron').ipcRenderer.invoke(${JSON.stringify(channel)}, ${JSON.stringify(payload)})`
    );
  const control = async () => {
    const result = await ipc("pi-session:control-context", { sessionId: hostId });
    assert.equal(result.ok, true, result.error);
    return result.context;
  };
  const operate = async (domain, method, payload, origin) => {
    const execution = { ...(origin ?? (await control())), requestId: randomUUID() };
    return ipc("pi-session:operate", {
      sessionId: hostId,
      operation: { domain, method, payloadVersion: { major: 1, minor: 0 }, payload },
      execution,
    });
  };
  await window.webContents.executeJavaScript(`(() => {
    const { ipcRenderer } = require('electron');
    window.adoptionContextListener = (_event, change) => TauAgentVerification.receivePiSessionContext(change);
    window.adoptionClosedListener = (_event, change) => TauAgentVerification.forgetPiSessionContext(change.sessionId, change.generation);
    ipcRenderer.on('pi-session-context', window.adoptionContextListener);
    ipcRenderer.on('pi-session-context-closed', window.adoptionClosedListener);
  })()`);
  try {
    const created = await application.host.create(window.webContents, {
      sessionId: hostId,
      piSessionId: originalId,
      scope: originalKey,
      chatScope: "main-chat",
      databaseName: "author-check",
      cwd: workspace,
      modelRef,
      retryMaxRetries: 0,
      persist: true,
      hostToolsOnly: true,
      extensions: [],
    });
    assert.equal(created.ok, true, created.error);
    live = true;
    const originalFile = join(application.chatSessionDirOf("author-check"), created.sessionFile);
    assert.equal((await application.host.prompt(hostId, "Original library question")).ok, true);
    const originalHash = hash(originalFile);
    const originalControl = await control();
    await window.webContents.executeJavaScript(`(() => {
      const runtime = TauAgentVerification.piChatRuntime;
      const key = ${JSON.stringify(originalKey)};
      runtime.ensureConversation(key, { id: ${JSON.stringify(originalId)}, databaseName: 'author-check', title: 'Original', createTime: 1, updateTime: 1, messages: [] }, { publish() {}, async settle() { return null; } });
      runtime.bindSession(key, ${JSON.stringify(hostId)});
    })()`);
    assert.equal(
      await window.webContents.executeJavaScript(
        `TauAgentVerification.piChatRuntime.findBySessionId(${JSON.stringify(hostId)})?.chatId`
      ),
      originalId
    );
    const switched = await operate("session", "switch", { path: targetFile });
    assert.equal(switched.ok, true, switched.error);
    const adopted = await control();
    assert.equal(adopted.runtimeId, originalControl.runtimeId);
    assert.equal(adopted.generation, originalControl.generation);
    assert.equal(adopted.workspaceId, targetLibrary);
    assert.equal(adopted.sessionId, targetId);
    assert.notEqual(adopted.epoch, originalControl.epoch);
    assert.equal(
      await window.webContents.executeJavaScript(
        `TauAgentVerification.piChatRuntime.findBySessionId(${JSON.stringify(hostId)})`
      ),
      undefined
    );
    const binding = await window.webContents.executeJavaScript(
      `TauAgentVerification.getPiSessionContext(${JSON.stringify(hostId)})`
    );
    assert.equal(binding.conversationKey, targetKey);
    assert.equal(binding.previousConversationKey, originalKey);
    assert.equal(binding.cwd, targetCwd);
    assert.equal(binding.catalog.title, targetRow.title);
    assert.equal(binding.catalog.titleDirty, true);
    assert.equal(binding.catalog.source, targetRow.source);
    assert.equal(
      (await ipc("pi-session:find-by-scope", { scope: originalKey })).sessionId,
      undefined
    );
    assert.equal((await ipc("pi-session:find-by-scope", { scope: targetKey })).sessionId, hostId);
    const beforeStale = hash(targetFile);
    const stale = await operate(
      "history",
      "navigate",
      { entryId: target.getEntries().find(entry => entry.type === "message").id },
      originalControl
    );
    assert.equal(stale.ok, false);
    assert.equal(stale.failure.code, "SESSION_REPLACED");
    assert.equal(hash(targetFile), beforeStale);
    assert.equal(
      (await application.host.prompt(hostId, "Question after actual library adoption")).ok,
      true
    );
    assert.equal(hash(originalFile), originalHash);
    assert.equal(readCatalog(targetId).messageCount, 2);
    const forked = await operate("history", "fork", {
      entryId: target.getEntries().find(entry => entry.type === "message").id,
      position: "at",
    });
    assert.equal(forked.ok, true, forked.error);
    const forkControl = await control();
    assert.notEqual(forkControl.sessionId, targetId);
    assert.equal(forkControl.workspaceId, targetLibrary);
    const forkRow = readCatalog(forkControl.sessionId);
    assert.equal(forkRow.scope, targetRow.scope);
    assert.equal(forkRow.domainRef, targetRow.domainRef);
    assert.equal(readCatalog(targetId).title, targetRow.title);
    reopened = randomUUID();
    const reopenedResult = await application.host.create(window.webContents, {
      sessionId: reopened,
      piSessionId: originalId,
      sessionFile: created.sessionFile,
      databaseName: "author-check",
      scope: originalKey,
      chatScope: "main-chat",
      cwd: workspace,
      modelRef,
      retryMaxRetries: 0,
      persist: true,
      hostToolsOnly: true,
      extensions: [],
    });
    assert.equal(reopenedResult.ok, true, reopenedResult.error);
    await application.host.dispose(reopened);
    reopened = undefined;
    await application.host.dispose(hostId);
    live = false;
    assert.equal(
      await window.webContents.executeJavaScript(
        `TauAgentVerification.getPiSessionContext(${JSON.stringify(hostId)})`
      ),
      undefined
    );
    return {
      status: "passed",
      nativeSameProcessSwitchAndFork: true,
      targetCatalogPreserved: true,
      oldRendererProjectionDetached: true,
      oldScopeNoLongerAliasesTarget: true,
      staleOperationRejectedWithoutChangingTargetFile: true,
      originalFileUnchanged: true,
      oldFileLeaseReacquiredByIndependentActor: true,
      confirmedExitReleasesContextSnapshot: true,
      targetId,
      forkId: forkControl.sessionId,
    };
  } finally {
    if (reopened) await application.host.dispose(reopened);
    if (live) await application.host.dispose(hostId);
    await window.webContents.executeJavaScript(`(() => {
      const { ipcRenderer } = require('electron');
      ipcRenderer.removeListener('pi-session-context', window.adoptionContextListener);
      ipcRenderer.removeListener('pi-session-context-closed', window.adoptionClosedListener);
      TauAgentVerification.piChatRuntime.disposeConversation(${JSON.stringify(originalKey)});
    })()`);
  }
}
