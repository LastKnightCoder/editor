import { copyFile, mkdir } from "node:fs/promises";
const generated = new URL("./generated/", import.meta.url);
await mkdir(generated, { recursive: true });
await copyFile(
  new URL("../../plugins/tau-plugin-template/build.mjs", import.meta.url),
  new URL("plugin-build.mjs", generated)
);
await import(new URL("plugin-build.mjs", generated).href);
