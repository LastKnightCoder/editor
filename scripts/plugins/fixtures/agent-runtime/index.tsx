import { definePlugin } from "@tau/plugins";
import type { PreparedAgentExtension } from "@tau/plugins/agent";
import { agentJson } from "@tau/plugins/agent-protocol";

declare const __PLUGIN_META__: { id: string; name: string; version: string };

export default definePlugin({
  ...__PLUGIN_META__,
  create: () => ({
    async activate(context) {
      const runtimeModule = await context.agentExtensions.runtime("agent/runtime.mjs");
      const prefix = "original-closure:";
      const activation = crypto.randomUUID();
      const canceled = new Map<
        string,
        { promise: Promise<void>; finish(): void; canceled: boolean }
      >();
      const waitFor = <T,>(pending: Promise<T>, signal: AbortSignal): Promise<T> =>
        new Promise((resolve, reject) => {
          const abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
          void pending.then(
            value => {
              signal.removeEventListener("abort", abort);
              resolve(value);
            },
            error => {
              signal.removeEventListener("abort", abort);
              reject(error);
            }
          );
          if (signal.aborted) abort();
        });
      const markdown = context.agentExtensions.expose({
        domain: "author.markdown",
        method: "with-codec",
        payloadVersion: { major: 3, minor: 2 },
        async execute(payload, call) {
          if (!payload || typeof payload !== "object" || Array.isArray(payload))
            throw new Error("Service verification requires an object");
          if (call.payloadVersion.major !== 3 || call.payloadVersion.minor !== 2)
            throw new Error(
              "Extension service received the transport version instead of its own version"
            );
          if (payload.action === "wait" || payload.action === "await-canceled") {
            if (typeof payload.id !== "string")
              throw new Error("Cancellation requires its original id");
            const id = payload.id;
            if (payload.action === "await-canceled") {
              const original = canceled.get(id);
              if (!original) throw new Error("Original cancellation was not started");
              await waitFor(original.promise, call.signal);
              canceled.delete(id);
              return { canceled: original.canceled, activation, id };
            }
            if (canceled.has(id)) throw new Error("Cancellation id was reused");
            let finish = () => {};
            const promise = new Promise<void>(resolve => {
              finish = resolve;
            });
            const original = { promise, finish, canceled: false };
            canceled.set(id, original);
            try {
              await call.report({
                domain: "author.markdown",
                method: "waiting",
                payloadVersion: { major: 3, minor: 2 },
                payload: { id, phase: "waiting" },
              });
              await waitFor(new Promise<never>(() => {}), call.signal);
            } finally {
              original.canceled = call.signal.aborted;
              original.finish();
            }
            throw new Error("Canceled callback continued");
          }
          if (typeof payload.source !== "string")
            throw new Error("Markdown verification requires a source string");
          await call.report({
            domain: "author.markdown",
            method: "converting",
            payloadVersion: { major: 3, minor: 2 },
            payload: { phase: "original-function", source: payload.source },
          });
          const parsed = await context.services.markdown.deserialize(payload.source, {
            signal: call.signal,
          });
          const result = await context.services.markdown.serialize(parsed.nodes, {
            signal: call.signal,
            codecs: [
              {
                type: "paragraph",
                serializer: {
                  isBlock: true,
                  toMarkdown: (_element, children) => prefix + children,
                },
              },
            ],
          });
          return agentJson({ ...result, activation, execution: call.execution });
        },
      });
      let bundle: PreparedAgentExtension = {
        providerId: "author",
        extensionId: "asset",
        revision: __PLUGIN_META__.version,
        configurationRevision: "fixture",
        runtimeModule,
        source: agentJson({ markdownService: markdown.reference }),
        contracts: [{ id: "tau.engine.pi", major: 1, minMinor: 0 }],
        resources: [],
      };
      context.commands.register({
        id: "configure",
        title: "Configure runtime verification",
        run(configuration) {
          if (!configuration || typeof configuration !== "object" || Array.isArray(configuration))
            throw new Error("Runtime verification configuration must be an object");
          bundle = {
            ...bundle,
            source: agentJson({ ...configuration, markdownService: markdown.reference }),
            configurationRevision: "configured",
          };
          return null;
        },
      });
      context.commands.register({
        id: "references",
        title: "Read runtime verification references",
        run: () => bundle.source,
      });
      context.agentExtensions.register({
        id: "author",
        list: async () => [bundle],
        prepare: async () => bundle,
      });
    },
  }),
});
