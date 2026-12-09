import { build } from "esbuild";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.TAU_VIDEO_DIAGNOSTICS_TEST !== "1") {
  console.log("运行 pnpm --filter desktop test:video-diagnostics 启用真实媒体诊断验证。");
  process.exit(0);
}
const root = fileURLToPath(new URL("..", import.meta.url));
const repository = path.resolve(root, "../..");
const temporary = await mkdtemp(path.join(os.tmpdir(), "tau-video-native-"));
const ffmpeg = process.env.TAU_VIDEO_TEST_FFMPEG ?? "ffmpeg";
try {
  for (const [name, codec] of [
    ["normal", "libx264"],
    ["unsupported", "mpeg4"],
  ]) {
    const generated = spawnSync(
      ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=160x90:rate=10",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=400",
        "-t",
        "12",
        "-c:v",
        codec,
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        path.join(temporary, `${name}.mp4`),
      ],
      { encoding: "utf8", timeout: 20_000 }
    );
    if (generated.status !== 0)
      throw new Error(
        `测试素材生成失败，请设置 TAU_VIDEO_TEST_FFMPEG：${generated.error?.message ?? generated.stderr}`
      );
  }
  const resolvedFfmpeg = spawnSync(ffmpeg, ["-version"], { encoding: "utf8" });
  if (resolvedFfmpeg.status !== 0) throw new Error("FFmpeg 不可用");
  const binary = path.isAbsolute(ffmpeg)
    ? ffmpeg
    : (process.env.PATH ?? "")
        .split(path.delimiter)
        .map(directory =>
          path.join(directory, process.platform === "win32" ? `${ffmpeg}.exe` : ffmpeg)
        )
        .find(filename => spawnSync(filename, ["-version"], { stdio: "ignore" }).status === 0);
  if (!binary) throw new Error("无法定位测试 FFmpeg");
  const entry =
    [
      ["VideoPlaybackDiagnostics", "src-electron/main/services/video-playback-diagnostics.ts"],
      ["PerfDiagnostics", "src-electron/main/services/perf-diagnostics.ts"],
      ["PerfIncidentStore", "src-electron/main/services/perf-incident-store.ts"],
      ["compressPerfSnapshot", "src-electron/main/services/app-feedback.ts"],
      ["captureCpu", "src-electron/main/services/perf-cpu-capture.ts"],
    ]
      .map(([name, file]) => `export { ${name} } from ${JSON.stringify(path.join(root, file))};`)
      .join("\n") +
    `\nexport { default as PathUtil } from ${JSON.stringify(path.join(root, "src-electron/main/utils/PathUtil.ts"))};`;
  await build({
    stdin: { contents: entry, resolveDir: root, loader: "ts" },
    outfile: path.join(temporary, "services.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
    tsconfig: path.join(root, "tsconfig.json"),
  });
  await build({
    entryPoints: [path.join(root, "src-electron/main/workers/perf-cpu.worker.ts")],
    outfile: path.join(temporary, "perf-cpu-worker.js"),
    bundle: true,
    platform: "node",
    format: "cjs",
  });
  await build({
    stdin: {
      contents: `
    import { configureVideoDiagnostics, observeVideoPlayback, flushVideoDiagnostics,
      VIDEO_DIAGNOSTICS_CHANNEL, VIDEO_DIAGNOSTICS_FLUSH } from ${JSON.stringify(path.join(repository, "packages/shared/media-diagnostics.ts"))};
    configureVideoDiagnostics(message => window.diagnostics.send(VIDEO_DIAGNOSTICS_CHANNEL, message));
    window.diagnostics.flush(id => { flushVideoDiagnostics(); window.diagnostics.send(VIDEO_DIAGNOSTICS_FLUSH, id); });
    let stop;
    window.startFixture = name => {
      const video = document.querySelector('#main');
      stop?.();
      const source = new URL(name + '.mp4', location.href).href;
      stop = observeVideoPlayback(video, source, window.diagnostics.localPath(name));
      video.src = source;
      return video.play();
    };
    window.previewFixture = name => {
      const video = document.createElement('video'); video.muted = true; video.style.display = 'none';
      document.body.append(video); video.src = new URL(name + '.mp4', location.href).href;
      return video.play();
    };`,
      resolveDir: root,
      loader: "ts",
    },
    outfile: path.join(temporary, "renderer.js"),
    bundle: true,
    platform: "browser",
    format: "iife",
  });
  await writeFile(
    path.join(temporary, "preload.cjs"),
    `
    const { contextBridge, ipcRenderer } = require('electron');
    const path = require('node:path');
    contextBridge.exposeInMainWorld('diagnostics', {
      send: (channel, value) => ipcRenderer.send(channel, value),
      flush: callback => ipcRenderer.on('perf-monitor:video-flush', (_event, id) => callback(id)),
      localPath: name => path.join(__dirname, name + '.mp4'),
    });`
  );
  await writeFile(
    path.join(temporary, "index.html"),
    '<style>video { width:320px;height:180px }</style><video id="main" muted></video><script src="renderer.js"></script>'
  );
  await mkdir(path.join(temporary, "appdata/bin"), { recursive: true });
  const { copyFile } = await import("node:fs/promises");
  await copyFile(
    binary,
    path.join(temporary, "appdata/bin", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg")
  );
  await writeFile(
    path.join(temporary, "main.cjs"),
    `
    const assert = require('node:assert/strict');
    const path = require('node:path');
    const zlib = require('node:zlib');
    const { app, BrowserWindow } = require('electron');
    app.setPath('userData', path.join(__dirname, 'profile'));
    app.setAppLogsPath(path.join(__dirname, 'logs'));
    app.on('window-all-closed', () => undefined);
    const { VideoPlaybackDiagnostics, PerfDiagnostics, PerfIncidentStore, compressPerfSnapshot, captureCpu, PathUtil } = require('./services.cjs');
    PathUtil.getAppDir = () => path.join(__dirname, 'appdata');
    const waitFor = async (read, label) => {
      const end = Date.now() + 12_000;
      while (Date.now() < end) { const value = read(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 50)); }
      throw new Error(label);
    };
    app.whenReady().then(async () => {
      const archive = new PerfIncidentStore(path.join(__dirname, 'incidents'));
      const recorder = new PerfDiagnostics('native-video', { onIncident: incident => { void archive.save(incident); } });
      const environment = { appVersion: 'fixture', electronVersion: process.versions.electron,
        platform: process.platform, osRelease: process.getSystemVersion(), arch: process.arch, hardwareAcceleration: app.isHardwareAccelerationEnabled() };
      let controller;
      controller = new VideoPlaybackDiagnostics({ environment: () => environment, context: () => ({ pageKey: 'fixture' }),
        source: contents => ({ pid: contents.getOSProcessId(), type: 'renderer', webContentsId: contents.id }),
        anomaly: session => recorder.record({ t: Date.now(), kind: 'media', label: 'video-playback', status: 'error',
          context: { mediaSessionId: session.playbackId + ':' + session.generation } }, session.source),
        changed: () => {
          for (const incident of recorder.snapshot().incidents)
            if (incident.status === 'recording') recorder.updateMedia(incident.id, controller.store.snapshot());
        },
      });
      controller.start();
      const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true, backgroundThrottling: false,
        sandbox: false, contextIsolation: true, preload: path.join(__dirname, 'preload.cjs') } });
      await win.loadFile(path.join(__dirname, 'index.html'));
      await win.webContents.executeJavaScript("startFixture('normal')");
      await win.webContents.executeJavaScript("previewFixture('normal'); previewFixture('unsupported')");
      const healthy = await waitFor(() => controller.store.snapshot().sessions.find(row => row.native.status === 'available'
        && row.native.decoders.length && row.samples.some(sample => sample.value.presentedFrames > 0)), '正常视频缺少原生身份或出帧证据');
      assert.equal(healthy.assessment.category, 'no-anomaly-observed', '离屏预览错误串入主播放');
      assert.equal(controller.store.snapshot().sessions.length, 1, '未标记的预览视频不能成为主播放会话');
      await controller.feedback(win.webContents.id);
      assert.equal(controller.store.snapshot().sessions[0].probe.videoTracks[0].codec, 'h264');
      const cpu = await captureCpu({ pid: win.webContents.getOSProcessId(), type: 'renderer', webContentsId: win.webContents.id }, new AbortController().signal);
      assert(cpu.summary.samples > 0, '媒体采集期间 CPU Profiler 未采到真实样本');
      assert(win.webContents.debugger.isAttached(), 'CPU 采样结束释放了媒体调试连接');
      await win.webContents.executeJavaScript("startFixture('unsupported')");
      const unsupported = await waitFor(() => controller.store.snapshot().sessions.find(row => row.generation > healthy.generation
        && row.assessment.category === 'unsupported-video-config'), '音频继续播放但视频配置被跳过时未正确归类');
      assert.equal(unsupported.samples.at(-1).value.errorCode, undefined, '该用例应覆盖没有 HTMLMediaElement error 的部分播放');
      assert(unsupported.native.rejectedVideoTrack, '缺少原生跳过视频轨证据');
      assert.equal(unsupported.playbackId, healthy.playbackId, '换源未保留播放器身份');
      await controller.feedback(win.webContents.id);
      await waitFor(() => controller.store.snapshot().sessions.find(row => row.generation === unsupported.generation && row.probe.status === 'available'), '原视频轨道探测未完成');
      const media = controller.store.snapshot();
      const compressed = await compressPerfSnapshot({ main: {}, timeline: recorder.snapshot().events, incidents: recorder.snapshot().incidents, media });
      const exported = JSON.parse(zlib.gunzipSync(compressed));
      assert(exported.media.sessions.some(row => row.assessment.category === 'unsupported-video-config'), '反馈压缩丢失媒体诊断');
      assert(!JSON.stringify(exported).includes(__dirname), '反馈泄漏本地路径');
      assert(!JSON.stringify(exported).includes('file:///'), '反馈泄漏原始媒体 URL');
      recorder.finish(true);
      await archive.flush();
      environment.hardwareAcceleration = !environment.hardwareAcceleration;
      const restarted = await archive.readRecent('after-restart');
      const preserved = restarted.incidents.flatMap(row => row.media?.sessions ?? []).find(row => row.generation === unsupported.generation);
      assert.equal(preserved.assessment.category, 'unsupported-video-config', '重启后丢失视频诊断');
      assert.equal(preserved.environment.hardwareAcceleration, !environment.hardwareAcceleration, '事发环境被后来设置覆盖');
      console.log(JSON.stringify({ electron: process.versions.electron, platform: process.platform,
        normalDecoder: healthy.native.decoders, unsupportedCodec: unsupported.native.rejectedTrack,
        profilerSamples: cpu.summary.samples, feedbackBytes: compressed.length,
        windowsHardwareFailure: process.platform === 'win32' ? 'requires-target-device-reproduction' : 'not-available-on-this-platform' }));
      console.log('[video-diagnostics] 真实出帧、同源预览隔离、部分播放、换源、Profiler 共存、源轨道探测、反馈压缩与重启留档通过');
      controller.close(); win.destroy(); app.exit(0);
    }).catch(error => { console.error(error); app.exit(1); });
  `
  );
  const executable = createRequire(path.join(root, "package.json"))("electron");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  await new Promise((resolve, reject) => {
    const child = spawn(executable, [path.join(temporary, "main.cjs")], { env, stdio: "inherit" });
    const timer = setTimeout(() => child.kill(), 60_000);
    child.once("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", code => {
      clearTimeout(timer);
      code === 0 ? resolve() : reject(new Error("视频诊断验证失败：" + code));
    });
  });
} finally {
  await rm(temporary, { recursive: true, force: true });
}
