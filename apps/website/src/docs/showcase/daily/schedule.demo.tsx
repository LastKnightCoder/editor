/**
 * 日程月视图：顶部一句话快速添加（识别时间、#日历、@地点，回车加到对应那天）；从右栏「待安排」把待办拖进某一天，
 * 或双击空格子新建全天日程；点一天选中，点日程看详情里的地点。
 * 结构按 features/schedule 的 CalendarHeader、ScheduleQuickAdd、MonthView、EventChips、EventDrawer 与 TodoPanel 重建。
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  GripVertical,
  ListTodo,
  MapPin,
  Navigation,
  Plus,
  Sparkles,
  Sun,
  TriangleAlert,
  Video,
} from "lucide-react";
import { Button, IconButton, Menu, cn } from "@tau/ui";
import { AppWindow } from "../AppWindow.tsx";
import { parseScheduleQuickAdd } from "./quickAdd.ts";

type Cal = "work" | "life" | "study";

interface Event {
  id: number;
  day: number;
  title: string;
  cal: Cal;
  time?: string;
  end?: string;
  location?: string;
  fresh?: boolean;
}

const CAL_VAR: Record<Cal, string> = {
  work: "var(--tau-tag-1)",
  life: "var(--tau-tag-3)",
  study: "var(--tau-tag-2)",
};
const CAL_NAME: Record<Cal, string> = {
  work: "工作",
  life: "生活",
  study: "学习",
};
const CALS = Object.keys(CAL_NAME) as Cal[];
const CAL_NAMES = CALS.map(cal => CAL_NAME[cal]);
const calByName = (name?: string) => CALS.find(cal => CAL_NAME[cal] === name);

/** 与 schedule/eventTone.ts 同一套：数据色 + 14% 混入纸面的软底 */
const toneStyle = (cal: Cal) =>
  ({
    "--cal": CAL_VAR[cal],
    "--cal-soft": "color-mix(in srgb, var(--cal) 14%, var(--tau-bg-surface))",
  }) as CSSProperties;

const INITIAL_EVENTS: Event[] = [
  {
    id: 1,
    day: 6,
    title: "读书会",
    cal: "study",
    time: "19:30",
    end: "21:00",
    location: "市图书馆",
  },
  { id: 2, day: 13, title: "季度复盘", cal: "work" },
  {
    id: 3,
    day: 16,
    title: "体检",
    cal: "life",
    time: "08:30",
    end: "10:00",
    location: "市第一医院",
  },
  {
    id: 4,
    day: 21,
    title: "选题评审",
    cal: "work",
    time: "10:00",
    end: "11:00",
    location: "https://meeting.tencent.com/dm/q8Fk2",
  },
  { id: 5, day: 26, title: "写作日", cal: "study" },
  { id: 6, day: 27, title: "交周报", cal: "work", time: "17:00", end: "18:00" },
  { id: 7, day: 30, title: "看展", cal: "life", location: "当代美术馆" },
];

const INITIAL_PENDING = [
  { id: 101, title: "整理读书卡片", cal: "study" as Cal },
  { id: 102, title: "给房东打电话", cal: "life" as Cal },
  { id: 103, title: "准备分享提纲", cal: "work" as Cal },
];

const SAMPLES = [
  "明天 3 点 评审 @市图书馆 #工作",
  "周五 10:00-11:30 牙医 #生活",
  "线上分享 @https://meeting.tencent.com/dm/7Xa3 #学习",
];

const MAPS = [
  { id: "apple", label: "在「地图」中打开" },
  { id: "amap", label: "在高德地图网页打开" },
  { id: "baidu", label: "在百度地图网页打开" },
];

const TODAY = 26;
/** 2026 年 10 月：1 号是周四，月视图从周一开始；26 号是周一 */
const FIRST_OFFSET = 3;
const TODAY_WEEKDAY = (TODAY + FIRST_OFFSET - 1) % 7;
const DAYS_IN_MONTH = 31;
const WEEKDAYS = "一二三四五六日";

const KBD = "bg-hover text-ink-2 rounded-[5px] px-[5px] py-0.5 font-mono text-[11px]";
const TOKEN = "inline-flex h-[22px] items-center gap-1.5 rounded-[6px] px-2 [&_svg]:size-3";

const isLink = (location: string) => /^https?:\/\/\S+$/i.test(location);
/** 会议链接只显示主机名与路径 */
const showLocation = (location: string) => location.replace(/^https?:\/\//i, "");

/** 十月里的某天（可能跨到十一月）按日程页的叫法：今天/明天、本周几、或几月几日 */
function dayLabel(day: number) {
  const diff = day - TODAY;
  const relative: Record<number, string> = {
    [-2]: "前天",
    [-1]: "昨天",
    0: "今天",
    1: "明天",
    2: "后天",
  };
  if (relative[diff]) return relative[diff];
  if (diff > 0 && diff < 7 - TODAY_WEEKDAY) return `周${WEEKDAYS[TODAY_WEEKDAY + diff]}`;
  return day > DAYS_IN_MONTH ? `11月${day - DAYS_IN_MONTH}日` : `10月${day}日`;
}

const timeRange = (event: Pick<Event, "time" | "end">) =>
  event.time ? `${event.time}–${event.end ?? event.time}` : "全天";

function CalDot({ cal, className }: { cal: Cal; className?: string }) {
  return (
    <span
      style={toneStyle(cal)}
      className={cn("size-[7px] shrink-0 rounded-full bg-[var(--cal)]", className)}
    />
  );
}

/** 顶部快速添加：一行输入实时识别，回车交给 onAdd；日历取 #日历 > 手动选择 > 上次用过 */
function QuickAdd({
  selected,
  onAdd,
}: {
  selected: number;
  onAdd: (event: Omit<Event, "id">) => void;
}) {
  const [text, setText] = useState("");
  const [manual, setManual] = useState<Cal | null>(null);
  const [lastUsed, setLastUsed] = useState<Cal>("work");
  const parsed = useMemo(
    () => parseScheduleQuickAdd(text, { calendars: CAL_NAMES, todayWeekday: TODAY_WEEKDAY }),
    [text]
  );
  const explicit = calByName(parsed?.calendar) ?? manual;
  const cal = explicit ?? lastUsed;
  const day = parsed?.dayOffset === undefined ? selected : TODAY + parsed.dayOffset;

  const submit = () => {
    if (!parsed?.title) return;
    onAdd({
      day,
      title: parsed.title,
      cal,
      time: parsed.start,
      end: parsed.end,
      location: parsed.location,
    });
    setLastUsed(cal);
    setManual(null);
    setText("");
  };

  return (
    <div className="border-line-1 focus-within:shadow-lift ease-tau-out mb-2.5 flex flex-none flex-col rounded-[14px] border transition-[box-shadow,border-color] duration-150 focus-within:border-transparent">
      <div className="flex h-[42px] items-center gap-2 pr-2 pl-3.5">
        <Sparkles className="text-accent size-4 shrink-0" strokeWidth={1.75} />
        <input
          value={text}
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter") {
              event.preventDefault();
              submit();
            } else if (event.key === "Escape") setText("");
          }}
          aria-label="添加日程"
          placeholder="添加日程：试试「明天 3 点 评审 @会议室 #工作」或「周五 10:00-11:30 牙医」"
          className="text-tau-body-lg placeholder:text-ink-3 min-w-0 flex-1 bg-transparent outline-none select-text"
        />
        <Menu
          align="end"
          trigger={
            <button
              type="button"
              aria-label="选择日历（也可以在输入里写 #日历）"
              title="选择日历（也可以在输入里写 #日历）"
              className="text-ink-3 hover:bg-hover hover:text-ink-1 ease-tau-out inline-flex h-7 max-w-[160px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] px-2 text-[12px] transition-[background-color,color] duration-150 outline-none focus-visible:shadow-[var(--tau-focus-ring)]"
            >
              <CalDot cal={cal} />
              <span className="truncate">{CAL_NAME[cal]}</span>
              <ChevronDown className="size-3 shrink-0" strokeWidth={1.75} />
            </button>
          }
        >
          <Menu.RadioGroup value={cal} onValueChange={value => setManual(value as Cal)}>
            {CALS.map(item => (
              <Menu.RadioItem
                key={item}
                value={item}
                icon={<CalDot cal={item} className="size-2" />}
              >
                {CAL_NAME[item]}
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu>
        <span className="text-ink-3 flex shrink-0 items-center gap-1.5 pl-0.5 text-[11px] max-sm:hidden">
          {parsed ? (
            <>
              回车添加
              <kbd className={KBD}>⏎</kbd>
            </>
          ) : (
            <kbd className={KBD}>⌘/</kbd>
          )}
        </span>
      </div>

      {parsed ? (
        <div className="text-ink-3 flex flex-wrap items-center gap-1.5 pr-3.5 pb-2.5 pl-10 text-[11.5px]">
          识别为
          <span
            className={cn(
              TOKEN,
              "text-ink-1",
              parsed.start ? "bg-info-soft [&_svg]:text-info" : "bg-ok-soft [&_svg]:text-ok"
            )}
          >
            {parsed.start ? <Clock strokeWidth={1.75} /> : <Sun strokeWidth={1.75} />}
            <span className={cn(day > DAYS_IN_MONTH && "text-accent-text")}>
              {dayLabel(day)} {parsed.start ? `${parsed.start}–${parsed.end}` : "全天"}
            </span>
          </span>
          <span
            style={toneStyle(cal)}
            className={cn(TOKEN, "text-ink-1 bg-[var(--cal-soft)]", !explicit && "opacity-70")}
          >
            <CalDot cal={cal} />
            {CAL_NAME[cal]}
          </span>
          {parsed.location && (
            <span className={cn(TOKEN, "bg-hover text-ink-1 [&_svg]:text-ink-3 max-w-[220px]")}>
              {isLink(parsed.location) ? (
                <Video strokeWidth={1.75} />
              ) : (
                <MapPin strokeWidth={1.75} />
              )}
              <span className="truncate">{showLocation(parsed.location)}</span>
            </span>
          )}
          <span className="ml-1.5">
            标题：<b className="text-ink-1 font-medium">{parsed.title || "（空）"}</b>
          </span>
          {!parsed.title && (
            <span className={cn(TOKEN, "bg-warn-soft text-ink-1 [&_svg]:text-warn")}>
              <TriangleAlert strokeWidth={1.75} />
              还没写标题
            </span>
          )}
        </div>
      ) : (
        <div className="text-ink-3 flex flex-wrap items-center gap-1.5 pr-3.5 pb-2.5 pl-10 text-[11.5px]">
          试试
          {SAMPLES.map(sample => (
            <button
              key={sample}
              type="button"
              onClick={() => setText(sample)}
              className="border-line-1 hover:bg-hover hover:text-ink-1 ease-tau-out h-[22px] max-w-[260px] cursor-pointer truncate rounded-[6px] border px-2 transition-colors duration-150"
            >
              {sample}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** 日程详情浮层：标题、时间与日历，地点旁是「地图」（下拉可换地图并记住）或会议链接的「打开」 */
function EventDetail({
  event,
  style,
  mapId,
  onMapChange,
  onToast,
}: {
  event: Event;
  style: CSSProperties;
  mapId: string;
  onMapChange: (id: string) => void;
  onToast: (text: string) => void;
}) {
  const map = MAPS.find(item => item.id === mapId) ?? MAPS[0];
  const location = event.location;
  return (
    <div
      role="dialog"
      aria-label={event.title}
      style={{ ...toneStyle(event.cal), ...style }}
      onClick={click => click.stopPropagation()}
      onDoubleClick={click => click.stopPropagation()}
      className="bg-surface shadow-float border-line-1 animate-doc-in absolute z-20 w-[264px] rounded-[12px] border px-3.5 py-3"
    >
      <div className="flex gap-2.5">
        <span className="mt-[6px] size-2.5 shrink-0 rounded-[3px] bg-[var(--cal)]" />
        <div className="min-w-0 flex-1">
          <p className="text-tau-body truncate font-semibold">{event.title}</p>
          <p className="text-ink-3 text-tau-sm font-tau-mono mt-0.5 truncate tabular-nums">
            {dayLabel(event.day)} {timeRange(event)}
            <span className="font-sans"> · {CAL_NAME[event.cal]}</span>
          </p>
        </div>
      </div>
      {location && (
        <div className="border-line-2 mt-2.5 flex items-center gap-2 border-t pt-2.5">
          {isLink(location) ? (
            <Video className="text-ink-3 size-[14px] shrink-0" strokeWidth={1.75} />
          ) : (
            <MapPin className="text-ink-3 size-[14px] shrink-0" strokeWidth={1.75} />
          )}
          <span className="text-tau-sm min-w-0 flex-1 truncate" title={location}>
            {showLocation(location)}
          </span>
          {isLink(location) ? (
            <Button
              variant="secondary"
              size="sm"
              icon={ExternalLink}
              onClick={() => onToast(`在浏览器中打开 ${showLocation(location)}`)}
            >
              打开
            </Button>
          ) : (
            <span className="flex shrink-0 items-center">
              <Button
                variant="secondary"
                size="sm"
                icon={Navigation}
                title={map.label}
                onClick={() => onToast(`${map.label}：${location}`)}
              >
                地图
              </Button>
              <Menu
                align="end"
                trigger={
                  <IconButton className="h-7 w-4" title="选择地图" aria-label="选择地图">
                    <ChevronDown className="size-3" strokeWidth={1.75} />
                  </IconButton>
                }
              >
                {MAPS.map(item => (
                  <Menu.Item
                    key={item.id}
                    onSelect={() => {
                      onMapChange(item.id);
                      onToast(`${item.label}：${location}`);
                    }}
                  >
                    {item.label}
                  </Menu.Item>
                ))}
              </Menu>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export default function ScheduleDemo() {
  const [events, setEvents] = useState(INITIAL_EVENTS);
  const [pending, setPending] = useState(INITIAL_PENDING);
  const [selected, setSelected] = useState(TODAY);
  const [dropDay, setDropDay] = useState<number | null>(null);
  const [panel, setPanel] = useState(true);
  const [detail, setDetail] = useState<{ id: number; style: CSSProperties } | null>(null);
  const [mapId, setMapId] = useState(MAPS[0].id);
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 2800);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!detail) return;
    const onKeydown = (event: KeyboardEvent) => event.key === "Escape" && setDetail(null);
    window.addEventListener("keydown", onKeydown);
    return () => window.removeEventListener("keydown", onKeydown);
  }, [detail]);

  const cells = Array.from({ length: 35 }, (_, index) => index - FIRST_OFFSET + 1);
  const showToast = (text: string) => setToast({ id: Date.now(), text });

  const addEvent = (event: Omit<Event, "id">) => {
    setEvents(list => [
      ...list.map(item => ({ ...item, fresh: false })),
      { ...event, id: Date.now(), fresh: true },
    ]);
  };

  const place = (day: number, todoId: number) => {
    const todo = pending.find(item => item.id === todoId);
    if (!todo) return;
    setPending(list => list.filter(item => item.id !== todoId));
    addEvent({ day, title: todo.title, cal: todo.cal });
    setSelected(day);
  };

  const openDetail = (click: MouseEvent<HTMLElement>, id: number) => {
    click.stopPropagation();
    const board = boardRef.current?.getBoundingClientRect();
    if (!board) return;
    const chip = click.currentTarget.getBoundingClientRect();
    const left = Math.max(8, Math.min(chip.left - board.left, board.width - 272));
    const below = chip.bottom - board.top < board.height * 0.55;
    setDetail({
      id,
      style: below
        ? { left, top: chip.bottom - board.top + 4 }
        : { left, bottom: board.bottom - chip.top + 4 },
    });
  };
  const detailEvent = detail && events.find(event => event.id === detail.id);

  return (
    <AppWindow active="schedule" crumb="日程" height={520}>
      <div className="relative flex h-full">
        <div
          ref={boardRef}
          onClick={() => setDetail(null)}
          className="relative flex min-w-0 flex-1 flex-col pt-5 pr-2 pl-[26px] max-sm:pl-3"
        >
          <div className="mb-2 flex h-10 flex-none items-center gap-2">
            <span className="-ml-2 flex items-baseline gap-2 rounded-[10px] px-2 py-0.5 whitespace-nowrap">
              <span className="text-tau-title-lg font-semibold tracking-[-0.01em]">十月</span>
              <small className="text-ink-3 font-tau-mono text-[12px]">2026 · OCT</small>
              <ChevronDown className="text-ink-3 size-3.5 self-center" strokeWidth={1.75} />
            </span>
            <span className="text-ink-2 ml-1.5 flex items-center gap-1 max-sm:hidden">
              <ChevronLeft className="size-4" strokeWidth={1.75} />
              <ChevronRight className="size-4" strokeWidth={1.75} />
            </span>
            <Button variant="secondary" size="sm" onClick={() => setSelected(TODAY)}>
              今天
            </Button>
            <span className="flex-1" />
            <Button variant="primary" size="sm" icon={Plus} className="max-md:hidden">
              新建日程
            </Button>
            <Button
              variant={panel ? "soft" : "secondary"}
              size="sm"
              icon={ListTodo}
              aria-pressed={panel}
              onClick={() => setPanel(open => !open)}
            >
              待安排
            </Button>
          </div>

          <QuickAdd
            selected={selected}
            onAdd={event => {
              addEvent(event);
              showToast(`已添加到 ${dayLabel(event.day)} · ${CAL_NAME[event.cal]}`);
            }}
          />

          <div className="mb-1 flex items-center gap-1.5">
            {CALS.map(cal => (
              <span
                key={cal}
                style={toneStyle(cal)}
                className="border-line-1 bg-surface text-ink-1 text-tau-sm flex h-[26px] items-center gap-1.5 rounded-full border pr-2.5 pl-2"
              >
                <i className="size-2 rounded-full bg-[var(--cal)]" />
                {CAL_NAME[cal]}
              </span>
            ))}
          </div>

          <div className="grid flex-none grid-cols-7 pt-2 pb-1.5">
            {Array.from(WEEKDAYS, day => (
              <span key={day} className="text-ink-3 pl-2.5 text-[12px]">
                周{day}
              </span>
            ))}
          </div>
          <div className="mb-4 grid min-h-0 flex-1 grid-cols-7 grid-rows-5">
            {cells.map((day, index) => {
              const inMonth = day >= 1 && day <= DAYS_IN_MONTH;
              const label = inMonth ? day : day < 1 ? 30 + day : day - DAYS_IN_MONTH;
              const dayEvents = inMonth ? events.filter(event => event.day === day) : [];
              return (
                <div
                  key={index}
                  onClick={() => inMonth && setSelected(day)}
                  onDoubleClick={() => {
                    if (!inMonth) return;
                    addEvent({ day, title: "新日程", cal: "work" });
                  }}
                  onDragOver={event => {
                    if (!inMonth) return;
                    event.preventDefault();
                    setDropDay(day);
                  }}
                  onDragLeave={() => setDropDay(null)}
                  onDrop={event => {
                    event.preventDefault();
                    setDropDay(null);
                    place(day, Number(event.dataTransfer.getData("text/plain")));
                  }}
                  className={cn(
                    "border-line-2 flex min-h-0 cursor-pointer flex-col overflow-hidden transition-colors duration-[160ms]",
                    index % 7 !== 6 && "border-r",
                    index < 28 && "border-b",
                    dropDay === day
                      ? "bg-accent-soft"
                      : selected === day && inMonth
                        ? "bg-selected"
                        : "hover:bg-hover"
                  )}
                >
                  <div className="flex h-[28px] shrink-0 items-center px-2 pt-1">
                    <span
                      className={cn(
                        "font-tau-mono grid h-[22px] min-w-[22px] place-items-center rounded-full px-[5px] text-[12px] tabular-nums",
                        inMonth ? "text-ink-2" : "text-ink-3",
                        day === TODAY && "bg-accent text-ink-inverse font-semibold"
                      )}
                    >
                      {label}
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5 px-1 pb-1">
                    {dayEvents.slice(0, 2).map(event => (
                      <button
                        key={event.id}
                        type="button"
                        style={toneStyle(event.cal)}
                        aria-expanded={detail?.id === event.id}
                        onClick={click => openDetail(click, event.id)}
                        onDoubleClick={click => click.stopPropagation()}
                        className={cn(
                          "flex h-5 min-w-0 cursor-pointer items-center rounded-[6px] text-left outline-none focus-visible:shadow-[var(--tau-focus-ring)]",
                          event.time
                            ? "hover:bg-hover gap-1.5 px-1.5 text-[12px]"
                            : "bg-[var(--cal-soft)] px-[7px] text-[11.5px] font-medium text-[color-mix(in_srgb,var(--cal)_78%,var(--tau-ink-1))]",
                          event.fresh && (event.time ? "animate-doc-flash" : "animate-doc-in")
                        )}
                      >
                        {event.time && (
                          <>
                            <i className="size-1.5 shrink-0 rounded-full bg-[var(--cal)]" />
                            <span className="text-ink-3 font-tau-mono shrink-0 text-[11px] tabular-nums max-lg:hidden">
                              {event.time}
                            </span>
                          </>
                        )}
                        <span className="truncate">{event.title}</span>
                      </button>
                    ))}
                    {dayEvents.length > 2 && (
                      <span className="text-ink-2 px-[7px] text-[11.5px]">
                        还有 {dayEvents.length - 2} 项
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {detail && detailEvent && (
            <EventDetail
              key={detailEvent.id}
              event={detailEvent}
              style={detail.style}
              mapId={mapId}
              onMapChange={setMapId}
              onToast={showToast}
            />
          )}
        </div>

        <aside
          className={cn(
            "border-line-2 ease-tau-out shrink-0 overflow-hidden border-l transition-[width] duration-[220ms] max-sm:hidden",
            panel ? "w-[220px]" : "w-0 border-l-0"
          )}
        >
          <div className="w-[220px] px-4 pt-6">
            <p className="text-tau-body font-semibold">待安排</p>
            <p className="text-ink-3 text-tau-tiny mt-1">拖到左边的日期上</p>
            <div className="mt-3 flex flex-col gap-1">
              {pending.map(todo => (
                <div
                  key={todo.id}
                  draggable
                  onDragStart={event => event.dataTransfer.setData("text/plain", String(todo.id))}
                  style={toneStyle(todo.cal)}
                  className="border-line-1 bg-surface hover:shadow-lift flex cursor-grab items-center gap-2 rounded-[9px] border px-2 py-2 text-[13px] transition-shadow active:cursor-grabbing"
                >
                  <GripVertical className="text-ink-3 size-3.5 shrink-0" strokeWidth={1.75} />
                  <i className="size-1.5 shrink-0 rounded-full bg-[var(--cal)]" />
                  <span className="truncate">{todo.title}</span>
                </div>
              ))}
              {pending.length === 0 && (
                <p className="text-ink-3 py-6 text-center text-[12.5px]">没有待安排的待办</p>
              )}
            </div>
          </div>
        </aside>

        {toast && (
          <div
            key={toast.id}
            role="status"
            className="bg-surface shadow-float text-tau-sm animate-doc-in absolute bottom-4 left-1/2 max-w-[90%] -translate-x-1/2 truncate rounded-full px-4 py-1.5 whitespace-nowrap"
          >
            {toast.text}
          </div>
        )}
      </div>
    </AppWindow>
  );
}
