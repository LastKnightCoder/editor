import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  existsSync,
  cpSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseInstallRequest, text, object, resourceKinds } from "./model";
import type { PackageSource } from "@earendil-works/pi-coding-agent";

const requestFile = resolve(text(process.argv[2]));
const input = object(JSON.parse(readFileSync(requestFile, "utf8")));
const root = text(input.root),
  library = text(input.library);
if (requestFile !== resolve(root, "request.json")) throw new Error("安装请求文件不属于本次任务");
unlinkSync(requestFile);
const publish = (name: string, value: unknown) => {
  const temporary = join(root, name + ".tmp");
  writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
  renameSync(temporary, join(root, name));
};
try {
  const request = parseInstallRequest(input.request);
  const sdk = (await import(
    pathToFileURL(library).href
  )) as typeof import("@earendil-works/pi-coding-agent");
  const cwd = join(root, "project"),
    agentDir = join(root, "agent");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  const source = typeof request.spec === "string" ? request.spec : request.spec.source;
  const local = resolve(request.cwd ?? process.cwd(), source);
  const normalized = existsSync(local) ? join(root, "local-package") : source;
  if (normalized !== source) cpSync(local, normalized, { recursive: true, dereference: true });
  const spec =
    typeof request.spec === "string" ? normalized : { ...request.spec, source: normalized };
  const settings = sdk.SettingsManager.inMemory({
    packages: [spec as PackageSource],
    ...(request.npmCommand ? { npmCommand: request.npmCommand } : {}),
  });
  const manager = new sdk.DefaultPackageManager({ cwd, agentDir, settingsManager: settings });
  manager.setProgressCallback(event => publish("progress.json", event));
  await manager.install(normalized);
  const resolved = await manager.resolve(() => Promise.resolve("error"));
  if (resolved.installFailures?.length)
    throw new Error(resolved.installFailures.map(failure => failure.message).join("\n"));
  const selected = Object.fromEntries(
    resourceKinds.map(kind => [
      kind,
      resolved[kind].filter(
        resource => resource.enabled && resource.metadata.source === normalized
      ),
    ])
  ) as Pick<typeof resolved, (typeof resourceKinds)[number]>;
  const resources = Object.fromEntries(
    resourceKinds.map(kind => [kind, selected[kind].map(resource => resource.path)])
  );
  const packageRoots = [
    ...new Set(
      resourceKinds.flatMap(kind =>
        selected[kind].flatMap(resource =>
          resource.metadata.packageRoot ? [resource.metadata.packageRoot] : []
        )
      )
    ),
  ];
  const packageInfo = packageRoots
    .flatMap(path => {
      try {
        return [object(JSON.parse(readFileSync(join(path, "package.json"), "utf8")))];
      } catch {
        return [];
      }
    })
    .map(value => ({
      name: typeof value.name === "string" ? value.name : "",
      version: typeof value.version === "string" ? value.version : "",
    }));
  publish("result.json", { ok: true, value: { resources, packageRoots, packageInfo } });
} catch (error) {
  publish("result.json", {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  });
  process.exitCode = 1;
}
