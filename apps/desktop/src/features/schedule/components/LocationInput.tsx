/** 日程地点输入：一行文字；聚焦时列出本机最近用过的地点，输入按包含过滤，↑↓ 选、回车填入。 */

import { useId, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  Copy,
  CornerDownLeft,
  ExternalLink,
  History,
  Navigation,
  X,
} from "lucide-react";
import { AnchoredPanel, IconButton, Input, Menu, cn, toast } from "@tau/ui";
import { truncateEventLocation } from "@tau/shared/calendar-utils";
import { openExternal } from "@/commands";
import { scheduleText, scheduleValue, useScheduleI18n } from "../i18n";
import { useRecentEventLocations } from "../queries";
import { useScheduleStore } from "../uiStore";
import { MAP_PROVIDERS, isLocationLink, mapSearchUrl, resolveMapProvider } from "../location";

export function LocationInput({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  useScheduleI18n();
  const listId = useId();
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const composing = useRef(false);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const recent = useRecentEventLocations(open && !disabled);

  const typed = value.trim();
  const options = useMemo(() => {
    const keyword = typed.toLowerCase();
    const matched = (recent.data ?? []).filter(
      item => item.location !== typed && item.location.toLowerCase().includes(keyword)
    );
    return matched.slice(0, 6);
  }, [recent.data, typed]);
  const showTyped = typed.length > 0 && options.length > 0;
  const count = options.length + (showTyped ? 1 : 0);
  const visible = open && !disabled && options.length > 0;
  const activeIndex = Math.min(active, Math.max(0, count - 1));
  const optionId = (index: number) => `${listId}-${index}`;

  const pick = (next: string) => {
    onChange(next);
    setOpen(false);
  };

  return (
    <div ref={anchorRef} className="relative">
      <Input
        size="sm"
        value={value}
        disabled={disabled}
        placeholder={scheduleText("location.placeholder")}
        role="combobox"
        aria-label={scheduleText("field.location")}
        aria-expanded={visible}
        aria-controls={visible ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={visible ? optionId(activeIndex) : undefined}
        onFocus={() => {
          setOpen(true);
          setActive(0);
        }}
        onBlur={() => setOpen(false)}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={e => {
          composing.current = false;
          onChange(truncateEventLocation(e.currentTarget.value));
        }}
        onChange={e => {
          onChange(composing.current ? e.target.value : truncateEventLocation(e.target.value));
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={e => {
          if (!visible || composing.current || e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const step = e.key === "ArrowDown" ? 1 : -1;
            setActive((activeIndex + step + count) % count);
          } else if (e.key === "Enter") {
            e.preventDefault();
            pick(activeIndex < options.length ? options[activeIndex].location : typed);
          } else if (e.key === "Escape") {
            // 只收起建议，不让 Esc 冒泡关闭整个弹窗
            e.stopPropagation();
            e.preventDefault();
            setOpen(false);
          }
        }}
        className={value ? "pr-7" : undefined}
      />
      {value && !disabled && (
        <button
          type="button"
          aria-label={scheduleText("location.clear")}
          className="text-ink-3 hover:bg-hover hover:text-ink-1 rounded-tau-sm absolute top-1/2 right-1.5 grid size-5 -translate-y-1/2 place-items-center"
          onMouseDown={e => e.preventDefault()}
          onClick={() => onChange("")}
        >
          <X className="size-3.5" strokeWidth={1.75} />
        </button>
      )}
      <AnchoredPanel
        anchor={anchorRef.current}
        open={visible}
        className="w-[var(--location-width)] p-1"
        style={
          {
            "--location-width": `${anchorRef.current?.offsetWidth ?? 280}px`,
          } as React.CSSProperties
        }
      >
        <div id={listId} role="listbox" aria-label={scheduleText("location.recent")}>
          <div className="text-ink-3 text-tau-tiny px-2 pt-1 pb-0.5">
            {scheduleText("location.recent")}
          </div>
          {options.map((item, index) => (
            <LocationOption
              key={item.location}
              id={optionId(index)}
              active={index === activeIndex}
              icon={History}
              label={item.location}
              meta={scheduleText("location.times", { count: scheduleValue(item.count) })}
              onPick={() => pick(item.location)}
            />
          ))}
          {showTyped && (
            <LocationOption
              id={optionId(options.length)}
              active={activeIndex === options.length}
              icon={CornerDownLeft}
              label={scheduleText("location.useTyped", { text: typed })}
              onPick={() => pick(typed)}
            />
          )}
        </div>
      </AnchoredPanel>
    </div>
  );
}

function LocationOption({
  id,
  active,
  icon: Icon,
  label,
  meta,
  onPick,
}: {
  id: string;
  active: boolean;
  icon: typeof History;
  label: string;
  meta?: string;
  onPick: () => void;
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      className={cn(
        "text-tau-sm rounded-tau-sm flex cursor-pointer items-center gap-2 px-2 py-1.5",
        active ? "bg-hover" : "hover:bg-hover"
      )}
      // 保持输入框焦点，点选后再由 onPick 收起
      onMouseDown={e => e.preventDefault()}
      onClick={onPick}
    >
      <Icon className="text-ink-3 size-3.5 shrink-0" strokeWidth={1.75} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {meta && <span className="text-ink-3 text-tau-tiny shrink-0">{meta}</span>}
    </div>
  );
}

/** 地点旁的快捷操作：复制；会议链接直接打开，其余用记住的地图搜索（下拉可换地图并记住）。 */
export function LocationActions({ location }: { location: string }) {
  useScheduleI18n();
  const stored = useScheduleStore(s => s.mapProvider);
  const text = location.trim();
  if (!text) return null;
  const link = isLocationLink(text);
  const open = (url: string) =>
    void openExternal(url).catch(() => toast.error(scheduleText("location.openFailed")));
  const copy = () =>
    void navigator.clipboard
      .writeText(text)
      .then(() => toast.success(scheduleText("location.copied")));

  return (
    <div className="flex shrink-0 items-center">
      <IconButton
        className="size-7"
        title={scheduleText("location.copy")}
        aria-label={scheduleText("location.copy")}
        onClick={copy}
      >
        <Copy className="size-[15px]" strokeWidth={1.75} />
      </IconButton>
      {link ? (
        <IconButton
          className="size-7"
          title={scheduleText("location.openLink")}
          aria-label={scheduleText("location.openLink")}
          onClick={() => open(text)}
        >
          <ExternalLink className="size-[15px]" strokeWidth={1.75} />
        </IconButton>
      ) : (
        <>
          <IconButton
            className="size-7"
            title={scheduleText(`map.${resolveMapProvider(stored)}`)}
            aria-label={scheduleText("location.openMap")}
            onClick={() => open(mapSearchUrl(resolveMapProvider(stored), text))}
          >
            <Navigation className="size-[15px]" strokeWidth={1.75} />
          </IconButton>
          <Menu
            align="end"
            trigger={
              <IconButton
                className="h-7 w-4"
                title={scheduleText("location.chooseMap")}
                aria-label={scheduleText("location.chooseMap")}
              >
                <ChevronDown className="size-3" strokeWidth={1.75} />
              </IconButton>
            }
          >
            {MAP_PROVIDERS.map(provider => (
              <Menu.Item
                key={provider}
                onSelect={() => {
                  useScheduleStore.getState().setMapProvider(provider);
                  open(mapSearchUrl(provider, text));
                }}
              >
                {scheduleText(`map.${provider}`)}
              </Menu.Item>
            ))}
          </Menu>
        </>
      )}
    </div>
  );
}
