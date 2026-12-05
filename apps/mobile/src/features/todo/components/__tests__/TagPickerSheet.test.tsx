import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { TagPickerSheet } from "../TagPickerSheet";
import { todoTranslator } from "../../i18n";

vi.mock("../../../../components/BottomSheet", () => ({
  BottomSheet: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? <div>{children}</div> : null,
}));

let root: Root | undefined;
let host: HTMLDivElement;
afterEach(() => {
  if (root) act(() => root?.unmount());
  host?.remove();
});

function button(label: string) {
  const element = [...host.querySelectorAll("button")].find(node => node.textContent === label);
  if (!element) throw new Error("缺少标签动作");
  return element;
}

it("前一次保存未返回时连续选标签，最终持久化完整选择", async () => {
  let release!: () => void;
  const firstWrite = new Promise<void>(resolve => {
    release = resolve;
  });
  let persisted: string[] = [];
  let writes = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <TagPickerSheet
        open
        value={[]}
        suggestions={["A", "B"]}
        onClose={vi.fn()}
        onChange={async next => {
          if (++writes === 1) await firstWrite;
          persisted = next;
        }}
      />
    )
  );
  await act(async () => button("#A").click());
  await act(async () => button("#B").click());
  expect(button("#A").getAttribute("aria-pressed")).toBe("true");
  expect(button("#B").getAttribute("aria-pressed")).toBe("true");
  await act(async () => {
    release();
    await firstWrite;
  });
  await vi.waitFor(() => expect(persisted).toEqual(["A", "B"]));
});

it("保存失败时保留选择，完成动作重试成功后才关闭", async () => {
  const close = vi.fn();
  let persisted: string[] = [];
  let failed = false;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root?.render(
      <TagPickerSheet
        open
        value={[]}
        suggestions={["A"]}
        onClose={close}
        onChange={async next => {
          if (!failed) {
            failed = true;
            return false;
          }
          persisted = next;
          return true;
        }}
      />
    )
  );
  await act(async () => button("#A").click());
  expect(button("#A").getAttribute("aria-pressed")).toBe("true");
  expect(persisted).toEqual([]);
  expect(close).not.toHaveBeenCalled();
  await act(async () => button(todoTranslator.t("tags.done")).click());
  expect(persisted).toEqual(["A"]);
  expect(close).toHaveBeenCalledOnce();
});
