# 闪卡 P0 专业体验升级

状态：待用户视觉验收

目标：将 Tau 闪卡从“可用的 FSRS 内置模块”升级到“可替代专业软件长期使用的 P0 体验”——补齐同轮学习步重考、每日新卡/复习限额与学习日切点、可配置 FSRS-6、复用 `@tau/editor` 的富文本填空/答案/解析，以及桌面与移动端反向功能缺口对齐。

## 需求与用户裁决

1. **同轮学习步重考（Learning / Relearning）**：点「忘记」/「模糊」按学习步（默认新卡 `1m, 10m`、遗忘 `10m`）落库真实 `due_time` 并重新插回本轮队列；当无其他到期卡且存在 `learnAheadMinutes`（默认 20m）内到期的学习卡时自动提前出卡，不干等倒计时。
2. **每日限额与学习日切点**：采用「全局默认 + 卡组可选独立覆写」（默认每日新卡 `20`、每日复习 `200`、学习日切点 `04:00`、顺序 `review-first`），新卡池余量不压垮今日队列，支持总览「临时追加 10 张」。
3. **FSRS-6 可配置**：支持按全局/卡组调整期望保留率（`0.75–0.97`，默认 `0.90`）、确定性 Fuzz 间隔抖动（默认开）、最大间隔上限（默认 `365 天`），并展示实时负荷与间隔预览。
4. **复用 `@tau/editor` 升级富文本与填空**：
   - 题干、补充说明、问答参考答案、解析统一复用 `@tau/editor`（桌面 `getFlashcardKit`、移动 `getMobileFlashcardKit`）；
   - 选择题选项保持轻量文本输入；
   - `data.answer` / `data.explanation` 保留纯文本同步写入，新增 `data.answerRich` / `data.explanationRich` 存储 `Descendant[]`，100% 向后兼容老客户端、AI 评判、全局搜索与插件 SDK；
   - 填空复习态不再使用会丢公式/代码/图片的极简解析器，而是通过共享 `ClozeReviewContext` 在 `<Editor readonly />` 内渲染 `flashcard-blank` 行内输入/点击揭晓胶囊；
   - 填空默认模式：桌面默认「打字作答」、移动默认「点击揭晓」，两端均可一键切换并记住偏好，打字模式默认开启宽松判分（大小写、空白/标点归一、长度 ≥4 允许 1 字符编辑距离）。
5. **双端对齐**：
   - 桌面补齐：卡组内搜索、标签/难度筛选、排序切换、原位展开多选批量条（移动/暂停恢复/三态标签/改难度/5 秒撤销删除）、概况抽屉半年热力图、编辑窗 FSRS 状态与重置记忆进度；
   - 移动补齐：复习顶栏撤销（Undo）、⋯ 单卡菜单（编辑/暂停/跳过）、Notebook 出处展示、右滑手势改为「记得 Good」、卡组「已暂停」筛选与暂停/恢复、修正移动端卡组统计 `due_cards` 未排除 `suspended` 的缺陷。

## 数据模型与跨端协议（零主库 Schema 变更）

- **全局调度配置**：存主库 `workspace_preferences` 表，`key = "flashcards.schedule"`，随 `.db` 天然同步。
- **卡组调度覆写**：存 `flashcard_decks.meta` JSON 的 `schedule` 字段。
- **卡片学习步与遗忘次数**：存 `flashcards.data` JSON 的 `srs?: { learning: { kind: "new" | "relearn"; stepIndex: number } | null; lapses: number; resetToken?: string; suspensionToken?: string; suspendedStatus?: "new" | "learning" | "review" }`。桌面/移动后端 `updateFlashcard` 强制保留库内现有 `data.srs`，避免编辑内容覆盖并发复习状态；暂停时记录原状态与唯一 `suspensionToken`，恢复请求携带并在事务内核验该凭据后采用原状态，调度与重置/撤销事务维护 `data.srs`，重置撤销核验唯一 `resetToken`，拒绝覆盖后续评分。
- **富文本答案与解析**：存 `flashcards.data` 的 `answerRich?: Descendant[]` 与 `explanationRich?: Descendant[]`，同时回写纯文本 `answer` / `explanation`。
- **今日已用限额与热力图**：实时聚合 `flashcard_reviews`；新评分在 `notes` 保存 `{ type: "tau.flashcard-review", usage: "new" | "review" | "learning", notes: string | null }`，原备注保存在内层。无标记的旧记录按首评 `MIN(review_time)` 兼容统计；全局与卡组分别采用生效的本地学习日边界，无需新表。

## 模块方案

- `@tau/shared`：
  - `fsrs-schedule.ts`：向后兼容扩展 `FsrsScheduleOptions`（`desiredRetention`、`maxIntervalDays`）。
  - `flashcard-schedule.ts`：调度配置规范化、学习日边界、确定性 Fuzz、完整学习步+FSRS 状态机 `scheduleCardReview`、今日限额队列规划 `buildTodayPlan`。
  - `flashcard-cloze.ts`：宽松填空判分 `judgeClozeBlank` 与模式/容错偏好持久化。
  - `flashcard-cloze-context.ts`：跨端共享 `ClozeReviewContext` 契约，供桌面与移动 `flashcard-blank` 扩展在只读 `<Editor />` 内渲染填空交互。
- 桌面主进程（`apps/desktop/src-electron/main/modules/tables/flashcard.ts`）：新增 `get-schedule`、`save-schedule`、`today-usage`、`daily-stats`、`reset-card-progress`，改造 `submitReview` / `undoReview` / `updateFlashcard`。
- 移动后端（`apps/mobile/src-tauri/src/database/flashcard*.rs`）：对齐 `flashcard_schedule.rs`、新增 `flashcard_get_schedule` / `flashcard_save_schedule` / `flashcard_today_usage` / `flashcard_plan_candidates` / `flashcard_get_cards` / `flashcard_undo_review` / `flashcard_reset_card_progress`，补齐 `update_card` 的 `status` 字段和 `update_deck` 的 `meta` 字段。
- 桌面前端（`apps/desktop/src/features/flashcards/`）与移动前端（`apps/mobile/src/features/flashcard/`）：落地对应 UI 与交互。

## 主流程

```text
进入闪卡页 → 读取 decks + cards + globalSchedule + todayUsage
           → buildTodayPlan(cards, decks, todayUsage, globalSchedule, now, extraNew)
           → 今日计划（受限额保护）+ 新卡池余量（可临时追加 10 张）

开始复习 → 队列含已到期旧卡 + 今日额度新卡 + 学习中卡片
        → 提交评分 rating
        → scheduleCardReview(card, rating, now, effectiveSchedule)
           ├─ 进入/留在学习步（Again / Hard / 非末步 Good）
           │   → 落库 due_time = now + stepMs, status = "learning", data.srs.learning
           │   → 前端重排插入本轮队列（到期或 Learn Ahead 20m 内自动取出）
           └─ 毕业/巩固（末步 Good / Easy / 巩固卡正常评分）
               → FSRS-6 计算天级间隔 + 可选确定性 Fuzz + 对齐学习日切点
               → 落库 status = "review", data.srs.learning = null
        → 返回 undo 凭据（含 previous.srs）→ ⌘Z / 移动撤销原子还原库与队列
```

## 交互设计稿

[mockup.html](./mockup.html)（含 7 个可交互场景与明暗暖纸主题）。

## 进度

- [x] 交互设计稿定稿与取舍确认
- [x] Batch 1：`@tau/shared` 跨端调度/填空/Context 内核与单测
- [x] Batch 2：桌面 Electron 主进程与移动 Tauri Rust 后端对齐
- [x] Batch 3：桌面总览限额、调度设置、筛选批量、热力图
- [x] Batch 4：桌面沉浸复习（同轮重考）与 `Editor` 富文本填空/答案/解析
- [x] Batch 5：移动端复习/编辑/卡组对齐
- [x] Batch 6：全链路类型检查、双端测试与官网文档同步

## 验证

- 闪卡相关测试：共享层 39、桌面 83、移动前端 27、Rust 21，共 170 项通过。
- TS / Rust 调度对拍：四个时区 36,864 组扩展场景及 66 组取整边界场景一致。
- 双端 `tsc --noEmit`、Rust Clippy、双端 Vite 生产构建与桌面启动检查通过。
- 数据库边界、文档与格式检查通过；主库 Schema 未因本次升级发生变更。
- 双端实机交互与视觉验收尚待用户完成。
