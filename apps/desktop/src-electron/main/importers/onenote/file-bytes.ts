import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { BinarySlice } from "./vendor/onestore/byte-data";

const PAGE_BYTES = 64 * 1024;

/** Immutable input is supplied by the selected source session, never by a worker payload path. */
export class FileBytes {
  readonly length: number;
  readonly view: BinarySlice;
  bytesRead = 0;
  peakCacheBytes = 0;
  private readonly fd: number;
  private readonly cache = new Map<number, Buffer>();
  private cacheBytes = 0;
  private closed = false;

  constructor(
    path: string,
    private readonly cacheBudget = 2 * 1024 * 1024
  ) {
    if (!Number.isSafeInteger(cacheBudget) || cacheBudget < PAGE_BYTES)
      throw new Error("Invalid binary cache budget");
    this.fd = openSync(path, "r");
    try {
      const info = fstatSync(this.fd);
      if (!info.isFile() || !Number.isSafeInteger(info.size))
        throw new Error("Invalid binary source");
      this.length = info.size;
      this.view = new FileSlice(this, 0, this.length);
    } catch (error) {
      closeSync(this.fd);
      throw error;
    }
  }
  private page(offset: number): Buffer {
    if (this.closed) throw new Error("Binary source is closed");
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= this.length)
      throw new Error("Binary source range is invalid");
    const index = Math.floor(offset / PAGE_BYTES),
      existing = this.cache.get(index);
    if (existing) {
      this.cache.delete(index);
      this.cache.set(index, existing);
      return existing;
    }
    const start = index * PAGE_BYTES,
      buffer = Buffer.allocUnsafe(Math.min(PAGE_BYTES, this.length - start));
    let done = 0;
    while (done < buffer.length) {
      const read = readSync(this.fd, buffer, done, buffer.length - done, start + done);
      if (!read) throw new Error("Binary source changed while reading");
      done += read;
    }
    while (this.cacheBytes + buffer.length > this.cacheBudget) {
      const first = this.cache.keys().next().value;
      if (first === undefined) throw new Error("Binary cache cannot release a page");
      const entry = this.cache.get(first);
      if (entry) this.cacheBytes -= entry.length;
      this.cache.delete(first);
    }
    this.cache.set(index, buffer);
    this.cacheBytes += buffer.length;
    this.peakCacheBytes = Math.max(this.peakCacheBytes, this.cacheBytes);
    this.bytesRead += buffer.length;
    return buffer;
  }
  byteAt(offset: number): number {
    return this.page(offset)[offset % PAGE_BYTES];
  }
  copy(offset: number, length: number): Uint8Array {
    if (
      !Number.isSafeInteger(offset) ||
      !Number.isSafeInteger(length) ||
      offset < 0 ||
      length < 0 ||
      offset > this.length - length
    )
      throw new Error("Binary source range is invalid");
    if (length > 16 * 1024 * 1024) throw new Error("Binary scalar exceeds its processing budget");
    if (this.closed) throw new Error("Binary source is closed");
    const output = Buffer.allocUnsafe(length);
    for (let done = 0; done < length;) {
      const page = this.page(offset + done),
        start = (offset + done) % PAGE_BYTES;
      const size = Math.min(page.length - start, length - done);
      page.copy(output, done, start, start + size);
      done += size;
    }
    return output;
  }
  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.cache.clear();
      this.cacheBytes = 0;
      closeSync(this.fd);
    }
  }
}

class FileSlice implements BinarySlice {
  constructor(
    private readonly source: FileBytes,
    private readonly offset: number,
    readonly length: number
  ) {}
  byteAt(offset: number): number {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= this.length)
      throw new Error("Binary view range is invalid");
    return this.source.byteAt(this.offset + offset);
  }
  subarray(start = 0, end = this.length): BinarySlice {
    const position = (value: number) =>
      Math.min(
        this.length,
        Math.max(0, value < 0 ? this.length + Math.trunc(value) : Math.trunc(value))
      );
    const first = position(start),
      last = Math.max(first, position(end));
    return new FileSlice(this.source, this.offset + first, last - first);
  }
  copy(): Uint8Array {
    return this.source.copy(this.offset, this.length);
  }
  *chunks(size = PAGE_BYTES): Iterable<Uint8Array> {
    if (!Number.isSafeInteger(size) || size < 1 || size > 16 * 1024 * 1024)
      throw new Error("Invalid binary chunk size");
    for (let offset = 0; offset < this.length; offset += size)
      yield this.source.copy(this.offset + offset, Math.min(size, this.length - offset));
  }
  *[Symbol.iterator](): Iterator<number> {
    for (let index = 0; index < this.length; index++) yield this.byteAt(index);
  }
}
