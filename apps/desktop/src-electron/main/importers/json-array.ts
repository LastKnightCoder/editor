import { assertImportJsonBudget } from "./json-budget";

/** Keeps one top-level record in memory, including when strings span input chunks. */
export async function* readJsonObjects(
  chunks: AsyncIterable<Uint8Array>,
  checkpoint: () => void,
  maxBytes = 16 * 1024 * 1024
): AsyncIterable<Record<string, unknown>> {
  let state: "start" | "first" | "value" | "object" | "separator" | "end" = "start";
  let depth = 0,
    quoted = false,
    escaped = false,
    size = 0,
    bom = 0;
  let pieces: Uint8Array[] = [];
  const invalid = () => new Error("无效的 JSON 对象数组");
  for await (const chunk of chunks) {
    checkpoint();
    let begin = state === "object" ? 0 : -1;
    for (let index = 0; index < chunk.length; index++) {
      const byte = chunk[index];
      if (state === "object") {
        if (++size > maxBytes) throw new Error("JSON 单篇记录超过 16 MiB 预算，请拆分后导入");
        if (quoted) {
          if (escaped) escaped = false;
          else if (byte === 92) escaped = true;
          else if (byte === 34) quoted = false;
        } else if (byte === 34) quoted = true;
        else if (byte === 123 || byte === 91) {
          if (++depth > 128) throw new Error("JSON 嵌套超过 128 层预算");
        } else if (byte === 125 || byte === 93) {
          if (--depth === 0) {
            pieces.push(chunk.subarray(begin, index + 1));
            const bytes = new Uint8Array(size);
            let offset = 0;
            for (const piece of pieces) {
              bytes.set(piece, offset);
              offset += piece.length;
            }
            pieces = [];
            begin = -1;
            state = "separator";
            const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
            assertImportJsonBudget(text);
            const value: unknown = JSON.parse(text);
            if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
            checkpoint();
            yield value as Record<string, unknown>;
          }
        }
        continue;
      }
      if (state === "start" && (byte === 239 || bom > 0)) {
        if (byte !== [239, 187, 191][bom++]) throw invalid();
        if (bom === 3) bom = -1;
        continue;
      }
      if (byte === 32 || byte === 9 || byte === 10 || byte === 13) continue;
      if (state === "start" && byte === 91) state = "first";
      else if ((state === "first" || state === "separator") && byte === 93) state = "end";
      else if (state === "separator" && byte === 44) state = "value";
      else if ((state === "first" || state === "value") && byte === 123) {
        state = "object";
        depth = 1;
        size = 1;
        quoted = false;
        escaped = false;
        begin = index;
      } else throw invalid();
    }
    if (begin >= 0) pieces.push(chunk.subarray(begin));
  }
  checkpoint();
  if (state !== "end") throw invalid();
}
