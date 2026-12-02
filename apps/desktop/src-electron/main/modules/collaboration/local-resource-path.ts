import { isAbsolute, resolve } from "node:path";
import { resolveLibraryResourcePath, type LibraryResourceContext } from "@tau/shared/resource-path";
export function localResourcePath(value: string, context: LibraryResourceContext): string | null {
  const filename = resolveLibraryResourcePath(value, context);
  return isAbsolute(filename) ? resolve(filename) : null;
}
