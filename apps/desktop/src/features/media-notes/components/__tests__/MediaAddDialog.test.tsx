import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mediaNoteT } from "@/components/MediaNote/binding";

const mocks = vi.hoisted(() => ({
  videoProviders: [
    { definition: { id: "plugin.bili", name: "Bilibili", pickerSize: "md" as const } },
    { definition: { id: "plugin.openlist", name: "OpenList", pickerSize: "lg" as const } },
  ],
  audioProviders: [
    { definition: { id: "plugin.bili", name: "Bilibili", pickerSize: "md" as const } },
    { definition: { id: "plugin.openlist", name: "OpenList", pickerSize: "lg" as const } },
    { definition: { id: "plugin.xiaoyuzhou", name: "小宇宙", pickerSize: "md" as const } },
  ],
  createItem: vi.fn(),
}));

vi.mock("@/hooks/useVideoProviders", () => ({
  useVideoPickerProviders: () => mocks.videoProviders,
}));
vi.mock("@/hooks/useAudioProviders", () => ({
  useAudioPickerProviders: () => mocks.audioProviders,
}));
vi.mock("@/features/media-notes/queries", () => ({
  useMediaNoteMutations: () => ({
    commands: {
      scanMediaNoteFolder: vi.fn(),
      cancelMediaNoteFolderScan: vi.fn(() => Promise.resolve()),
    },
    createItem: mocks.createItem,
    importFolderItems: vi.fn(),
    isCurrent: () => true,
  }),
}));
vi.mock("@/components/OnlineVideoSelectModal", () => ({
  OnlineVideoPickerSlot: (props: { providerId: string; embedded?: boolean }) => (
    <div
      data-slot="video-picker"
      data-provider={props.providerId}
      data-embedded={String(props.embedded)}
    />
  ),
}));
vi.mock("@/components/OnlineAudioSelectModal", () => ({
  OnlineAudioPickerSlot: (props: { providerId: string; embedded?: boolean }) => (
    <div
      data-slot="audio-picker"
      data-provider={props.providerId}
      data-embedded={String(props.embedded)}
    />
  ),
}));

import { MediaAddDialog } from "../MediaAddDialog";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  mocks.createItem.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const tabByText = (label: string) => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
    el => el.textContent?.trim() === label
  );
  if (!found) throw new Error(`Missing source tab: ${label}`);
  return found;
};

// 回归背景：双能力插件此前在来源栏重复出现两次，且点击后叠加第二层选片弹窗
it("双能力插件按 ID 去重，原位嵌入选片器不叠弹窗并可切换音视频模式", async () => {
  await act(async () =>
    root.render(
      <MediaAddDialog
        open
        initialTab="remote"
        onOpenChange={() => undefined}
        onStartRecording={async () => undefined}
      />
    )
  );

  const sourceTabs = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].map(el =>
    el.textContent?.trim()
  );
  expect(sourceTabs).toEqual([
    mediaNoteT("library.add.directSource"),
    "Bilibili",
    "OpenList",
    "小宇宙",
  ]);

  await act(async () => tabByText("Bilibili").click());

  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  const videoSlot = document.querySelector('[data-slot="video-picker"]');
  expect(videoSlot?.getAttribute("data-provider")).toBe("plugin.bili");
  expect(videoSlot?.getAttribute("data-embedded")).toBe("true");
  expect(
    [...document.querySelectorAll("button")].some(
      el => el.textContent?.trim() === mediaNoteT("library.add.linkConfirm")
    )
  ).toBe(false);

  const audioRadio = document.querySelector<HTMLInputElement>(
    `[role="radiogroup"][aria-label="${mediaNoteT("library.add.importAs")}"] input[value="audio"]`
  );
  if (!audioRadio) throw new Error("Missing audio segmented radio");
  await act(async () => audioRadio.click());

  const audioSlot = document.querySelector('[data-slot="audio-picker"]');
  expect(audioSlot?.getAttribute("data-provider")).toBe("plugin.bili");
  expect(audioSlot?.getAttribute("data-embedded")).toBe("true");
  expect(document.querySelector('[data-slot="video-picker"]')).toBeNull();
});

it("纯音频插件不展示音视频切换器，直接挂载内嵌音频选片器", async () => {
  await act(async () =>
    root.render(
      <MediaAddDialog
        open
        initialTab="remote"
        onOpenChange={() => undefined}
        onStartRecording={async () => undefined}
      />
    )
  );

  await act(async () => tabByText("小宇宙").click());

  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(
    document.querySelector(
      `[role="radiogroup"][aria-label="${mediaNoteT("library.add.importAs")}"]`
    )
  ).toBeNull();
  const audioSlot = document.querySelector('[data-slot="audio-picker"]');
  expect(audioSlot?.getAttribute("data-provider")).toBe("plugin.xiaoyuzhou");
  expect(audioSlot?.getAttribute("data-embedded")).toBe("true");
});
