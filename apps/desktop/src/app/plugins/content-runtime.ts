import { version as appVersion } from "../../../package.json";
import { sharedPluginModules } from "@tau/plugins/shared-modules";
import { evaluatePortablePluginPackage } from "@tau/plugins/rendering";
import { evaluateDesktopPluginPackage } from "../../../shared/plugin-rendering";
import { desktopPortableHost } from "../../../shared/plugin-package";
import type { PluginDefinition } from "@tau/plugins";
import { desktopContentPlugins } from "../../../shared/content-plugins";
import { getMarkdown, importFromMarkdown, importFromMarkdownWithPositions } from "@/utils/markdown";
import { splitSections } from "@/entity/sections";
import type { ContentExecutionEnvelope } from "../../../shared/content-execution";
import { buildPublishSearchIndexPayload } from "../../../src-electron/main/modules/publish-search-index";

let currentHash = "";
const definitions = new Map<string, PluginDefinition>();
let currentDefinitions: PluginDefinition[] = [];
Object.assign(globalThis, {
  tauContentExecute(envelope: ContentExecutionEnvelope) {
    if (envelope.hash !== currentHash) {
      if (!envelope.artifacts) throw new Error("内容插件快照未装配");
      const keys = new Set<string>();
      const snapshot = envelope.artifacts.map(artifact => {
        const key = JSON.stringify(artifact.manifest);
        keys.add(key);
        let definition = definitions.get(key);
        if (!definition) {
          definition = evaluateDesktopPluginPackage(artifact, sharedPluginModules, appVersion);
          definitions.set(key, definition);
        }
        return definition;
      });
      if (import.meta.env.DEV) {
        for (const artifact of envelope.portableArtifacts ?? []) {
          const key = JSON.stringify(artifact.manifest);
          keys.add(key);
          let definition = definitions.get(key);
          if (!definition) {
            definition = evaluatePortablePluginPackage(
              artifact,
              sharedPluginModules,
              desktopPortableHost(appVersion)
            );
            definitions.set(key, definition);
          }
          snapshot.push(definition);
        }
      }
      desktopContentPlugins.install(snapshot);
      currentDefinitions = snapshot;
      if (definitions.size > 128)
        for (const key of definitions.keys()) if (!keys.has(key)) definitions.delete(key);
      currentHash = envelope.hash;
    }
    const request = envelope.request;
    switch (request.operation) {
      case "validate":
        return true;
      case "inspect": {
        const definition = currentDefinitions.find(value => value.id === request.id);
        if (!definition) throw new Error("待检查的插件定义未装配");
        return {
          editor: Boolean(definition.editorExtensions?.length),
          whiteboard: Boolean(definition.whiteboardExtensions?.length),
          metrics: definition.editorMetrics ?? [],
        };
      }
      case "inspect-many": {
        const results: Record<
          string,
          {
            editor: boolean;
            whiteboard: boolean;
            metrics: typeof desktopContentPlugins.metrics;
          }
        > = Object.create(null);
        for (const id of request.ids) {
          const definition = currentDefinitions.find(value => value.id === id);
          if (!definition) continue;
          results[id] = {
            editor: Boolean(definition.editorExtensions?.length),
            whiteboard: Boolean(definition.whiteboardExtensions?.length),
            metrics: definition.editorMetrics ?? [],
          };
        }
        return results;
      }
      case "publish-search":
        return buildPublishSearchIndexPayload(request.input);
      case "markdown": {
        const contracts = request.contracts;
        if (contracts)
          return import("@/services/editorKit").then(async ({ prepareContentMarkdown }) =>
            (await prepareContentMarkdown(contracts)).getMarkdown(request.nodes)
          );
        return getMarkdown(request.nodes);
      }
      case "prepare-content":
        return import("@/services/editorKit").then(
          async ({ prepareContentMarkdown, prepareContentContracts }) => {
            const catalog = await prepareContentContracts();
            if ("markdown" in request.input) {
              const parsed = await (
                await prepareContentMarkdown({})
              ).importDocument(request.input.markdown);
              return catalog.createDocument(parsed.content, parsed.contracts);
            }
            return catalog.createDocument(request.input.nodes, request.input.contracts);
          }
        );
      case "repair-content":
        return import("@/services/editorKit").then(async ({ prepareContentContracts }) =>
          (await prepareContentContracts()).repairDocument(request.content, request.contracts)
        );
      case "parse":
        return importFromMarkdown(request.markdown);
      case "parse-with-positions": {
        const { content, positionMap } = importFromMarkdownWithPositions(request.markdown);
        return { content, mappings: positionMap.getMappings() };
      }
      case "markdown-sections":
        return splitSections(importFromMarkdown(request.markdown), request.title, request.whole);
      case "sections":
        return splitSections(request.nodes, request.title, request.whole);
      case "index": {
        const parsed = JSON.parse(request.input.raw);
        const nodes = Array.isArray(parsed) ? parsed : [];
        const contracts = request.contracts;
        if (contracts)
          return import("@/services/editorKit").then(async ({ prepareContentMarkdown }) => {
            const processor = await prepareContentMarkdown(contracts);
            const serialize = (value: typeof nodes) => processor.getMarkdown(value);
            const content = serialize(nodes).trim();
            return {
              content,
              ...(request.input.sections && content
                ? {
                    sections: splitSections(
                      nodes,
                      request.input.title,
                      request.input.whole,
                      undefined,
                      serialize
                    ),
                  }
                : {}),
            };
          });
        const content = getMarkdown(nodes).trim();
        return {
          content,
          ...(request.input.sections && content
            ? {
                sections: splitSections(nodes, request.input.title, request.input.whole),
              }
            : {}),
        };
      }
    }
  },
});
