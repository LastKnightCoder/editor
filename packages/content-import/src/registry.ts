import type {
  ImporterDefinition,
  ImporterRegistration,
  ImportMatch,
  ImportProbe,
  ImportScanContext,
  ImportSource,
  RegisteredImporter,
} from "./types.ts";

export function defineImporter<T extends ImporterDefinition>(definition: T): T {
  return definition;
}

export class ImporterRegistry {
  private readonly entries = new Map<string, RegisteredImporter>();
  private readonly listeners = new Set<() => void>();
  private snapshot: readonly RegisteredImporter[] = [];

  readonly getSnapshot = () => this.snapshot;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  register(
    owner: string,
    definition: ImporterDefinition,
    signal: AbortSignal
  ): ImporterRegistration {
    signal.throwIfAborted();
    if (!owner || !/^[a-z0-9][a-z0-9-]*$/.test(definition.id))
      throw new Error("Invalid importer identity");
    if (
      !definition.name ||
      !Array.isArray(definition.extensions) ||
      definition.extensions.some(ext => !/^[a-z0-9]+$/.test(ext)) ||
      typeof definition.detect !== "function" ||
      typeof definition.scan !== "function"
    )
      throw new Error("Invalid importer declaration");
    const id = `${owner}:${definition.id}`;
    if (this.entries.has(id)) throw new Error(`Importer already registered: ${id}`);
    const controller = new AbortController();
    const dispose = () => {
      controller.abort();
      signal.removeEventListener("abort", dispose);
      if (this.entries.get(id) === registration) {
        this.entries.delete(id);
        this.changed();
      }
    };
    const registration: RegisteredImporter = Object.freeze({
      id,
      owner,
      name: definition.name,
      extensions: Object.freeze([...definition.extensions]),
      signal: controller.signal,
      definition: Object.freeze({ ...definition }),
    });
    this.entries.set(id, registration);
    signal.addEventListener("abort", dispose, { once: true });
    this.changed();
    return { dispose };
  }

  get(id: string): RegisteredImporter {
    const entry = this.entries.get(id);
    if (!entry) throw new Error(`Importer is unavailable: ${id}`);
    entry.signal.throwIfAborted();
    return entry;
  }

  async detect(probe: ImportProbe, signal: AbortSignal) {
    const matches: { importer: RegisteredImporter; match: ImportMatch }[] = [];
    for (const importer of this.snapshot) {
      signal.throwIfAborted();
      if (importer.definition.kinds && !importer.definition.kinds.includes(probe.kind)) continue;
      if (importer.extensions.length && !importer.extensions.some(ext => probe.extensions.has(ext)))
        continue;
      const combined = AbortSignal.any([signal, importer.signal]);
      const match = await importer.definition.detect(probe, combined);
      combined.throwIfAborted();
      if (match) matches.push({ importer, match });
    }
    return matches;
  }

  async *scan(id: string, source: ImportSource, context: ImportScanContext) {
    const importer = this.get(id);
    const signal = AbortSignal.any([context.signal, importer.signal]);
    signal.throwIfAborted();
    for await (const item of importer.definition.scan(source, { ...context, signal })) {
      signal.throwIfAborted();
      yield item;
      signal.throwIfAborted();
    }
    signal.throwIfAborted();
  }

  private changed() {
    this.snapshot = Object.freeze([...this.entries.values()]);
    for (const listener of this.listeners) listener();
  }
}
