import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type OnlineAudioSelectModal from "@/components/OnlineAudioSelectModal";

const boundary = vi.hoisted(() => ({
  picker: null as ComponentProps<typeof OnlineAudioSelectModal> | null,
}));

vi.mock("@/components/OnlineAudioSelectModal", () => ({
  default: (props: ComponentProps<typeof OnlineAudioSelectModal>) => {
    boundary.picker = props;
    return <div data-provider={props.providerId} />;
  },
}));
vi.mock("@/components/RemoteAudioSelectModal", () => ({ default: () => null }));
vi.mock("../audioNoteItem", () => ({
  audioProjectItem: vi.fn(),
  pickLocalAudioProjectItem: vi.fn(),
}));

import { useAudioNoteAdd, type AudioAddTarget } from "../useAudioNoteAdd";
import { AUDIO_PLUGIN_MENU_PREFIX } from "../constants/menuItems";

let api: ReturnType<typeof useAudioNoteAdd>;
let root: Root;
let host: HTMLDivElement;

function Harness() {
  api = useAudioNoteAdd();
  return api.modals;
}

beforeEach(async () => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  boundary.picker = null;
  await act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

it("旧音频提交完成后保留后来打开的选择及其写入目标", async () => {
  const first = Promise.withResolvers<void>();
  const saved: string[] = [];
  const target = (id: string, pending?: Promise<void>): AudioAddTarget => ({
    add: async () => null,
    addOnlineMedia: async () => {
      await pending;
      saved.push(id);
    },
  });
  const selection = {
    providerId: "audio-one",
    providerName: "Audio One",
    items: [{ title: "Episode", url: "", ref: { id: "episode" } }],
  };
  await act(() =>
    api.handle(`${AUDIO_PLUGIN_MENU_PREFIX}audio-one`, target("first", first.promise))
  );
  let submitting: Promise<void> | void;
  await act(() => {
    submitting = boundary.picker?.onConfirm(selection);
  });
  await act(() => api.handle(`${AUDIO_PLUGIN_MENU_PREFIX}audio-two`, target("second")));
  await act(async () => {
    first.resolve();
    await submitting;
  });
  expect(host.querySelector("[data-provider]")?.getAttribute("data-provider")).toBe("audio-two");
  await act(() => boundary.picker?.onConfirm({ ...selection, providerId: "audio-two" }));
  expect(saved).toEqual(["first", "second"]);
  expect(host.querySelector("[data-provider]")).toBeNull();
});
