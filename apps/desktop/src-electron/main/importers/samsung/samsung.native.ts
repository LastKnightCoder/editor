import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { importResourceUrl, type ImportDiagnostic, type ImportResource } from "@tau/content-import";
import type { BlockElement } from "@tau/editor/api";
import type { NativeImporter } from "../types";
import { parseSamsungNote, parseSamsungPage, samsungPageOrder } from "./vendor/parse";
import { drawingToSvg } from "./vendor/drawing";
import { convertSamsungText } from "./convert";

async function bytes(path: string): Promise<ArrayBuffer> {
  if ((await stat(path)).size > 16 * 1024 * 1024)
    throw new Error("Samsung 单篇正文或单页绘图超过 16 MiB 预算");
  const data = await readFile(path);
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}

export default {
  id: "samsung-notes",
  async run(context) {
    const files = new Map(context.inputs.map(input => [input.path, input.disk]));
    const pageGroups = new Map<string, Map<string, string>>();
    for (const input of context.inputs)
      if (/\.page$/i.test(input.path)) {
        const slash = input.path.lastIndexOf("/"),
          prefix = input.path.slice(0, slash + 1),
          pages = pageGroups.get(prefix) ?? new Map<string, string>();
        pages.set(input.path.slice(slash + 1).replace(/\.page$/i, ""), input.disk);
        pageGroups.set(prefix, pages);
      }
    const notes = context.inputs.filter(input => /(^|\/)note\.note$/i.test(input.path));
    let done = 0;
    for (const input of notes) {
      context.checkpoint();
      try {
        const prefix = input.path.slice(0, -"note.note".length),
          media = files.get(prefix + "media/mediaInfo.dat"),
          order = files.get(prefix + "pageIdInfo.dat");
        const note = parseSamsungNote({
          note: await bytes(input.disk),
          mediaInfo: media ? await bytes(media) : undefined,
          pages: new Map(),
        });
        const diagnostics: ImportDiagnostic[] = [],
          resources: ImportResource[] = [],
          warned = new Set<string>();
        const warn = (code: string, message: string) => {
          if (!warned.has(code))
            diagnostics.push({ sourceId: input.path, code, message, severity: "warning" });
          warned.add(code);
        };
        const images = (bindId: number) => {
          const name = note.media.get(bindId);
          if (!name || /^[\\/]|^[a-z]:/i.test(name) || name.split(/[\\/]/).includes(".."))
            return undefined;
          return importResourceUrl(prefix + "media/" + name.replaceAll("\\", "/"));
        };
        const content: BlockElement[] = convertSamsungText(
          note.body,
          images,
          warn,
          context.checkpoint
        );
        const pages = pageGroups.get(prefix) ?? new Map<string, string>();
        let unsupported = 0;
        for (const [index, name] of samsungPageOrder(
          order ? await bytes(order) : undefined,
          pages.keys()
        ).entries()) {
          context.checkpoint();
          const disk = pages.get(name);
          if (!disk) continue;
          const page = parseSamsungPage(await bytes(disk));
          if (page.unsupported) unsupported++;
          const points = page.strokes.reduce((sum, stroke) => sum + stroke.points.length, 0);
          if (points > 300_000) throw new Error("Samsung 单页笔迹点数量超过预算");
          const svg = drawingToSvg(page.strokes);
          if (!svg) continue;
          const path = join(context.outputDirectory, randomUUID() + ".svg");
          await writeFile(path, svg, { flag: "wx" });
          context.checkpoint();
          const resource = await context.stage(
            path,
            `${(note.title || "Samsung Notes").slice(0, 160)} - ${index + 1}.svg`
          );
          resources.push(resource);
          content.push({
            type: "image",
            url: importResourceUrl(resource.path),
            alt: "Samsung 手写笔迹",
            children: [{ type: "formatted", text: "" }],
          });
        }
        if (unsupported)
          warn(
            "samsung-page-layout",
            `${unsupported} 页包含尚未支持的文本框、放置图片、PDF 背景或绘图记录；已保留可读取的笔迹`
          );
        await context.emit({
          kind: "document",
          sourceId: input.path,
          title: note.title || "Samsung Notes",
          folder: prefix.split("/").filter(Boolean),
          body: {
            nodes: content.length
              ? content
              : [{ type: "paragraph", children: [{ type: "formatted", text: "" }] }],
          },
          resources,
          diagnostics,
          metadata: {
            createdAt: note.ctime,
            updatedAt: note.mtime,
            properties: { unsupportedPages: unsupported, pages: pages.size },
          },
        });
      } catch (error) {
        context.checkpoint();
        await context.emit({
          kind: "diagnostic",
          sourceId: input.path,
          code: "samsung-invalid",
          severity: "error",
          message: error instanceof Error ? error.message : "无法读取 Samsung Notes 笔记",
        });
      }
      context.progress(++done, notes.length);
    }
  },
} satisfies NativeImporter;
