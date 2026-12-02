import { createRequire } from "node:module";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const argument = name => {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
};
const directory = resolve(argument("--directory") ?? join(root, "output/local-replica-relay"));
const port = Number(argument("--port") ?? 0);
if (!Number.isSafeInteger(port) || port < 0 || port > 65535)
  throw new Error("Port must be between 0 and 65535");
mkdirSync(directory, { recursive: true });
const output = join(root, "output/replica-e2e");
mkdirSync(output, { recursive: true });
if (!existsSync(join(output, "node_modules")))
  symlinkSync(
    join(root, "apps/desktop/node_modules"),
    join(output, "node_modules"),
    process.platform === "win32" ? "junction" : "dir"
  );
const require = createRequire(join(root, "apps/desktop/package.json")),
  { build } = require("esbuild");
const file = join(output, "standalone-relay.mjs"),
  relayModule = join(
    root,
    "apps/desktop/src-electron/main/modules/database-replication/local-relay.ts"
  );
await build({
  stdin: {
    contents: `
import {startLocalReplicaRelay} from ${JSON.stringify(relayModule)};
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
const privateFile=${JSON.stringify(join(directory, "connection.json"))};
const previous=existsSync(privateFile)?JSON.parse(readFileSync(privateFile,'utf8')):undefined;
const relay=await startLocalReplicaRelay({database:${JSON.stringify(join(directory, "objects.db"))},port:${port},token:previous?.token});
writeFileSync(privateFile,JSON.stringify({url:relay.url,token:relay.token}),{mode:0o600});
console.log('Local replica relay: '+relay.url);
console.log('Private connection file: '+privateFile);
let closing=false;
const close=()=>{if(closing)return;closing=true;void relay.close().then(()=>process.exit(0)).catch(error=>{console.error(error instanceof Error?error.message:String(error));process.exit(1);});};
process.on('SIGINT',close);process.on('SIGTERM',close);
`,
    resolveDir: root,
    sourcefile: "standalone-relay.ts",
  },
  outfile: file,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  alias: { "@tau/db-schema": join(root, "packages/db-schema") },
  external: ["better-sqlite3", "ws"],
});
await import(pathToFileURL(file).href);
