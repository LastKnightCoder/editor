export interface BinarySlice extends Iterable<number> {
  readonly length: number;
  byteAt(offset: number): number;
  subarray(start?: number, end?: number): BinarySlice;
  copy(): Uint8Array;
  chunks(size?: number): Iterable<Uint8Array>;
}

export type ByteData = Uint8Array | BinarySlice;

export const byteAt = (data: ByteData, offset: number): number =>
  data instanceof Uint8Array ? data[offset] : data.byteAt(offset);

export function byteArray(data: ByteData): Uint8Array {
  if (data.length > 16 * 1024 * 1024) throw new Error("OneNote scalar exceeds its processing budget");
  return data instanceof Uint8Array ? data : data.copy();
}

export function* byteChunks(data: ByteData, size = 64 * 1024): Iterable<Uint8Array> {
  if (!(data instanceof Uint8Array)) { yield* data.chunks(size); return; }
  for (let offset = 0; offset < data.length; offset += size) yield data.subarray(offset, offset + size);
}
