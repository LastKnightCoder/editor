import type { ImporterDefinition } from "@tau/content-import";
import { desktopImporters } from "@/app/plugins/importers";

export const getImporters = desktopImporters.getSnapshot;
export const subscribeImporters = desktopImporters.subscribe;

const modules = import.meta.glob<{ default: ImporterDefinition }>("../importers/**/*.importer.ts");
let preparing: Promise<void> | undefined;

export function prepareImporters() {
  return (preparing ??= (async () => {
    const signal = new AbortController().signal;
    for (const load of Object.values(modules)) {
      const module = await load();
      desktopImporters.register("tau", module.default, signal);
    }
  })());
}
