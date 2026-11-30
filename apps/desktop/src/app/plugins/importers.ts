import { ImporterRegistry, type ImporterDefinition } from "@tau/content-import";
import type { PluginContext } from "@tau/plugins";

export const desktopImporters = new ImporterRegistry();

export const desktopImporterAdapter = {
  register(context: PluginContext, definition: ImporterDefinition) {
    return desktopImporters.register(context.pluginId, definition, context.signal);
  },
};
