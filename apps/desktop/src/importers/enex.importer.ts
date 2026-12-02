import {
  defineImporter,
  importResourceUrl,
  IMPORT_TEXT_BUDGET,
  type ImportResource,
  type ImportDiagnostic,
} from "@tau/content-import";
import { xmlEvents, resourceBytes } from "./enex-xml";
import { htmlBody } from "./plain";

const suffixes: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "application/pdf": "pdf",
  "audio/mpeg": "mp3",
};
const escape = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

function normalizeEnml(html: string) {
  const document = new DOMParser().parseFromString(html, "text/html");
  for (const list of document.querySelectorAll("ul[style], ol[style]")) {
    if (!/--en-todo\s*:\s*true/.test(list.getAttribute("style") ?? "")) continue;
    for (const child of [...list.children]) {
      if (child.tagName !== "LI") continue;
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = /--en-checked\s*:\s*true/.test(child.getAttribute("style") ?? "");
      if (checkbox.checked) checkbox.setAttribute("checked", "");
      child.prepend(checkbox);
    }
  }
  for (const input of document.querySelectorAll('input[type="checkbox"]')) {
    const item = input.closest("li");
    if (item) item.classList.add("task-list-item");
    else {
      const parent = input.parentElement;
      if (!parent) continue;
      const list = document.createElement("ul"),
        item = document.createElement("li");
      item.classList.add("task-list-item");
      item.append(...parent.childNodes);
      list.append(item);
      parent.replaceWith(list);
    }
  }
  for (const ordered of document.querySelectorAll("ol")) {
    if (!ordered.querySelector('input[type="checkbox"]')) continue;
    const list = document.createElement("ul");
    list.append(...ordered.childNodes);
    ordered.replaceWith(list);
  }
  for (const element of document.querySelectorAll("div[style]")) {
    const style = element.getAttribute("style") ?? "";
    if (!/--en-codeblock\s*:\s*true/.test(style)) continue;
    const pre = document.createElement("pre"),
      code = document.createElement("code");
    const language = style.match(/--en-syntaxLanguage\s*:\s*([\w+-]+)/)?.[1];
    if (language) code.className = `language-${language}`;
    code.textContent = (
      element.children.length
        ? [...element.children].map(line => line.textContent ?? "").join("\n")
        : (element.textContent ?? "")
    ).replace(/\u00a0/g, " ");
    pre.append(code);
    element.replaceWith(pre);
  }
  return document.body.innerHTML;
}

export default defineImporter({
  id: "enex",
  name: "Evernote ENEX",
  extensions: ["enex"],
  detect: () => ({ confidence: "certain" }),
  async *scan(source, context) {
    for await (const file of source.files(context.signal)) {
      if (!/\.enex$/i.test(file.path)) continue;
      const events = xmlEvents(source.read(file.path, context.signal), context.signal)[
        Symbol.asyncIterator
      ]();
      const stack: string[] = [];
      let fields: Record<string, string> = {};
      let tags: string[] = [];
      let resource: ImportResource | undefined;
      let resourceFields: Record<string, string> = {};
      let resources: ImportResource[] = [];
      let sequence = 0;
      let noteBytes = 0;
      try {
        while (true) {
          const event = await events.next();
          if (event.done) break;
          context.signal.throwIfAborted();
          const value = event.value;
          if (value.kind === "open") {
            if (value.name === "data" && stack.at(-1) === "resource") {
              if (value.attributes.encoding && value.attributes.encoding !== "base64")
                throw new Error("不支持的 ENEX 资源编码");
              resource = await source.stage(
                `resource-${resources.length}.bin`,
                resourceBytes(events, context.signal),
                context.signal
              );
              continue;
            }
            stack.push(value.name);
            if (value.name === "note") {
              fields = {};
              tags = [];
              resources = [];
              noteBytes = 0;
            }
            if (value.name === "resource") {
              resourceFields = {};
              resource = undefined;
            }
          } else if (value.kind === "text") {
            if (!stack.includes("note")) continue;
            noteBytes += value.text.length;
            if (noteBytes > IMPORT_TEXT_BUDGET) throw new Error("ENEX 单篇正文超过处理预算");
            const key = stack.at(-1) ?? "";
            const target = stack.includes("resource") ? resourceFields : fields;
            target[key] = (target[key] ?? "") + value.text;
          } else {
            if (value.name === "tag" && !stack.includes("resource")) {
              tags.push(fields.tag ?? "");
              fields.tag = "";
            }
            if (value.name === "resource" && resource) {
              const ext = suffixes[resourceFields.mime] ?? "bin";
              resources.push({
                ...resource,
                fileName:
                  resourceFields["file-name"]?.trim() || `resource-${resources.length}.${ext}`,
              });
            }
            if (value.name === "note") {
              const sourceId = `${file.path}#note-${sequence++}`;
              const diagnostics: ImportDiagnostic[] = [];
              const attachments: { marker: string; resource: ImportResource }[] = [];
              const byHash = new Map(resources.map(resource => [resource.contentHash, resource]));
              const html = (fields.content ?? "")
                .replace(/<en-media\b([^>]*)\/?\s*>/gi, (_whole, attributes: string) => {
                  const hash = attributes.match(/\bhash=["']([a-f0-9]+)["']/i)?.[1]?.toLowerCase();
                  const media = hash ? byHash.get(hash) : undefined;
                  if (!media) {
                    diagnostics.push({
                      sourceId,
                      code: "missing-resource",
                      severity: "warning",
                      message: `附件未找到：${hash ?? "未知资源"}`,
                    });
                    return "<p>[附件缺失]</p>";
                  }
                  const url = importResourceUrl(media.path);
                  if (/\btype=["']image\//i.test(attributes))
                    return `<img src="${escape(url)}" alt="${escape(media.fileName)}">`;
                  const marker = `TAUENEXATTACHMENT${attachments.length}END`;
                  attachments.push({ marker, resource: media });
                  return `<p>${marker}</p>`;
                })
                .replace(/<en-todo\b([^>]*)\/?\s*>/gi, (_whole, attrs: string) =>
                  /checked=["']true["']/i.test(attrs)
                    ? '<input type="checkbox" checked>'
                    : '<input type="checkbox">'
                );
              if (/evernote:\/\//i.test(html))
                diagnostics.push({
                  sourceId,
                  code: "source-link",
                  severity: "warning",
                  message: "Evernote 原始笔记链接已保留，导出文件没有足够的目标身份用于回填",
                });
              let markdown = htmlBody(normalizeEnml(html)).markdown;
              for (const { marker, resource } of attachments)
                markdown = markdown.replace(
                  marker,
                  `\n\n:::file-attachment{fileName="${resource.fileName.replace(/["\r\n]/g, "'")}" filePath="${importResourceUrl(resource.path)}" isLocal=true}\n:::\n\n`
                );
              yield {
                kind: "document",
                sourceId,
                title: fields.title?.trim() || "未命名",
                folder: [],
                tags: tags.filter(Boolean),
                body: { markdown },
                resources,
                diagnostics,
              };
              context.progress(sequence);
            }
            if (stack.pop() !== value.name) throw new Error("ENEX XML 结构无效");
          }
        }
      } finally {
        await events.return?.();
      }
    }
  },
});
