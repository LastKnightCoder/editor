import type { BlockElement, InlineElement } from "@tau/editor/api";
import type { FormattedText } from "@tau/markdown/model";
import { randomUUID } from "node:crypto";
import { decodeAppleProtobuf, type AppleNoteBody } from "./protobuf";
import { convertAppleNoteBody, type AppleBodyContext } from "./convert-body";

interface Reference {
  objectIndex?: number;
  unsignedIntegerValue?: number | { toString(): string };
  stringValue?: string;
}
interface Pair {
  key: Reference;
  value: Reference;
}
interface Entry {
  customMap?: { type: number; mapEntry: { key: number; value: Reference }[] };
  dictionary?: { element: Pair[] };
  orderedSet?: {
    ordering: { array: { attachment: { uuid: Uint8Array }[] }; contents: { element: Pair[] } };
  };
  note?: AppleNoteBody;
}
interface Store {
  mergeableDataObjectEntry: Entry[];
  mergeableDataObjectKeyItem: string[];
  mergeableDataObjectTypeItem: string[];
  mergeableDataObjectUuidItem: Uint8Array[];
}
const uuid = (value: Uint8Array) => Buffer.from(value).toString("hex");
const empty = (): FormattedText => ({ type: "formatted", text: "" });
function integer(value: unknown): number {
  const result =
    typeof value === "number"
      ? value
      : value && typeof value === "object" && "toString" in value
        ? Number(value.toString())
        : NaN;
  if (!Number.isSafeInteger(result) || result < 0) throw new Error("Apple Notes 表格包含无效引用");
  return result;
}

export async function convertAppleTable(
  bytes: Uint8Array,
  context: AppleBodyContext
): Promise<BlockElement[]> {
  const decoded = decodeAppleProtobuf(bytes, "MergableDataProto") as unknown as {
    mergableDataObject?: { mergeableDataObjectData?: Store };
  };
  const store = decoded.mergableDataObject?.mergeableDataObjectData;
  if (!store || !Array.isArray(store.mergeableDataObjectEntry))
    throw new Error("Apple Notes 表格数据缺失");
  const objects = store.mergeableDataObjectEntry,
    keys = store.mergeableDataObjectKeyItem,
    types = store.mergeableDataObjectTypeItem,
    uuids = store.mergeableDataObjectUuidItem.map(uuid);
  const object = (reference: Reference): Entry => {
    const value = objects[integer(reference.objectIndex)];
    if (!value) throw new Error("Apple Notes 表格引用不存在");
    return value;
  };
  const targetUuid = (reference: Reference): string => {
    const entry = object(reference),
      value = entry.customMap?.mapEntry?.[0]?.value.unsignedIntegerValue;
    const result = uuids[integer(value)];
    if (!result) throw new Error("Apple Notes 表格身份不存在");
    return result;
  };
  const locations = (entry: Entry): { locations: Map<string, number>; count: number } => {
    const order = entry.orderedSet?.ordering;
    if (!order?.array?.attachment || !order.contents?.element)
      throw new Error("Apple Notes 表格缺少排序数据");
    const ordered = new Map(
        order.array.attachment.map((value, index) => [uuid(value.uuid), index])
      ),
      result = new Map<string, number>();
    for (const pair of order.contents.element) {
      const index = ordered.get(targetUuid(pair.key));
      if (index === undefined) continue;
      const id = targetUuid(pair.value);
      if (result.has(id) && result.get(id) !== index)
        throw new Error("Apple Notes 表格排序身份冲突");
      result.set(id, index);
    }
    return { locations: result, count: order.array.attachment.length };
  };
  const root = objects.find(
    entry => entry.customMap && types[entry.customMap.type] === "com.apple.notes.ICTable"
  );
  if (!root?.customMap) throw new Error("Apple Notes 表格缺少根对象");
  const directions = new Set<string>();
  for (const entry of objects)
    for (const pair of entry.customMap?.mapEntry ?? [])
      if (
        keys[pair.key] === "self" &&
        /^CRTableColumnDirection(?:RightToLeft|LeftToRight)$/.test(pair.value.stringValue ?? "")
      )
        directions.add(pair.value.stringValue!);
  if (directions.size > 1) throw new Error("Apple Notes 表格方向记录冲突");
  const rightToLeft = directions.has("CRTableColumnDirectionRightToLeft");
  let rows: ReturnType<typeof locations> | undefined,
    columns: ReturnType<typeof locations> | undefined,
    cells: Entry | undefined;
  for (const pair of root.customMap.mapEntry) {
    const key = keys[pair.key];
    if (key === "crRows") rows = locations(object(pair.value));
    else if (key === "crColumns") columns = locations(object(pair.value));
    else if (key === "cellColumns") cells = object(pair.value);
  }
  if (!rows || !columns || !cells?.dictionary)
    throw new Error("Apple Notes 表格的行、列或单元格数据缺失");
  if (!rows.count || !columns.count || rows.count * columns.count > 20_000)
    throw new Error("Apple Notes 单表单元格超过预算或为空");
  const values: (InlineElement | FormattedText)[][][] = Array.from({ length: rows.count }, () =>
    Array.from({ length: columns.count }, () => [empty()])
  );
  const extras: BlockElement[] = [];
  const literal = (node: unknown): string => {
    if (!node || typeof node !== "object") return "";
    if (Array.isArray(node)) return node.map(literal).filter(Boolean).join("\n");
    if ("text" in node) return String(node.text);
    if ("code" in node) return String(node.code ?? "");
    return "children" in node ? literal(node.children) : "";
  };
  for (const column of cells.dictionary.element) {
    const col = columns.locations.get(targetUuid(column.key)),
      data = object(column.value);
    if (col === undefined) continue;
    if (!data.dictionary) throw new Error("Apple Notes 表格列数据无效");
    for (const row of data.dictionary.element) {
      context.checkpoint();
      const index = rows.locations.get(targetUuid(row.key));
      if (index === undefined) continue;
      const note = object(row.value).note;
      if (!note) continue;
      const converted = await convertAppleNoteBody(note, context),
        content: (InlineElement | FormattedText)[] = [];
      for (const block of converted.content) {
        if (content.length) content.push({ type: "formatted", text: "\n" });
        if (block.type === "paragraph" || block.type === "header") content.push(...block.children);
        else if (block.type === "image")
          content.push({ ...block, type: "inline-image", uuid: randomUUID(), children: [empty()] });
        else if (
          block.type === "file-attachment" ||
          block.type === "audio" ||
          block.type === "video"
        ) {
          content.push({
            type: "formatted",
            text: block.type === "file-attachment" ? block.fileName : "媒体附件",
          });
          extras.push(block);
          context.warn("apple-note-table-media", "表格中的附件已接续保存在表格之后");
        } else {
          content.push({ type: "formatted", text: literal(block) });
          context.warn("apple-note-table-layout", "表格内的嵌套布局已保留为可读文字");
        }
      }
      values[index][col] = content.length ? content : [empty()];
    }
  }
  return [
    {
      type: "table",
      children: values.map(row => ({
        type: "table-row",
        children: (rightToLeft ? row.reverse() : row).map(children => ({
          type: "table-cell",
          children,
        })),
      })),
    },
    ...extras,
  ];
}
