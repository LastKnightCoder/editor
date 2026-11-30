import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export async function verifyApplicationOneShot({
  application,
  window,
  modelRef,
  workspace,
  modelCalls,
  record,
}) {
  const extensionDirectory = join(workspace, ".pi", "extensions");
  mkdirSync(extensionDirectory, { recursive: true });
  const extension = join(extensionDirectory, "one-shot-verification.js");
  const handledMarker = "handled-one-shot-" + randomUUID();
  writeFileSync(
    extension,
    `export default function(pi) {
    pi.on('input', event => event.text === ${JSON.stringify(handledMarker)} ? { action: 'handled' } : { action: 'continue' });
    pi.registerTool({ name: 'one_shot_native_probe', label: 'One shot probe', description: 'Calls the actual host snapshot', parameters: { type: 'object', properties: { marker: { type: 'string' } }, required: ['marker'] },
      async execute(_id, args, _signal, _update, ctx) {
          const outcome = await ctx.executeTool('one_shot_host_probe', args);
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
  const options = { provider, model, databaseName: "author-check", cwd: workspace };
  const bounded = async promise => {
    let timer;
    try {
      return await Promise.race([
        promise,
        new Promise((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error("One-shot verification did not complete")),
            40000
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    await window.webContents.executeJavaScript(`(() => {
      window.oneShotExecutions = [];
      window.setOneShotVersion = version => TauAgentVerification.toolRegistry.registerTools('one-shot-verifier', [{
        name: 'one_shot_host_probe', description: 'Captured host tool', risk: 'read', parameters: { type: 'object', properties: { marker: { type: 'string' } } },
        executor: async (args, context) => {
          if (!context?.toolContext?.agentExecution) throw new Error('Native execution missing');
          const proof = { version, marker: args.marker, databaseName: context.databaseName, execution: context.toolContext.agentExecution };
          oneShotExecutions.push(proof);
          return { content: JSON.stringify(proof) };
        }
      }]);
      setOneShotVersion('v1');
    })()`);
    const ordinary = await bounded(
      window.webContents.executeJavaScript(`(async () => {
        const events = [], toolResults = [];
        globalThis.oneShotHandle = TauAgentVerification.runPiAgent({ ...${JSON.stringify(options)}, messages: [{ role: 'user', content: 'oneshot-registry:captured' }] }, event => { events.push(event.type); if (event.type === 'message_end' && event.message.role === 'toolResult') toolResults.push(event.message); });
      setOneShotVersion('v2');
        return { result: await oneShotHandle.result, events, toolResults };
    })()`)
    );
    record({ status: "checking", ordinary });
    assert.equal(ordinary.result.ok, true, ordinary.result.error);
    assert.equal(ordinary.result.lastAssistantText, "author completed");
    assert.equal(ordinary.result.aborted, false);
    assert(
      ordinary.toolResults.every(message => !message.isError),
      JSON.stringify(ordinary.toolResults)
    );
    const executions = await window.webContents.executeJavaScript("oneShotExecutions");
    record({ status: "checking", ordinary, executions });
    assert.equal(executions.length, 1);
    assert.equal(executions[0].version, "v1");
    assert.equal(executions[0].databaseName.replace(/\.db$/, ""), "author-check");
    const beforeHandled = modelCalls();
    const handled = await bounded(
      window.webContents.executeJavaScript(`(async () => {
      const events = [];
      globalThis.oneShotHandle = TauAgentVerification.runPiAgent({ ...${JSON.stringify(options)}, messages: [{ role: 'user', content: ${JSON.stringify(handledMarker)} }] }, event => events.push(event.type));
      return { result: await oneShotHandle.result, events };
    })()`)
    );
    assert.equal(handled.result.ok, true, handled.result.error);
    assert.equal(modelCalls(), beforeHandled);
    assert(
      !handled.events.includes("agent_settled"),
      "Handled input unexpectedly started an agent run"
    );
    return {
      status: "passed",
      actualNativeExtensionAndCapturedHostTool: true,
      resultIncludesActualFinalAssistant: true,
      handledInputCompletesWithoutModelOrSettledEvent: true,
      executions,
      ordinary,
      handled,
    };
  } finally {
    await window.webContents.executeJavaScript(
      "(() => { globalThis.oneShotHandle?.abort(); TauAgentVerification.toolRegistry.unregisterSource('one-shot-verifier'); })()"
    );
    unlinkSync(extension);
  }
}
