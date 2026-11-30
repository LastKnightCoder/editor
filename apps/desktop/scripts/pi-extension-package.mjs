import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const directory = resolve(import.meta.dirname, "../../../plugins/tau-plugin-pi-extensions");
const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));

export const piExtensionPackage = {
  directory,
  archive: join(directory, "dist", `${manifest.id}-${manifest.version}.zip`),
  minimumHostVersion: manifest.targets.desktop.minAppVersion,
};
