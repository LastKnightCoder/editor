import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { calendarOccurrencesInRange } from "@tau/shared/calendar-utils";
import type { TodoRecurrence } from "../../../../types";
import { RecurrenceSheet, type RecurrenceFormValue } from "../RecurrenceSheet";
import { todoTranslator } from "../../i18n";

vi.mock("../../../../components/BottomSheet", () => ({
  BottomSheet: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div>{children}</div> : null,
}));
vi.mock("../../../../components/DateTimePickerSheet", () => ({ DateTimePickerSheet: () => null }));

let root: Root | undefined;
let host: HTMLDivElement | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  host?.remove();
  vi.useRealTimers();
});

const day = (month: number, date: number) => new Date(2026, month - 1, date).getTime();

it.each([
  { type: "monthly" as const, startDate: day(1, 31), expected: [day(2, 28), day(3, 31)] },
  {
    type: "weekly" as const,
    startDate: day(2, 2),
    expected: [day(2, 2), day(2, 9), day(2, 16), day(2, 23)],
  },
])("未修改的 $type 规则保存后仍遵守原始起始日", async ({ type, startDate, expected }) => {
  // 旧规则的空月日/星期表示沿用起始日，打开编辑器不能把它改成今天。
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 5));
  const recurrence: TodoRecurrence = {
    id: 1,
    todoItemId: 1,
    type,
    interval: 1,
    startDate,
    monthDay: null,
    weekdays: null,
    excludeHolidays: false,
    createTime: 1,
    updateTime: 1,
  };
  let saved: RecurrenceFormValue | undefined;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <RecurrenceSheet
        open
        recurrence={recurrence}
        onSave={async value => {
          saved = value;
        }}
        onClose={() => {}}
      />
    )
  );
  const save = [...host.querySelectorAll("button")].find(
    button => button.textContent === todoTranslator.t("recurrence.save")
  );
  if (!save) throw new Error("缺少保存动作");
  await act(async () => save.click());
  if (!saved) throw new Error("规则未保存");
  expect(
    calendarOccurrencesInRange(saved, day(2, 1), type === "monthly" ? day(3, 31) : day(2, 28))
  ).toEqual(expected);
});
