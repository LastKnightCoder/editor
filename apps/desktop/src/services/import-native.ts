import type { ImportFile, ImportItem, ImportSource, ImportScanContext } from "@tau/content-import";
import type { NativeImportEvent } from "../../shared/content-import-native";
import { invoke } from "@/electron";
import { builtinSourceScope } from "@/utils/content-transfer/source";

/** Native codecs are compiled built-ins; public plugin importers retain only source-scoped IO. */
export async function* runNativeImporter(
  source: ImportSource,
  importer: string,
  files: readonly ImportFile[],
  context: ImportScanContext,
  databases: readonly string[] = []
): AsyncIterable<ImportItem> {
  const scope = builtinSourceScope(source),
    signal = context.signal;
  signal.throwIfAborted();
  let reader: string | undefined;
  const close = async () => {
    if (reader) await invoke("import:native-close", scope.session, reader).catch(() => undefined);
  };
  const abort = () => {
    void close();
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    reader = await invoke<string>("import:native-open", scope.session, {
      importer,
      files,
      databases,
    });
    if (signal.aborted) {
      await close();
      signal.throwIfAborted();
    }
    for (;;) {
      signal.throwIfAborted();
      const event = await invoke<NativeImportEvent | null>(
        "import:native-next",
        scope.session,
        reader
      );
      signal.throwIfAborted();
      if (!event) break;
      if (event.kind === "progress") context.progress(event.done, event.total);
      else yield event.item;
    }
  } finally {
    signal.removeEventListener("abort", abort);
    await close();
  }
}
