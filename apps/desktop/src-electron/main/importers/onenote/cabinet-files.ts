import { closeSync, openSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ByteData } from "./vendor/onestore/byte-data";
import {
  cabinetFolderFrames,
  DEFAULT_CABINET_LIMITS,
  readCabinetLayout,
} from "./vendor/cabinet/cabinet";
import { OneNoteFormatError } from "./vendor/errors";

export interface CabinetFile {
  name: string;
  disk: string;
  index: number;
}

/** Cabinet output stays on the selected session's private disk; names never become disk paths. */
export function extractCabinetFiles(
  data: ByteData,
  outputDirectory: string,
  checkpoint: () => void,
  wanted: (name: string) => boolean = name => /\.one$/i.test(name)
): CabinetFile[] {
  const { folders, files, dataReserve } = readCabinetLayout(data, DEFAULT_CABINET_LIMITS),
    results: CabinetFile[] = [];
  const selected = files
    .map((file, index) => ({ ...file, index }))
    .filter(file => wanted(file.name));
  for (const file of selected) {
    if (file.folderIndex >= folders.length)
      throw new OneNoteFormatError(
        "ONENOTE_CAB_FOLDER",
        "A Cabinet entry requires a missing or continued folder."
      );
    if (/^[\\/]|^[a-z]:/i.test(file.name) || file.name.split(/[\\/]/).includes(".."))
      throw new OneNoteFormatError("ONENOTE_CAB_PATH", "Cabinet entry contains an unsafe path.");
  }
  for (const [folderIndex, folder] of folders.entries()) {
    const entries = selected
      .filter(file => file.folderIndex === folderIndex)
      .sort((a, b) => a.folderOffset - b.folderOffset || a.index - b.index);
    if (!entries.length) continue;
    let previousEnd = 0;
    for (const entry of entries) {
      if (entry.length && entry.folderOffset < previousEnd)
        throw new OneNoteFormatError(
          "ONENOTE_CAB_OVERLAP",
          "Overlapping Cabinet entries cannot be extracted safely."
        );
      previousEnd = entry.folderOffset + entry.length;
    }
    const targets = entries.map(entry => ({
      ...entry,
      disk: join(
        outputDirectory,
        randomUUID() + (entry.name.match(/\.[a-z0-9]{1,12}$/i)?.[0] ?? ".bin")
      ),
    }));
    let current = 0,
      cursor = 0,
      fd: number | undefined;
    const finishEmpty = () => {
      while (current < targets.length && targets[current].length === 0) {
        const target = targets[current++];
        const empty = openSync(target.disk, "wx");
        closeSync(empty);
        results.push({ name: target.name, disk: target.disk, index: target.index });
      }
    };
    finishEmpty();
    const required = Math.max(...targets.map(entry => entry.folderOffset + entry.length));
    try {
      for (const frame of cabinetFolderFrames(data, folder, dataReserve, required, checkpoint)) {
        checkpoint();
        const end = cursor + frame.length;
        while (current < targets.length) {
          const target = targets[current],
            start = Math.max(cursor, target.folderOffset),
            stop = Math.min(end, target.folderOffset + target.length);
          if (stop > start) {
            fd ??= openSync(target.disk, "wx");
            let offset = start - cursor,
              remaining = stop - start;
            while (remaining) {
              const written = writeSync(fd, frame, offset, remaining);
              if (!written) throw new Error("Cabinet output could not be written");
              offset += written;
              remaining -= written;
            }
          }
          if (target.folderOffset + target.length > end) break;
          if (fd !== undefined) {
            closeSync(fd);
            fd = undefined;
          }
          results.push({ name: target.name, disk: target.disk, index: target.index });
          current++;
          finishEmpty();
        }
        cursor = end;
      }
      if (current !== targets.length)
        throw new OneNoteFormatError(
          "ONENOTE_CAB_ENTRY_RANGE",
          "Cabinet output ended before a selected entry."
        );
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  return results.sort((a, b) => a.index - b.index);
}
