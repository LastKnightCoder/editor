import type { AgentOperation, AgentSessionContext } from "./agent";
import type { AgentHostServices, AgentBoundHostServices } from "./agent-services";
import type {
  AgentBlobReference,
  AgentBlobHandle,
  AgentBlobOptions,
  AgentBlobScope,
  AgentBlobServices,
} from "./agent-blobs";
import { parseAgentBlobReference } from "./agent-blobs";
import { AgentProtocolError, agentJson } from "./agent-protocol";
import type { Disposable, JsonValue } from "./contract";

const operation = (method: string, payload: JsonValue): AgentOperation => ({
  domain: "tau.blobs",
  method,
  payloadVersion: { major: 1, minor: 0 },
  payload,
});
function object(value: JsonValue): Record<string, JsonValue> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AgentProtocolError("INVALID_BLOB_RESULT", "宿主二进制资源结果无效", "unknown");
  return value;
}
function encode(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let index = 0; index < bytes.length; index += 8192)
    parts.push(String.fromCharCode(...bytes.subarray(index, index + 8192)));
  return btoa(parts.join(""));
}
function decode(data: string): Uint8Array {
  const text = atob(data);
  return Uint8Array.from(text, character => character.charCodeAt(0));
}

/** 只传输显式资源引用；toBlob 返回包含真实字节的原生 Blob/File。 */
export function createAgentBlobServices(
  host: AgentHostServices,
  cleanup: (operation: AgentOperation) => Promise<JsonValue>
): AgentBlobServices & Disposable {
  const handles = new Map<string, AgentBlobHandle>();
  const closing = new Set<string>();
  let closed = false;
  const active = () => {
    if (closed) throw new AgentProtocolError("RESOURCE_SCOPE_CLOSED", "二进制资源客户端已关闭");
  };
  const create = (
    reference: AgentBlobReference,
    bound: AgentBoundHostServices
  ): AgentBlobHandle => {
    const previous = handles.get(reference.leaseId);
    if (previous) {
      if (closing.has(reference.leaseId))
        throw new AgentProtocolError("RESOURCE_RELEASED", "资源租约正在释放");
      if (JSON.stringify(previous.reference) !== JSON.stringify(reference))
        throw new AgentProtocolError("INVALID_BLOB_REFERENCE", "资源租约描述不一致");
      return previous;
    }
    let disposed = false;
    let releasing: Promise<void> | undefined;
    const lifetime = new AbortController();
    const check = () => {
      active();
      if (disposed) throw new AgentProtocolError("RESOURCE_RELEASED", "二进制资源已释放");
    };
    const handle: AgentBlobHandle = {
      reference,
      stream(options?: AgentBlobOptions) {
        check();
        let offset = 0;
        let finished = false;
        const reading = new AbortController();
        const signal = AbortSignal.any([
          lifetime.signal,
          reading.signal,
          ...(options?.signal ? [options.signal] : []),
        ]);
        let abort: (() => void) | undefined;
        const finish = () => {
          finished = true;
          if (abort) signal.removeEventListener("abort", abort);
        };
        return new ReadableStream<Uint8Array>(
          {
            start(controller) {
              abort = () => {
                finish();
                controller.error(signal.reason);
              };
              if (signal.aborted) abort();
              else signal.addEventListener("abort", abort, { once: true });
            },
            async pull(controller) {
              if (finished) return;
              try {
                check();
                signal.throwIfAborted();
                if (offset >= reference.size) {
                  finish();
                  controller.close();
                  return;
                }
                const value = object(
                  await bound.request(operation("read", agentJson({ reference, offset })), {
                    signal,
                  })
                );
                if (
                  value.offset !== offset ||
                  typeof value.data !== "string" ||
                  !Number.isSafeInteger(value.nextOffset) ||
                  (value.nextOffset as number) <= offset ||
                  (value.nextOffset as number) > reference.size
                )
                  throw new AgentProtocolError(
                    "INVALID_BLOB_CHUNK",
                    "宿主返回的数据块位置不一致",
                    "unknown"
                  );
                const bytes = decode(value.data);
                if (bytes.length !== (value.nextOffset as number) - offset)
                  throw new AgentProtocolError(
                    "INVALID_BLOB_CHUNK",
                    "宿主数据块长度不一致",
                    "unknown"
                  );
                check();
                signal.throwIfAborted();
                offset = value.nextOffset as number;
                controller.enqueue(bytes);
                if (offset === reference.size) {
                  finish();
                  controller.close();
                }
              } catch (error) {
                finish();
                controller.error(error);
              }
            },
            cancel(reason) {
              finish();
              reading.abort(reason);
            },
          },
          { highWaterMark: 0 }
        );
      },
      async toBlob(options?: AgentBlobOptions) {
        check();
        const bytes = new Uint8Array(reference.size);
        const reader = handle.stream(options).getReader();
        let offset = 0;
        try {
          while (true) {
            const next = await reader.read();
            if (next.done) break;
            bytes.set(next.value, offset);
            offset += next.value.length;
          }
        } finally {
          reader.releaseLock();
        }
        if (offset !== reference.size)
          throw new AgentProtocolError("INVALID_BLOB_CHUNK", "二进制资源长度不完整", "unknown");
        check();
        options?.signal?.throwIfAborted();
        if (reference.name !== undefined)
          return new File([bytes.buffer], reference.name, {
            type: reference.type,
            lastModified: reference.lastModified,
          });
        return new Blob([bytes.buffer], { type: reference.type });
      },
      async retain(options?: AgentBlobOptions) {
        check();
        const signal = AbortSignal.any([
          lifetime.signal,
          ...(options?.signal ? [options.signal] : []),
        ]);
        const next = parseAgentBlobReference(
          await bound.request(operation("retain", agentJson({ reference })), { signal })
        );
        return adopt(next, bound, { signal });
      },
      dispose() {
        disposed = true;
        lifetime.abort(new AgentProtocolError("RESOURCE_RELEASED", "二进制资源已释放"));
        closing.add(reference.leaseId);
        releasing ??= cleanup(operation("release", agentJson({ reference })))
          .then(() => {
            handles.delete(reference.leaseId);
            closing.delete(reference.leaseId);
          })
          .catch(error => {
            releasing = undefined;
            throw error;
          });
        return releasing;
      },
    };
    handles.set(reference.leaseId, handle);
    return handle;
  };
  const adopt = async (
    input: AgentBlobReference,
    bound: AgentBoundHostServices,
    options?: AgentBlobOptions
  ) => {
    const reference = parseAgentBlobReference(input);
    let handle: AgentBlobHandle | undefined;
    try {
      active();
      handle = create(reference, bound);
      await bound.request(operation("claim", agentJson({ reference })), options);
      active();
      return handle;
    } catch (error) {
      if (handle) await handle.dispose().catch(() => {});
      else await cleanup(operation("release", agentJson({ reference }))).catch(() => {});
      throw error;
    }
  };
  return {
    forSession(context: AgentSessionContext): AgentBlobScope {
      active();
      const bound = host.forSession(context);
      return {
        async put(blob: Blob, options?: AgentBlobOptions) {
          active();
          options?.signal?.throwIfAborted();
          const file = typeof File !== "undefined" && blob instanceof File ? blob : undefined;
          const begun = object(
            await bound.request(
              operation(
                "begin",
                agentJson({
                  size: blob.size,
                  type: blob.type,
                  ...(file ? { name: file.name, lastModified: file.lastModified } : {}),
                })
              ),
              options
            )
          );
          if (
            typeof begun.uploadId !== "string" ||
            !Number.isSafeInteger(begun.chunkSize) ||
            (begun.chunkSize as number) <= 0
          )
            throw new AgentProtocolError("INVALID_BLOB_RESULT", "上传准备结果无效", "unknown");
          const uploadId = begun.uploadId;
          const chunkSize = begun.chunkSize as number;
          let reference: AgentBlobReference | undefined;
          try {
            for (let offset = 0; offset < blob.size; offset += chunkSize) {
              active();
              options?.signal?.throwIfAborted();
              const bytes = new Uint8Array(
                await blob.slice(offset, offset + chunkSize).arrayBuffer()
              );
              const value = object(
                await bound.request(
                  operation("append", { uploadId, offset, data: encode(bytes) }),
                  options
                )
              );
              if (value.offset !== offset + bytes.length)
                throw new AgentProtocolError(
                  "INVALID_BLOB_RESULT",
                  "宿主上传进度不一致",
                  "unknown"
                );
            }
            reference = parseAgentBlobReference(
              await bound.request(operation("seal", { uploadId }), options)
            );
            return await adopt(reference, bound, options);
          } catch (error) {
            await cleanup(
              reference
                ? operation("release", agentJson({ reference }))
                : operation("cancel", { uploadId })
            ).catch(() => {});
            throw error;
          }
        },
        adopt: (reference, options) => adopt(reference, bound, options),
        async retain(reference, options) {
          active();
          const next = parseAgentBlobReference(
            await bound.request(
              operation("retain", agentJson({ reference: parseAgentBlobReference(reference) })),
              options
            )
          );
          return adopt(next, bound, options);
        },
      };
    },
    async dispose() {
      closed = true;
      const results = await Promise.allSettled(
        [...handles.values()].map(handle => handle.dispose())
      );
      const errors = results
        .filter(result => result.status === "rejected")
        .map(result => result.reason);
      if (errors.length) throw new AggregateError(errors, "二进制资源客户端清理失败");
    },
  };
}
