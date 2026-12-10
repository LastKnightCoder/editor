export function makeZipLoader(file: Blob): Promise<{
  entries: Array<{ filename: string; uncompressedSize: number }>;
  loadText(name: string): Promise<string | null> | null;
  loadBlob(name: string, type?: string): Promise<Blob | null> | null;
  getSize(name: string): number;
  close(): Promise<void>;
}>;
