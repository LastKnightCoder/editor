# 待办与日程 P1：高频交互手感打磨（方案与交互设计稿）

状态：待验收（Batch 1–4 全部落地并完成自动化验证，待用户视觉验收后按收尾三步退役）

目标：在 P0 消除基础逻辑断层的基础上，围绕高频录入、日历直接操纵、键盘流效率、节假日信息与跨窗/侧栏收集五个触点打磨桌面与移动端交互手感，使待办与日程的日常操作达到专业桌面工具（Things 3 / Fantastical / TickTick）的跟手程度。交互设计稿见 [mockup.html](mockup.html)。

---

## 一、需求范围（5 条独立轨道）

| 轨道       | 主题                                                     | 用户可见结果                                                                                                                                                                                                                                                                     | 端范围                                                |
| ---------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| **轨道 1** | 统一快录语法 + 自动补全 + 点选器 + 日程重复词 + 中英混输 | 输入 `#`/`@` 实时弹出候选联想；待办快录补齐「日期」「项目」点选并消除 `#` 图标歧义；日程快录支持 `每周二 10点 站会` 等重复词；中英日期时间词（`tomorrow 3pm` / `next fri`）通用解析                                                                                              | 桌面端为主（纯解析层进 `packages/shared` 供双端复用） |
| **轨道 2** | 日程直接操纵 + 右键菜单 + 抽屉轻编辑                     | 周视图支持**上边缘缩放改开始时间**与下边缘改结束时间；月视图支持**拖拽日程条直接改期**（保留跨度与时刻）；月/周/议程/时间线日程块统一支持**右键菜单**（编辑、复制、改日历、专注、转待办、删除）；单次日程在 `EventDrawer` 改为**轻编辑自动保存**，消除高频「未保存修改」打断弹窗 | 桌面端                                                |
| **轨道 3** | 待办 & 日程单键快捷键                                    | 待办页支持 `J/K` 移动、`Space` 完成、`Enter` 详情、`1/2/3/0` 优先级、`T` 改到今天、`D` 选日期、`N` 快录；日程页支持 `M/W/A` 切视图、`T` 今天、`[`/`]` 翻页、`C` 新建、`P` 开关待安排、`L` 开关时间线；全部登记进 `shortcuts/registry.ts` 速查表                                  | 桌面端                                                |
| **轨道 4** | 日历「休/班」微角标 + 重复日程跳过法定节假日             | 复用已有 `holiday-service` / `calendar_holidays` 30 天本地缓存，在月视图、周视图列头、移动端月历展示克制的「休」「班」角标（可开关）；重复日程支持「跳过法定节假日」选项（遇节假日跳过当次，避免堆积到节后首日）                                                                 | 双端（桌面 + 移动）                                   |
| **轨道 5** | 「待安排」面板升级 + 全局快录连续录入                    | 日程页「待安排」面板新增状态筛选 chips（全部 / 未排期 / 逾期 / 高优）、项目筛选、面板内快速新建待办、行内快捷排到今天；`QuickTodoWindow` 支持「连续录入」开关与 `⇧⏎` 临时保活，连续记多条不反复唤窗                                                                              | 桌面端                                                |

### 约束与非范围

- **视觉与交互约束**：严格遵循 [个人偏好](/docs/preferences.md) 暖纸语言（`paper` 主题 token、实底浮层、悬停不上浮不改尺寸、每屏至多一枚 primary 实心按钮、破坏性操作优先 Toast 撤销）。
- **Schema 约束**：轨道 1 / 2 / 3 / 5 以及轨道 4 的「休/班」角标均为**零 Schema 变更**；仅轨道 4 的「重复日程跳过法定节假日」需在 `calendar_event_recurrence` 新增可空/带默认值的 `exclude_holidays INTEGER NOT NULL DEFAULT 0`（按 [数据库变更开发手册](/docs/guides/db-change-manual.md) 执行；若决策点 3 选择延后，本轮可彻底零 Schema 变更）。
- **非范围（留待 P2）**：外部 ICS 订阅与 CalDAV / EventKit 双向同步、全宽日视图、移动端周时间轴、待办“完成后重复”与已完成 Logbook、系统菜单栏迷你窗口。

---

## 二、现有代码调研结论

| 能力                | 当前实现位置                                                                                                                                                                                                                                                                           | 真实缺口与摩擦点                                                                                                                                                                                            | 可直接复用的地基                                                                                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 快录解析与输入条    | `apps/desktop/src/utils/quickDateTime.ts`<br>`apps/desktop/src/features/todos/quickAdd.ts`<br>`apps/desktop/src/features/schedule/quickAdd.ts`<br>`apps/desktop/src/features/todos/components/QuickAddBar.tsx`<br>`apps/desktop/src/features/schedule/components/ScheduleQuickAdd.tsx` | ① 待办快录标签用 `@`，但按钮和列表都用 `#` 图标，心智打架；② 输入 `#`/`@` 无联想补全；③ `QuickAddBar` 缺「日期」「项目」点选；④ 日程快录不支持重复词；⑤ `quickDateTime.ts` 仅中文正则                       | `TagPickerPanel`、`DatePickerPanel`、`Popover`、`Menu`、`todos/quickAdd` 周期正则、已有的 `shared/quick-add/format.ts`                                                             |
| 日程拖拽与右键      | `apps/desktop/src/hooks/useEventDrag.ts`<br>`apps/desktop/src/features/schedule/components/WeekView/index.tsx`<br>`apps/desktop/src/features/schedule/components/MonthView/index.tsx`<br>`apps/desktop/src/features/schedule/components/EventChips.tsx`                                | ① `useEventDrag` 仅有 `"move" \| "resize"`（只支持下边缘），缺上边缘缩放；② 月视图只接收 `TODO_DRAG_TYPE`，自身日程条不支持拖拽改期；③ 所有日程块无 `ContextMenu`，复制/改日历/删日程必须先点开抽屉         | `useEventDrag` 的指针捕获 + 15 分钟吸附 + `Esc` 取消机制；`MonthView.dayAtDrop` 的网格坐标换算；`useScheduleMutations` + `pendingDeleteStore`（撤销删除）；`RecurrenceScopeDialog` |
| 日程详情抽屉        | `apps/desktop/src/features/schedule/components/EventDrawer.tsx`<br>`apps/desktop/src/features/schedule/components/EventDialog/useEventForm.tsx`                                                                                                                                        | 与 `TodoDrawer`（即改即存）割裂：改一下标题、日历或提醒就必须点底栏「保存」，直接切看下一条会频繁弹出「有未保存修改」确认框                                                                                 | `useEventForm` 已有 `save` / `dirty` / `isRecurring` / `isSystemCalendarEvent` / `contentVersion` 守卫与失焦保存能力                                                               |
| 单键快捷键          | `apps/desktop/src/features/todos/views/TodosView.tsx`<br>`apps/desktop/src/features/schedule/views/ScheduleView.tsx`<br>`apps/desktop/src/features/shortcuts/registry.ts`                                                                                                              | 两页均只有 `⌘/` 聚焦快录；`TodosView` 行支持 `Enter`/`Space` 但无 `J/K` 游标移动与快捷动作；`ScheduleView` 无视图切换/翻页/新建单键                                                                         | `@tau/ui` 的 `isEditableTarget`、`usePage().navigator.current()`、`shortcuts/registry.ts` 自动渲染快捷键速查与设置页                                                               |
| 法定节假日          | `apps/desktop/src-electron/main/modules/holiday-service.ts`<br>`apps/mobile/src-tauri/src/database/calendar_holidays.rs`<br>`packages/shared/src/utils/calendarRecurrence.ts`                                                                                                          | 双端均已接入 `timor.tech` 并带 30 天本地缓存，且数据里已区分「休（法定假日）」和「班（调休工作日）」，但仅内部供周期待办顺延使用，**日历界面完全未消费**；`calendar_event_recurrence` 无 `exclude_holidays` | `HolidayServiceModule`（`HolidayType: 0\|1\|2\|3`）、`calendar_holidays.rs`（`HashMap<String, bool>`）、`calendarOccurrencesInRange`                                               |
| 待安排面板 & 快录窗 | `apps/desktop/src/features/schedule/components/TodoPanel.tsx`<br>`apps/desktop/src/features/todos/windows/QuickTodoWindow.tsx`                                                                                                                                                         | ① `TodoPanel` 只有搜索框，无法过滤「未排期 / 逾期 / 高优」或按项目收窄，也不能在日程页直接新建一条待办并立刻拖进时间轴；② `QuickTodoWindow` 回车 380ms 后必隐藏，连续记 3 件事要按 3 次 `⌘⌥T`               | `useTodoSnapshot`、`useTodoSchedules`、`useTodoMutations`、`QuickAddBar`、`quick-todo:hide` IPC                                                                                    |

---

## 三、模块方案与跨模块契约

### 轨道 1：快录统一解析 + 输入联想 + 点选器

#### 新增 / 调整模块

| 模块                                                                                               | 职责                                                                                                                                                                                                                                                                                              | 依赖                                                                             |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `packages/shared/src/utils/quickDateTime.ts`（从 desktop 上移，desktop 原路径做 re-export 后清理） | 纯函数：扩展中英双语日期/时刻/时段解析（新增 `today`/`tomorrow`/`tmr`/`tonight`/`next mon..sun`/`mon..sun`/`3pm`/`14:30-16:00`/`in 2 days`）及通用周期词提取 `extractRecurrence(input)`（`每天`/`daily`/`every day`、`工作日`/`weekdays`、`每周一、三`/`every tue,thu`、`每月15号`/`monthly 15`） | 无外部运行时依赖                                                                 |
| `apps/desktop/src/features/shared/quick-add/QuickAddAutocomplete.tsx`（新增）                      | 受控轻量候选浮层：监听输入框光标前的 `#词` 或 `@词`，支持 `↑/↓` 移动、`Enter`/`Tab` 选中补全并替换当前触发片段、`Esc` 关闭浮层（不清空输入框）                                                                                                                                                    | `@tau/ui` (`AnchoredPanel` / 定位样式)                                           |
| `apps/desktop/src/features/todos/components/QuickAddBar.tsx`                                       | ① 接入 `QuickAddAutocomplete`（`#` 联想项目，`@` 联想标签并支持新建）；② 右侧点选器补齐「日期（今日/明天/下周一/自定义）」「项目（含收件箱）」「优先级」「标签（图标改为 `Tag`，与 `#` 语义彻底解耦）」；③ 解析回显支持点击任一 chip 清除或修改                                                   | `QuickAddAutocomplete`, `DatePickerPanel`, `TagPickerPanel`, `todos/quickAdd.ts` |
| `apps/desktop/src/features/schedule/quickAdd.ts` & `ScheduleQuickAdd.tsx`                          | ① 复用 `extractRecurrence` 解析日程重复词，返回 `recurrence: CalendarEventRecurrence \| null`；② 接入 `QuickAddAutocomplete`（`#` 联想可写日历，`@` 联想最近用过地点 `useRecentLocations`）；③ 提交时若带 `recurrence`，直接写入 `createEvent({ ..., recurrence })` 并在回显区显示重复 chip       | `quickDateTime.ts`, `QuickAddAutocomplete`, `useScheduleMutations`               |

#### 核心流程（快录输入与补全仲裁）

```mermaid
flowchart TD
  A["用户输入字符"] --> B{"光标前是否命中触发符<br/>#word 或 @word ?"}
  B -- 否 --> C["关闭联想浮层<br/>实时运行 parseQuickAdd 渲染预览 chips"]
  B -- 是 --> D["按触发符过滤候选列表<br/>(项目/日历 或 标签/最近地点)"]
  D --> E{"按键事件"}
  E -- "↑ / ↓" --> F["移动高亮候选 (preventDefault)"]
  E -- "Tab / Enter" --> G["替换光标前触发片段为完整词 + 尾空格<br/>关闭浮层（不提交整行）"]
  E -- "Esc" --> H["仅关闭浮层 (stopPropagation)<br/>不清空输入框，不触发外部 Esc"]
  C --> I{"按 Enter 且浮层关闭"}
  I -- 标题为空 --> J["轻量 toast 提示缺少标题，保持焦点"]
  I -- 合法 --> K["合并文本解析 + 手动点选覆盖值 → 落库"]
```

---

### 轨道 2：日程直接操纵 + 右键菜单 + 抽屉轻编辑

#### 新增 / 调整模块

| 模块                                                                                             | 职责                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 接口与失败行为                                                                                                                                     |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/desktop/src/hooks/useEventDrag.ts`                                                         | 将 `EventDragMode` 从 `"move" \| "resize"` 扩展为 `"move" \| "resize-start" \| "resize-end"`；`dragTarget` 新增 `resize-start` 分支：`start = clamp(origin.start + delta, 0, origin.end - MIN_MINUTES)`，`end` 保持不变                                                                                                                                                                                                                                                                        | 纯函数导出供单测；松手提交失败时 `WeekView` 回退原事件位置并弹错误 Toast                                                                           |
| `apps/desktop/src/features/schedule/components/WeekView/index.tsx`                               | 在可编辑单日日程块顶部新增 6px `cursor-ns-resize` 上边缘热区（触发 `"resize-start"`），底部热区触发 `"resize-end"`；拖拽中块内实时显示新起止时刻（如 `09:30 – 11:00`）                                                                                                                                                                                                                                                                                                                         | 仅对 `isEditableEvent` 且非跨天块启用；拖动中 `Esc` 取消                                                                                           |
| `apps/desktop/src/features/schedule/components/MonthView/index.tsx`                              | 新增日程条原生/指针拖拽改期：可编辑日程条支持拖至目标日期格；单日/跨天均按 `deltaDays = targetDay - originAnchorDay` 整体平移 `startDate` 与 `endDate`（保留 `startTime`/`endTime`）；重复日程松手后弹出 `RecurrenceScopeDialog` 选作用域                                                                                                                                                                                                                                                      | 复用现有 `dayAtDrop` 网格命中计算；与 `TODO_DRAG_TYPE` 拖入互斥共存（通过 `dataTransfer` 自定义 MIME `application/x-tau-calendar-event` 区分）     |
| `apps/desktop/src/features/schedule/components/EventContextMenu.tsx`（新增）                     | 统一封装月/周/议程/时间线日程块的 `ContextMenu`：打开详情、复制日程（单次日程复制到明天同时间或当前日并打开/弹撤销，重复日程复制为独立单次副本）、移动日历（子菜单）、开始专注（定时非番茄日程）、转为待办 / 打开关联待办、删除（走 `pendingDeleteStore` 撤销）                                                                                                                                                                                                                                | 系统日历事件只显示「查看详情」「打开关联待办（若有）」；失败走既有 `ScheduleError` 提示                                                            |
| `apps/desktop/src/features/schedule/components/EventDrawer.tsx` & `EventDialog/useEventForm.tsx` | **单次可编辑日程轻编辑自动保存**：新增 `autoSave` 模式供 `EventDrawer` 传入 `useEventForm`：<br>• 离散属性（日历、全天开关、日期、时间、地点选择、提醒、重复规则初设）改动后**立即提交**；<br>• 标题 / 地点输入框在 `onBlur` 或 600ms 防抖后提交；<br>• 备注正文沿用自身防抖保存；<br>• 头部状态徽标显示「保存中… / 已保存」（失败时显示「保存失败 · 重试」并阻止静默丢改动）；<br>• **重复日程**（已有 `event.recurrence`）不走静默保存，仍保持显式「保存」→ 弹三作用域确认，防止误改整条系列 | 串行队列防并发乱序（新提交等待前一次落库，或按最新快照合并提交）；关抽屉时若有 pending 防抖立即 flush，仅在 flush 失败或重复日程未确认时弹挽留确认 |

#### 伪代码：轻编辑自动保存队列（`useEventForm`）

```ts
// 仅在 EventDrawer 且 !isNew && !isRecurring && !isSystemCalendarEvent 时启用
function scheduleAutoSave(mode: "immediate" | "debounced") {
  clearTimeout(debounceTimer);
  if (mode === "debounced") {
    debounceTimer = setTimeout(() => void flushAutoSave(), 600);
    return;
  }
  void flushAutoSave();
}

async function flushAutoSave() {
  if (!dirty || !validate()) return; // 标题为空或时间非法：标记行内错误，不提交
  if (savingRef.current) {
    queuedRef.current = true;
    return;
  }
  savingRef.current = true;
  setSaveStatus("saving");
  try {
    const snapshot = readCurrentValues();
    await persistSingleEvent(snapshot); // 复用现有 updateEvent + setEventReminders + saveNote
    captureBaseline(snapshot); // 推进基线，仅清空已提交字段的 dirty
    setSaveStatus("saved");
  } catch (err) {
    setSaveStatus("error"); // 保留 dirty，页头提供「重试」按钮
  } finally {
    savingRef.current = false;
    if (queuedRef.current) {
      queuedRef.current = false;
      void flushAutoSave();
    }
  }
}
```

---

### 轨道 3：待办 & 日程单键快捷键

#### 键位设计（全部遵守「可编辑区域自动让位」与「仅当前栈顶页面激活」）

| 页面                    | 按键                      | 行为                                                                        | 冲突检查                                |
| ----------------------- | ------------------------- | --------------------------------------------------------------------------- | --------------------------------------- |
| **待办页** (`todos`)    | `J` / `K`（或 `↓` / `↑`） | 在可见未完成列表中移动焦点行（自动 `scrollIntoView({ block: "nearest" })`） | 与数据库页 `K`/`J` 分属不同页面，无冲突 |
|                         | `Space`                   | 完成焦点待办 / 今日打卡（带撤销 Toast）                                     | 已在行内支持，提升为列表级焦点操作      |
|                         | `Enter`                   | 打开焦点待办详情抽屉                                                        | 同上                                    |
|                         | `1` / `2` / `3` / `0`     | 将焦点待办设为 高 / 中 / 低 / 无 优先级                                     | 与番茄页 `1-9` 分属不同页面，无冲突     |
|                         | `T`                       | 将焦点待办快速改期到「今天」（周期任务提示不可改期）                        | 无冲突                                  |
|                         | `D`                       | 为焦点待办打开「选择日期…」弹窗                                             | 无冲突                                  |
|                         | `N`                       | 聚焦顶部快速添加输入框（同 `⌘/`）                                           | 与闪卡页 `N` 分属不同页面，无冲突       |
|                         | `X`                       | 进入/切换当前焦点行的批量勾选态                                             | 无冲突                                  |
| **日程页** (`schedule`) | `M` / `W` / `A`           | 切换 月 / 周 / 议程 视图                                                    | 无冲突                                  |
|                         | `T`                       | 回到今天（触发 `goToToday()` 并滚回当前时刻）                               | 无冲突                                  |
|                         | `[` / `]`                 | 上一月/周 · 下一月/周（调用 `goToPrevious` / `goToNext`）                   | 无冲突                                  |
|                         | `C`                       | 打开「新建日程」弹窗（落于当前选中日）                                      | 无冲突                                  |
|                         | `P`                       | 开关右侧「待安排」待办面板                                                  | 无冲突                                  |
|                         | `L`                       | 开关右侧「当日时间线」抽屉                                                  | 无冲突                                  |
|                         | `Backspace` / `Delete`    | 当 `EventDrawer` 打开且焦点不在输入框内时，撤销式删除当前可编辑日程         | 与删除确认/输入态隔离                   |

#### 守卫与注册

- 新增轻量通用 hook `usePageShortcuts(pageKey, handlers, enabled)`（或复用 `isEditableTarget` + 检查 `document.querySelector('[role="dialog"][aria-modal="true"]')` 与 `Menu`/`Popover` 展开态，确保任一模态弹窗或浮层打开时单键不误触）。
- 在 `apps/desktop/src/features/shortcuts/registry.ts` 的 `daily` 分组下新增 `todos` 与 `schedule` 子分组（或对应 `featureKey` 条目），同步三语言 `shortcuts/locales/*.json` 与官网 `shortcuts.md`。

---

### 轨道 4：日历「休/班」微角标 + 重复日程节假日跳过

#### 跨端数据接口

| 端          | 新增只读查询接口                                                                                  | 返回结构                                                                                 | 失败降级                                                          |
| ----------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| 桌面主进程  | IPC `calendar:get-holidays-by-year`（暴露 `HolidayServiceModule.getYearHolidayMap(year)`）        | `Record<string, 2 \| 3>`（仅返回法定节假日 `2 = 休` 与调休上班 `3 = 班`，体积 < 1KB/年） | 离线且无本地磁盘缓存时返回 `{}`，界面静默不显示角标，不弹错误打扰 |
| 桌面渲染层  | `useCalendarHolidays(years: number[])`（react-query，`staleTime: Infinity`）                      | `Map<string, "off" \| "work">`                                                           | 同上                                                              |
| 移动端 Rust | Tauri command `calendar_get_holidays_by_year(year)`（复用 `calendar_holidays.rs` 的 `YearCache`） | `HashMap<String, String>` (`"off" \| "work"`)                                            | 同上                                                              |

#### 重复日程排除节假日（视决策点 3 确认是否合入本轮）

- **Schema 变更（仅 1 列）**：`calendar_event_recurrence` 新增 `exclude_holidays INTEGER NOT NULL DEFAULT 0 CHECK(exclude_holidays IN (0,1))`。
- **关键语义区分（避免踩坑）**：
  - **周期待办**（`todo_recurrence.exclude_holidays`）：保持原有「顺延到下一个工作日」语义（如“每月 1 号交房租”遇国庆顺延到 10 月 8 号，不能漏交）。
  - **重复日程**（`calendar_event_recurrence.exclude_holidays`）：采用**「跳过（skip）」**语义（如“每天/每周二 10:00 晨会”遇法定节假日直接跳过，不在节后第一天堆叠多场会议）；且当调休周末上班（`HolidayType === 3`）时，若规则为 `weekdays`（每个工作日），可选跟随法定工作日表将其视为工作日！
- **展开与提醒联动**：`calendarOccurrencesInRange` 新增可选 `holidayBehavior?: "shift" | "skip"`（默认 `"shift"` 保持待办向后兼容；日程传 `"skip"`），主进程 `expandRecurringCalendarEvents`、移动端 `calendar_recurrence.rs` 与提醒引擎统一传入已加载的节假日窗口。

---

### 轨道 5：升级「待安排」面板 + 全局快录连续录入

#### 1. 日程页「待安排」面板（`TodoPanel.tsx`）

- **筛选条**：搜索框下方新增单行紧凑筛选 chips（`全部` / `未排期` / `已逾期` / `高优`），点击切换，计数实时可见；旁侧提供轻巧的「项目下拉筛选」（全部项目 / 收件箱 / 具体项目），收窄后拖拽找任务效率翻倍。
- **面板内快建**：顶部或底部提供紧凑单行 `+ 添加待办…` 输入（回车直接调用 `createTodoFromQuickAdd` 写入当前筛选项目或收件箱，立即出现在面板首位并可直接拖入日历）。
- **行内快捷排期**：悬停/聚焦待办行时，右侧固定槽位显隐轻量「排到今天」按钮（或点击后设为当前选中日全天/默认 1 小时，带撤销 Toast），同时保留整行拖拽入月/周/时间线。
- **筛选状态**：保存在 `TodoPanel` 局部组件态或 `uiStore` 瞬态，切库重置。

#### 2. 全局快录浮窗连续录入（`QuickTodoWindow.tsx`）

- 底栏右侧新增轻巧切换：`连续录入`（默认关闭，不改变老用户“回车即隐”的轻快心智；快捷键提示 `⇧⏎ 连续`）。
- **单次模式（默认）**：`Enter` 提交 → Toast 提示 → 380ms 自动隐藏；按 `⇧⏎` 本次提交后**不隐藏**，清空输入框并留焦，临时进入连续录入。
- **连续模式（开启后）**：`Enter` 提交 → 立即清空输入框并保持焦点 & 保留当前所选项目 → 顶栏显示轻量暖色计数徽标 `本次已录 N 条` → 按 `Esc` 或点击窗口外失焦自动归零并隐藏。
- 注意：**开启连续模式时，仍保持 `QuickAddBar` 的「日期 / 项目 / 优先级 / 标签」点选与 `#`/`@` 联想能力**（且辅助窗高度按联想浮层需要微调或内部滚动，确保候选列表不被 150px 最小高度裁切！）。

---

## 四、已确认的关键决策（D1–D5）

以下 5 项设计裁决已按推荐方案确认，作为实现约束：

| 编号   | 决策项                                   | 最终结论                                                                                                                                                                                                                                             |
| ------ | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **D1** | **快录 `#` / `@` 语法与图标统一**        | 保留现有解析兼容（待办 `#项目` `@标签`、日程 `#日历` `@地点`），将待办标签按钮与标签展示图标统一改为 `Tag`（不再与 `#` 冲突），并接入 `#`/`@` 实时联想浮层及「日期 / 项目」点选按钮                                                                  |
| **D2** | **日程抽屉 `EventDrawer` 轻编辑范围**    | 仅对单次可编辑日程启用自动静默保存（离散属性点选即存、标题/地点失焦或 600ms 防抖保存、页头轻态提示「已保存」，撤掉底栏保存按钮与未保存弹窗）；重复日程保留显式保存 + 三作用域确认                                                                    |
| **D3** | **轨道 4 重复日程跳过节假日 & Schema**   | 本轮一并实现：在 `calendar_event_recurrence` 新增 `exclude_holidays INTEGER NOT NULL DEFAULT 0`（遵循 [数据库变更开发手册](/docs/guides/db-change-manual.md) 同步双端与 Rust），重复日程遇法定假日采用「跳过（skip）」语义，调休上班日补回工作日规则 |
| **D4** | **日历「休/班」角标默认显示规则**        | `zh-CN` / `zh-TW` 默认开启（可在日程视图设置中关闭），`en-US` 默认关闭（可手动打开）                                                                                                                                                                 |
| **D5** | **`QuickTodoWindow` 浮窗高度与联想承载** | 展开联想浮层或预览时经 `setBounds` 动态伸展窗高（约 `320px`），收起回紧凑态（约 `176px`），保证候选列表完整可见                                                                                                                                      |

---

## 五、分批落地顺序（确认后执行）

1. **Batch 1（零风险高频手感）**：轨道 3 单键快捷键 + 轨道 5（`TodoPanel` 筛选/快建 + `QuickTodoWindow` 连续录入）
2. **Batch 2（快录体验升级）**：轨道 1（中英 `quickDateTime` + 周期词 + `QuickAddAutocomplete` + 待办/日程双条升级）
3. **Batch 3（日历直接操纵与轻编辑）**：轨道 2（周视图双缘缩放 + 月视图拖拽改期 + `EventContextMenu` + `EventDrawer` 单次日程轻编辑自动保存）
4. **Batch 4（节假日双端闭环）**：轨道 4（双端 `get-holidays-by-year` + 月/周/移动日历「休/班」角标 + 视 D3 接入重复日程跳过节假日）

---

## 六、进度

- [x] 代码调研与现存架构盘点
- [x] 方案文档与 1:1 可交互设计稿（[mockup.html](mockup.html)）
- [x] 用户评审设计稿并确认 D1–D5 决策
- [x] Batch 1–4 实现与自动化验证
- [ ] 用户视觉验收
