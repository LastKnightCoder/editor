import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceUsage } from "@/types/public-share";
import { UsageMeter } from "../parts";

vi.mock("electron");

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("分享空间容量", () => {
  // 发布检查返回的用量已含本次预占，曾在面板里与「本次新增」重复相加。
  it.each([
    {
      behavior: "本次上传已经预占时只计入一次容量",
      reservedBytes: 5000,
      currentReservedBytes: 5000,
      adding: 5000,
      reclaimingBytes: 0,
      expected: 17000,
    },
    {
      behavior: "归类本次新增后仍保留其他预占和待回收容量",
      reservedBytes: 7000,
      currentReservedBytes: 5000,
      adding: 5000,
      reclaimingBytes: 3000,
      expected: 22000,
    },
    {
      behavior: "管理页没有本次上传时仍计入全部预占",
      reservedBytes: 5000,
      currentReservedBytes: undefined,
      adding: undefined,
      reclaimingBytes: 3000,
      expected: 20000,
    },
  ])(
    "$behavior",
    async ({ reservedBytes, currentReservedBytes, adding, reclaimingBytes, expected }) => {
      const usage: SpaceUsage = {
        quotaBytes: 10_000_000,
        usedBytes: 12000,
        reservedBytes,
        reclaimingBytes,
        breakdown: { snapshots: 12000, images: 0, customPlugins: 0 },
        overQuota: false,
      };

      await act(async () =>
        root.render(
          <UsageMeter usage={usage} adding={adding} currentReservedBytes={currentReservedBytes} />
        )
      );

      expect(host.querySelector('[role="meter"]')?.getAttribute("aria-valuenow")).toBe(
        String(expected)
      );
    }
  );
});
