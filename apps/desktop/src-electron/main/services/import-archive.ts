import { open, type FileHandle } from "node:fs/promises";
import { Readable } from "node:stream";
import { RandomAccessReader, fromRandomAccessReaderPromise, openPromise } from "yauzl";

class FileRangeReader extends RandomAccessReader {
  constructor(private readonly handle: FileHandle) {
    super();
  }
  _readStreamForRange(start: number, end: number): Readable {
    const handle = this.handle;
    return Readable.from(
      (async function* () {
        let position = start;
        while (position < end) {
          const bytes = Buffer.alloc(Math.min(65536, end - position));
          const { bytesRead } = await handle.read(bytes, 0, bytes.length, position);
          if (!bytesRead) throw new Error("来源压缩包提前结束");
          position += bytesRead;
          yield bytes.subarray(0, bytesRead);
        }
      })()
    );
  }
  close(callback: (error: Error | null) => void): void {
    this.handle.close().then(() => callback(null), callback);
  }
}

/** SDOCX may append a sized S-Pen summary after EOCD; entry bytes are never rewritten. */
export async function openImportArchive(path: string, sourceName = path) {
  try {
    return await openPromise(path, { autoClose: false });
  } catch (error) {
    if (!/\.sdocx$/i.test(sourceName)) throw error;
    const handle = await open(path, "r");
    try {
      const size = (await handle.stat()).size,
        length = Math.min(size, 131_136),
        tail = Buffer.alloc(length),
        offset = size - length;
      await handle.read(tail, 0, length, offset);
      const marker = Buffer.from("Document for S-Pen SDK");
      for (let at = tail.length - 22; at >= 0; at--) {
        if (tail.readUInt32LE(at) !== 0x06054b50) continue;
        const zipEnd = at + 22 + tail.readUInt16LE(at + 20),
          footer = tail.subarray(zipEnd);
        if (
          footer.length < marker.length + 6 ||
          footer.length > 65537 ||
          footer.readUInt16LE(0) !== footer.length - 2 ||
          !footer.subarray(-marker.length).equals(marker)
        )
          continue;
        if (
          tail.readUInt16LE(at + 4) !== 0 ||
          tail.readUInt16LE(at + 6) !== 0 ||
          tail.readUInt32LE(at + 12) + tail.readUInt32LE(at + 16) !== offset + at
        )
          continue;
        return await fromRandomAccessReaderPromise(new FileRangeReader(handle), offset + zipEnd, {
          autoClose: false,
        });
      }
      throw error;
    } catch (failure) {
      await handle.close();
      throw failure;
    }
  }
}
