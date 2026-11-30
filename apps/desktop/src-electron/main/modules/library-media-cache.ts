import { join } from "node:path";
import { libraryRegistry } from "../services/library-storage/host";
import { VibeLearningMediaCache } from "./vibe-learning-media-cache";

const caches = new Map<string, VibeLearningMediaCache>();
export function libraryMediaCache(databaseName: string): VibeLearningMediaCache {
  const location = libraryRegistry.location(databaseName);
  let cache = caches.get(location.locationId);
  if (!cache) {
    cache = new VibeLearningMediaCache({
      rootDir: join(location.root, "cache", "vibe-learning-media"),
    });
    caches.set(location.locationId, cache);
  }
  return cache;
}
