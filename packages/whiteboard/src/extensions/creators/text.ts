import { resolveBoardAccess } from "../access";
import { v4 as uuid } from "uuid";
import type { CreateBuildContext, ElementCreateSpec } from "../api";
import type { Board, Operation, Selection } from "../../types";
import type { RichTextElement } from "../../plugins/RichTextPlugin";
import { RichTextUtil } from "../../utils/TextStyleStore";
import {
  createEmptyRichTextContent,
  createRichTextContentId,
} from "../../utils/RichTextContentUtil";
import type { TextExtensionOptions } from "../text";

/** 新建内容框的默认尺寸与自动扩宽上限（画布单位） */
export const RICHTEXT_CREATE_DEFAULT_SIZE = [280, 56] as const;
export const RICHTEXT_CREATE_MAX_WIDTH = 420;

/**
 * 内容框元素构造（纯函数，双击创建与创建手势共用）：
 * 文档白板使用板内正文；独立正文先建后插，建不出来时由 RichText 在聚焦时补建。
 */
export async function buildRichTextElement(
  x: number,
  y: number,
  text: TextExtensionOptions,
  board: Board
): Promise<RichTextElement> {
  const content = createEmptyRichTextContent();
  return {
    id: uuid(),
    type: "richtext",
    x,
    y,
    width: RICHTEXT_CREATE_DEFAULT_SIZE[0],
    height: RICHTEXT_CREATE_DEFAULT_SIZE[1],
    maxWidth: RICHTEXT_CREATE_MAX_WIDTH,
    maxHeight: 1000,
    readonly: false,
    resized: false,
    content,
    ...(board.document ? {} : { contentId: await createRichTextContentId(content, board, text) }),
    autoFocus: true,
    ...RichTextUtil.load(),
  };
}

/** 创建时清空选区的操作（与插入同属一个撤销步，复刻旧 onClick 的创建前清空） */
export function clearSelectionOperation(selection: Selection): Operation {
  return {
    type: "set_selection",
    properties: selection,
    newProperties: { selectArea: null, selectedElements: [] },
  };
}

/**
 * richtext 创建规格：click 手势，按下点为元素左上角（旧 insertRichText 的锚点规则，
 * build 用 ctx.start 而非居中的 ctx.rect）；构造为异步（先建正文 content），
 * 完成后由内核守门提交，等待期间忽略新的创建手势。
 */
export const textCreateSpec = (text: TextExtensionOptions): ElementCreateSpec => ({
  gesture: "click",
  defaultSize: RICHTEXT_CREATE_DEFAULT_SIZE,
  after: "none",
  stay: true,
  cursor: "text",
  build: async (ctx: CreateBuildContext) => {
    const element = await buildRichTextElement(
      ctx.start.x,
      ctx.start.y,
      text,
      resolveBoardAccess(ctx.api)
    );
    return { element, operations: [clearSelectionOperation(ctx.api.selection)] };
  },
});
