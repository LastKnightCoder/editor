import { AgentHostServiceRegistry } from "@tau/plugins/agent-host";
import { AgentProtocolError } from "@tau/plugins/agent-protocol";
import { executePluginCompiler } from "./plugin-compilers";
import { nativeRuntimeJson } from "../modules/agent-runtime/json";
import { AgentBlobStore, createAgentBlobHost } from "./agent-blobs";
import PathUtil from "../utils/PathUtil";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { parseAgentBlobReference, type AgentBlobReference } from "@tau/plugins/agent-blobs";
import { runtimeRecord, runtimeString } from "../modules/agent-runtime/validation";
import YtDlpService from "../utils/YtDlpService";
import { BrowserWindow, dialog, webContents } from "electron";
import { publicationGitService } from "./publication-git-service";
import type { GitSnapshotRequest } from "@tau/plugins";
import { agentRendererServices } from "./agent-renderer-services";
import { parseAgentPluginServiceRef } from "@tau/plugins/agent-plugin-services";

let sharedBlobs: AgentBlobStore | undefined;

export function createApplicationAgentServices(owner: {
  isDestroyed(): boolean;
}): AgentHostServiceRegistry {
  sharedBlobs ??= new AgentBlobStore(
    join(PathUtil.getAppDir(), "agent-runtime", "blobs", randomUUID())
  );
  const { services, store: blobs } = createAgentBlobHost(sharedBlobs);
  const contents = webContents.getAllWebContents().find(candidate => candidate === owner);
  services.register(
    { domain: "tau.plugins.services", method: "call", payloadVersion: { major: 1, minor: 0 } },
    (payload, context) => {
      const input = runtimeRecord(payload, "插件服务调用");
      const reference = parseAgentPluginServiceRef(input.reference);
      return agentRendererServices.call(
        contents,
        {
          domain: "tau.plugins.services",
          method: "call",
          payloadVersion: { major: 1, minor: 0 },
          payload,
        },
        context,
        { workspaceId: reference.workspaceId }
      );
    }
  );
  for (const method of ["deserialize", "serialize", "render"] as const) {
    services.register(
      { domain: "tau.markdown", method, payloadVersion: { major: 1, minor: 0 } },
      (payload, context) =>
        agentRendererServices.call(
          contents,
          {
            domain: "tau.markdown",
            method,
            payloadVersion: { major: 1, minor: 0 },
            payload,
          },
          context
        )
    );
  }
  const publicationOwner = () => {
    if (!contents || owner.isDestroyed() || contents.isDestroyed())
      throw new AgentProtocolError("CLIENT_UNAVAILABLE", "当前会话没有可用的发布快照客户端");
    return contents;
  };
  services.register(
    { domain: "tau.git", method: "selectCacheDirectory", payloadVersion: { major: 1, minor: 0 } },
    async (_input, context) => {
      const window = BrowserWindow.fromWebContents(publicationOwner());
      if (!window) throw new AgentProtocolError("WINDOW_CLOSED", "选择目录需要会话所属的应用窗口");
      const selected = await dialog.showOpenDialog(window, {
        properties: ["openDirectory", "createDirectory"],
      });
      context.signal.throwIfAborted();
      if (selected.canceled || !selected.filePaths[0]) return null;
      return nativeRuntimeJson(
        await publicationGitService.registerDirectory(selected.filePaths[0])
      );
    }
  );
  services.register(
    { domain: "tau.git", method: "publishSnapshot", payloadVersion: { major: 1, minor: 0 } },
    async (input, context) => {
      const value = runtimeRecord(input, "Git 发布");
      const author = runtimeRecord(value.author, "Git 提交者");
      const authentication = runtimeRecord(value.authentication, "Git 认证");
      if (
        typeof authentication.username !== "string" ||
        typeof authentication.password !== "string"
      )
        throw new AgentProtocolError(
          "INVALID_ARGUMENT",
          "Git 认证需要 username 与 password 字符串"
        );
      const request: GitSnapshotRequest = {
        publicationId: runtimeString(value.publicationId, "发布快照"),
        remote: runtimeString(value.remote, "Git 远端"),
        branch: runtimeString(value.branch, "Git 分支"),
        author: {
          name: runtimeString(author.name, "提交者名称"),
          email: runtimeString(author.email, "提交者邮件"),
        },
        authentication: { username: authentication.username, password: authentication.password },
        ...(value.cacheId === undefined
          ? {}
          : { cacheId: runtimeString(value.cacheId, "缓存目录") }),
      };
      const ownerId = publicationOwner().id;
      const cancel = () => publicationGitService.cancel(ownerId, request.publicationId);
      context.signal.addEventListener("abort", cancel, { once: true });
      try {
        context.signal.throwIfAborted();
        await publicationGitService.publish(ownerId, request);
        return null;
      } finally {
        context.signal.removeEventListener("abort", cancel);
      }
    }
  );
  for (const method of ["probe", "getCaptions"] as const) {
    services.register(
      { domain: "tau.videoExtractor", method, payloadVersion: { major: 1, minor: 0 } },
      async (input, context) => {
        const value = runtimeRecord(input, "视频解析");
        const url = runtimeString(value.url, "视频地址");
        if (value.proxy !== undefined && typeof value.proxy !== "string")
          throw new AgentProtocolError("INVALID_ARGUMENT", "视频代理必须是字符串");
        return nativeRuntimeJson(
          method === "probe"
            ? await YtDlpService.probe(url, value.proxy, context.signal)
            : await YtDlpService.getCaptions(url, value.proxy, context.signal)
        );
      }
    );
  }
  services.register(
    { domain: "tau.compiler", method: "tailwind.compile", payloadVersion: { major: 1, minor: 0 } },
    async (value, context) => {
      if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        typeof value.source !== "string"
      )
        throw new AgentProtocolError("INVALID_ARGUMENT", "Tailwind 编译需要 source 字符串");
      const language = value.language ?? "tsx";
      if (language !== "html" && language !== "tsx" && language !== "jsx")
        throw new AgentProtocolError("INVALID_ARGUMENT", "Tailwind 源语言无效");
      return nativeRuntimeJson(
        await executePluginCompiler(
          { kind: "tailwind", source: value.source, language },
          context.signal,
          () => {}
        )
      );
    }
  );
  services.register(
    { domain: "tau.compiler", method: "ffmpeg.run", payloadVersion: { major: 1, minor: 0 } },
    async (input, context) => {
      const value = runtimeRecord(input, "媒体转换");
      if (
        !Array.isArray(value.files) ||
        !Array.isArray(value.args) ||
        !Array.isArray(value.outputs)
      )
        throw new AgentProtocolError("INVALID_ARGUMENT", "媒体转换需要 files、args 和 outputs");
      const inputs = value.files.map(file => {
        const current = runtimeRecord(file, "媒体输入");
        return {
          name: runtimeString(current.name, "任务文件名"),
          blob: parseAgentBlobReference(current.blob),
        };
      });
      const args = value.args.map(arg => {
        if (typeof arg !== "string")
          throw new AgentProtocolError("INVALID_ARGUMENT", "媒体参数必须是字符串");
        return arg;
      });
      const outputs = value.outputs.map(output => {
        const current = runtimeRecord(output, "媒体输出");
        return {
          name: runtimeString(current.name, "输出文件名"),
          mimeType: runtimeString(current.mimeType, "输出类型"),
        };
      });
      const files = [];
      for (const file of inputs) {
        context.signal.throwIfAborted();
        files.push({ name: file.name, bytes: await blobs.readBytes(file.blob, context) });
      }
      const result = runtimeRecord(
        await executePluginCompiler(
          { kind: "ffmpeg", files, args, outputs },
          context.signal,
          time => {
            if (!context.signal.aborted)
              void context
                .report({
                  domain: "tau.compiler",
                  method: "ffmpeg.progress",
                  payloadVersion: { major: 1, minor: 0 },
                  payload: { time },
                })
                .catch(error => {
                  if (!context.signal.aborted) console.warn("Agent 媒体进度投递失败", error);
                });
          }
        ),
        "媒体转换结果"
      );
      if (!Array.isArray(result.files) || typeof result.log !== "string")
        throw new AgentProtocolError("INVALID_COMPILE_RESULT", "媒体转换结果无效", "unknown");
      const published: AgentBlobReference[] = [];
      try {
        const converted = [];
        for (const output of result.files) {
          context.signal.throwIfAborted();
          const file = runtimeRecord(output, "媒体输出文件");
          if (!(file.bytes instanceof Uint8Array))
            throw new AgentProtocolError(
              "INVALID_COMPILE_RESULT",
              "媒体输出缺少实际字节",
              "unknown"
            );
          const name = runtimeString(file.name, "媒体输出文件名");
          const blob = await blobs.putBytes(
            file.bytes,
            { name, type: runtimeString(file.mimeType, "媒体输出类型"), lastModified: Date.now() },
            context
          );
          published.push(blob);
          converted.push({ name, blob });
        }
        context.signal.throwIfAborted();
        return nativeRuntimeJson({ files: converted, log: result.log });
      } catch (error) {
        await Promise.allSettled(
          published.map(reference => blobs.invoke("release", { reference }, context))
        );
        throw error;
      }
    }
  );
  return services;
}
