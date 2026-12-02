import {
  readChunkManifest,
  rootPayload,
  MANIFEST_BYTES,
  type ChunkManifest,
} from "../chunked-storage";
import { canonicalJson } from "./value";

export const RESOURCE_REFERENCE_PREFIX = "tau-resource:";
export function resourceReferenceId(reference: string): string {
  const id = reference.slice(RESOURCE_REFERENCE_PREFIX.length);
  if (!reference.startsWith(RESOURCE_REFERENCE_PREFIX) || !/^[a-f0-9]{64}$/.test(id))
    throw new Error("资料库资源身份无效");
  return id;
}

/** 资源身份按分片长度和摘要决定，名称与本机路径不参与共同材料。 */
export function readResourceManifest(
  input: unknown,
  digest: (bytes: Uint8Array) => string
): ChunkManifest {
  const manifest = readChunkManifest(input);
  if (
    manifest.name !== "resource" ||
    new TextEncoder().encode(canonicalJson(input)).length > MANIFEST_BYTES ||
    canonicalJson(input) !== canonicalJson(manifest) ||
    digest(rootPayload(manifest)) !== manifest.rootHash
  )
    throw new Error("资料库资源清单身份或摘要无效");
  return manifest;
}
