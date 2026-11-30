import { describe, expect, it } from "vitest";
import {
  AgentRuntimeTerminal,
  agentTerminalFrameJson,
  type AgentTerminalFrame,
} from "../agent-runtime/terminal";

function barrier() {
  let release: () => void = () => {
    throw new Error("屏障尚未初始化");
  };
  const promise = new Promise<void>(resolve => {
    release = resolve;
  });
  return { promise, release: () => release() };
}

describe("原生终端数据通道", () => {
  it("接收端等待时新增输出仍按顺序交付且不会并发越过背压", async () => {
    const entered = barrier();
    const release = barrier();
    const frames: AgentTerminalFrame[] = [];
    let active = 0;
    let maximum = 0;
    const terminal = new AgentRuntimeTerminal({
      columns: 80,
      rows: 24,
      async send(frame) {
        active++;
        maximum = Math.max(maximum, active);
        if (!frames.length) {
          entered.release();
          await release.promise;
        }
        frames.push(frame);
        active--;
      },
    });
    terminal.write("first");
    await entered.promise;
    terminal.write("second");
    terminal.write("third");
    release.release();
    await terminal.flush();
    expect(
      frames.flatMap(frame => (frame.output.type === "data" ? [frame.output.data] : [])).join("")
    ).toBe("firstsecondthird");
    expect(maximum).toBe(1);
    expect(frames.map(frame => frame.sequence)).toEqual(frames.map((_frame, index) => index));
    await terminal.dispose();
  });

  it("元数据与字节输出不互相越序并可通过 JSON 通道往返", async () => {
    const frames: AgentTerminalFrame[] = [];
    const terminal = new AgentRuntimeTerminal({
      columns: 80,
      rows: 24,
      send: frame => {
        frames.push(frame);
      },
    });
    terminal.write("before");
    terminal.setTitle("native session");
    terminal.write("after");
    await terminal.flush();
    expect(frames.map(frame => frame.output)).toEqual([
      { type: "data", data: "before" },
      { type: "title", title: "native session" },
      { type: "data", data: "after" },
    ]);
    expect(frames.map(frame => JSON.parse(JSON.stringify(agentTerminalFrameJson(frame))))).toEqual(
      frames
    );
    await terminal.dispose();
  });

  it("停止后的输入不会进入旧处理器且恢复后只使用新处理器", async () => {
    const terminal = new AgentRuntimeTerminal({ columns: 80, rows: 24, send() {} });
    const submissions: string[] = [];
    terminal.start(
      data => submissions.push("previous:" + data),
      () => {}
    );
    terminal.acceptInput("one");
    terminal.stop();
    expect(terminal.acceptInput("discarded")).toBe(false);
    terminal.start(
      data => submissions.push("current:" + data),
      () => {}
    );
    terminal.acceptInput("two");
    expect(submissions).toEqual(["previous:one", "current:two"]);
    await terminal.dispose();
    expect(() => terminal.acceptInput("late")).toThrowError(
      expect.objectContaining({ code: "SESSION_CLOSED" })
    );
  });

  it("尺寸先提交再通知原生布局且非法尺寸不破坏现值", async () => {
    const terminal = new AgentRuntimeTerminal({ columns: 80, rows: 24, send() {} });
    const resized: number[][] = [];
    terminal.start(
      () => {},
      () => resized.push([terminal.columns, terminal.rows])
    );
    terminal.resize(120, 40);
    expect(resized).toEqual([[120, 40]]);
    expect(() => terminal.resize(0, 20)).toThrow();
    expect([terminal.columns, terminal.rows]).toEqual([120, 40]);
    await terminal.dispose();
  });

  it("后接入的终端可在相同尺寸下重新取得完整当前画面", async () => {
    const frames: AgentTerminalFrame[] = [];
    const terminal = new AgentRuntimeTerminal({
      columns: 80,
      rows: 24,
      send: frame => {
        frames.push(frame);
      },
    });
    expect(() => terminal.redraw()).toThrowError(
      expect.objectContaining({ code: "SESSION_STARTING" })
    );
    terminal.setRedrawHandler(() => terminal.write("\x1b[2J\x1b[Hcurrent screen"));
    terminal.resize(80, 24);
    terminal.redraw();
    await terminal.flush();
    expect(
      frames.flatMap(frame => (frame.output.type === "data" ? [frame.output.data] : [])).join("")
    ).toContain("current screen");
    await terminal.dispose();
    expect(() => terminal.redraw()).toThrowError(
      expect.objectContaining({ code: "SESSION_CLOSED" })
    );
  });

  it("输出故障明确失败并可关闭而不继续接收输入", async () => {
    const error = new Error("disconnected");
    const failures: Error[] = [];
    const terminal = new AgentRuntimeTerminal({
      columns: 80,
      rows: 24,
      send() {
        throw error;
      },
      onError: failure => failures.push(failure),
    });
    terminal.write("data");
    await expect(terminal.flush()).rejects.toThrow("disconnected");
    expect(failures).toEqual([error]);
    await expect(terminal.dispose()).rejects.toThrow("disconnected");
    expect(() => terminal.acceptInput("late")).toThrowError(
      expect.objectContaining({ code: "SESSION_CLOSED" })
    );
  });
});
