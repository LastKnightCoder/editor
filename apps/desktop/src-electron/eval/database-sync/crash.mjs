import { realpathSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, sep } from "node:path";
import { Replica } from "./replica.ts";

const [, , file, mode, input] = process.argv;
const path = realpathSync(file);
if (
  !path.startsWith(realpathSync(tmpdir()) + sep) ||
  !basename(dirname(path)).startsWith("tau-generic-db-spike-") ||
  dirname(realpathSync(input)) !== dirname(path)
)
  throw new Error("Crash probe only accepts its temporary fixtures");
const replica = new Replica(path, {
  device: mode === "source" ? "a" : "b",
  library: "shared-library",
});
if (mode === "source") {
  replica.hooks.beforeLocalCommit = () => process.exit(73);
  replica.write(db => db.exec(readFileSync(input, "utf8")));
} else if (mode === "receiver") {
  replica.hooks.beforeApplyCommit = () => process.exit(74);
  replica.receive(readFileSync(input));
} else throw new Error("Unknown crash mode");
throw new Error("Crash injection did not execute");
