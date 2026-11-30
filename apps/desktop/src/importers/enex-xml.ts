import sax from "sax";

export type XmlEvent =
  | { kind: "open"; name: string; attributes: Record<string, string> }
  | { kind: "close"; name: string }
  | { kind: "text"; text: string };

/** SAX flushes text buffers; splitting writes bounds the event queue as well. */
export async function* xmlEvents(
  chunks: AsyncIterable<Uint8Array>,
  signal: AbortSignal
): AsyncIterable<XmlEvent> {
  const parser = sax.parser(true);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let queue: XmlEvent[] = [];
  let depth = 0;
  parser.onopentag = tag => {
    if (++depth > 128) throw new Error("ENEX XML 嵌套过深");
    const attributes: Record<string, string> = {};
    for (const [key, value] of Object.entries(tag.attributes))
      if (typeof value === "string") attributes[key] = value;
    queue.push({ kind: "open", name: tag.name, attributes });
  };
  parser.onclosetag = name => {
    depth--;
    queue.push({ kind: "close", name });
  };
  parser.ontext = text => {
    queue.push({ kind: "text", text });
  };
  parser.oncdata = text => {
    queue.push({ kind: "text", text });
  };
  parser.onerror = error => {
    throw error;
  };
  for await (const chunk of chunks) {
    for (let offset = 0; offset < chunk.length; offset += 16 * 1024) {
      signal.throwIfAborted();
      parser.write(decoder.decode(chunk.subarray(offset, offset + 16 * 1024), { stream: true }));
      parser.flush();
      const ready = queue;
      queue = [];
      yield* ready;
    }
  }
  signal.throwIfAborted();
  parser.write(decoder.decode()).close();
  yield* queue;
}

export async function* resourceBytes(events: AsyncIterator<XmlEvent>, signal: AbortSignal) {
  let pending = "";
  let padded = false;
  while (true) {
    signal.throwIfAborted();
    const next = await events.next();
    if (next.done) throw new Error("ENEX 资源数据被截断");
    if (next.value.kind === "close" && next.value.name === "data") break;
    if (next.value.kind !== "text") throw new Error("无效的 ENEX 资源数据");
    const text = next.value.text.replace(/\s/g, "");
    if (text && (padded || /[^A-Za-z0-9+/=]/.test(text))) throw new Error("无效的 ENEX Base64");
    pending += text;
    const length = Math.floor(pending.length / 4) * 4;
    if (!length) continue;
    const part = pending.slice(0, length);
    pending = pending.slice(length);
    if (part.includes("=")) padded = true;
    const binary = atob(part);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    yield bytes;
  }
  if (pending) throw new Error("ENEX Base64 长度无效");
}
