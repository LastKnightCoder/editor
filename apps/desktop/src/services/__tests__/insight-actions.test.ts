import { beforeEach, expect, it, vi } from "vitest";
const io = vi.hoisted(() => ({
  active: "A",
  connectionId: "one",
  action: undefined as undefined | (() => void),
  add: vi.fn(),
  remove: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("@/commands/content-link", () => ({
  addContentLink: io.add,
  removeContentLink: io.remove,
}));
vi.mock("@/stores/useSettingStore", () => ({
  default: { getState: () => ({ setting: { database: { active: io.active } } }) },
}));
vi.mock("../command-context", async importActual => ({
  ...(await importActual<typeof import("../command-context")>()),
  getWindowDatabaseConnection: () => ({ databaseName: io.active, connectionId: io.connectionId }),
}));
vi.mock("@tau/ui", () => ({
  toast: {
    success: (_label: unknown, options: { action: { onClick(): void } }) => {
      io.toast();
      io.action = options.action.onClick;
    },
    error: vi.fn(),
  },
}));
import { linkEntitiesWithUndo } from "../insight-actions";
const a = { ref: { kind: "card", id: 1 }, title: "A" } as const;
const b = { ref: { kind: "article", id: 2 }, title: "B" } as const;
beforeEach(() => {
  vi.clearAllMocks();
  io.active = "A";
  io.connectionId = "one";
  io.action = undefined;
  io.add.mockResolvedValue(true);
  io.remove.mockResolvedValue(true);
});

it.each(["library", "connection"])("%s 变化后旧撤销不能删除关联或回写状态", async change => {
  const reverted = vi.fn();
  await linkEntitiesWithUndo(a, b, { onApplied: vi.fn(), onReverted: reverted });
  if (change === "library") io.active = "B";
  else io.connectionId = "two";
  io.action?.();
  await Promise.resolve();
  expect(io.remove).not.toHaveBeenCalled();
  expect(reverted).not.toHaveBeenCalled();
});

it("建立关联的迟到响应不能回写新库界面", async () => {
  let finish: (value: boolean) => void = () => {
    throw new Error("not started");
  };
  io.add.mockReturnValue(
    new Promise<boolean>(resolve => {
      finish = resolve;
    })
  );
  const applied = vi.fn();
  const pending = linkEntitiesWithUndo(a, b, { onApplied: applied, onReverted: vi.fn() });
  io.active = "B";
  finish(true);
  await pending;
  expect(applied).not.toHaveBeenCalled();
  expect(io.toast).not.toHaveBeenCalled();
});

it("此前已存在的关联不会被撤销删除", async () => {
  io.add.mockResolvedValue(false);
  const reverted = vi.fn();
  await linkEntitiesWithUndo(a, b, { onApplied: vi.fn(), onReverted: reverted });
  io.action?.();
  await Promise.resolve();
  expect(io.remove).not.toHaveBeenCalled();
  expect(reverted).toHaveBeenCalledOnce();
});
