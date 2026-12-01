# 客户端构建与安装

以下命令除特别注明外均在仓库根执行。只构建和安装测试包时，不执行发布脚本；客户端发布、插件发布和插件中心部署分别操作。

## 准备工作区

1. 用 `git status --short` 确认修改归属，记录 `git rev-parse HEAD`。构建日志、产物和摘要放本地 output 目录，不提交二进制与签名凭据。
2. 需要官方插件或模板源码时执行 `git submodule update --init --recursive`，检出主仓记录的提交；不要用 `--remote` 将未经验证的新提交带入发行。
3. 使用根 package.json 的 packageManager 指定版本执行 `pnpm install --frozen-lockfile`。依赖安装不准备 Android 签名，不要求开源贡献者持有项目正式密钥；正式 Android 构建前单独恢复私有签名资料。
4. 安装 Node.js、Rust 和目标平台工具链。Node 需支持 schema 校验使用的 `node:sqlite`；Android 使用 Android Studio 的 SDK/NDK/JDK，iOS 使用完整 Xcode。以仓库锁文件与平台工程要求为准。
5. 核对版本：桌面为根与 apps/desktop 的 package.json；移动为 apps/mobile/package.json、src-tauri/tauri.conf.json 及 Cargo.toml/Cargo.lock 中移动包版本。iOS 同版本重传还须递增 bundle.iOS.bundleVersion；最终以安装包内版本为准。

判据：依赖冻结安装成功，已有签名资料可用，源码提交、版本及目标架构明确。开发服务器或浏览器构建成功不能代替原生安装包成功。

## 桌面生产启动检查

1. 在仓库根执行 `pnpm check:desktop-startup`，再执行 `pnpm --filter desktop exec tsc --noEmit` 和 `pnpm --filter desktop exec vite build --configLoader runner`。
2. 执行 `node apps/desktop/scripts/verify-renderer-startup.mjs`。依次看到主窗口完整就绪、内容转换与插件窗口握手通过，且退出码为 0，才算通过。检查使用隐藏窗口、临时配置和空数据响应，不连接真实工作区。
3. 对初始化顺序故障，完整执行上一步三次，每次启动独立进程；保留日志与耗时。不要以失败后重开一次成功代替三次记录。
4. 修改检查程序时执行 `node apps/desktop/scripts/verify-renderer-startup.mjs --fail-database`，必须报告数据库初始化失败并非零退出。正常检查不得携带此参数。
5. 生成本地目录包后，执行 `node apps/desktop/scripts/verify-renderer-startup.mjs --app-root "<包内 app.asar 的绝对路径>"`，确认打包后的三个入口与 preload 通过。也可传入包含 `dist`、`dist-electron` 的独立产物目录。核对用于检查的工作区 Electron 版本与包内版本相同。
6. 分别记录生产渲染检查、真实主进程与原生运行时、用户工作区及视觉验收的结果。ASAR 渲染检查不能代替后三项；目录包检查不上传更新源、不覆盖安装。

## 桌面 macOS

签名、公证、构建与发布命令统一见 [macOS 手册](/docs/guides/ops-macos-code-signing.md)，产物体积排查见 [构建检查](/docs/guides/ops-build-size.md)。

1. 根据“关于本机”选择 arm64（Apple 芯片）或 x64（Intel）DMG。
2. 完全退出旧 Tau，打开 DMG，将 Tau 拖入“应用程序”，确认替换后从“应用程序”启动；不要在 DMG 挂载目录作为日常应用运行。
3. 核对版本、原工作区和数据，再验证插件。遇到 Gatekeeper 拦截先检查签名、公证和下载来源，不通过清除安全属性掩盖发行问题。
4. macOS 交付不代表 Windows/Linux 已出包或已验收；各平台独立构建和记录结果。

## macOS 原生运行时验证

whisper-cli（转录）与 node-llama-cpp（本地嵌入/重排/扩展）是随包分发的原生依赖，相关构建改动后按此验证。

**构建 whisper-cli 并放置**（dev 与打包共用此路径；文件需提交进仓库，electron-builder 的 `mac.extraResources` 从这里打进安装包）：

```bash
cd /tmp && rm -rf whisper.cpp && git clone --depth 1 https://github.com/ggml-org/whisper.cpp && cd whisper.cpp
cmake -B build -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_OSX_ARCHITECTURES="arm64;x86_64" -DWHISPER_METAL=ON -DBUILD_SHARED_LIBS=OFF
cmake --build build --config Release --target whisper-cli -j
mkdir -p "$REPO/apps/desktop/build/bin/darwin"
cp build/bin/whisper-cli "$REPO/apps/desktop/build/bin/darwin/whisper-cli"
chmod +x "$REPO/apps/desktop/build/bin/darwin/whisper-cli"
```

判据：`--help` 退出码 0；`file` 显示 universal 或对应架构且 executable；`git check-ignore apps/desktop/build/bin/darwin/whisper-cli` 无输出（未被 .gitignore 排除）。

**whisper-cli 冒烟**（用系统 `say` + `afconvert` 生成测试音频，无需素材）：

```bash
cd /tmp && mkdir -p tau-verify && cd tau-verify
say -o test.aiff "你好，这是一段用于验证转录功能的测试音频，今天天气很好。"
afconvert -f WAVE -d LEI16@16000 -c 1 test.aiff test.wav
curl -L --retry 3 -o ggml-base.bin \
  "https://modelscope.cn/api/v1/models/pengzhendong/whisper.cpp-base/repo?Revision=master&FilePath=ggml-base.bin" \
  || curl -L --retry 3 -o ggml-base.bin \
  "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin"
"$REPO/apps/desktop/build/bin/darwin/whisper-cli" -m ggml-base.bin -f test.wav -l zh -osrt -of out-sentence -pp --max-len 50
"$REPO/apps/desktop/build/bin/darwin/whisper-cli" -m ggml-base.bin -f test.wav -l zh -osrt -of out-word -pp --max-len 1 --dtw base
```

判据：`out-sentence.srt` 含 `00:` 时间戳且文本含「转录/测试」；`wc -l out-word.srt` 明显大于 `out-sentence.srt`（词级切分更细）。新版 whisper.cpp 的 `--dtw` 必须显式带模型名（`--dtw base`）；识别为空先确认 `-l zh`，ModelScope 镜像为空文件时换 HF 源。

**node-llama-cpp 推理冒烟**（embed / rerank / expand）：`npm i node-llama-cpp@3.20.0`，从 ModelScope 下载 bge-m3、bge-reranker-v2-m3、Qwen3-0.6B 的 Q8_0 GGUF（约 1.9GB），运行与 Windows 基线相同断言的冒烟脚本：embedding 维度 1024 且中文近义对余弦高于中英对、rerank 打分、JSON grammar 约束的扩展输出。`[smoke] ALL PASS` 通过（Intel Mac `gpu backend: cpu` 也算过）；`NoBinaryFoundError` 用 `npx node-llama-cpp inspect gpu` 排查。

**应用级检查**（dev 模式启动后手动核对）：

- 设置中下载 bge-m3（ModelScope 源）进度走完，`~/Library/Application Support/tau/embedding-models/` 下模型文件存在；
- 全局搜索中文关键词返回语义相关结果，无「本地模型不可用」降级；
- 用上面的 `test.wav` 在音视频笔记转录，日志可见 `Using bundled whisper-cli`，字幕/文本正确；
- 导入 .docx / .pdf / .epub 转换成功且内容可搜索。

## Android 构建与覆盖安装

1. 设置 `JAVA_HOME`、`ANDROID_HOME`、`NDK_HOME`，再设置 `ANDROID_NDK_HOME` 为与 `NDK_HOME` 相同的路径，供原生音频依赖选择 NDK CMake 工具链；将 JDK bin、SDK platform-tools 加入 PATH，使用符合生成工程要求的版本。`adb devices -l` 应识别指定设备，手机信任授权由用户完成。
2. 恢复正式签名目录（默认 `~/.editor-mobile-signing`）中的 keystore 与 credentials.env，或通过现有 `TAURI_ANDROID_*` 环境变量提供同一证书。备份存私有位置，不打印密码、不入库。
3. 没有生成工程时才执行 `pnpm --filter mobile exec tauri android init`。已有工程不要因签名错误直接删除；备份原生自定义配置后再决定是否重建。
4. 可先执行 `pnpm --filter mobile prepare:android:signing` 检查已有签名，再执行 `pnpm --filter mobile build:android:release`。正式构建与调试包入口会先运行 `check:rust`（Rust 格式检查、clippy 与单元测试，rustc 级 warning 即失败）再校验签名、更新工程签名配置并继续 Tauri；dev 入口不跑该检查。典型产物为 `apps/mobile/src-tauri/gen/android/app/build/outputs/apk/arm64/release/app-arm64-release.apk`，以本次 CLI 输出为准。
5. 用 SDK build-tools 的 `apksigner verify --print-certs <APK路径>` 核对签名，将证书 SHA-256 与上一正式包比较；用 `aapt dump badging <APK路径>` 核对应用 ID、版本及架构。正式 Android ID 为 `com.txiong.tau_mobile`，与 iOS 的连字符标识不同，不手工改成同一字符串。
6. 记录 APK 的 SHA-256，在确认的目标设备执行 `adb -s <设备序列号> install -r <APK路径>` 覆盖安装，不卸载旧应用、不清除数据。也可将已核验 APK 传到手机，由用户从文件管理器打开安装，并仅对实际安装来源授予所需授权。
7. 核对系统应用信息中的版本、原工作区和数据。`pnpm --filter mobile apk` 会构建后立即安装，且未指定 adb 序列号；只构建交付文件或连接多台设备时使用前面的分步命令。

构建与 Rust 检查会先检测本地 Tauri 插件缓存中的权限和原生库路径；源码搬迁或复用隔离工作区产物后，仅清理路径过期的插件及对应目标缓存。需要单独修复时运行 `pnpm --filter mobile prepare:tauri:cache`，随后重新构建。

签名准备只使用已有密钥：缺少工程、密钥、配置、可用 keytool，或密码/别名验证失败时退出非零；不创建签名目录、不生成/导入/替换密钥、不备份重命名原文件、不回写 credentials.env。签名校验全部通过后才修改工程的 keystore.properties 和 Gradle 签名块；Gradle 的签名配置缺失也会失败，不退回未签名 release。

### 私有签名配置与恢复

配置按环境变量 → 私有 credentials.env → 已有工程 keystore.properties 的顺序读取；密钥路径均未提供时使用私有目录中的 editor-mobile-release.jks。建议保存绝对路径，避免换工作目录产生歧义。

| 配置       | 环境变量                        | 私有 credentials.env 字段 |
| ---------- | ------------------------------- | ------------------------- |
| 密钥库路径 | TAURI_ANDROID_KEYSTORE_PATH     | KEYSTORE_PATH             |
| 密钥库密码 | TAURI_ANDROID_KEYSTORE_PASSWORD | STORE_PASSWORD            |
| 密钥别名   | TAURI_ANDROID_KEY_ALIAS         | KEY_ALIAS                 |
| 私钥密码   | TAURI_ANDROID_KEY_PASSWORD      | KEY_PASSWORD              |

四项使用原值，不生成示例密码或猜测默认别名。JKS 支持不同的密钥库/私钥密码；当前 keytool 校验流程要求 PKCS12 两个密码一致，不会自动覆盖为同一值。密钥恢复由持有人在构建前完成，再指定恢复文件路径，构建不负责导入密钥。

1. 换电脑或丢失配置时，恢复原 keystore 及其凭据的加密备份；文件只放仓库外，限制本机访问权限。未找回原密钥前停止正式发行，不生成替代密钥。
2. 密码错误时先检查环境变量是否覆盖了正确文件配置，再核对原别名和密码；缺 keytool 时配置 JDK/JAVA_HOME。不要删除密钥或卸载用户应用解决签名错误。
3. 同一系统用户下，master 与 worktree 默认共享仓库外的签名目录；脚本改动需合并到实际打包分支后才生效。Git 合并不携带私钥或密码。
4. 恢复后运行签名准备命令，再核对 APK 证书指纹是否匹配原安装包。脚本验证密钥可用性，不负责判断另一份有效密钥是否属于同一个已发行应用。
5. 修改签名脚本后运行 `pnpm --filter mobile test:android:signing`，需要 JDK keytool。测试只在临时目录创建一次性 JKS/PKCS12 密钥，检查成功、错误密码/别名、缺失、损坏、无 keytool、失败不改文件和重复执行；不会读取个人正式密钥。

出现 `INSTALL_FAILED_UPDATE_INCOMPATIBLE` 时恢复原证书/密码并重建，不卸载用户应用来绕过；出现 `INSTALL_FAILED_VERSION_DOWNGRADE` 时核对最终 versionCode，不强制降级。新 keystore 不能恢复旧证书签名身份。

## Android 发布到 R2

发布让已安装用户在「我的 → 关于与更新」收到更新，并更新官网的 Android 下载。只发 Android，iOS 不经此流程。

1. 写好 `apps/mobile/release-notes/<版本>.md`（写法见同目录 README）；缺失或为空时脚本拒绝发布。
2. 准备 Android 签名（同上节）与 R2 凭据 `R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`。JAVA_HOME、ANDROID_HOME、NDK_HOME 未设置时，脚本按本机默认位置查找，并自动将 `ANDROID_NDK_HOME` 同步为 `NDK_HOME`。已设置的 `NDK_HOME` 必须指向包含 `build/cmake/android.toolchain.cmake` 的单个 NDK 目录，不可拼接多个版本。
3. 先本地演练：`pnpm publish:mobile --version <版本> --dry-run`。dry-run 不回写版本号，所以 `--version` 只在与当前版本相同时能走通；要升版本，就先手动改好四处版本，或直接正式发布。
4. 正式发布：`pnpm publish:mobile --version <版本>`。脚本依次：
   - 回写 apps/mobile 的 package.json、tauri.conf.json、Cargo.toml、Cargo.lock 四处版本；
   - 运行 `build:android:release`；
   - 用 aapt2 核对应用 ID 与版本，用 apksigner 读取签名证书，用 dexdump 确认 `proguard-jni.pro` 登记的 JNI 方法都在包里（缺失即拒绝，否则调用时闪退）；
   - 把 APK 和 latest.json 写到 `apps/mobile/release/`；
   - 与线上 latest.json 对账；
   - 先上传 APK，再上传 latest.json；
   - 打 `mobile-v<版本>` 标签（不推送）。
5. 构建或上传失败时版本号不回滚，修复后加 `--skip-build` 重试。线上已是同版本时需要 `--force`；不允许降级。签名证书与线上不同时拒绝发布，`--force` 也不放行。
6. 发布后打开 `https://dl.taunote.app/mobile/android/latest.json` 核对版本与 sha256；在装有旧版本的手机上从「我的 → 关于与更新」完成一次检查、下载、安装，确认数据保留。官网下载区随清单自动更新，无需重新部署。

判据：清单版本、APK 摘要与本地 `apps/mobile/release/` 一致，旧版本手机能覆盖升级。

## 正文字体发布到 R2

字体只在换上游版本时发布，不随 App 发版；客户端「我的 → 外观 → 正文字体」读取线上清单下载。

1. 换版本时改 `scripts/reading-fonts.mjs`：版本号、上游 URL（固定到发布 tag）、上游字体与许可文件的 sha256。
2. 准备 `pip install fonttools brotli` 与 R2 凭据（同上节）。
3. 本地演练：`pnpm publish:fonts --dry-run`。脚本核对上游摘要、转 WOFF2（单款约 1–2 分钟），产物与 `manifest.json` 写到 `apps/mobile/release/fonts/`，上游原始文件缓存在其下 `upstream/`。
4. 正式发布：`pnpm publish:fonts`。线上同版本同摘要的字体跳过文件上传；先传字体与许可，再传清单。
5. 发布后打开 `https://dl.taunote.app/fonts/manifest.json` 核对版本、大小与 sha256，在手机上下载一款字体并切换确认生效。

判据：清单与本地 `apps/mobile/release/fonts/manifest.json` 一致，手机能下载并切换。

## Qwen 运行包发布到 R2

**macOS arm64**

1. 在 Apple Silicon Mac 上使用 Python 3.12 或更高版本运行 `pnpm build:qwen-runtime`。构建脚本校验上游独立 CPython、许可文件和固定依赖的摘要，选用兼容 macOS 14 arm64 的 wheel，将压缩包与清单写入 `apps/desktop/release/qwen-runtime/`。变更依赖时，同时更新 [依赖版本与 wheel 摘要](/apps/desktop/src-electron/main/services/qwen/requirements.txt)。
2. 将压缩包解压到新目录。用其中的 `python/bin/python3.12 -I -B` 执行 [转录入口](/apps/desktop/src-electron/main/services/qwen/transcribe.py)，传入 16 kHz 单声道 WAV、本地识别模型、语言、对齐模型目录与结果 JSON 路径。对齐模型目录传空字符串可检验纯文字转录。断网后分别检查正文和字幕时间轴。
3. 使用字体发布所用的 R2 凭据运行 `pnpm publish:qwen-runtime`。对象路径包含压缩包的 SHA-256。脚本从公开地址回下载校验，成功后更新 [客户端固定清单](/apps/desktop/src-electron/main/services/qwen/bundle.json)。随客户端提交清单，旧客户端可继续下载自己固定的版本。

**Windows x64**

1. 核对 audio.cpp 发布页中 Windows x64 CPU portable 和 Vulkan portable ZIP 的版本、大小与 SHA-256，更新 [发布脚本](/scripts/publish-qwen-runtime.mjs) 内对应记录。
2. CPU 包运行 `pnpm publish:qwen-runtime --windows-x64`，GPU 包运行 `pnpm publish:qwen-runtime --windows-x64-gpu`。脚本校验上游原包，发布到 R2 的 `runtimes/qwen-audio-cpp/win32-x64/`，从公开地址下载验证后分别更新 [CPU 固定清单](/apps/desktop/src-electron/main/services/qwen/bundle-win32-x64.json) 和 [GPU 固定清单](/apps/desktop/src-electron/main/services/qwen/bundle-win32-x64-gpu.json)。
3. 在 Windows x64 的「设置 › AI 服务 › 语音 › 语音转录」中选 Qwen，先转纯文字，再下载时间对齐模型转字幕。检查点击字幕能定位到对应语音，在 AMD、Intel 或 NVIDIA 显卡机器上检查安装前的系统显卡名称与运行包建议；下载 GPU 包后确认界面自动更新为实际可用的 Vulkan 显卡。单次改用 GPU，核对进度显示的设备名称、字幕时间和模型文件复用，再手动切回 CPU。未检测到 Vulkan 硬件时应提示切回 CPU。

## 说话人分离运行包发布到 R2

音频笔记的「区分说话人」使用 sherpa-onnx 的离线分离程序与两个模型，按平台（darwin-arm64 / darwin-x64 / win32-x64）合成一个运行包，由 [发布脚本](/scripts/publish-diarization-runtime.mjs) 生成并上传。在 macOS 或 Linux 上运行（要保留可执行权限）。

1. 升级上游时，核对 sherpa-onnx 发布页各平台 `shared` 包（Windows 用 `shared-MT-Release`）与切分、声纹模型的大小和 SHA-256，更新脚本里的固定记录。
2. `pnpm publish:diarization-runtime --dry-run` 只打包不上传：下载并校验上游文件，组装 `bin/`、`lib/`、`models/`、`licenses/`、`NOTICE.txt`、`runtime.json`；与本机同平台的包用四人中文录音冒烟，至少分出两个说话人才通过。
3. 使用 R2 凭据（`R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`）运行 `pnpm publish:diarization-runtime`，可加 `--platform <平台>` 只发一个。对象路径含压缩包 SHA-256，脚本从公开地址回下载校验后写入 [客户端固定清单](/apps/desktop/src-electron/main/services/speaker-diarization/)；上游与布局都没变时直接跳过。随客户端提交清单，旧客户端继续下载自己固定的版本。
4. 在 Windows x64 上打开「设置 › AI 服务 › 语音 › 语音转录 › 说话人模型」下载，对一段两人对话的音频笔记执行「⋯ › 区分说话人」，确认分出两位说话人。

## 浏览器扩展发布到 R2

「Tau 伴读」上架应用商店之前，用户从官网下载 zip，在浏览器开发者模式下「加载未打包的扩展程序」安装；官网页尾下载卡读取同一份清单显示版本与入口。Chrome 在 Windows、macOS 上不允许安装商店以外的打包扩展（crx），这是只能分发 zip 的原因。

1. 准备 R2 凭据 `R2_ACCOUNT_ID`、`R2_ACCESS_KEY_ID`、`R2_SECRET_ACCESS_KEY`（与字体发布相同）。版本号只在 `apps/browser-extension/package.json` 一处。
2. 本地演练：`pnpm publish:extension --dry-run`。脚本构建并打包扩展，核对压缩包根目录 `manifest.json` 的版本，把 `Tau-Companion-v<版本>-chrome.zip` 与 `latest.json` 写到 `apps/browser-extension/.output/`。演练不回写版本号，`--version` 只在与当前版本相同时能走通；要升版本，先手动改好再演练。
3. 正式发布：`pnpm publish:extension`（加 `--version x.y.z` 会先回写版本号）。脚本依次：
   - `wxt zip` 构建并打包；
   - 核对压缩包根目录的 `manifest.json` 与发布版本一致；
   - 与线上 `latest.json` 对账：同版本需 `--force`，不允许降级；
   - 先上传 zip，再上传 `latest.json`。
4. 构建或上传失败时版本号不回滚，修复后加 `--skip-build` 重试。
5. 发布后打开 `https://dl.taunote.app/browser-extension/latest.json` 核对版本与 sha256；下载 zip 解压，按使用文档「收集与阅读」的步骤在本机浏览器加载，确认能完成配对、高亮与对话；打开官网首页，页尾下载卡出现扩展入口与新的版本号，无需重新部署官网。

判据：清单与本地 `apps/browser-extension/.output/latest.json` 一致，照使用文档的步骤能在 Chrome 与 Edge 加载并连接 Tau。

## iOS 构建与安装

用数据线连接 iPhone 或 iPad 后，在仓库根执行 `pnpm ios:install` 可构建 Release 并覆盖安装；多设备选择、签名准备与故障恢复按 [iOS 签名、构建和 TestFlight 手册](/docs/guides/ops-ios-signing.md)执行。App Store Connect 分发 IPA 不能像 APK 一样直接点开安装；该分发方式通过 TestFlight 安装，不要求先注册测试设备。

分开记录：归档/IPA 成功、Apple 上传与处理成功、内部群组可测试、真机实际安装及插件行为通过。前一项不能代替后一项。

## 插件下载安装与交付检查

1. 桌面进入“插件”，移动进入“我的 → 插件中心”，按本机平台选择可安装版本。桌面安装后检查启用状态；待生效时完整退出并重开应用。
2. 页面插件检查入口、保存与重启恢复；编辑器插件在正常卡片/文章检查插入、预览、保存、取消与重启后的正文保真。细项见 [正式宿主验收](/docs/guides/plugin-portability-hosts.md)。
3. 有入口但不能安装时，检查客户端版本/能力、生产平台开关、插件平台声明/最低版本和发布状态。协议见 [跨端插件架构](/docs/architecture/plugin-portability.md)，部署与回退按 [门户运维手册](/apps/plugin-portal/infra/运维手册.md)，不要通过调试来源覆盖修正正式包。
4. 交付记录保留源码提交、版本/构建号、平台/架构、产物路径、SHA-256、签名身份、发布范围和验证结果。最低系统、平板、性能、云同步等未测项目明确保留，不因打包或基础功能验收自动关闭。
5. 不用不同字节覆盖已发布版本；修复后生成新的平台发行版本或 iOS 构建号，重新核验并分发。上传更新服务器、发布插件和提交 App Store 上架分别按对应发行范围操作。
