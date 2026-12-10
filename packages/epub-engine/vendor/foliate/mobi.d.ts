export interface MobiRawMetadata {
  identifier?: string;
  title?: string;
  author?: string[];
  publisher?: string;
  language?: string | string[];
  published?: string;
  description?: string;
  subject?: string[];
  rights?: string;
}

export interface MobiTocNode {
  label?: string;
  href?: string;
  subitems?: MobiTocNode[];
}

export interface OpenedMobiBook {
  metadata?: MobiRawMetadata;
  toc?: MobiTocNode[];
  sections?: Array<{ id?: number; linear?: string; size?: number }>;
  getCoverBytes?: () => Promise<Uint8Array | null>;
  getRawSections?: () => Promise<Array<{ index: number; html: string }>>;
  resolveHref?: (href: string) => Promise<{ index: number } | null> | { index: number } | null;
}

export function isMOBI(file: Blob): Promise<boolean>;

export class MOBI {
  constructor(opts: { unzlib: (data: Uint8Array) => Uint8Array });
  open(file: Blob): Promise<OpenedMobiBook>;
}
