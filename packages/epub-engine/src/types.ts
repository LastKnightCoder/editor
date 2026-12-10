export type EbookMarkupStyle = "highlight" | "underline" | "squiggly" | "strikeout";
export type EbookFlowMode = "paginated" | "scrolled";
export type EbookPageTheme = "paper" | "white" | "green" | "night";
export type EbookFontFamily = "default" | "serif" | "sans" | "kai" | "publisher";
export type EbookColumnWidth = "narrow" | "medium" | "wide";

export interface EbookTypographyPrefs {
  flow: EbookFlowMode;
  spread: boolean;
  pageTheme: EbookPageTheme;
  fontFamily: EbookFontFamily;
  fontSize: number;
  lineHeight: number;
  paragraphSpacing: number;
  columnWidth: EbookColumnWidth;
  justify: boolean;
}

export interface EbookPaletteColors {
  background: string;
  foreground: string;
  muted: string;
  accent: string;
  selection: string;
  line: string;
  isDark: boolean;
}

export interface EbookTocItem {
  label: string;
  href?: string | null;
  subitems?: EbookTocItem[] | null;
}

export interface EbookQuoteContext {
  prefix?: string;
  suffix?: string;
}

export interface EbookOverlayer {
  add: (
    value: string,
    range: Range | ((doc: Document) => Range | null),
    draw: (rects: DOMRect[], options?: Record<string, unknown>) => SVGElement,
    options?: Record<string, unknown>
  ) => void;
  remove: (value: string) => void;
  redraw: () => void;
  hitTest: (point: { x: number; y: number }) => [string, Range] | [];
}

export interface EbookRelocateDetail {
  fraction: number;
  cfi?: string;
  range?: Range;
  index: number;
  section?: { current: number; total: number };
  atEnd: boolean;
  linearSectionCount: number;
  tocItem?: { label?: string; href?: string; id?: number } | null;
  pageItem?: { label?: string } | null;
  location?: { current: number; next: number; total: number };
  time?: { section: number; total: number };
}

export interface EbookLoadDetail {
  doc: Document;
  index: number;
}

export interface EbookDrawAnnotationDetail {
  draw: (
    func: (rects: DOMRect[], options?: Record<string, unknown>) => SVGElement,
    opts?: Record<string, unknown>
  ) => void;
  annotation: { value: string; [key: string]: unknown };
  doc: Document;
  range: Range;
}

export interface EbookShowAnnotationDetail {
  value: string;
  index: number;
  range: Range;
}

export interface EbookLinkDetail {
  a: HTMLAnchorElement;
  href: string;
}

export interface EbookBookSection {
  id: string;
  linear?: string;
  size: number;
  resolveHref?: (href: string) => string;
  load?: () => Promise<string | null>;
  createDocument?: () => Promise<Document>;
}

export interface EbookBook {
  toc?: EbookTocItem[];
  sections?: EbookBookSection[];
  metadata?: {
    title?: string | Record<string, string>;
    author?: unknown;
    publisher?: string | Record<string, string>;
    language?: string | string[];
    description?: string;
    identifier?: string;
    published?: string;
  };
  dir?: string;
  rendition?: { layout?: string; spread?: string };
  splitTOCHref?: (href: string) => string[];
  getTOCFragment?: (doc: Document, id: string) => Element | null;
  pageList?: EbookTocItem[];
  resolveHref?: (
    href: string
  ) => Promise<{ index: number; anchor?: (doc: Document) => Element | Range | null } | null>;
  getCover?: () => Promise<Blob | null>;
  destroy?: () => void;
}

export interface EbookRendererElement extends HTMLElement {
  setStyles?: (css: string) => void;
  getContents: () => Array<{ index: number; doc: Document; overlayer?: EbookOverlayer }>;
  goTo?: (target: unknown) => Promise<void>;
  prev?: (distance?: number) => Promise<void>;
  next?: (distance?: number) => Promise<void>;
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
}

export interface FoliateViewElement extends HTMLElement {
  book: EbookBook | null;
  renderer: EbookRendererElement | null;
  lastLocation: EbookRelocateDetail | null;
  history?: {
    canGoBack?: boolean;
    canGoForward?: boolean;
    back: () => void;
    forward: () => void;
  };
  open: (book: File | Blob | string | EbookBook) => Promise<void>;
  close: () => void;
  init: (options?: { lastLocation?: string; showTextStart?: boolean }) => Promise<void>;
  goTo: (target: string | number | { fraction: number } | { index: number }) => Promise<unknown>;
  goToFraction: (fraction: number) => Promise<void>;
  goToTextStart: () => Promise<void>;
  prev: (distance?: number) => Promise<void>;
  next: (distance?: number) => Promise<void>;
  goLeft: () => Promise<void>;
  goRight: () => Promise<void>;
  getCFI: (index: number, range: Range) => string;
  resolveCFI: (
    cfi: string
  ) => { index: number; anchor: (doc: Document) => Range | Element | null } | null;
  addAnnotation: (
    annotation: { value: string; [key: string]: unknown },
    remove?: boolean
  ) => Promise<unknown>;
  deleteAnnotation: (annotation: { value: string }) => Promise<unknown>;
  showAnnotation: (annotation: { value: string }) => Promise<unknown>;
  search: (opts: {
    query: string;
    index?: number;
    matchCase?: boolean;
    wholeWords?: boolean;
  }) => AsyncGenerator<
    | { progress: number }
    | {
        label?: string;
        subitems?: Array<{ cfi: string; excerpt: { pre: string; match: string; post: string } }>;
      }
    | "done"
  >;
  clearSearch: () => void;
}

export interface EbookSearchResultItem {
  cfi: string;
  chapterLabel: string;
  pre: string;
  match: string;
  post: string;
}

export interface EbookFootnoteContent {
  href: string;
  title: string;
  html: string;
  text: string;
}
