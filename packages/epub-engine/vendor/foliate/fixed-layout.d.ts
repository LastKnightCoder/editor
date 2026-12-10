import type { EbookBook, EbookRendererElement } from "../../src/types";

export class FixedLayout extends HTMLElement {
  open(book: EbookBook): void;
  goTo(target: { index: number }): Promise<void>;
  getContents: EbookRendererElement["getContents"];
  destroy(): void;
}
