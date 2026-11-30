import os from "node:os";
import type { LibraryResourceContext } from "@tau/shared/resource-path";
import type { LibraryLocation } from "@/commands/contracts/library-storage";

export const resourceContextForLocation = (location: LibraryLocation): LibraryResourceContext => ({
  directory: location.root,
  home: os.homedir(),
  locationId: location.locationId,
  historicalDirectories: location.historicalRoots,
});
