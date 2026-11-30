import { expect, it } from "vitest";
import { VERSION } from "@earendil-works/pi-coding-agent";
import { desktopAgentEngines } from "../../../../shared/agent-engines";

it("安装判断使用的 Pi 版本与会话实际 SDK 一致", () => {
  expect(desktopAgentEngines.pi).toBe(VERSION);
});
