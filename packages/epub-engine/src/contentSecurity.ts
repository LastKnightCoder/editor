export function isSafeEbookExternalUrl(href: string): boolean {
  try {
    return ["http:", "https:", "mailto:"].includes(new URL(href).protocol);
  } catch {
    return false;
  }
}

export function sanitizeEpubDocument(doc: Document): Document {
  doc
    .querySelectorAll("script, iframe, object, embed, base, form, meta[http-equiv]")
    .forEach(node => node.remove());
  for (const element of doc.querySelectorAll("*")) {
    for (const attr of [...element.attributes]) {
      const name = attr.localName.toLowerCase();
      const value = Array.from(attr.value)
        .filter(char => char.charCodeAt(0) > 0x20 && char.charCodeAt(0) !== 0x7f)
        .join("");
      if (
        name.startsWith("on") ||
        name === "srcdoc" ||
        (["href", "src", "action", "formaction"].includes(name) &&
          /^(?:javascript|vbscript|file):/i.test(value))
      ) {
        element.removeAttributeNode(attr);
      }
    }
  }
  return doc;
}
