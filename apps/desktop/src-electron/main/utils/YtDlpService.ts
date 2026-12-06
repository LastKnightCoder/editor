import { VideoCacheFailure } from "../../../shared/video-cache-failure";
import type { MediaProgressSemantic } from "../../../shared/media-progress";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import { createWriteStream } from "node:fs";
import * as https from "node:https";
import * as os from "node:os";
import * as path from "node:path";
import { pipeline } from "node:stream/promises";
import { HttpsProxyAgent } from "https-proxy-agent";
import log from "electron-log";
import type { VideoCaptions, VideoFormat, VideoProbeResult } from "@tau/plugins";
import { parseCaptions, selectCaptionTrack, type SubtitleInfo } from "./video-captions";
import { runMediaProcess, waitForCompiler } from "../services/compiler-process";
import { createMediaExtractProxy } from "../services/media-extract-proxy";
import { validateAudioExtractSource } from "../../../shared/audio-extract";
import PathUtil from "./PathUtil";
import FfmpegService from "./FfmpegService";

interface RawFormat {
  format_id: string;
  format?: string;
  format_note?: string;
  ext?: string;
  container?: string;
  acodec?: string;
  vcodec?: string;
  width?: number;
  height?: number;
  fps?: number;
  audio_channels?: number;
  asr?: number;
  tbr?: number;
  abr?: number;
  filesize?: number;
  filesize_approx?: number;
  quality?: string | number;
  quality_label?: string;
  audio_quality?: string;
  dynamic_range?: string;
  resolution?: string;
  audio_ext?: string;
  video_ext?: string;
  mime_type?: string;
  protocol?: string;
  vbr?: number;
  uploader?: string;
  url?: string;
}

interface RawYtDlpInfo extends SubtitleInfo {
  formats?: RawFormat[];
  title?: string;
  fulltitle?: string;
  thumbnail?: string;
  duration?: number;
}

export interface YtDlpDownloadProgress extends MediaProgressSemantic {
  stage: "downloading" | "merging";
  percent: number;
  downloadedBytes?: number;
  totalBytes?: number;
  type?: "video" | "audio";
  message?: string;
}

export interface YtDlpDownloadOptions {
  url: string;
  videoFormatId: string;
  audioFormatId: string;
  outputDir: string;
  basename: string;
  targetExt: string;
  proxy?: string;
  signal?: AbortSignal;
  onProgress?: (progress: YtDlpDownloadProgress) => void;
}

export interface YtDlpAudioDownloadOptions {
  url: string;
  audioFormatId?: string;
  outputDir: string;
  basename: string;
  proxy?: string;
  signal?: AbortSignal;
  onProgress?: (progress: YtDlpDownloadProgress) => void;
}

interface ExecResult {
  stdout: string;
  stderr: string;
}

interface DownloadedAudioFile {
  path: string;
  codec?: string;
}

const RUNTIME_ERROR_RE =
  /No supported JavaScript runtime|--js-runtimes|extraction without a JS runtime/i;
const FORMAT_ERROR_RE = /Requested format is not available/i;
const ABORT_ERROR_RE = /aborted|AbortError|The user aborted a request/i;

/** Preserve native diagnostics as cause; only the host-owned category crosses IPC. */
export function createYtDlpDownloadFailure(rawMessage: string, cause: unknown): VideoCacheFailure {
  const code = RUNTIME_ERROR_RE.test(rawMessage)
    ? "runtime"
    : FORMAT_ERROR_RE.test(rawMessage)
      ? "format"
      : ABORT_ERROR_RE.test(rawMessage)
        ? "timeout"
        : "download";
  return new VideoCacheFailure(code, {}, { cause });
}

export default class YtDlpService {
  private static binaryPath: string | null = null;
  private static inFlight: Promise<string> | undefined;
  private static readonly BEST_FALLBACK_FORMAT = "bestvideo+bestaudio/best";
  private static readonly BEST_AUDIO_FALLBACK_FORMAT =
    "bestaudio[protocol=https]/best[protocol=https]";

  static async ensureBinary(proxy?: string): Promise<string> {
    if (this.binaryPath) return this.binaryPath;
    this.inFlight ??= this.prepareBinary(proxy).finally(() => {
      this.inFlight = undefined;
    });
    return this.inFlight;
  }

  private static async prepareBinary(proxy?: string): Promise<string> {
    const fileName = this.getBinaryFileName();

    const dir = path.join(PathUtil.getAppDir(), "bin");
    const binPath = path.join(dir, fileName);
    try {
      await fs.access(binPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await fs.mkdir(dir, { recursive: true });
      const url = `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${fileName}`;
      log.info(`[YtDlp] downloading binary from ${url}`);
      const temporary = `${binPath}.${randomUUID()}.download`;
      try {
        await this.downloadBinary(url, temporary, 0, proxy);
        await fs.rename(temporary, binPath);
      } finally {
        await fs.rm(temporary, { force: true });
      }
    }

    await this.markExecutable(binPath);
    this.binaryPath = binPath;
    return binPath;
  }

  private static async markExecutable(filePath: string) {
    if (process.platform === "win32") return;
    await fs.chmod(filePath, 0o755).catch(() => {});
  }

  /** 查询页面标题与全部可下载格式，不做平台相关的筛选。 */
  static async probe(url: string, proxy?: string, signal?: AbortSignal): Promise<VideoProbeResult> {
    const info = await this.fetchRawInfo(url, proxy, signal);
    const formats: VideoFormat[] = (info.formats || [])
      .filter(format => format.format_id && (format.vcodec !== "none" || format.acodec !== "none"))
      .map(format => ({
        id: format.format_id,
        videoOnly: format.vcodec !== "none" && format.acodec === "none",
        audioOnly: format.acodec !== "none" && format.vcodec === "none",
        ext: format.ext,
        width: format.width,
        height: format.height,
        fps: format.fps,
        bitrate: format.tbr ?? format.abr,
        size: format.filesize ?? format.filesize_approx,
        note: format.format_note,
      }));
    return {
      title: info.title || info.fulltitle || url,
      cover: info.thumbnail,
      duration: info.duration,
      formats,
    };
  }

  static async getCaptions(
    url: string,
    proxy: string | undefined,
    signal: AbortSignal
  ): Promise<VideoCaptions | null> {
    const info = await this.fetchRawInfo(url, proxy, signal);
    signal.throwIfAborted();
    const track = selectCaptionTrack(info);
    if (!track) return null;
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tau-video-captions-"));
    try {
      const infoFile = path.join(directory, "info.json");
      await fs.writeFile(infoFile, JSON.stringify(info), { mode: 0o600 });
      const bin = await waitForCompiler(() => this.ensureBinary(proxy), signal);
      const args = [
        "--ignore-config",
        "--no-playlist",
        "--skip-download",
        track.automatic ? "--write-auto-subs" : "--write-subs",
        "--sub-langs",
        `^${track.language.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
        "--sub-format",
        track.format,
        "--load-info-json",
        infoFile,
        "--output",
        path.join(directory, "captions.%(ext)s"),
        ...this.buildJsRuntimeArgs(),
      ];
      if (proxy !== undefined) args.push("--proxy", proxy);
      await this.exec(bin, args, signal);
      signal.throwIfAborted();
      const files = (await fs.readdir(directory)).filter(file => file.endsWith(`.${track.format}`));
      if (!files.length) return null;
      const file = path.join(directory, files[0]);
      if ((await fs.stat(file)).size > 8 * 1024 * 1024) throw new Error("字幕文件过大");
      return parseCaptions(await fs.readFile(file, "utf-8"), track.format, track.language);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  }

  static async downloadVideo(
    options: YtDlpDownloadOptions
  ): Promise<{ outputPath: string; fileSize: number }> {
    const basename = options.basename;
    const targetExt = options.targetExt;
    const bin = await this.ensureBinary(options.proxy);
    const outputTemplate = path.join(options.outputDir, `${basename}.%(ext)s`);
    const finalOutput = path.join(options.outputDir, `${basename}.${targetExt}`);
    const ffmpegPath = await FfmpegService.ensureBinary(options.proxy);

    await fs.rm(finalOutput, { force: true }).catch(() => {});

    const selectedFormat =
      options.videoFormatId && options.audioFormatId
        ? `${options.videoFormatId}+${options.audioFormatId}`
        : options.videoFormatId || YtDlpService.BEST_FALLBACK_FORMAT;
    const args = this.buildDownloadArgs(options, ffmpegPath, outputTemplate, selectedFormat);

    log.info(`[YtDlp] Download command: ${args}`);

    try {
      await this.runDownloadCommand(bin, args, options);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      const shouldFallback =
        selectedFormat !== YtDlpService.BEST_FALLBACK_FORMAT &&
        this.isFormatUnavailableError(error);

      if (!shouldFallback || options.signal?.aborted) {
        log.error(`[YtDlp] Download failed: ${error.message}`);
        throw error;
      }

      log.warn(
        `[YtDlp] Selected format unavailable, retrying with fallback format: ${YtDlpService.BEST_FALLBACK_FORMAT}`
      );
      const fallbackArgs = this.buildDownloadArgs(
        options,
        ffmpegPath,
        outputTemplate,
        YtDlpService.BEST_FALLBACK_FORMAT
      );
      await fs.rm(finalOutput, { force: true }).catch(() => {});
      log.info(`[YtDlp] Download fallback command: ${fallbackArgs}`);
      try {
        await this.runDownloadCommand(bin, fallbackArgs, options);
      } catch (fallbackErr) {
        const fallbackError =
          fallbackErr instanceof Error ? fallbackErr : new Error(String(fallbackErr));
        log.error(`[YtDlp] Download fallback failed: ${fallbackError.message}`);
        throw fallbackError;
      }
    }

    const stat = await fs.stat(finalOutput);
    return { outputPath: finalOutput, fileSize: stat.size };
  }

  static async downloadAudio(
    options: YtDlpAudioDownloadOptions
  ): Promise<{ outputPath: string; fileSize: number }> {
    const basename = options.basename;
    const source = validateAudioExtractSource({
      url: options.url,
      audioFormat: options.audioFormatId,
      proxy: options.proxy,
    });
    if (!/^[a-z\d][a-z\d._-]{0,200}$/i.test(basename) || !path.isAbsolute(options.outputDir)) {
      throw new VideoCacheFailure("download");
    }
    const signal = options.signal ?? new AbortController().signal;
    signal.throwIfAborted();
    const outputTemplate = path.join(options.outputDir, `${basename}.download.%(ext)s`);
    const cleanup = async (keep?: string) => {
      const files = await fs.readdir(options.outputDir).catch(() => [] as string[]);
      await Promise.all(
        files
          .filter(
            name => name.startsWith(`${basename}.`) && path.join(options.outputDir, name) !== keep
          )
          .map(name =>
            fs.rm(path.join(options.outputDir, name), { force: true }).catch(() => undefined)
          )
      );
    };

    try {
      // 二进制准备可被其他调用复用，取消当前等待不关闭其网络代理。
      const [bin, ffmpegPath] = await waitForCompiler(async () => {
        const preparation = await createMediaExtractProxy(
          source.proxy,
          new AbortController().signal
        );
        try {
          const [binary, ffmpeg] = await Promise.allSettled([
            this.ensureBinary(preparation.url),
            FfmpegService.ensureBinary(preparation.url),
          ]);
          if (binary.status === "rejected") throw binary.reason;
          if (ffmpeg.status === "rejected") throw ffmpeg.reason;
          return [binary.value, ffmpeg.value];
        } finally {
          await preparation.close();
        }
      }, signal);
      signal.throwIfAborted();
      await cleanup();
      const proxy = await createMediaExtractProxy(source.proxy, signal);
      let produced: DownloadedAudioFile | undefined;
      try {
        const scoped = { ...options, url: source.url, proxy: proxy.url, signal, audioOnly: true };
        const format = source.audioFormat
          ? `best*[format_id=${source.audioFormat}][protocol=https]`
          : this.BEST_AUDIO_FALLBACK_FORMAT;
        log.info("[YtDlp] Audio download started");
        try {
          produced = await this.runDownloadCommand(
            bin,
            this.buildAudioDownloadArgs(scoped, ffmpegPath, outputTemplate, format),
            scoped
          );
        } catch (error) {
          if (
            signal.aborted ||
            !source.audioFormat ||
            !this.isFormatUnavailableError(
              error instanceof Error ? error : new Error(String(error))
            )
          )
            throw error;
          log.warn("[YtDlp] Audio format unavailable, retrying the best available audio");
          await cleanup();
          produced = await this.runDownloadCommand(
            bin,
            this.buildAudioDownloadArgs(
              scoped,
              ffmpegPath,
              outputTemplate,
              this.BEST_AUDIO_FALLBACK_FORMAT
            ),
            scoped
          );
        }
      } finally {
        await proxy.close();
      }
      signal.throwIfAborted();
      if (!produced) throw new Error("音频下载完成但未找到输出文件");
      const downloadedPath = path.resolve(produced.path);
      if (
        path.dirname(downloadedPath) !== path.resolve(options.outputDir) ||
        !path.basename(downloadedPath).startsWith(`${basename}.download.`)
      )
        throw new VideoCacheFailure("format");
      const codec = produced.codec ?? "";
      const extension = /^mp4a|^(?:aac|alac)$/.test(codec)
        ? "m4a"
        : codec === "opus"
          ? "opus"
          : codec === "vorbis"
            ? "ogg"
            : codec === "mp3"
              ? "mp3"
              : codec === "flac"
                ? "flac"
                : codec.startsWith("pcm_")
                  ? "wav"
                  : null;
      const outputPath = path.join(options.outputDir, `${basename}.${extension ?? "m4a"}`);
      await runMediaProcess(
        ffmpegPath,
        [
          "-nostdin",
          "-hide_banner",
          "-y",
          "-protocol_whitelist",
          "file,pipe",
          "-i",
          downloadedPath,
          "-map",
          "0:a:0",
          "-vn",
          "-c:a",
          extension ? "copy" : "aac",
          ...(extension ? [] : ["-b:a", "192k"]),
          outputPath,
        ],
        options.outputDir,
        signal
      );
      signal.throwIfAborted();
      const stat = await fs.stat(outputPath);
      if (!stat.size) throw new VideoCacheFailure("format");
      await cleanup(outputPath);
      return { outputPath, fileSize: stat.size };
    } catch (error) {
      await cleanup();
      signal.throwIfAborted();
      const diagnostic = error instanceof Error ? error.message : String(error);
      const failure =
        error instanceof VideoCacheFailure
          ? error
          : createYtDlpDownloadFailure(
              diagnostic,
              new Error(
                diagnostic.replace(/(?:https?|socks5h?):\/\/[^\s"'<>]+/gi, "[redacted URL]")
              )
            );
      log.error(`[YtDlp] Audio download failed: ${failure.code}`);
      throw failure;
    }
  }

  private static async runDownloadCommand(
    bin: string,
    args: string[],
    options: Pick<YtDlpDownloadOptions, "signal" | "onProgress"> & {
      videoFormatId?: string;
      audioFormatId?: string;
      audioOnly?: boolean;
      proxy?: string;
    }
  ) {
    options.signal?.throwIfAborted();
    const env = this.getYtDlpSpawnEnv();
    if (options.audioOnly) {
      if (!options.proxy) throw new VideoCacheFailure("download");
      for (const key of Object.keys(env)) {
        if (/^(?:https?|all|no)_proxy$/i.test(key)) delete env[key];
      }
      for (const key of ["http_proxy", "https_proxy", "all_proxy"]) {
        env[key] = options.proxy;
        env[key.toUpperCase()] = options.proxy;
      }
      env.no_proxy = "";
      env.NO_PROXY = "";
    }
    return new Promise<DownloadedAudioFile | undefined>((resolve, reject) => {
      const child = spawn(bin, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env,
        windowsHide: true,
        detached: options.audioOnly && process.platform !== "win32",
      });

      let stderrBuf = "";
      let stdoutBuf = "";
      let outputFile: DownloadedAudioFile | undefined;
      let currentType: "video" | "audio" | undefined;
      const abort = () => {
        if (!options.audioOnly) return child.kill();
        if (!child.pid) return child.kill("SIGKILL");
        if (process.platform === "win32") {
          const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
          });
          killer.once("error", () => child.kill("SIGKILL"));
        } else {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }
      };
      if (options.signal?.aborted) abort();
      options.signal?.addEventListener("abort", abort, { once: true });

      const parseSize = (sizeStr: string): number => {
        const match = sizeStr.match(/([\d.]+)([KMGT]i?B)/);
        if (!match) return 0;
        const value = parseFloat(match[1]);
        const unit = match[2].toUpperCase();
        const multipliers: Record<string, number> = {
          B: 1,
          KB: 1024,
          KIB: 1024,
          MB: 1024 * 1024,
          MIB: 1024 * 1024,
          GB: 1024 * 1024 * 1024,
          GIB: 1024 * 1024 * 1024,
          TB: 1024 * 1024 * 1024 * 1024,
          TIB: 1024 * 1024 * 1024 * 1024,
        };
        return Math.floor(value * (multipliers[unit] || 1));
      };

      const parseProgress = (text: string) => {
        if (!options.audioOnly) log.info(`[YtDlp] Download output: ${text}`);

        // 检测下载类型
        if (text.includes("[download] Destination:")) {
          if (
            (options.videoFormatId && text.includes("f" + options.videoFormatId)) ||
            text.match(/\d{3,4}x\d{3,4}/)
          ) {
            currentType = "video";
          } else if (
            (options.audioFormatId && text.includes("f" + options.audioFormatId)) ||
            text.includes("audio")
          ) {
            currentType = "audio";
          }
        }

        // 解析下载进度: [download]  45.2% of 123.45MiB at 1.23MiB/s ETA 00:45
        const downloadMatch = text.match(/\[download\]\s+([\d.]+)%\s+of\s+([\d.]+[KMGT]i?B)/i);
        if (downloadMatch) {
          const percent = parseFloat(downloadMatch[1]);
          const totalSize = parseSize(downloadMatch[2]);
          const downloadedBytes = Math.floor((totalSize * percent) / 100);

          options.onProgress?.({
            stage: "downloading",
            percent,
            downloadedBytes,
            totalBytes: totalSize,
            type: currentType,
            code: "video.track.downloading",
            params: { percent, track: currentType ?? "all" },
            message:
              currentType === "video"
                ? `正在下载视频 ${percent.toFixed(1)}%`
                : currentType === "audio"
                  ? `正在下载音频 ${percent.toFixed(1)}%`
                  : `正在下载 ${percent.toFixed(1)}%`,
          });
          return;
        }

        // 解析合并进度
        if (
          text.includes("[Merger]") ||
          text.includes("[ExtractAudio]") ||
          text.includes("Merging formats into")
        ) {
          options.onProgress?.({
            stage: "merging",
            percent: 95,
            message: "正在合并音视频...",
            code: "video.merge",
          });
          return;
        }

        // 解析完成进度: [download] 100% of 123.45MiB in 01:23
        if (text.includes("[download] 100%")) {
          const sizeMatch = text.match(/([\d.]+[KMGT]i?B)/i);
          if (sizeMatch) {
            const totalSize = parseSize(sizeMatch[1]);
            options.onProgress?.({
              stage: "downloading",
              percent: 100,
              downloadedBytes: totalSize,
              totalBytes: totalSize,
              type: currentType,
              code: "video.track.completed",
              params: { track: currentType ?? "all" },
              message:
                currentType === "video"
                  ? "视频下载完成"
                  : currentType === "audio"
                    ? "音频下载完成"
                    : "下载完成",
            });
          }
        }
      };

      // yt-dlp 的进度信息输出到 stdout
      child.stdout.on("data", chunk => {
        stdoutBuf += chunk.toString();
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? "";
        lines.forEach((line: string) => {
          if (line.startsWith("__TAU_AUDIO_PATH__")) {
            try {
              const value: unknown = JSON.parse(line.slice("__TAU_AUDIO_PATH__".length));
              if (
                value &&
                typeof value === "object" &&
                "path" in value &&
                typeof value.path === "string"
              ) {
                outputFile = {
                  path: value.path,
                  ...("codec" in value && typeof value.codec === "string"
                    ? { codec: value.codec }
                    : {}),
                };
              }
            } catch {
              /* 缺少有效产物路径时由下载调用方报错。 */
            }
            return;
          }
          if (line.trim()) parseProgress(line);
        });
      });

      // 收集错误信息
      child.stderr.on("data", chunk => {
        const text = chunk.toString();
        stderrBuf = (stderrBuf + text).slice(-65536);
        if (!options.audioOnly) log.info(`[YtDlp] Download stderr: ${text}`);
        // yt-dlp 有时也会在 stderr 输出进度信息
        const lines = text.split("\n");
        lines.forEach((line: string) => {
          if (line.trim()) parseProgress(line);
        });
      });

      child.once("error", error => {
        options.signal?.removeEventListener("abort", abort);
        reject(error);
      });
      child.once("close", code => {
        options.signal?.removeEventListener("abort", abort);
        if (options.signal?.aborted) {
          reject(new DOMException("视频下载已取消", "AbortError"));
        } else if (code === 0) {
          resolve(outputFile);
        } else {
          reject(new Error(`yt-dlp exited with code ${code}: ${stderrBuf || "unknown error"}`));
        }
      });
    });
  }

  private static async exec(
    bin: string,
    args: string[],
    signal?: AbortSignal
  ): Promise<ExecResult> {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const child = spawn(bin, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: this.getYtDlpSpawnEnv(),
      });
      let stdout = "";
      let stderr = "";
      let failure: Error | undefined;
      const cancel = () => child.kill("SIGKILL");
      signal?.addEventListener("abort", cancel, { once: true });
      child.stdout.on("data", chunk => {
        stdout += chunk.toString();
        if (stdout.length > 8 * 1024 * 1024) {
          failure = new Error("视频探测输出过大");
          cancel();
        }
      });
      child.stderr.on("data", chunk => {
        stderr = (stderr + chunk.toString()).slice(-65536);
      });
      child.once("error", error => {
        signal?.removeEventListener("abort", cancel);
        reject(error);
      });
      child.once("close", code => {
        signal?.removeEventListener("abort", cancel);
        if (signal?.aborted) reject(signal.reason);
        else if (failure) reject(failure);
        else if (code === 0) resolve({ stdout, stderr });
        else reject(new Error(stderr || `yt-dlp exited with code ${code}`));
      });
      if (signal?.aborted) cancel();
    });
  }

  private static async fetchRawInfo(
    url: string,
    proxy?: string,
    signal?: AbortSignal
  ): Promise<RawYtDlpInfo> {
    const bin = signal
      ? await waitForCompiler(() => this.ensureBinary(proxy), signal)
      : await this.ensureBinary(proxy);
    const args = ["--ignore-config", "--no-playlist", "-J", ...this.buildJsRuntimeArgs()];
    if (proxy !== undefined) args.push("--proxy", proxy);
    args.push("--", url);
    const { stdout } = await this.exec(bin, args, signal);
    return JSON.parse(stdout) as RawYtDlpInfo;
  }

  private static async downloadBinary(
    url: string,
    dest: string,
    redirectCount = 0,
    proxy?: string
  ): Promise<void> {
    if (redirectCount > 5) {
      throw new Error("Too many redirects while downloading yt-dlp binary");
    }
    await new Promise<void>((resolve, reject) => {
      const requestOptions: https.RequestOptions = {
        headers: { "User-Agent": "Tau-YtDlpFetcher" },
        agent: this.createProxyAgent(proxy),
      };
      https
        .get(url, requestOptions, res => {
          const status = res.statusCode || 0;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            const nextUrl = new URL(res.headers.location, url).toString();
            this.downloadBinary(nextUrl, dest, redirectCount + 1, proxy)
              .then(resolve)
              .catch(reject);
            return;
          }
          if (status >= 400) {
            reject(new Error(`Failed to download yt-dlp binary (${res.statusCode}) from ${url}`));
            log.error(`Failed to download yt-dlp binary (${res.statusCode}) from ${url}`);
            res.resume();
            return;
          }
          const fileStream = createWriteStream(dest);
          pipeline(res, fileStream)
            .then(() => resolve())
            .catch(reject);
        })
        .on("error", reject);
    });
    await this.markExecutable(dest);
  }

  private static getBinaryFileName() {
    const platform = process.platform;
    const arch = os.arch();
    if (platform === "win32") return "yt-dlp.exe";
    if (platform === "darwin") {
      return "yt-dlp_macos";
    }
    if (platform === "linux") {
      if (arch === "arm64" || arch === "aarch64") return "yt-dlp_linux_aarch64";
      if (arch.startsWith("arm")) return "yt-dlp_linux_armv7l";
      return "yt-dlp";
    }
    return "yt-dlp";
  }

  private static createProxyAgent(proxy?: string) {
    if (!proxy) return undefined;
    try {
      return new HttpsProxyAgent(proxy);
    } catch (err) {
      log.warn(
        `[YtDlp] Failed to use proxy ${proxy}: ${err instanceof Error ? err.message : String(err)}`
      );
      return undefined;
    }
  }

  private static buildJsRuntimeArgs(): string[] {
    const runtimePath = process.execPath?.trim();
    if (!runtimePath) {
      return ["--no-js-runtimes", "--js-runtimes", "node"];
    }
    return ["--no-js-runtimes", "--js-runtimes", `node:${runtimePath}`];
  }

  private static getYtDlpSpawnEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
    };
  }

  private static buildDownloadArgs(
    options: YtDlpDownloadOptions,
    ffmpegPath: string,
    outputTemplate: string,
    formatSelector: string
  ): string[] {
    const args: string[] = [
      ...this.buildJsRuntimeArgs(),
      "-f",
      formatSelector,
      "--merge-output-format",
      options.targetExt,
      "--ffmpeg-location",
      ffmpegPath,
      "-o",
      outputTemplate,
    ];
    if (options.proxy !== undefined) {
      args.push("--proxy", options.proxy);
    }
    args.push(options.url);
    return args;
  }

  private static buildAudioDownloadArgs(
    options: YtDlpAudioDownloadOptions,
    ffmpegPath: string,
    outputTemplate: string,
    formatSelector: string
  ): string[] {
    const args: string[] = [
      ...this.buildJsRuntimeArgs(),
      "--ignore-config",
      "--no-playlist",
      "--downloader",
      "native",
      "--fixup",
      "never",
      "--progress",
      "--newline",
      "--print",
      'after_move:__TAU_AUDIO_PATH__{"path":%(filepath)j,"codec":%(acodec)j}',
      "--no-simulate",
      "-f",
      formatSelector,
      "--ffmpeg-location",
      ffmpegPath,
      "-o",
      outputTemplate,
    ];
    if (options.proxy !== undefined) {
      args.push("--proxy", options.proxy);
    }
    args.push("--", options.url);
    return args;
  }

  private static isFormatUnavailableError(error: Error): boolean {
    return /Requested format is not available/i.test(error.message);
  }
}
