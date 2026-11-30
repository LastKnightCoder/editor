import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { AgentRuntimeIdentity } from "@tau/plugins/agent";
import type { LLMProviderSetting } from "@tau/ai/models";
import type { Disposable } from "@tau/plugins";
import { hostProviderApiKey } from "../pi-session-host-core";
import { nativeRuntimeJson } from "./json";

export interface NativeProviderResources extends Disposable {
  readonly extensionPath: string;
}

const snapshotVariable = "TAU_AGENT_NATIVE_MODEL_SNAPSHOT_V1";
const bootstrapVariable = "TAU_AGENT_NATIVE_MODEL_EXTENSION_V1";
const ownerMarker = "tau.agent.native-model-owner.v1";
const dispatcher = `import { pathToFileURL } from "node:url";
export default async function(pi) {
  const file = process.env.${bootstrapVariable};
  if (file) await (await import(pathToFileURL(file).href)).default(pi);
}
`;
const bootstrap = `import { readFileSync } from "node:fs";
export default function(pi) {
  const file = process.env.${snapshotVariable};
  if (!file) throw new Error("Native model snapshot is unavailable");
  const snapshot = JSON.parse(readFileSync(file, "utf8"));
  if (snapshot.version !== 1) throw new Error("Unsupported native model snapshot");
  if (process[Symbol.for(${JSON.stringify(ownerMarker)})] === snapshot.owner) return;
  for (const provider of snapshot.providers) pi.registerProvider(provider.id, provider.config);
}
`;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

function publishCode(file: string, contents: string): void {
  const validate = () => {
    if (readFileSync(file, "utf8") !== contents) throw new Error("原生模型引导文件摘要不一致");
  };
  if (existsSync(file)) {
    validate();
    return;
  }
  const staged = join(dirname(file), ".tau-native-model-" + randomUUID() + ".tmp");
  try {
    writeFileSync(staged, contents, { flag: "wx", mode: 0o600 });
    try {
      renameSync(staged, file);
    } catch (error) {
      if (!existsSync(file)) throw error;
      validate();
    }
  } finally {
    if (existsSync(staged)) unlinkSync(staged);
  }
}

/** 原生派生进程从真实扩展文件恢复应用提供方，不写共享 models.json 或覆盖父会话的注册。 */
export function createNativeProviderResources(
  agentDir: string,
  identity: AgentRuntimeIdentity,
  providers: readonly LLMProviderSetting[],
  models: Pick<ModelRuntime, "getModels">
): NativeProviderResources | undefined {
  if (!providers.length) return;
  const directory = join(agentDir, ".tau-runtime-models");
  mkdirSync(directory, { recursive: true });
  const bootstrapPath = join(directory, "bootstrap-" + digest(bootstrap) + ".mjs");
  const ambient = join(agentDir, "extensions");
  mkdirSync(ambient, { recursive: true });
  const extensionPath = join(ambient, "tau-native-providers-v1.ts");
  for (const [file, contents] of [
    [bootstrapPath, bootstrap],
    [extensionPath, dispatcher],
  ]) {
    publishCode(file, contents);
  }
  const owned = new Map<string, { previous: string | undefined; current: string }>();
  const marker = Symbol.for(ownerMarker);
  const owner = digest(JSON.stringify(identity));
  const previousOwner = Reflect.get(process, marker);
  let marked = false;
  const set = (name: string, current: string) => {
    const existing = owned.get(name);
    owned.set(name, { previous: existing ? existing.previous : process.env[name], current });
    process.env[name] = current;
  };
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (marked && Reflect.get(process, marker) === owner) {
      if (previousOwner === undefined) Reflect.deleteProperty(process, marker);
      else Reflect.set(process, marker, previousOwner);
    }
    for (const [name, value] of owned) {
      if (process.env[name] !== value.current) continue;
      if (value.previous === undefined) delete process.env[name];
      else process.env[name] = value.previous;
    }
  };
  try {
    const captured = [...new Map(providers.map(provider => [provider.id, provider])).values()].map(
      provider => {
        const variable =
          "TAU_AGENT_NATIVE_AUTH_" + digest(JSON.stringify([identity, provider.id])).toUpperCase();
        set(variable, hostProviderApiKey(provider));
        return {
          id: provider.id,
          config: {
            name: provider.name,
            baseUrl: provider.baseUrl,
            api: provider.api,
            apiKey: "${" + variable + "}",
            models: nativeRuntimeJson(models.getModels(provider.id)),
          },
        };
      }
    );
    const file = join(directory, digest(JSON.stringify(identity)) + ".json");
    // 派生进程可能在父会话结束后才导入；快照不可覆盖，不在父会话退出时删除。
    writeFileSync(
      file,
      JSON.stringify({ version: 1, owner, rootPid: process.pid, providers: captured }),
      {
        flag: "wx",
        mode: 0o600,
      }
    );
    set(snapshotVariable, file);
    set(bootstrapVariable, bootstrapPath);
    if (!Reflect.set(process, marker, owner)) throw new Error("无法登记当前原生模型作用域");
    marked = true;
    return { extensionPath, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
