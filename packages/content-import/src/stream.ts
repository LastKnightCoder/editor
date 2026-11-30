export const IMPORT_TEXT_BUDGET = 16 * 1024 * 1024;

export async function readImportText(
  chunks: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
  maxBytes = IMPORT_TEXT_BUDGET
): Promise<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const parts: string[] = [];
  let size = 0;
  for await (const chunk of chunks) {
    signal.throwIfAborted();
    size += chunk.byteLength;
    if (size > maxBytes) throw new Error(`Document exceeds text budget (${maxBytes} bytes)`);
    parts.push(decoder.decode(chunk, { stream: true }));
  }
  signal.throwIfAborted();
  parts.push(decoder.decode());
  return parts.join("");
}

/** Only a complete field/record is retained, including quotes split across chunks. */
export async function* readCsvRecords(chunks: AsyncIterable<Uint8Array>, signal: AbortSignal) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let field = "";
  let record: string[] = [];
  let quoted = false;
  let afterQuote = false;
  let afterCr = false;
  let first = true;
  let recordBytes = 0;
  const appendField = () => {
    if (record.length >= 10000) throw new Error("CSV record exceeds column budget");
    record.push(field);
  };
  const texts = async function* () {
    for await (const chunk of chunks) {
      signal.throwIfAborted();
      yield decoder.decode(chunk, { stream: true });
    }
    yield decoder.decode();
  };
  for await (const text of texts()) {
    for (const char of text) {
      if (first) {
        first = false;
        if (char === "\uFEFF") continue;
      }
      if (afterCr) {
        afterCr = false;
        if (char === "\n") continue;
      }
      const code = char.charCodeAt(0);
      recordBytes += char.length === 2 ? 4 : code < 128 ? 1 : code < 2048 ? 2 : 3;
      if (recordBytes > IMPORT_TEXT_BUDGET) throw new Error("CSV record exceeds text budget");
      if (quoted) {
        if (afterQuote) {
          afterQuote = false;
          if (char === '"') {
            field += '"';
            continue;
          }
          quoted = false;
        } else {
          if (char === '"') afterQuote = true;
          else field += char;
          continue;
        }
      }
      if (char === '"' && !field) quoted = true;
      else if (char === ",") {
        appendField();
        field = "";
      } else if (char === "\r" || char === "\n") {
        appendField();
        yield record;
        record = [];
        field = "";
        recordBytes = 0;
        afterCr = char === "\r";
      } else field += char;
    }
  }
  signal.throwIfAborted();
  if (quoted && !afterQuote) throw new Error("Unterminated CSV quoted field");
  if (field || record.length) {
    appendField();
    yield record;
  }
}

export function importDocumentUrl(sourceId: string): string {
  return `tau-import-document:${encodeURIComponent(sourceId)}`;
}

export function importResourceUrl(path: string): string {
  return `tau-import-resource:${encodeURIComponent(path)}`;
}

export function readImportReference(
  url: string,
  kind: "document" | "resource"
): string | undefined {
  const prefix = `tau-import-${kind}:`;
  if (!url.startsWith(prefix)) return undefined;
  try {
    return decodeURIComponent(url.slice(prefix.length));
  } catch {
    throw new Error("Invalid import reference");
  }
}

export async function readImportSample(
  chunks: AsyncIterable<Uint8Array>,
  signal: AbortSignal
): Promise<string> {
  const decoder = new TextDecoder();
  let text = "",
    remaining = 64 * 1024;
  for await (const chunk of chunks) {
    signal.throwIfAborted();
    const part = chunk.subarray(0, remaining);
    text += decoder.decode(part, { stream: true });
    remaining -= part.byteLength;
    if (!remaining) break;
  }
  signal.throwIfAborted();
  return text + decoder.decode();
}
