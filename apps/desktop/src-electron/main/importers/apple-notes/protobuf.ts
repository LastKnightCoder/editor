import { unzipSync } from "node:zlib";
import { Reader, Root, Type, type Field } from "protobufjs";
import { descriptor } from "./vendor/descriptor";

const root = Root.fromJSON(descriptor).resolveAll();
const BYTE_BUDGET = 16 * 1024 * 1024;
const FIELD_BUDGET = 100_000;
const fixed32 = new Set(["float", "fixed32", "sfixed32"]);
const fixed64 = new Set(["double", "fixed64", "sfixed64"]);
class AppleNotesBudgetError extends Error {}

function uint32(reader: Reader): number {
  let value = 0;
  for (let index = 0; index < 5; index++) {
    if (reader.pos >= reader.len) throw new Error("Apple Notes 协议整数被截断");
    const byte = reader.buf[reader.pos++];
    value += (byte & 127) * 2 ** (index * 7);
    if (!(byte & 128)) {
      if (value > 0xffffffff) break;
      return value;
    }
  }
  throw new Error("Apple Notes 协议整数超出范围");
}
function skipInteger(reader: Reader): void {
  for (let index = 0; index < 10; index++) {
    if (reader.pos >= reader.len) throw new Error("Apple Notes 协议整数被截断");
    const byte = reader.buf[reader.pos++];
    if (index === 9 && byte > 1) break;
    if (!(byte & 128)) return;
  }
  throw new Error("Apple Notes 协议整数超出范围");
}
function wireType(field: Field): number {
  if (
    field.map ||
    field.resolvedType instanceof Type ||
    field.type === "string" ||
    field.type === "bytes"
  )
    return 2;
  return fixed32.has(field.type) ? 5 : fixed64.has(field.type) ? 1 : 0;
}

/** Validate recursive and packed expansion before protobufjs allocates repeated message arrays. */
function preflight(bytes: Uint8Array, type: Type, count: { value: number }, depth = 0): void {
  if (depth > 64) throw new AppleNotesBudgetError("Apple Notes 协议层级超过预算");
  const reader = Reader.create(bytes);
  const check = () => {
    if (++count.value > FIELD_BUDGET)
      throw new AppleNotesBudgetError("Apple Notes 协议字段数量超过预算");
  };
  while (reader.pos < reader.len) {
    check();
    const tag = uint32(reader),
      field = type.fieldsById[tag >>> 3],
      wire = tag & 7;
    if (!(tag >>> 3) || ![0, 1, 2, 5].includes(wire))
      throw new Error("无效的 Apple Notes 协议字段");
    const packed =
      field?.repeated &&
      !field.map &&
      !(field.resolvedType instanceof Type) &&
      field.type !== "string" &&
      field.type !== "bytes" &&
      wire === 2;
    if (field && !packed && wireType(field) !== wire)
      throw new Error("Apple Notes 协议字段编码不匹配");
    if (wire === 0) skipInteger(reader);
    else if (wire === 1 || wire === 5) {
      reader.pos += wire === 1 ? 8 : 4;
      if (reader.pos > reader.len) throw new Error("Apple Notes 协议字段被截断");
    } else {
      const length = uint32(reader),
        end = reader.pos + length;
      if (end > reader.len) throw new Error("Apple Notes 协议消息被截断");
      const data = reader.buf.subarray(reader.pos, end);
      if (field?.map && field.resolvedType instanceof Type)
        throw new Error("Apple Notes 消息映射不在当前协议范围内");
      if (field?.resolvedType instanceof Type)
        preflight(data, field.resolvedType, count, depth + 1);
      else if (packed && field) {
        const values = Reader.create(data),
          width = wireType(field);
        while (values.pos < values.len) {
          check();
          if (width === 1 || width === 5) values.pos += width === 1 ? 8 : 4;
          else skipInteger(values);
          if (values.pos > values.len) throw new Error("Apple Notes 协议数组被截断");
        }
      }
      reader.pos = end;
    }
  }
}

function payloadOf(bytes: Uint8Array, compressed: boolean) {
  if (bytes.length > BYTE_BUDGET) throw new Error("Apple Notes 单篇压缩记录超过 16 MiB 预算");
  let payload: Uint8Array;
  try {
    payload = compressed ? unzipSync(bytes, { maxOutputLength: BYTE_BUDGET }) : bytes;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE")
      throw new AppleNotesBudgetError("Apple Notes 解压正文超过 16 MiB 预算");
    throw error;
  }
  if (payload.length > BYTE_BUDGET) throw new Error("Apple Notes 单篇协议超过 16 MiB 预算");
  return payload;
}
function decodePayload(payload: Uint8Array, typeName: string) {
  const type = root.lookupType(`ciofecaforensics.${typeName}`);
  preflight(payload, type, { value: 0 });
  return type.decode(payload);
}
export function decodeAppleProtobuf(bytes: Uint8Array, typeName = "Document", compressed = true) {
  return decodePayload(payloadOf(bytes, compressed), typeName);
}

export interface AppleNoteRun {
  length: number;
  paragraphStyle?: {
    styleType?: number;
    alignment?: number;
    indentAmount?: number;
    checklist?: { done?: number; uuid?: Uint8Array };
    blockquote?: number;
  };
  font?: { fontName?: string; pointSize?: number; fontHints?: number };
  fontWeight?: number;
  underlined?: boolean | number;
  strikethrough?: number;
  superscript?: number;
  link?: string;
  color?: { red?: number; green?: number; blue?: number; alpha?: number };
  emphasisColor?: number;
  attachmentInfo?: { attachmentIdentifier?: string; typeUti?: string };
}
export interface AppleNoteBody {
  noteText: string;
  attributeRun: AppleNoteRun[];
  version?: number;
}
export function decodeAppleNote(bytes: Uint8Array, compressed = true): AppleNoteBody {
  const payload = payloadOf(bytes, compressed);
  let result: { note?: AppleNoteBody } | undefined;
  try {
    // Public device blobs carry NoteStoreProto; some exported stores contain its inner Document.
    result = (
      decodePayload(payload, "NoteStoreProto") as unknown as { document?: { note?: AppleNoteBody } }
    ).document;
  } catch (error) {
    if (error instanceof AppleNotesBudgetError) throw error;
  }
  if (!result?.note)
    result = decodePayload(payload, "Document") as unknown as { note?: AppleNoteBody };
  if (
    !result.note ||
    typeof result.note.noteText !== "string" ||
    !Array.isArray(result.note.attributeRun)
  )
    throw new Error("Apple Notes 记录没有有效正文");
  if (result.note.attributeRun.some(run => !Number.isSafeInteger(run.length) || run.length < 0))
    throw new Error("Apple Notes 样式范围无效");
  return result.note;
}
