import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { useCalendarHolidays, type HolidayBadgeMap } from "../useCalendarHolidays";

const transport = vi.hoisted(() => {
  const invoke = vi.fn();
  Object.defineProperty(window, "electron", {
    configurable: true,
    value: { platform: "win32", invoke, on: () => undefined, off: () => undefined },
  });
  return invoke;
});

it.each(["empty", "error"])(
  "%s 降级后恢复连接可重新载入，多个消费者共享最新角标",
  async initial => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const received: HolidayBadgeMap[] = [];
    function Probe({ index }: { index: number }) {
      received[index] = useCalendarHolidays([2026], true);
      return null;
    }
    transport.mockReset();
    if (initial === "empty") transport.mockResolvedValue({});
    else transport.mockRejectedValue(new Error("offline"));
    try {
      await act(async () =>
        root.render(
          <QueryClientProvider client={client}>
            <Probe index={0} />
            <Probe index={1} />
          </QueryClientProvider>
        )
      );
      await vi.waitFor(() =>
        expect(client.getQueryState(["calendar-holidays", 2026])?.fetchStatus).toBe("idle")
      );
      expect(received).toEqual([{}, {}]);
      await act(async () => onlineManager.setOnline(false));
      transport.mockResolvedValue({ "2026-10-01": "off", "2026-10-10": "work" });
      await act(async () => onlineManager.setOnline(true));
      await vi.waitFor(() =>
        expect(received).toEqual([
          { "2026-10-01": "off", "2026-10-10": "work" },
          { "2026-10-01": "off", "2026-10-10": "work" },
        ])
      );
    } finally {
      await act(async () => root.unmount());
      host.remove();
      client.clear();
      onlineManager.setOnline(true);
    }
  }
);
