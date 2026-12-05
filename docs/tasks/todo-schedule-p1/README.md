# 待办与日程专业体验升级（P1）

状态：进行中

目标：在 P0 完成双端数据与基础 UI 对齐的基础上，围绕高频效率、日历专业度与笔记生态闭环完成 P1 升级：简化待办模型并引入收件箱与批量操作、补齐桌面端拖拽排序 / 提醒 Snooze 与持久化去重 / 全局快录浮窗、支持日程原生重复事件与多笔记关联，并补齐移动端文档待办聚合视图与待办关联笔记。交互设计稿见 [mockup.html](mockup.html)。

---

## 需求

### 范围（P1 四个独立演进轨道）

1. **轨道 A：待办模型简化 + 收件箱（Inbox）+ 逾期一键顺延与批量操作**
   - **弱化显式类型切换**：桌面端 `TodoDrawer`、移动端 `TodoDetailPage` / `CreateTodoSheet` 不再把「普通 / 截止 / 周期」做成必选三态 Segmented；改为直觉化属性——设置截止日期自动归类为截止任务，开启重复开关自动归类为周期任务（底层 `todo_item.type` 与系统日历同步协议保持 100% 兼容，无破坏性迁移）。
   - **系统收件箱（`Inbox`）**：在 `todo_group` 增加系统分组 `system_type = 'inbox'`（默认标题「收件箱」），作为双端零摩擦收集默认落点（桌面侧栏置于项目列表顶部、移动端分组选择器置于「全部」之后、全局快录与未选项目的快速新建默认落入收件箱）。
   - **逾期一键顺延**：桌面端 `AgendaPanel` 的 `已逾期` 吸顶分组头与移动端逾期筛选条提供「全部顺延 ▾」（顺延至今天 / 顺延至明天 / 指定日期），单次事务批量改期并支持撤销提示。
   - **多选批量操作**：桌面端待办列表（支持工具栏「批量管理」开关或 `Cmd/Ctrl + 点击` / `Shift + 点击` 连选）与移动端长按进入多选态，底部浮起操作胶囊（改期 / 改优先级 / 加标签 / 移至项目 / 删除）。

2. **轨道 B：桌面端拖拽排序 + 提醒 Snooze / 持久化去重 / 全局快录浮窗**
   - **待办列表拖拽排序与跨区改期**：将桌面端 `TodosView` / `AgendaPanel` 接入既有的 `todo:move-and-reorder` IPC：
     - 「按项目」视图与子任务树支持上下拖拽手动排序；
     - 任意视图拖拽待办行至左侧边栏「收件箱 / 任意项目」实现跨项目移动；
     - 「按日期」视图拖拽待办行跨日期桶（如 `已逾期` → `今天`、`今天` → `明天`、`以后` → `无日期`）直接改期，保留原有时刻或设为当天全天。
   - **提醒引擎加固与 Snooze**：
     - 桌面端独立通知窗口（`/notification-host`）与 `NotificationCard` 突破当前 `slice(0, 2)` 按钮上限，支持「完成 / 推迟 ▾（10 分钟、30 分钟、1 小时、明早 9:00）/ 查看」；
     - 主进程 `todo-reminder.ts` 引入**持久化提醒回执与推迟表**，应用重启不再重复补发过去 24 小时已触发过的提醒；
     - 修复 `eventReminders()` 中 `start_date + start_time * 60000` 导致的夏令时 ±1 小时漂移（统一改用 `@tau/shared/calendar-utils` 的 `localEventInstant`）；
     - 修复 `dismissReminder()` 对 `remind_before === 0` 的 truthiness 误判。
   - **全局快录待办浮窗（`Cmd/Ctrl+Shift+T`）**：复用 `utility-windows.ts` 的常驻隐藏辅助窗模式（零冷启动），按快捷键可在任意桌面应用上方唤出紧凑快录浮窗，复用 `QuickAddBar` 的自然语言解析（日期 / 时间 / `!高` / `#标签` / `@项目`），回车直接入库（默认进收件箱）并自动隐匿。

3. **轨道 C：日程原生重复事件（`calendar_event` Recurrence）**
   - 在 `calendar_event` 之上新增原生重复规则表 `calendar_event_recurrence` 与单次例外表 `calendar_event_exception`（纯新增表，不改已有列结构）。
   - 支持频率：**每天 / 工作日 / 每周（多选周几）/ 每月（按几号，或按第 N 个周几，如「每月第 2 个周二」「每月最后一个周五」）/ 每年**；支持间隔与结束条件（永不 / 指定截止日期 / 重复次数）。
   - 读取区间日程时在内存中动态展开虚拟实例（不提前物化无限行）；编辑或删除重复日程时弹出标准三选一作用域确认：**「仅此日程 / 此日程及之后 / 所有重复日程」**。
   - 桌面端（`WeekView` / `MonthView` / `AgendaView` / `DayColumn` / `EventDrawer` / `EventDialog`）、移动端（`CalendarHomePage` / `CalendarEventEditPage` / `CalendarEventDetailPage` / `useTodayAgenda`）、桌面主进程提醒与 AI 工具统一接入。

4. **轨道 D：日程多笔记关联 + 移动端文档待办与关联笔记对齐**
   - **日程关联材料（`calendar_event_note_link`）**：对称复用 `todo_note_link` 架构（`ContentTable` 引用计数、`data_change_log` 触发器、脉络「被使用」反查），在桌面端 `EventDrawer` 与移动端 `CalendarEventDetailPage` 提供「关联材料」区（支持新建卡片/文章/日记或关联已有正文）。
   - **移动端「文档中」待办视图**：原生化接入既有 Rust 通道 `plugin_document_tasks.rs`（基于 `content_snapshots` 的 `json_tree` 解析与 `doc_task_settings`），在移动端 `TodoPage` 新增「文档中」视图，支持按来源文档分组查看、直接勾选写回原文、提升为独立待办、排除整篇文档。
   - **移动端待办关联笔记**：补齐移动端 `todo_note_link` 原生 Rust CRUD 命令与 `TodoDetailPage`「关联材料」区块（支持关联已有卡片/文章/日记、点击直达正文、移除关联），与桌面端对齐。

### 约束与非范围

- **Schema 兼容约束**：严格遵循 [数据库变更开发手册](/docs/guides/db-change-manual.md)。本阶段所有新增能力均通过新增表（`CREATE TABLE IF NOT EXISTS`）与索引完成，不修改存量表列；需同步更新 `scripts/db/check-schema-parity.mjs` 的表/索引计数常量与 `packages/ai/src/skills/internal/database-schema.md`，并执行 `pnpm db:schema:build / check / prepare`。
- **视觉与交互约束**：延续暖纸（`paper`）设计语言，浮层与抽屉保持实底无半透明遮罩，桌面端与移动端均严格复用现有页面壳层、字阶与交互语义。
- **不在 P1 范围内（留待 P2）**：外部 ICS 订阅与 Apple/Android 系统日历双向同步、移动端锁屏/桌面小组件、`data_change_log` 多端增量合并协议。

---

## 现状（调研结论）

| 能力               | 桌面端现状                                                                                                                                                               | 移动端现状                                                                                          | P1 要解决的缺口                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 待办模型与收集     | `TodoDrawer` 显式展示 `普通/截止/周期` Segmented；无系统收件箱，快录默认进当前组或首个用户组                                                                             | 同左（P0 兜底创建「默认清单」）                                                                     | 弱化 `normal/deadline` 心智负担；引入跨端统一的 `收件箱` 系统分组                          |
| 逾期整理与批量     | 只能逐条点开改期或删除，逾期堆积整理成本高                                                                                                                               | 同左                                                                                                | 增加逾期一键顺延 + 多选批量操作条                                                          |
| 列表拖拽排序       | 后端已有 `todo:move-and-reorder`，前端仅限日程侧栏拖入时间轴，待办页未接入                                                                                               | 已有上下移按钮                                                                                      | 桌面端待办页接入组内排序、跨项目拖入侧栏、跨日期桶拖拽改期                                 |
| 提醒与快录         | `NotificationCard` 硬截断 2 个动作；`remindedItems` 仅存内存重启重发；`eventReminders()` 有 DST 偏移；`dismissReminder` 漏判 `remind_before === 0`；无全局快录待办快捷键 | 使用本地调度提醒                                                                                    | 扩展通知卡 Snooze 菜单、持久化提醒回执与推迟时间、修两处 Bug、新增 `Cmd/Ctrl+Shift+T` 浮窗 |
| 日程重复           | `calendar_event` 仅支持单次事件（周期任务靠投影多行）                                                                                                                    | 同左                                                                                                | 原生 `calendar_event_recurrence` + `calendar_event_exception` 与三作用域编辑               |
| 笔记联动与文档待办 | 待办已有 `todo_note_link` 与 `文档中` 视图；日程仅有单个 `detail_content_id`                                                                                             | 无原生 `文档中` 视图（但 Rust `plugin_document_tasks.rs` 已就绪）；无 `todo_note_link` 原生 UI/命令 | 日程补 `calendar_event_note_link`（双端）；移动端补「文档中」与待办关联材料                |

---

## 方案

### 一、数据库 Schema 演进（纯新增表，保持向后兼容）

在 [packages/db-schema/schema/main/50_learning.sql](/packages/db-schema/schema/main/50_learning.sql) 与 [51_task_assistant.sql](/packages/db-schema/schema/main/51_task_assistant.sql) 中新增 4 张表（均遵循 `INTEGER PRIMARY KEY AUTOINCREMENT` 或明确复合主键规则，见 [数据库变更开发手册](/docs/guides/db-change-manual.md)）：

```sql
-- 1. 日程原生重复规则（每条主日程最多 1 条规则；weekdays / month_weekday 与 todo_recurrence 一致，0=周日..6=周六）
CREATE TABLE IF NOT EXISTS calendar_event_recurrence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK(type IN ('daily','weekdays','weekly','monthly','yearly')),
  interval INTEGER NOT NULL DEFAULT 1 CHECK(interval >= 1),
  weekdays TEXT,                    -- JSON 数组，如 "[1,3,5]"
  month_day INTEGER,                -- 1..31（按月几号，与 month_nth 互斥）
  month_nth INTEGER,                -- 1..4 或 -1（每月第 N 个 / 最后一个周几）
  month_weekday INTEGER,            -- 0..6（配合 month_nth 使用）
  year_month INTEGER,               -- 1..12
  year_day INTEGER,                 -- 1..31
  end_date INTEGER,                 -- 本地零点时间戳（含当日），与 max_occurrences 二选一
  max_occurrences INTEGER,          -- >= 1
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL
);

-- 2. 日程重复单次例外（仅此日程删除 / 改期 / 改标题地点颜色）
CREATE TABLE IF NOT EXISTS calendar_event_exception (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,        -- 指向主 calendar_event.id
  occurrence_date INTEGER NOT NULL, -- 原定实例的本地零点时间戳（身份键）
  is_deleted INTEGER NOT NULL DEFAULT 0 CHECK(is_deleted IN (0,1)),
  override_event_id INTEGER,        -- 仅此实例编辑后拆出的独立 calendar_event.id（is_deleted=0 时非空）
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL,
  UNIQUE(event_id, occurrence_date)
);

-- 3. 日程关联多笔记（对称 todo_note_link，接入 ContentTable ref_count 与脉络反查）
CREATE TABLE IF NOT EXISTS calendar_event_note_link (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL,
  content_id INTEGER NOT NULL,
  title TEXT,
  type TEXT,                        -- card | article | diary | project_item 等
  sort_index INTEGER NOT NULL DEFAULT 0,
  create_time INTEGER NOT NULL,
  update_time INTEGER NOT NULL
);

-- 4. 提醒投递与推迟状态（持久化去重 + Snooze，替代主进程内存 Set）
CREATE TABLE IF NOT EXISTS reminder_delivery (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reminder_key TEXT NOT NULL UNIQUE, -- 如 "todo:12:1765000000000:600000" / "event:45:1765000000000:900000"
  owner_type TEXT NOT NULL CHECK(owner_type IN ('todo','event')),
  owner_id INTEGER NOT NULL,
  occurrence_date INTEGER,           -- 重复实例日期，单次事件为 NULL
  status TEXT NOT NULL CHECK(status IN ('delivered','snoozed','dismissed')),
  snooze_until INTEGER,              -- status='snoozed' 时的下次唤醒时间戳（ms）
  fired_at INTEGER NOT NULL,
  update_time INTEGER NOT NULL
);
```

- **清理触发器**：在 `51_task_assistant.sql` 补齐 `AFTER DELETE ON calendar_event` 级联清理 `calendar_event_recurrence`、`calendar_event_exception`（按 `event_id` 或 `override_event_id`）及 `reminder_delivery`（按 `owner_type/owner_id`）；`calendar_event_note_link` 删除由业务层走 `ContentTable` 减引用计数（同 `todo_note_link`）。
- **变更日志**：在 `52_data_changes.sql` 为 `calendar_event_recurrence`、`calendar_event_exception`、`calendar_event_note_link` 补齐 `dc_*` 触发器，变更时向 `data_change_log` 投递对应主 `event` 的 `upsert`。
- **索引**：在 `90_indexes.sql` 新增 `idx_cal_recur_event`、`idx_cal_exc_event_date`、`idx_cal_exc_override`、`idx_cal_note_event`、`idx_cal_note_content`、`idx_reminder_delivery_owner`、`idx_reminder_delivery_snooze`。

---

### 二、轨道 A：待办模型简化 + 收件箱 + 逾期顺延与批量操作

1. **系统收件箱（`system_type = 'inbox'`）**
   - **初始化**：桌面端 `todo-group.ts#ensureSystemGroups` 与移动端 `todo.rs#ensure_system_groups` 幂等补齐 `is_system = 1, system_type = 'inbox'` 分组（默认标题按当前语言写入「收件箱 / Inbox」，展示名由前端 i18n 按 `systemType` 映射，允许存在但不允许删除或归档）。
   - **统计口径**：与其他虚拟系统组（`all/normal/deadline/recurring` 按类型聚合）不同，`inbox` 是**真实持有待办的实体分组**（`todo_item.group_id = inboxGroup.id`）。`getSystemGroupStats` 统计 `inbox` 为 `group_id = inbox.id AND is_archived = 0 AND is_completed = 0`（含其下未打卡周期项）。
   - **默认落点**：未指定项目的新建入口（桌面顶栏快录在「全部」视图下、全局快录浮窗、移动端全局 `+` 菜单新建待办）默认归属 `inbox.id`；当用户在某具体项目内新建时，仍归属当前项目。
2. **UI 弱化 `normal/deadline` 类型切换**
   - **写入派生规则**：保持 `todo_item.type` 存储不变，由字段联动自动维护：
     - 开启重复规则 → `type = 'recurring'`；关闭重复规则 → 有 `due_at` 则 `deadline`，否则 `normal`；
     - 非重复任务设 `due_at` → `type = 'deadline'`，清 `due_at` → `type = 'normal'`。
   - **展示精简**：桌面 `TodoDrawer` 移除独立「类型」Segmented 行，直接呈现「截止日期」与「重复」两行；移动端 `TodoDetailPage` 与 `CreateTodoSheet` 同步去掉「普通 / 截止」二选一，直接提供「截止日期」与「重复」入口。
3. **逾期一键顺延与批量操作**
   - **批量 IPC / 命令**：
     - 桌面端新增 `todo:batch-update`（单事务执行 `reschedule | setPriority | addTags | moveGroup | delete`，返回 `{ updatedIds, undoSnapshot }` 供轻量撤销 Toast）；
     - 移动端新增 `todo_batch_update_items` 同构命令。
   - **逾期顺延算法**：对选中逾期项（默认全部未完成且 `type !== 'recurring'` 且 `due_at < startOfToday`）：
     - 若原 `due_at` 含具体时刻（非 `23:59:59` 兜底时刻），保留原时分并移至目标日；
     - 否则设为目标日 `23:59:59`；同步刷新关联系统日历事件与提醒回执。
   - **失败行为**：单条批量事务内若某 ID 已被删除则跳过并继续提交其余项，结果返回实际变更数；全部失败或校验不通过时整事务回滚并 Toast 报错，保持多选状态不丢失。

---

### 三、轨道 B：桌面端拖拽排序 + 提醒 Snooze / 持久化去重 + 全局快录浮窗

1. **桌面端待办拖拽排序与跨区操作**
   - 接入既有 `todo:move-and-reorder`（输入 `{ itemId, targetGroupId, targetParentId, newSortIndex }`）及改期更新。
   - **交互契约**：
     - 指针拖拽阈值 `5px` 防误触点击打开抽屉；拖起时卡片浮起随指针移动，原地保留虚线占位槽，周围兄弟行实时让位并配合 FLIP / `layout` 过渡动画（松手后卡片平滑落位，不使用静态插入线）；
     - **组内排序**（「按项目」视图）：拖放重新计算相邻 `sortIndex` 并乐观更新 TanStack Query 缓存；
     - **跨项目移动**（任意视图）：拖悬至左侧 `TodosNav` 某项目或「收件箱」高亮底色，松手即迁移 `groupId`；
     - **跨日期桶改期**（「按日期」视图）：拖入 `今天` / `明天` / `本周稍后` / `无日期` 桶时自动改写 `dueAt`（周期任务不可跨日期桶改期，悬停提示禁放态）。
2. **提醒引擎改造（`apps/desktop/src-electron/main/modules/todo-reminder.ts`）**
   - **持久化去重**：每次扫描窗口 `[now - 24h, now]` 时先查 `reminder_delivery`：
     - `status = 'dismissed'` → 跳过；
     - `status = 'delivered'` → 跳过（应用重启后不会重发）；
     - `status = 'snoozed'` 且 `snooze_until > now` → 跳过；当 `snooze_until <= now` 时重新弹窗并更新 `status = 'delivered', fired_at = now`。
   - **过期清理**：启动时清理 `fired_at < now - 7d` 且 `status != 'snoozed'` 的历史回执，控制表体积。
   - **DST 与边界修复**：
     - `eventReminders()` 统一使用 `localEventInstant(e.startDate, e.allDay ? 0 : (e.startTime ?? 0))` 计算事件基准时刻，消除夏令时 ±1h 漂移；
     - `dismissReminder()` 改为 `remind_before !== null && remind_before !== undefined` 判断（修复 `remind_before === 0` 准点提醒无法关闭的 Bug）。
   - **通知卡片 UI（`packages/ui/src/primitives/Notification.tsx` + `/notification-host`）**：
     - 放开 `actions` 上限至 3 项，支持动作项携带 `menu?: { id, label }[]`（在通知卡片内联展开轻量选项行，避免跨透明窗口边界弹出被裁切）；
     - 待办/日程提醒卡片动作统一为：`完成`（待办专属主按钮）+ `推迟 ▾`（展开行：`10 分钟` / `30 分钟` / `1 小时` / `明早 9:00`）+ `查看`。
3. **全局快录待办浮窗（`Cmd/Ctrl+Shift+T`）**
   - 复用 `utility-windows.ts` 的常驻隐藏辅助窗模式（宽度 `540px`，圆角无边框实底纸感面板，高度随解析标签条自适应 `96px–156px`，居中偏上屏幕 28% 处弹出）。
   - 渲染专用轻量路由 `/quick-todo`，直接复用 `QuickAddBar` 的 NLP 解析引擎（支持日期/时间、`!高/!中/!低`、`#标签`、`@项目`），默认落点为「收件箱」。
   - 按 `Enter` 提交入库后短暂展示 600ms「已加入收件箱」确认并自动 `hideAuxiliaryWindow`；按 `Esc` 或失焦立即隐藏；快捷键支持在「设置 › 快捷键」中自定义或停用，冲突时降级提示不崩溃。

---

### 四、轨道 C：日程原生重复事件

#### 1. 共享规则展开引擎（`@tau/shared/calendar-utils` & Rust `calendar_recurrence.rs`）

扩展共享算法 `expandCalendarEventOccurrences(master, rule, exceptions, rangeStart, rangeEnd)`，双端测试共用同一份 JSON Fixture 保证 100% 一致：

```ts
// 伪代码：按查询区间展开原生重复日程（不修改数据库）
function expandCalendarEventOccurrences(master, rule, exceptions, rangeStart, rangeEnd) {
  const durationDays = master.endDate ? diffDays(master.startDate, master.endDate) : 0;
  const excByDate = new Map(exceptions.map(e => [e.occurrenceDate, e]));
  const dates = generateRuleDates(master.startDate, rule, {
    from: addDays(rangeStart, -durationDays), // 覆盖跨天实例的前置起点
    to: rangeEnd,
  });

  const out = [];
  for (const occDate of dates) {
    const exc = excByDate.get(occDate);
    if (exc?.isDeleted) continue; // 仅此实例已删除
    if (exc?.overrideEventId) continue; // 已拆为独立 override 行，由主查询直接返回
    out.push({
      ...master,
      occurrenceDate: occDate,
      isRecurringInstance: true,
      recurrenceRule: rule,
      startDate: occDate,
      endDate: durationDays > 0 ? addDays(occDate, durationDays) : null,
      startUtcMs: master.allDay ? null : localEventInstant(occDate, master.startTime),
      endUtcMs: master.allDay
        ? null
        : localEventInstant(addDays(occDate, durationDays), master.endTime),
    });
  }
  return out;
}
```

- **按第 N 个周几计算（`month_nth` + `month_weekday`）**：
  - `month_nth` ∈ `{1, 2, 3, 4}`：取该月 1 号起第 `N` 次出现 `month_weekday` 的日期；
  - `month_nth === -1`：取该月最后一天往前首次出现 `month_weekday` 的日期（如「每月最后一个周五」）。
- **独立例外行标记**：被「仅此日程」编辑拆出的 `override_event_id` 本身是标准 `calendar_event` 行（正常参与区间查询、搜索、提醒与关联材料），同时通过 `calendar_event_exception.override_event_id` 反查得知其属于某重复序列（展示「已偏离重复序列」标识）。

#### 2. 编辑 / 删除三作用域状态机

```mermaid
flowchart TD
    A["用户编辑或删除重复日程实例 (masterId, occDate)"] --> B{"选择作用范围"}
    B -->|"仅此日程 (this)"| C1["编辑：新建独立 override calendar_event + 写 exception(occDate, overrideId)<br/>删除：写 exception(occDate, is_deleted=1)"]
    B -->|"此日程及之后 (following)"| C2["若 occDate == master.startDate：等价「所有」<br/>否则：截断旧规则 end_date = occDate - 1 天；<br/>删除旧序列 >= occDate 的 exception；<br/>编辑时以 occDate 为起点新建新 master + 新 recurrence 规则"]
    B -->|"所有重复日程 (all)"| C3["编辑：原地更新 master 与 recurrence（保留已有时间偏移，必要时重算跨日差）<br/>删除：删除 master + 级联删 recurrence / exception / override 行"]
    C1 --> D["单事务提交 + 写 data_change_log + 刷新日历与提醒"]
    C2 --> D
    C3 --> D
```

- **跨端交互**：
  - 桌面端 `EventDrawer` / `EventDialog` 在「全天」行下方新增「重复」行（复用与 `TodoDrawer` 一致的暖纸轻量 Popover，增加「每月第 N 个周几」选项）；保存/拖拽改期/删除重复实例时弹出 `ConfirmDialog` 三选项。
  - 移动端 `CalendarEventEditPage` 复用 `RecurrenceSheet` 扩展版（支持按第 N 个周几）；详情页与编辑页修改/删除重复实例时弹出 `ActionSheet` 三选项。
  - 日程卡片左上/标题尾带 `↻` 徽标（`11px`，`ink-3`），已偏离实例显示 `↻` 带斜杠弱化图标。
- **失败与并发保护**：若目标重复主事件已被删除或 `update_time` 变更（多端/AI 并发），接口返回明确冲突错误并刷新当前视图，禁止静默覆盖。

---

### 五、轨道 D：日程多笔记关联 + 移动端文档待办与关联笔记对齐

1. **日程关联多笔记（`calendar_event_note_link`）**
   - **桌面端主进程**：新增 `calendar-event-note-link.ts`（镜像 `todo-note-link.ts`），IPC 通道 `calendar:note-link:list / add / create-and-link / remove / reorder`。绑定正文时调用 `ContentTable.incrementRefCount`，移除或删除日程时调用 `decrementRefCount`，并接入 `entity_lineage` / 脉络「被使用」反查，让笔记侧可看到「被哪场会议/日程引用」。
   - **移动端 Rust**：新增 `calendar_note_link.rs` 及对应 Tauri 命令，复用移动端 `ContentLinkPickerSheet` 选择卡片/文章/日记。
   - **UI 位置**：
     - 桌面端 `EventDrawer`（及 `EventDialog` 展开态）在「备注」上方新增「关联材料」区块，1:1 复用 `TodoDrawer` 的 `NoteLinksSection` 视觉（实体类型图标 + 标题 + 点击跳转 + `新建 ▾` / `关联已有`）。
     - 移动端 `CalendarEventDetailPage` 在富文本详情卡上方新增「关联材料」卡，支持点击跳转卡片/文章/日记与管理关联。
2. **移动端「文档中」待办视图**
   - **复用既有后端**：移动端 `apps/mobile/src-tauri/src/database/plugin_document_tasks.rs` 已实现基于 `content_snapshots` 的 `json_tree` 扫描、`document_task_header` 解析、本地勾选写回与 `doc_task_settings` 排除/提升逻辑。P1 将其核心查询与变更抽为 `pub(crate)` 原生模块 `document_tasks.rs`，暴露 4 个 Tauri 命令：
     - `doc_tasks_list`（返回按来源文档分组的未排除文档待办 + 数量统计）；
     - `doc_tasks_toggle`（勾选/取消写回正文并触发 `content_snapshots` 刷新）；
     - `doc_tasks_promote`（提升为独立 `todo_item` 并写入 `doc_task_settings(kind='promoted')`）；
     - `doc_tasks_exclude_document`（整篇不收集，写入 `doc_task_settings(kind='excluded')`）。
   - **移动端 UI**：在 `TodoPage` 顶部视角/分组切换器中并列提供「文档中」入口（带未完成计数）；列表按来源文档卡片分组展示，支持直接勾选、点击标题跳转原文档、左滑/菜单执行「转为独立待办」与「本文不收集」。
3. **移动端待办关联笔记（`todo_note_link`）**
   - 在移动端 Rust 补齐 `todo_note_link_list / add / remove` 命令（同样维护 `contents.ref_count`），在 `TodoDetailPage` 子任务下方接入「关联材料」区块，复用 `ContentLinkPickerSheet` 关联已有卡片/文章/日记，点击卡片直达对应阅读页。

---

## 决策（待确认项）

以下 4 项在进入编码前需要确认，设计稿已按推荐项呈现：

1. **日程重复实例存储方式**
   - **推荐**：规则表 + 例外表，读取时按区间虚拟展开；仅对用户单独编辑过的单次实例物化为独立 `calendar_event` 行。
   - **备选**：预先物化未来 2 年所有实例行（查询简单但修改规则易脏数据、同步体积大、无限重复需后台补行）。
2. **系统「收件箱（Inbox）」的作用范围**
   - **推荐**：双端统一启用 `system_type = 'inbox'`，桌面端置于侧栏项目列表顶部，移动端置于分组切换「全部」之后；未选项目的快录（含全局 `⌘⇧T`）默认落入收件箱；老库升级自动补建，不迁移已有项目的任务。
   - **备选**：仅桌面端启用或作为可选开关默认关闭。
3. **全局快录待办快捷键默认值**
   - **推荐**：`Cmd/Ctrl+Shift+T`（与现有全局快速卡片 `Cmd/Ctrl+Shift+N` 语义成对，支持在设置中改键或关闭）。
   - **备选**：`Alt+Space` 或默认不绑定由用户手动开启。
4. **待办「预计耗时（`estimated_minutes`）」是否纳入 P1**
   - **推荐**：**不纳入 P1**，保持待办表单轻量化（避免增加录入负担）；排期时长直接由日程时间块表达。
   - **备选**：在 `todo_item` 增加 `estimated_minutes` 列（需升级 `main-version.json` 24 → 25）。

---

## 进度

- [x] 完成 P1 架构调研、Schema 设计与双端方案文档
- [x] 完成 1:1 复原应用 UI 的可交互设计稿（[mockup.html](mockup.html)）
- [x] 用户确认方案、设计稿交互及使用自有 `@tau/ui` `Select` 组件约束
- [x] 轨道 A：待办模型简化 + 收件箱 + 逾期顺延与批量操作
- [x] 轨道 B：桌面端实时拖拽排序 + 提醒 Snooze / 持久化去重 + 全局快录浮窗
- [x] 轨道 C：日程原生重复事件（Schema + 共享展开算法 + 双端 UI）
- [x] 轨道 D：日程多笔记关联 + 移动端文档待办与待办关联笔记
- [ ] 待用户视觉与交互验收（含真实窗口 / 移动端实机走查），验收通过后执行任务收尾沉淀与目录退役

---

## 验证

### 设计阶段验证

- `pnpm check:docs`：校验本任务文档与 `docs/README.md` 索引无死链。
- 浏览器打开 [mockup.html](mockup.html) 交互走查 4 个场景（桌面待办 / 桌面日程 / 提醒卡片与全局快录 / 移动端双端对齐）与明暗主题切换。

### 实施阶段验收标准（待编码完成后执行）

- **Schema 与契约**：`pnpm db:schema:build && pnpm db:schema:check && pnpm db:schema:prepare` 全绿，`check-schema-parity.mjs` 与 `database-schema.md` 计数一致。
- **共享算法**：`@tau/shared` 重复日程展开（含每月第 N 个周几、闰年、跨天、例外覆盖、三作用域截断）TS 与 Rust 共用 Fixture 单测全绿。
- **桌面端**：`pnpm --dir apps/desktop exec tsc --noEmit` 零报错；提醒持久化去重、DST 边界、`remind_before === 0` 与重复日程三作用域单测通过。
- **移动端**：`pnpm --dir apps/mobile exec tsc --noEmit`、`cargo test --manifest-path apps/mobile/src-tauri/Cargo.toml --lib` 与 `cargo clippy` 零警告。
