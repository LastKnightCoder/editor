import { onlineAudioRef } from "@/types/online-audio";
import { onlineVideoRef } from "@/types/online-video";
import type { MediaNoteKind } from "@/types/media-note";

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonicalValue(item)])
    );
  }
  return value;
}

export function mediaSourceFingerprint(kind: MediaNoteKind, input: object): string {
  const meta = input as Record<string, unknown>;
  const type = String(meta.type ?? "");
  const ref =
    type === "local"
      ? { filePath: meta.filePath }
      : type === "remote"
        ? { url: meta.url }
        : type === "recording"
          ? { resourcePath: meta.resourcePath }
          : kind === "video"
            ? onlineVideoRef(meta)
            : onlineAudioRef(meta);
  return JSON.stringify([kind, type, canonicalValue(ref)]);
}

export function mediaSourceTitle(input: object): string {
  const meta = input as Record<string, unknown>;
  if (typeof meta.title === "string" && meta.title.trim()) return meta.title.trim();
  const filePath = typeof meta.filePath === "string" ? meta.filePath.trim() : "";
  const source = filePath || meta.url;
  if (typeof source !== "string") return "";
  const name = source.split(/[?#]/)[0].split(/[\\/]/).pop() ?? "";
  return filePath ? name.replace(/\.[^.]+$/, "") : name;
}
