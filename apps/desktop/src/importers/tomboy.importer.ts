import { defineImporter } from "@tau/content-import";
import { convertTomboy, parseTomboy } from "./tomboy";

const normalized = (name: string) => name.trim().normalize("NFC").toLocaleLowerCase("en");
export default defineImporter({
  id: "tomboy",
  name: "Tomboy / Gnote",
  extensions: ["note"],
  async detect(probe, signal) {
    if (!probe.readSample) return { confidence: "possible" };
    for (const path of probe.paths.filter(path => /\.note$/i.test(path)).slice(0, 3))
      if ((await probe.readSample(path, signal)).includes("http://beatniksoftware.com/tomboy"))
        return { confidence: "certain" };
    return null;
  },
  async *scan(source, context) {
    const files: string[] = [],
      names = new Map<string, string | null>();
    for await (const file of source.files(context.signal))
      if (/\.note$/i.test(file.path)) files.push(file.path);
    const diagnostic = (path: string, error: unknown) => ({
      kind: "diagnostic" as const,
      sourceId: path,
      code: "tomboy-invalid",
      severity: "error" as const,
      message: error instanceof Error ? error.message : String(error),
    });
    const valid: string[] = [];
    for (const path of files) {
      try {
        const note = parseTomboy(await source.readText(path, context.signal));
        const key = normalized(note.title);
        names.set(key, names.has(key) ? null : path);
        valid.push(path);
      } catch (error) {
        context.signal.throwIfAborted();
        yield diagnostic(path, error);
      }
    }
    for (const [index, path] of valid.entries()) {
      try {
        const note = parseTomboy(await source.readText(path, context.signal));
        const converted = convertTomboy(note, path, name => names.get(normalized(name)) ?? null);
        yield {
          kind: "document",
          sourceId: path,
          title: note.title,
          folder: path.split("/").slice(0, -1),
          tags: note.tags
            .map(tag =>
              tag.startsWith("system:notebook:")
                ? tag.slice("system:notebook:".length)
                : tag === "system:template"
                  ? "template"
                  : tag
            )
            .filter(Boolean),
          body: { nodes: converted.content },
          metadata: {
            createdAt: note.createdAt,
            updatedAt: note.updatedAt,
            properties: {
              tags: note.tags,
              version: note.version,
              id: path
                .split("/")
                .pop()!
                .replace(/\.note$/i, ""),
            },
          },
          diagnostics: converted.diagnostics,
        };
      } catch (error) {
        context.signal.throwIfAborted();
        yield diagnostic(path, error);
      }
      context.progress(index + 1, valid.length);
    }
  },
});
