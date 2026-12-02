# 本地模型目录验证

## 契约与文件压力

在仓库根目录执行：

```sh
pnpm --filter desktop exec vitest run src-electron/main/services/__tests__/model-storage.test.ts src-electron/main/services/__tests__/model-storage-host.test.ts src-electron/main/modules/__tests__/model-storage-downloads.test.ts src/features/settings/__tests__/ModelDirectoryRow.test.tsx src-electron/main/modules/__tests__/local-inference-client.test.ts
```

下载用例将传输定向到本机 HTTP 服务，真实执行仓库解析、流式写盘和取消，验证两种下载源写入所选目录、模型检测与文件位置一致，以及断线和取消时原模型可用。

压力用例需要显式开启。PowerShell：

```powershell
$env:TAU_MODEL_STORAGE_STRESS = "1"
pnpm --filter desktop exec vitest run src-electron/main/services/__tests__/model-storage.stress.test.ts
Remove-Item Env:TAU_MODEL_STORAGE_STRESS
```

判据：大量嵌套文件连续迁移后摘要一致；并发变更只提交一个同类请求；两类本机设置不相互覆盖；写盘失败后原模型可读，重试不泄漏独占权。性能数据不进入单测通过阈值。

## 真实模型与进程中断

在 `apps/desktop` 执行，显式传入已有模型的数据根目录和已安装的解码器路径：

```sh
node scripts/verify-model-storage.mjs --source-data "<包含 models、embedding-models、bin 的目录>" --ffmpeg "<ffmpeg 可执行文件>"
```

Windows 默认用系统离线语音生成有明确口播内容的测试录音；也可传 `--audio "<口播音频>"`。当前真实场景使用 bge-m3、Whisper Base、Windows Qwen 1.7B、Qwen 时间对齐模型及对应 GPU 运行包，先在设置里准备这些资产。脚本使用当前平台的 Electron 和推理 worker 执行生产路径。

脚本把模型复制到独立测试资料目录，仅借用原运行包和解码器执行文件；所有目录变更、清理和进程中断作用于测试副本。它不改用户的目录配置、模型选择或资料库。解码器发现边界固定到传入路径，避免测试触发用户工具的自动更新。

判据：跨盘迁移后 bge-m3 从新路径加载，输出维度、归一化和迁移前后相似度正确；并发推理期间不能迁移；空目录加载明确失败后能选回并继续推理；Whisper 和 Qwen 迁移前后转录一致，迁移后的对齐模型产出时间轴。复制、发布、配置提交和旧文件清理边界强制结束测试进程后，重启仍有完整模型且可安全重试；原始用户文件的摘要保持不变。

结果与日志在 `apps/desktop/output/model-storage/verification-*/`。成功后保留报告和日志、清理大型测试副本；传 `--keep` 可保留测试资料目录。失败时保留现场以便检查。跨盘测试目录由脚本创建在系统临时目录，因此工作目录与系统临时目录需要位于不同磁盘。
