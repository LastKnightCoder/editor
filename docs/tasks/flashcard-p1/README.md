# 闪卡 P1 专业管理与诊断升级

状态：已完成（待用户视觉验收与最终收尾）

目标：在 P0 科学复习底座之上，补齐「自定义学习 / 今日搁置 / 手动改期」「真实保留率 / 水蛭卡诊断 / 30·90 天负荷预测」「桌面端大卡库按需加载与虚拟列表」以及「层级卡组」，全程保持零主库 Schema 变更与双端同步兼容。

## 交互设计稿

[mockup.html](./mockup.html)（6 个可交互场景，支持明/暗暖纸主题、2,400 卡虚拟滚动演示与快捷键 `B` 搁置）。

## 范围与核心设计

1. **自定义学习（Custom Study）+ 今日搁置（Bury）+ 手动改期（Reschedule）**
   - 自定义学习提供 5 个快捷预设（考前全量突击、近期错题、易忘水蛭卡、按标签专题、提前复习未来到期）与自由组合筛选，默认「练习模式（不修改 FSRS 排期，答错仅本轮重练）」，可选切换「正常计入排期」。
   - 今日搁置将单卡隐藏至下一学习日切点（`buriedUntil = nextStartMs`），到期自动恢复，复习中支持快捷键 `B` / 菜单操作并带 Toast 撤销；卡组页有今日已搁置卡时显示顶条并支持一键取消搁置。
   - 手动改期支持快捷天数（今天/1/3/7/14/30 天）与自定义天数，自动对齐学习日切点，默认仅移动 `due_time`、可选同步调整稳定度，支持 Toast 撤销。

2. **真实保留率（True Retention）+ 水蛭卡（Leech）诊断 + 7/30/90 天预测**
   - 真实保留率仅统计跨天巩固评分（前次间隔 ≥ 1 天，剔除同轮学习步与练习模式），按「幼年卡 <21 天」「成熟卡 ≥21 天」「全部」拆解并与目标保留率直接对比；样本不足（<10 次）诚实展示提示。
   - 调度设置新增水蛭卡规则：遗忘阈值（默认 `8` 次，`0` 关闭）与触发动作（默认「仅标记提醒」，可选「标记并自动暂停」）；复习中达阈值给非阻塞提醒，概况抽屉与卡组筛选提供一键治理与专练入口。
   - 桌面概况抽屉与移动统计页的未来负荷预测支持 `7 / 30 / 90` 天切换。

3. **桌面端大卡库性能重构（按需加载 + 虚拟列表）**
   - 主进程新增轻量列表摘要查询（或去除 `references.content` 预加载，仅返回卡面摘要与 `referenceCount`），仅在打开编辑窗或复习翻面点开参考抽屉时通过单卡/参考接口按需加载完整正文；
   - `DeckBoard` 接入 `@tanstack/react-virtual` 虚拟列表，保持 2,000+ 张卡片下恒定 DOM 节点与即时搜索/多选体验。

4. **层级卡组（Nested Decks）**
   - 保持单纸面布局（不开第二条侧栏）：总览页以可折叠树形行展示父子卡组（建议上限 3 层），父行聚合全子树今日计划并支持一键合并复习；顶栏仅展示「今日总览 + 顶层卡组 pills」，进入卡组后用页内面包屑与子组 chips 钻取。
   - 新建/编辑卡组弹窗增加「上级卡组」选择（自动过滤自身及后代防止成环），卡组菜单支持「新建子卡组」；删除父卡组明确提示是否连带子卡组或将子卡组上提。

## 数据模型（零主库 Schema 变更）

- **层级卡组关系**：`flashcard_decks.meta` JSON 新增 `parentId?: number | null`（同 `meta.schedule` 一并随 `.db` 同步；删除/移动时由前后端共享纯函数校验无环且深度 ≤ 3）。
- **今日搁置**：`flashcards.data.srs` 新增 `buriedUntil?: number | null`（学习日切点毫秒时间戳）；`buildTodayPlan` 与移动端复习队列查询在 `buriedUntil > nowMs` 时自动跳过，过切点即自然恢复，无需定时任务清理。
- **水蛭卡配置**：全局/卡组调度配置 `FlashcardScheduleConfig` 新增 `leechThreshold: number`（默认 `8`）与 `leechAction: "tag" | "suspend"`（默认 `"tag"`）。
- **真实保留率与 90 天预测**：纯 SQL 聚合 `flashcard_reviews`（按前次 `interval >= 1 day` 分幼年/成熟）与 `flashcards.due_time`，零新表。

## 模块方案与主流程

```text
@tau/shared
  ├─ flashcard-schedule.ts : 扩展 buriedUntil、leechThreshold/Action、buildDeckTree / subtree aggregation、buildCustomStudyQueue
  └─ flashcard-analytics.ts: computeTrueRetention（幼年/成熟口径）、buildForecast(7/30/90d)

桌面主进程 / 移动 Rust 后端
  ├─ listDeckSummary / listCardSummaries（桌面列表不再预拉 references.content）
  ├─ getCardReferences / getCardById（编辑窗与参考抽屉按需拉取）
  ├─ buryCard / unburyDeckCards / rescheduleCard（返回可撤销快照）
  ├─ getRetentionStats（7d / 30d / all 幼年与成熟真实保留率）
  └─ updateDeck 校验 parentId 无环且深度 ≤ 3

核心流转：
  自定义学习 → buildCustomStudyQueue(cards, filter)
              ├─ practiceOnly = true  → 仅会话内重排与统计，不调用 submitReview 落库
              └─ practiceOnly = false → 走正常 submitReview 更新 FSRS

  复习按 B   → buryCard(cardId, nextStudyDayStartMs) → 写 data.srs.buriedUntil
              → 队列移除当前卡 + Toast「撤销」→ 撤销清空 buriedUntil 并恢复队列位
```

## 已确认决策

1. **层级卡组存储方式**：存入 `flashcard_decks.meta.parentId`（零 SQL Schema 变更、天然兼容跨端同步），前后端共享校验无环且最大深度 3 层。
2. **自定义学习的「练习模式」落库策略**：完全不写入 `flashcard_reviews`，仅在会话内做错题重练与撤销，避免污染真实保留率、热力图与每日限额。
3. **删除父卡组时的子卡组处理**：在删除事务内将直接子卡组自动提升一级（`child.meta.parentId = deleted.meta.parentId`），仅删除目标卡组及其直接卡片。
4. **层级卡组的每日限额继承**：遵循 Anki v3 语义（子卡组先守各自每日限额，再按父卡组上限公平轮转兜底）。
5. **下拉选择器规范**：桌面端一律使用 `@tau/ui` `Select`，移动端一律使用自定义触控 pill / `BottomSheet` 选择器，闪卡域禁用原生 HTML `<select>`。

## 进度

- [x] P1 交互设计稿与技术方案定稿（4 项产品取舍 + 自定义 Select 约束）
- [x] `@tau/shared` 共享层（层级卡组树、Anki v3 子树计划、自定义学习、改期、真实保留率、7/30/90 天预测）
- [x] 桌面端 Electron 后端与命令（轻量化列表摘要 + 参考资料按需加载、搁置/改期/真实保留率/水蛭卡/删除提升子组）
- [x] 移动端 Tauri Rust 后端与 TS 绑定（与桌面端契约对齐）
- [x] 桌面端前端（折叠层级树、`@tanstack/react-virtual` 虚拟列表、按需加载参考资料、自定义学习/改期/搁置/易忘卡、真实保留率与 7/30/90 天预测）
- [x] 移动端前端（全自定义选择器、层级卡组、自定义学习、改期/搁置/易忘卡、真实保留率与 7/30/90 天预测）
- [x] 官网读者文档同步（`apps/website/content/docs/flashcards.md`）与跨端自动化验证
