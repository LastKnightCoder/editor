import { describe, expect, it } from "vitest";
import { AgentSessionTransitions } from "../agent-runtime/transitions";

function barrier() {
  const gate = Promise.withResolvers<void>();
  return { promise: gate.promise, release: () => gate.resolve() };
}

describe("原生会话状态转换", () => {
  it("两个异步读改写请求按完整转换串行而不丢失更新", async () => {
    const transitions = new AgentSessionTransitions();
    const entered = barrier();
    const release = barrier();
    let version = 0;
    const first = transitions.run(async () => {
      const previous = version;
      entered.release();
      await release.promise;
      version = previous + 1;
    });
    await entered.promise;
    const second = transitions.run(async () => {
      version = version + 1;
    });
    release.release();
    await Promise.all([first, second]);
    expect(version).toBe(2);
  });

  it("会话提交后的嵌套转换可被等待而不等待自己的根锁", async () => {
    const transitions = new AgentSessionTransitions();
    const changes: string[] = [];
    await transitions.run(async () => {
      changes.push("parent");
      transitions.applied();
      await transitions.run(async () => {
        changes.push("child");
      });
    });
    expect(changes).toEqual(["parent", "child"]);
  });

  it("同一回调内并行派发的子转换仍按执行器顺序提交", async () => {
    const transitions = new AgentSessionTransitions();
    const changes: string[] = [];
    await transitions.run(async () => {
      transitions.applied();
      await Promise.all([
        transitions.run(async () => {
          await Promise.resolve();
          changes.push("first");
        }),
        transitions.run(async () => {
          changes.push("second");
        }),
      ]);
    });
    expect(changes).toEqual(["first", "second"]);
  });

  it("前置阶段递归更换会话会明确失败且不执行第二次修改", async () => {
    const transitions = new AgentSessionTransitions();
    let writes = 0;
    await transitions.run(async () => {
      await expect(
        transitions.run(async () => {
          writes++;
        })
      ).rejects.toMatchObject({ code: "REENTRANT_SESSION_CHANGE" });
    });
    expect(writes).toBe(0);
  });

  it("已结束调用遗留的异步上下文可作为新的根转换执行", async () => {
    const transitions = new AgentSessionTransitions();
    const release = barrier();
    let delayed: Promise<number> | undefined;
    await transitions.run(async () => {
      transitions.applied();
      delayed = release.promise.then(() => transitions.run(async () => 7));
    });
    release.release();
    await expect(delayed).resolves.toBe(7);
  });

  it("关闭后排队任务失败而已开始的转换可以完成清理", async () => {
    const transitions = new AgentSessionTransitions();
    const entered = barrier();
    const release = barrier();
    const changes: string[] = [];
    const first = transitions.run(async () => {
      entered.release();
      await release.promise;
      changes.push("first");
    });
    await entered.promise;
    const second = transitions.run(async () => {
      changes.push("second");
    });
    const rejected = expect(second).rejects.toMatchObject({ code: "SESSION_CLOSED" });
    transitions.close();
    release.release();
    await Promise.all([first, rejected, transitions.drain()]);
    expect(changes).toEqual(["first"]);
  });

  it("异步前置复核期间关闭后不会开始真正的状态写入", async () => {
    const entered = barrier();
    const release = barrier();
    const transitions = new AgentSessionTransitions(async () => {
      entered.release();
      await release.promise;
    });
    let version = 0;
    const result = transitions.run(async () => {
      version++;
    });
    const rejected = expect(result).rejects.toMatchObject({ code: "SESSION_CLOSED" });
    await entered.promise;
    transitions.close();
    release.release();
    await rejected;
    expect(version).toBe(0);
  });
});
