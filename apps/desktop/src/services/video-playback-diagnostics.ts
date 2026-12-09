import {
  configureVideoDiagnostics,
  flushVideoDiagnostics,
  VIDEO_DIAGNOSTICS_CHANNEL,
  VIDEO_DIAGNOSTICS_FLUSH,
} from "@tau/shared/media-diagnostics";

export function startVideoPlaybackDiagnostics() {
  const bridge = window.electron;
  if (!bridge) return () => undefined;
  const stop = configureVideoDiagnostics(message =>
    bridge.send(VIDEO_DIAGNOSTICS_CHANNEL, message)
  );
  const flush = (_event: unknown, requestId: unknown) => {
    flushVideoDiagnostics();
    if (typeof requestId === "string") bridge.send(VIDEO_DIAGNOSTICS_FLUSH, requestId);
  };
  bridge.on(VIDEO_DIAGNOSTICS_FLUSH, flush);
  return () => {
    stop();
    bridge.off(VIDEO_DIAGNOSTICS_FLUSH, flush);
  };
}
