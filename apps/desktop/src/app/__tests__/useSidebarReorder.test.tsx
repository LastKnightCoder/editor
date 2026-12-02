import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSidebarReorder } from "../useSidebarReorder";

let host: HTMLDivElement, root: Root | null;
let api: ReturnType<typeof useSidebarReorder>;
const open = vi.fn();
const reorder = vi.fn();

function rect(top: number, height = 34): DOMRect {
  return new DOMRect(0, top, 240, height);
}

function pointer(type: string, y: number, x = 20, buttons = 1) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    buttons,
    detail: 1,
  });
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    pointerType: { value: "mouse" },
    isPrimary: { value: true },
  });
  return event;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn(() => 1)
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  host = document.createElement("div");
  document.body.append(host);
  host.getBoundingClientRect = () => rect(0, 500);
  Object.defineProperty(host, "scrollTop", {
    configurable: true,
    get: () => 0,
    set: () => undefined,
  });
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

interface SidebarProps {
  childrenAbove?: boolean;
  disabled?: boolean;
}

function Sidebar({ childrenAbove = false, disabled = false }: SidebarProps) {
  api = useSidebarReorder({
    scrollEl: host,
    disabled,
    onReorderItem: reorder,
    onReorderGroup: reorder,
  });
  return (
    <div data-sidebar-group="group">
      {["a", "b", "c"].map((id, index) => {
        const top = index * 36 + (childrenAbove && !api.activeDrag && index > 0 ? 100 : 0);
        return (
          <div
            key={id}
            data-sidebar-item={id}
            ref={el => {
              if (el) el.getBoundingClientRect = () => rect(top - host.scrollTop);
            }}
          >
            <button
              ref={el => {
                if (el) el.getBoundingClientRect = () => rect(top - host.scrollTop);
              }}
              onPointerDown={api.startDrag({ kind: "item", id, groupId: "group" })}
              onClick={open}
            >
              {id}
            </button>
          </div>
        );
      })}
    </div>
  );
}

async function render(props: SidebarProps = {}) {
  await act(async () => root?.render(<Sidebar {...props} />));
}

function source() {
  const button = host.querySelector<HTMLButtonElement>('[data-sidebar-item="b"] button');
  if (!button) throw new Error("缺少拖拽源");
  return button;
}

async function begin(y = 46) {
  await act(async () => source().dispatchEvent(pointer("pointerdown", y)));
  await act(async () => window.dispatchEvent(pointer("pointermove", y, 27)));
}

it("阈值内的轻点保留点击，拖动后的延迟 click 不触发导航", async () => {
  await render();
  await act(async () => {
    source().dispatchEvent(pointer("pointerdown", 46));
    window.dispatchEvent(pointer("pointermove", 46, 25));
    source().dispatchEvent(pointer("pointerup", 46, 25, 0));
    source().dispatchEvent(pointer("click", 46, 25, 0));
  });
  expect(open).toHaveBeenCalledTimes(1);
  await begin();
  await act(async () => window.dispatchEvent(pointer("pointerup", 46, 27, 0)));
  vi.advanceTimersByTime(1000);
  source().dispatchEvent(pointer("click", 46, 27, 0));
  expect(open).toHaveBeenCalledTimes(1);
  expect(reorder).not.toHaveBeenCalled();
});

it("Esc 取消拦截同一手势的 click，下一次真实点击正常执行", async () => {
  await render();
  await begin();
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  await act(async () => document.dispatchEvent(escape));
  expect(escape.defaultPrevented).toBe(true);
  expect(api.activeDrag).toBeNull();
  source().dispatchEvent(pointer("pointerup", 46, 27, 0));
  source().dispatchEvent(pointer("click", 46, 27, 0));
  expect(open).not.toHaveBeenCalled();
  await act(async () => {
    source().dispatchEvent(pointer("pointerdown", 46));
    source().dispatchEvent(pointer("pointerup", 46, 20, 0));
    source().dispatchEvent(pointer("click", 46, 20, 0));
  });
  expect(open).toHaveBeenCalledTimes(1);
  expect(reorder).not.toHaveBeenCalled();
});

it.each(["blur", "pointercancel", "lostpointercapture", "buttons", "disabled", "unmount"])(
  "%s 终止拖拽并释放全局状态，不提交排序或拦截后续点击",
  async kind => {
    document.body.style.cursor = "crosshair";
    document.body.style.userSelect = "text";
    await render();
    await begin();
    expect(api.activeDrag?.id).toBe("b");
    await act(async () => {
      if (kind === "unmount") {
        root?.unmount();
        root = null;
      } else if (kind === "disabled") {
        await render({ disabled: true });
      } else if (kind === "buttons") {
        window.dispatchEvent(pointer("pointermove", 80, 27, 0));
      } else if (kind === "lostpointercapture") {
        source().dispatchEvent(pointer(kind, 46));
      } else {
        window.dispatchEvent(kind === "blur" ? new Event(kind) : pointer(kind, 46));
      }
    });
    if (kind !== "unmount") expect(api.activeDrag).toBeNull();
    expect(document.querySelector('[aria-hidden="true"]')).toBeNull();
    expect(document.body.style.cursor).toBe("crosshair");
    expect(document.body.style.userSelect).toBe("text");
    const button = document.createElement("button");
    button.onclick = open;
    document.body.append(button);
    try {
      button.dispatchEvent(pointer("pointerdown", 10));
      button.dispatchEvent(pointer("click", 10, 20, 0));
      expect(open).toHaveBeenCalledTimes(1);
    } finally {
      button.remove();
    }
    expect(reorder).not.toHaveBeenCalled();
  }
);

it("上方子项收起后纯横向拖动不会重排，继续纵向拖动仍能提交", async () => {
  await render({ childrenAbove: true });
  await begin(146);
  await act(async () => window.dispatchEvent(pointer("pointerup", 146, 27, 0)));
  expect(reorder).not.toHaveBeenCalled();
  await begin(146);
  await act(async () => {
    window.dispatchEvent(pointer("pointermove", 186, 27));
    window.dispatchEvent(pointer("pointerup", 186, 27, 0));
  });
  expect(reorder).toHaveBeenCalledWith("group", ["a", "b", "c"], 1, 2);
});

it("折叠子项夹紧滚动范围后不误排，取消时恢复展开前的滚动锚点", async () => {
  await render({ childrenAbove: true });
  let scrollTop = 100;
  const maxScroll = () => (api.activeDrag ? 28 : 128);
  Object.defineProperty(host, "scrollTop", {
    configurable: true,
    get: () => Math.min(scrollTop, maxScroll()),
    set: value => {
      scrollTop = Math.max(0, Math.min(value, maxScroll()));
    },
  });
  host.getBoundingClientRect = () => rect(0, 80);
  await begin(46);
  await act(async () =>
    document.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      })
    )
  );
  expect(host.scrollTop).toBe(100);
  expect(reorder).not.toHaveBeenCalled();
});
