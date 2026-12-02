import {
  exportWhiteboardTransfer,
  prepareWhiteboardTransfer,
  type TransferElement,
} from "@tau/collaboration";
import { BoardUtil } from "../utils/BoardUtil";
import type { ElementDropDestination } from "../utils/ElementDropUtil";
import type { BoardElement } from "../types/element";
import { flatten, refresh } from "./projection";
import { assertWritable, canEditElement } from "./element-access";
import { enterGroup } from "./commands";
import type { CanvasBinding } from "./binding";
import type { TransferResourceFile } from "./transfer-file";

export function createContentCopy(binding: CanvasBinding, id: string): Promise<number> {
  assertWritable(binding);
  if (!canEditElement(binding, id) || !binding.options.createContentCopy)
    throw new Error("无法复制此正文");
  return binding.options.createContentCopy(id);
}

export function pages(binding: CanvasBinding) {
  return binding.model.read().pages.map(page => ({ id: page.id, title: page.title }));
}

export async function duplicatePage(binding: CanvasBinding, pageId: string): Promise<string> {
  assertWritable(binding);
  const bundle = binding.exportTransfer();
  const page = bundle.pages.find(page => page.id === pageId);
  if (!page) throw new Error("原页面不存在");
  const ids = flatten(page.elements as unknown as BoardElement[]).map(node => node.id);
  const selected = ids.length
    ? binding.exportTransfer(ids)
    : { ...bundle, resources: [], presentations: [] };
  selected.pages = [{ ...page, title: `${page.title} 副本` }];
  const [created] = await binding.importTransfer(selected, true);
  if (!created) throw new Error("复制页面失败");
  console.info("[whiteboard-edit] 复制页面完成", {
    documentId: binding.options.documentId,
    pageId,
    createdPageId: created,
  });
  return created;
}

export function exportTransfer(binding: CanvasBinding, ids?: readonly string[]) {
  return exportWhiteboardTransfer(
    binding.model,
    binding.options.documentId ?? String(binding.model.doc.getMap("meta").get("documentId") ?? ""),
    ids
  );
}

export async function exportFile(binding: CanvasBinding, ids?: readonly string[]): Promise<Blob> {
  binding.flushInputs();
  const bundle = binding.exportTransfer(ids);
  const { writeWhiteboardFile } = await import("./transfer-file");
  return writeWhiteboardFile(bundle, binding.options.readResource);
}

export async function importFile(binding: CanvasBinding, file: Blob, allPages = false) {
  const valid = assertWritable(binding).captureSubmission(),
    page = binding.page;
  const check = () => {
    if (!valid() || binding.page !== page) throw new Error("导入目标已变化，原内容未改变");
    assertWritable(binding);
  };
  const { readWhiteboardFile } = await import("./transfer-file");
  check();
  const archive = await readWhiteboardFile(file, check);
  try {
    check();
    // 文件恢复不借用来源文档的本机资源，即使导回原白板也重新登记包内附件。
    const bundle = { ...archive.bundle, sourceDocumentId: "" };
    await prepareWhiteboardTransfer(binding.model, bundle, {
      targetDocumentId: binding.options.documentId ?? "",
      ...(allPages ? {} : { pageId: page }),
      knownContractIds: new Set(Object.values(binding.options.types).map(type => type.contractId)),
      importResource: async () => `tau-collab-local:${crypto.randomUUID()}`,
    });
    check();
    return await importTransfer(binding, bundle, allPages, archive.readResource, check);
  } finally {
    await archive.close();
  }
}

const anchorBefore = (id?: string): import("@tau/collaboration").WhiteboardAnchor =>
  id ? { beforeId: id } : {};

function dropElement(node: TransferElement): BoardElement {
  return {
    ...node.data,
    ...node.geometry,
    id: node.id,
    type: node.type,
    contractId: node.contractId,
    data: node.data,
    style: node.style,
    children: node.children.map(dropElement),
  };
}

export async function importTransfer(
  binding: CanvasBinding,
  bundle: import("@tau/collaboration").WhiteboardTransfer,
  allPages = false,
  readResource?: (reference: string) => Promise<TransferResourceFile>,
  check?: () => void,
  destinations: readonly ElementDropDestination[] = []
): Promise<readonly string[]> {
  const board = assertWritable(binding),
    valid = board.captureSubmission();
  const page = binding.page;
  const plan = await prepareWhiteboardTransfer(binding.model, bundle, {
    ...(allPages ? {} : { pageId: page }),
    targetDocumentId:
      binding.options.documentId ??
      String(binding.model.doc.getMap("meta").get("documentId") ?? ""),
    knownContractIds: new Set(Object.values(binding.options.types).map(type => type.contractId)),
    importResource: async (reference, source) => {
      check?.();
      if (readResource) {
        if (!binding.options.uploadResource) throw new Error("白板资源当前不可写");
        const file = await readResource(reference);
        check?.();
        const target = await binding.options.uploadResource(file);
        check?.();
        return target;
      }
      const file = bundle.assets?.find(file => file.reference === reference);
      if (file && binding.options.uploadResource) {
        if (
          file.base64.length > 24 * 1024 * 1024 ||
          typeof file.name !== "string" ||
          typeof file.mime !== "string"
        )
          throw new Error("资源包格式或预算无效");
        const binary = atob(file.base64),
          bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
        const target = await binding.options.uploadResource({
          name: file.name,
          mime: file.mime,
          blob: new Blob([bytes], { type: file.mime }),
        });
        check?.();
        return target;
      }
      if (!binding.options.importResource) throw new Error("资源尚未取得源与目标文档权限");
      return binding.options.importResource(reference, source);
    },
  });
  check?.();
  if (!valid() || binding.page !== page) throw new Error("导入目标已变化，原内容未改变");
  assertWritable(binding);
  const dropElements = destinations.length
    ? bundle.pages.flatMap(page => page.elements.map(dropElement))
    : [];
  for (const destination of destinations) {
    const container = BoardUtil.getElementById(board, destination.containerId);
    if (allPages || !container || !canEditElement(binding, container.id))
      throw new Error("副本落点已失效");
    const beforeId = container.children?.[destination.index]?.id;
    const inserted: BoardElement[] = [];
    for (const element of dropElements) {
      if (!destination.elementIds.includes(element.id)) continue;
      const id = plan.ids.get(element.id);
      if (
        id &&
        board.capabilityService.canBeContained(element) &&
        board.capabilityService.canContain(container, element)
      ) {
        inserted.push(element);
        plan.commands.push({
          type: "move_node",
          id,
          parent: { kind: "element", id: container.id },
          ...anchorBefore(beforeId),
        });
      }
    }
    if (container.autoResize && inserted.length) {
      const next = board.capabilityService.layoutContainer({
        ...container,
        children: [...(container.children ?? []), ...inserted],
      });
      if ((["x", "y", "width", "height"] as const).some(key => next[key] !== container[key]))
        plan.commands.push({
          type: "set_node",
          id: container.id,
          patch: {
            geometry: {
              x: next.x,
              y: next.y,
              width: next.width,
              height: next.height,
              rotation: container.rotation ?? 0,
            },
          },
        });
    }
  }
  enterGroup(binding);
  binding.writing = true;
  try {
    binding.model.submitChunks(plan.commands, binding.origin, plan.prepared, plan.initialBodies);
  } finally {
    binding.writing = false;
    refresh(binding);
  }
  console.info("[whiteboard-edit] 批量导入完成", {
    documentId: binding.options.documentId,
    pageId: page,
    allPages,
    commands: plan.commands.length,
    elements: plan.ids.size,
    richTextBodies: plan.initialBodies.length,
  });
  if (!allPages) {
    const ids = new Set(
      bundle.pages.flatMap(page => page.elements).map(node => plan.ids.get(node.id))
    );
    const selectedElements: BoardElement[] = [];
    BoardUtil.dfs(board, node => {
      if (ids.has(node.id)) selectedElements.push(node);
    });
    board.apply(
      {
        type: "set_selection",
        properties: board.selection,
        newProperties: {
          selectedElements,
          selectArea: null,
        },
      },
      false
    );
  }
  return plan.commands.flatMap(command =>
    command.type === "create_page" && command.id ? [command.id] : []
  );
}
