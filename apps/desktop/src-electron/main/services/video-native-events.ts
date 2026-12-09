import type {
  VideoNativeEvidence,
  VideoNativeError,
  VideoTrackInfo,
} from "../../../shared/video-playback-diagnostics";

export const recordObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const token = (value: unknown) =>
  typeof value === "string" && /^[A-Za-z0-9_.: -]{1,80}$/.test(value) ? value : undefined;
const number = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
function json(value: unknown): unknown {
  if (typeof value !== "string" || value.length > 32768) return;
  try {
    return JSON.parse(value);
  } catch {
    return;
  }
}

function tracks(value: unknown): VideoTrackInfo[] | undefined {
  const parsed = json(value);
  if (!Array.isArray(parsed)) return;
  return parsed
    .slice(0, 8)
    .filter(recordObject)
    .map(track => {
      const size =
        typeof track["coded size"] === "string"
          ? track["coded size"].match(/^(\d+)x(\d+)$/)
          : undefined;
      return {
        codec: token(track.codec) ?? "unknown",
        profile: token(track.profile),
        width: size ? Number(size[1]) : undefined,
        height: size ? Number(size[2]) : undefined,
      };
    });
}

function nativeError(value: unknown, at: number, depth = 0): VideoNativeError | undefined {
  if (!recordObject(value) || depth > 3) return;
  const type = token(value.errorType) ?? "NativeMediaError";
  const code = number(value.code);
  const data = recordObject(value.data) ? value.data : {};
  const children = Array.isArray(value.cause)
    ? value.cause
        .slice(0, 4)
        .map(cause => nativeError(cause, at, depth + 1))
        .filter((cause): cause is VideoNativeError => !!cause)
    : [];
  const kind: VideoNativeError["kind"] =
    type === "PipelineStatus"
      ? code === 15
        ? "unsupported"
        : [2, 9, 12, 13].includes(code ?? -1)
          ? "source"
          : code === 3
            ? "decode"
            : [8, 21].includes(code ?? -1)
              ? "render"
              : code === 23
                ? "device"
                : "unknown"
      : type === "DecoderStatus"
        ? [200, 201, 202].includes(code ?? -1)
          ? "unsupported"
          : [103, 104, 102, 205, 207].includes(code ?? -1)
            ? "decode"
            : "unknown"
        : /D3D11|D3D12|DXGI/.test(type)
          ? "device"
          : "unknown";
  const causes = children
    .flatMap(child => [{ type: child.type, code: child.code }, ...(child.causes ?? [])])
    .slice(0, 8);
  const hresult = number(data.hresult) ?? number(data.HRESULT);
  if (hresult !== undefined) causes.push({ type: "HRESULT", code: hresult });
  return {
    at,
    type,
    code,
    kind:
      kind === "unknown" ? (children.find(child => child.kind !== "unknown")?.kind ?? kind) : kind,
    hardware: /D3D11|D3D12|DXGI/.test(type) || children.some(child => child.hardware),
    causes: causes.length ? causes : undefined,
  };
}

/** 只保留媒体协议白名单，不输出 URL、标题、原始日志或任意 error.data。 */
export function applyNativeMediaEvent(
  evidence: VideoNativeEvidence,
  method: string,
  params: Record<string, unknown>,
  at: number
) {
  if (method === "Media.playerPropertiesChanged" && Array.isArray(params.properties)) {
    let decoder = evidence.decoders.at(-1);
    const fields = new Map(
      params.properties
        .slice(0, 64)
        .filter(recordObject)
        .map(row => [row.name, row.value])
    );
    if (fields.has("kVideoTracks")) evidence.videoTracks = tracks(fields.get("kVideoTracks"));
    const name = token(fields.get("kVideoDecoderName"));
    if (name && name !== decoder?.name) {
      decoder = { at, name };
      evidence.decoders.push(decoder);
      evidence.decoders = evidence.decoders.slice(-8);
    }
    const platform = fields.get("kIsPlatformVideoDecoder");
    if (decoder && (platform === "true" || platform === "false"))
      decoder.platform = platform === "true";
  }
  if (method === "Media.playerErrorsRaised" && Array.isArray(params.errors))
    for (const error of params.errors.slice(0, 8)) {
      const parsed = nativeError(error, at);
      if (
        parsed &&
        !evidence.errors.some(row => row.type === parsed.type && row.code === parsed.code)
      )
        evidence.errors.push(parsed);
    }
  if (method === "Media.playerMessagesLogged" && Array.isArray(params.messages))
    for (const message of params.messages.slice(0, 64).filter(recordObject)) {
      if (typeof message.message !== "string") continue;
      if (/FFmpegDemuxer: skipping invalid or unsupported video track/.test(message.message))
        evidence.rejectedVideoTrack = true;
      if (
        message.message.startsWith(
          "Warning, FFmpegDemuxer failed to create a valid/supported video decoder configuration"
        )
      ) {
        const codec = message.message.match(/\bcodec: ([a-zA-Z0-9_]+)/)?.[1];
        const size = message.message.match(/coded size: \[(\d+),(\d+)\]/);
        if (codec)
          evidence.rejectedTrack = {
            codec,
            width: size ? Number(size[1]) : undefined,
            height: size ? Number(size[2]) : undefined,
          };
      }
    }
  if (method === "Media.playerEventsAdded" && Array.isArray(params.events))
    for (const event of params.events.slice(0, 64).filter(recordObject)) {
      const parsed = json(event.value);
      if (!recordObject(parsed) || parsed.event !== "kPipelineError") continue;
      const names: Record<string, VideoNativeError["kind"]> = {
        DECODER_ERROR_NOT_SUPPORTED: "unsupported",
        PIPELINE_ERROR_DECODE: "decode",
        PIPELINE_ERROR_COULD_NOT_RENDER: "render",
        PIPELINE_ERROR_READ: "source",
        DEMUXER_ERROR_COULD_NOT_PARSE: "source",
        DEMUXER_ERROR_COULD_NOT_OPEN: "source",
        PIPELINE_ERROR_NETWORK: "source",
        PIPELINE_ERROR_HARDWARE_CONTEXT_RESET: "device",
      };
      const symbol = token(parsed.pipeline_error);
      if (symbol && names[symbol] && !evidence.errors.some(error => error.symbol === symbol))
        evidence.errors.push({
          at,
          kind: names[symbol],
          type: "PipelineStatus",
          symbol,
          hardware: false,
        });
    }
  evidence.errors = evidence.errors.slice(-8);
}
