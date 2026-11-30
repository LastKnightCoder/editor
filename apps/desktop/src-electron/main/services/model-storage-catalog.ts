import { EMBEDDING_MODELS } from "../modules/local-inference/model-registry";
import type { ModelStorageKind } from "@/commands/contracts/model-storage";
import { MODEL_CONFIG } from "./transcription-models";
import { qwenAssets } from "./qwen/assets";

export interface StoredModel {
  name: string;
  files: string[];
  marker?: { file: string; bytes: number };
}

export function storedModels(kind: ModelStorageKind): StoredModel[] {
  if (kind === "embedding")
    return Object.values(EMBEDDING_MODELS).map(entry => ({
      name: entry.name,
      files: [entry.file],
    }));
  return [
    ...Object.entries(MODEL_CONFIG).map(([name, entry]) => ({
      name,
      files: [entry.markerFile ?? "model.bin"],
    })),
    ...qwenAssets.map(entry => ({
      name: entry.name,
      files: entry.files,
      marker: { file: entry.marker, bytes: entry.bytes },
    })),
  ];
}
