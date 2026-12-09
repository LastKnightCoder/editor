export const whisperRuntimeAssets = {
  cpu: {
    id: "faster-whisper-cpu",
    executable: "faster-whisper.exe",
    legacyName: "faster-whisper.exe",
    directory: false,
  },
  gpu: {
    id: "faster-whisper-xxl",
    executable: "Faster-Whisper-XXL/faster-whisper-xxl.exe",
    legacyName: "Faster-Whisper-XXL",
    directory: true,
  },
} as const;

export function runtimeMutableFile(id: string, filename: string): boolean {
  const relative = filename.replace(/\\/g, "/");
  return id === whisperRuntimeAssets.gpu.id && relative.startsWith("Faster-Whisper-XXL/.cache/");
}

export function runtimeExecutable(id: string): string | undefined {
  const whisper = Object.values(whisperRuntimeAssets).find(asset => asset.id === id);
  if (whisper) return whisper.executable;
  if (/^qwen-(?:cpu|gpu)-[a-f\d]{64}$/.test(id)) return "audiocpp_cli.exe";
  if (/^qwen-mlx-[a-f\d]{64}$/.test(id)) return "python/bin/python3.12";
  if (/^speaker-diarization-[a-f\d]{64}$/.test(id))
    return (
      "bin/sherpa-onnx-offline-speaker-diarization" + (process.platform === "win32" ? ".exe" : "")
    );
  return undefined;
}
