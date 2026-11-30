# 导入回归与容量验证

在隔离 worktree 与沙盒中验证导入，不使用真实资料库。Agent 不截图走查；视觉与实际使用验收由用户完成。

## 定向回归

在 `apps/desktop` 运行：

```powershell
node node_modules/vitest/vitest.mjs run src/utils/__tests__/content-transfer.test.ts src/utils/__tests__/batch-import.test.ts src/utils/__tests__/import-dialects.test.ts src/features/transfer/import/__tests__/ImportDialog.test.tsx src/features/transfer/import/__tests__/importFlow.test.ts src/importers/__tests__/formats.test.ts src/importers/__tests__/enex-xml.test.ts src-electron/main/modules/tables/__tests__/content-import.test.ts src-electron/main/services/__tests__/import-history.test.ts src-electron/main/services/__tests__/import-workspace.test.ts
node node_modules/typescript/bin/tsc --noEmit
node node_modules/vite/bin/vite.js build --configLoader runner
node node_modules/@playwright/test/cli.js test e2e/import-formats.spec.ts --workers=1
```

真实上游夹具及许可在 `src/importers/__tests__/fixtures/upstream/`。断言正文语义、任务、表格、资源和来源错误；不以页面截图或完整输出快照替代。生产测试使用专用 HOME、临时资料库与网络隔离，并独立读取 SQLite 核对。

## 格式与数据流压力

```powershell
$env:TAU_IMPORT_STRESS='1'
node --max-old-space-size=768 node_modules/vitest/vitest.mjs run src/importers/__tests__/import-scale.test.ts --maxWorkers 1 --no-file-parallelism
```

默认 5,000 篇复杂 ENEX 笔记、128 MiB Base64 附件、20 万行含换行和转义引号的 CSV。可设置 `TAU_IMPORT_STRESS_NOTES`、`TAU_IMPORT_STRESS_ROWS`、`TAU_IMPORT_STRESS_ASSET_MIB`、`TAU_IMPORT_STRESS_HEAP_MIB` 控制负载与堆预算。必须核对诊断、实际提交数、表格行数、附件字节和哈希、表格超出存储预算时未创建业务对象、数据库重开，并检查 `output/import-scale/` JSON 中的基线、堆与 RSS 峰值。

此运行使用真实来源工作区、转换和所有权事务；容量用例把转换正文序列化进段落写入，以隔离流式管线容量。完整富文本写入另由生产宿主测试核对，不能把该容量结果单独当作富文本保真证明。

## 生产文件夹与 ZIP 压力

```powershell
$env:TAU_IMPORT_SCALE='1'
node node_modules/@playwright/test/cli.js test e2e/batch-import-scale.spec.ts --workers=1
```

默认分别导入 22,000 篇 Obsidian 笔记、交叉引用和 64 MiB 共用附件。`TAU_IMPORT_SCALE_COUNT` 可控制小规模排障。检查独立 SQL 计数、两端互链身份、附件去重与哈希、虚拟树挂载量，收集 `IMPORT_SCALE_RESULT` 中主进程和渲染进程的分阶段内存。计时与内存限制仅放在此类显式环境门控验证中。

比较不同条目数与附件大小时记录相同机器和运行时。正文、附件、CSV 总字节不应被整批保留；文件与链接的元数据仍会随条目增长。单篇预算、SQLite 行长、磁盘空间和远程上传提供方的单附件预算都属于容量边界。

已有项目位置选择单独运行：

```powershell
$env:TAU_IMPORT_TARGET_STRESS='1'
node node_modules/@playwright/test/cli.js test e2e/import-target-scale.spec.ts --workers=1
```

默认构造 22000 篇实际 SQLite 大正文作为已有目标，`TAU_IMPORT_TARGET_COUNT` 可调整排障规模。位置选择只允许元数据读取，测试关闭整批正文读取入口，核对虚拟挂载量与渲染堆预算；滚动到末尾选择父位置，真实追加并撤销，再逐条流式计算原目标正文的聚合哈希，确认没有修改原数据。结果写入 `output/import-scale/project-target-<数量>.json`。不要用加载完整正文后的筛选替代元数据接口，也不要用可访问名称全量定位的测试开销作为产品加载时间。

## 包外作者与正式注册

在仓库根运行 `node scripts/plugins/verify-portable-author.mjs output/import-author/report.json`，使用实际候选 tarball 在仓库外安装依赖并构建。报告必须为 passed，且 `importerArtifact.archive` 指向真实插件 ZIP。

在 `apps/desktop` 设置 `TAU_IMPORT_PLUGIN_ARTIFACT` 为该绝对路径，运行 `node node_modules/@playwright/test/cli.js test e2e/import-plugin.spec.ts --workers=1`。它安装并启用实际插件，经同一向导验证目录、互链、资源、停用后执行与撤销，并确认停用后不能扫描新计划。不要把 SDK 声明可编译等同于宿主已接入。

## 扩展来源与受限内存

Keep、Bear、Tomboy、Notion HTML 的真实导出验证位于对应 `src/importers/__tests__/*.test.ts`，生产流程位于 `e2e/import-keep.spec.ts`、`import-bear.spec.ts`、`import-tomboy.spec.ts`、`import-notion-html.spec.ts`。同时核对 Native 的 `import-database`、`import-workspace`、主库升级和来源信息事务测试。Keep 附件和 Bear Application Data 测试库按夹具说明区分原始字节与构造数据。

```powershell
$env:NODE_OPTIONS='--max-old-space-size=512 --max-semi-space-size=16'
$env:TAU_KEEP_STRESS='1'
node node_modules/vitest/vitest.mjs run src/importers/__tests__/source-scale.test.ts --maxWorkers 1 --no-file-parallelism
Remove-Item Env:TAU_KEEP_STRESS
$env:TAU_BEAR_STRESS='1'
node node_modules/vitest/vitest.mjs run src/importers/__tests__/source-scale.test.ts --maxWorkers 1 --no-file-parallelism
Remove-Item Env:TAU_BEAR_STRESS
Remove-Item Env:NODE_OPTIONS
$env:TAU_NOTION_STRESS='1'
node node_modules/@playwright/test/cli.js test e2e/import-notion-scale.spec.ts --workers=1
```

Keep 与 Bear 默认各生成 5000 篇大正文及 64 MiB 共用附件，经真实业务快照、来源表与分页撤销核对，记录实际 V8 总堆上限，防止误以为命令行标志已继承进测试工作进程。`TAU_SOURCE_STRESS_NOTES` 与 `TAU_SOURCE_STRESS_ASSET_MIB` 用于排障。Notion 以原始复杂导出和图片复制为 1000 篇，经生产渲染器、原生富文本入库、任务投影、互链、附件哈希和全量撤销验证；`TAU_NOTION_STRESS_GROUPS` 控制每组四篇的数量。该渲染器限制 V8 老生代 512 MiB、半空间 16 MiB，报告总堆上限与分阶段采样峰值；采样峰值不等于瞬时硬件峰值。

生成容量负载必须明确来源，不能写成等量真实用户笔记。正文与回执不得整批保留；复杂公式要对照原始 TeX、数量及公式后的正文，空提示块和任务状态不能只验证“存在一项”。

密集字面标点使用 `TAU_LITERAL_STRESS=1` 运行同一 `source-scale.test.ts`，保留上面的 `NODE_OPTIONS`。它处理 4 MiB 冒号与美元符号的富文本，核对内容哈希，避免保护标点时把每个字符扩成很长占位串而放大内存。原始私用区字符与链接目的地另有语义回归。

## 本机解析工作线程

OneNote 的实际桌面分区、手写、Word 附件、独立 makecab 产物及许可证位于夹具的 `onenote/` 目录。Roam 的 `roam/README.md` 区分公开 Help 图谱节选、贡献的主题导出与合成边界语料。对应 Native 回归在 `main/importers` 的格式目录；JSON 分片、代码边界、循环引用、重复标题、混合嵌套列表和来源损坏都必须按语义核对。

构建后运行 `e2e/import-onenote.spec.ts`、`import-roam.spec.ts` 与 `import-native.spec.ts`，覆盖真实宿主转换、待办投影、资源、来源信息、互链、撤销、工作线程取消、关闭后的资源回收及来源变更拒绝读取。

```powershell
$env:TAU_ONENOTE_PRODUCTION_STRESS='1'
node node_modules/@playwright/test/cli.js test e2e/import-onenote-scale.spec.ts --workers=1
Remove-Item Env:TAU_ONENOTE_PRODUCTION_STRESS
$env:TAU_ROAM_STRESS='1'
$env:TAU_ROAM_STRESS_PAGES='5000'
node node_modules/@playwright/test/cli.js test e2e/import-roam-scale.spec.ts --workers=1
```

OneNote 默认复制 500 个原始手写分区（1000 个页面），再同时导入原始分区加 1 GiB 未提交尾部及其独立 LZX 压缩包，共 1002 篇。它验证大文件的按需读取与解压，不代表 1 GiB 有效富文本。`TAU_ONENOTE_STRESS_SECTIONS` 可用于小规模排障。单独以 `TAU_ONENOTE_STRESS=1` 运行 `file-bytes.test.ts` 可在更小堆中复核随机读取字节数和缓存峰值。

Roam 将真实主题测试页复制为单个大 JSON 数组，保留复杂正文并添加有独立身份的跨页链接；同时对合法 64 MiB PCM WAV 做实际流式复制和 SHA-256 对账。`TAU_ROAM_STRESS_PAGES` 控制规模。两种生产压测都限制渲染堆并完成分页撤销，报告在 `output/import-scale/`；工作线程另受固定堆限制。

Samsung 的四份原始 SDOCX 及 CC BY 4.0 来源在夹具的 `samsung/` 目录，Native 转换、范围样式覆盖、原始 PNG 与 S-Pen 尾部边界都有回归。`e2e/import-samsung.spec.ts` 分别验证多选文件、文件夹与 ZIP 入口的真实入库、七处图片、手写、表格、代码及撤销。设置 `TAU_SAMSUNG_STRESS=1` 运行 `e2e/import-samsung-scale.spec.ts`，默认把四份原始文件复制为 1000 篇封入外层 ZIP；`TAU_SAMSUNG_STRESS_GROUPS` 控制每组四篇的数量，核对原生结构、来源信息、内存采样与全量撤销。

Journal 兼容夹具在 `journal/`，不能据此声称拥有未经改写的设备导出或原始 HEIC 照片。转换回归区分日期文字与时间戳，不推断时区；构造的媒体、缺失附件与扩展链接必须在测试中注明来源。

## Apple Notes

`src-electron/main/importers/apple-notes/__tests__/` 读取未改写的公开正文/表格样本；数据库外壳与媒体是明确构造的数据，原始设备备份仍须单独验收。检查 UTF-16 范围、RTL、重名/重复 UUID、循环目录、加密/回收站/损坏和来源版本；`import-database` 回归须包含活动 WAL 快照与越界定位拒绝。

运行 `e2e/import-apple-notes.spec.ts` 验证文件夹、ZIP、带活动 WAL 的单 SQLite 路径，独立核对数据库中的正文、任务、表格、资源、互链和撤销。设置 `TAU_APPLE_NOTES_PRODUCTION_STRESS=1` 运行 `e2e/import-apple-notes-scale.spec.ts`；默认 5000 份公开正文副本、768 MiB 无关字段与 64 MiB 实际附件，核对全量实体/来源、附件哈希、进程峰值和全量撤销。Protobuf 解压/字段展开拒绝的门控用例在 `protobuf.test.ts`，以当前测试中的环境变量启用。

## 在线来源与结构预算

`main/importers/online/__tests__/` 使用固定上游手写协议样本，按 `online-api/SOURCE.md` 区分协议模拟和真实账号数据。检查 API 版本、opaque cursor、记录 / 属性 / 块分页、权限与 429、私网 / 跳转拒绝、令牌不落盘、正文结构和附件字节。`e2e/import-online.spec.ts` 在隔离 HTTP 服务上运行真实生产 IPC / Worker / 数据写入，核对连接失败后重试、正文 / 文本表格、任务、附件、互链、撤销和关闭时断开请求。物理表按既有延迟回收规则保留，撤销应核对数据库入口移除、引用归零和待回收登记，不能把立即硬删物理表写成契约。

```powershell
$env:TAU_ONLINE_IMPORT_STRESS='1'
node --max-old-space-size=256 node_modules/vitest/vitest.mjs run src-electron/main/importers/online/__tests__/scale.test.ts --maxWorkers 1 --no-file-parallelism
```

默认 Airtable 2 万条、Notion 5000 页，每组引用一个 64 MiB 合法 PCM WAV；分页动态生成，完整经过磁盘索引 / 原生转换 / 资源落盘 / 哈希核对，容量模式只去掉服务的真实时间配额。它不替代生产写入或真实账号验收。

真实账号验收使用仅含测试数据的 Base / 页面：在窗口输入有读取权限的令牌，预先保留记录 ID、层级、正文关键内容、附件哈希、关联预期和缺失 / 无权限对象清单；独立核对 Tau 中的实际数据并撤销。令牌不放到测试文件、命令参数、仓库或报告。没有实际账号运行结果时，明确记录未验收。

`packages/content-import` 的定向回归覆盖诊断风暴、稠密 Markdown、嵌套和极宽 CSV；工作区回归覆盖索引预算与批量子包句柄释放。以 `TAU_CONTRACT_STRESS=1` 和 `--max-old-space-size=128` 运行 `packages/plugins` 的 `editor-contracts.scale.test.ts`，复核 60 层正文创建 / 修复的堆与内容隔离，结果写入同一 `output/import-scale/` 目录。

大表撤销使用 `TAU_TABLE_RELEASE_STRESS=1` 与 `--max-old-space-size=192` 运行 `main/modules/tables/__tests__/data-table-release.scale.test.ts`；用 SQLite 生成大于 64 MiB 的文本表，真实释放并恢复引用，检查待回收登记与行数 / 字节。它不以 JavaScript 预先构造完整表数组，也不把堆占用和 SQLite 原生内存混为一谈。
