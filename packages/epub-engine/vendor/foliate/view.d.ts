import type { EbookBook, FoliateViewElement } from "../../src/types";

export const View: { new(): FoliateViewElement };

export function makeBook(file: File | Blob | string): Promise<EbookBook>;
export class ResponseError extends Error {}
export class NotFoundError extends Error {}
export class UnsupportedTypeError extends Error {}
