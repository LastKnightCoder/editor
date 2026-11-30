import { describe, expect, it } from "vitest";
import type { AgentLocalContract } from "../agent";
import { AgentLocalContractRegistry } from "../agent-contracts";

interface Counter {
  next(): number;
}
const contract: AgentLocalContract<Counter> = {
  id: "example.counter",
  major: 1,
  minMinor: 1,
  is: (value): value is Counter =>
    !!value && typeof value === "object" && "next" in value && typeof value.next === "function",
};

describe("Agent 本地契约", () => {
  it("只从同一 major 的兼容 minor 中选择最新实现并保留真实对象状态", () => {
    const registry = new AgentLocalContractRegistry();
    registry.register({ id: contract.id, major: 1, minor: 0 }, { next: () => -1 });
    registry.register({ id: contract.id, major: 1, minor: 1 }, { next: () => 10 });
    let state = 0;
    registry.register({ id: contract.id, major: 1, minor: 3 }, { next: () => ++state });
    registry.register({ id: contract.id, major: 2, minor: 9 }, { next: () => -2 });
    expect(registry.use(contract).next()).toBe(1);
    expect(registry.use(contract).next()).toBe(2);
    expect(() => registry.use({ ...contract, minMinor: 4 })).toThrow(
      expect.objectContaining({ code: "CONTRACT_UNAVAILABLE" })
    );
  });

  it("注销旧注册不销毁已取得的对象也不误删后来注册的新版本", () => {
    const registry = new AgentLocalContractRegistry();
    let value = 0;
    const registration = registry.register(
      { id: contract.id, major: 1, minor: 1 },
      { next: () => ++value }
    );
    const pinned = registry.use(contract);
    registration.dispose();
    expect(() => registry.use(contract)).toThrow(
      expect.objectContaining({ code: "CONTRACT_UNAVAILABLE" })
    );
    registry.register({ id: contract.id, major: 1, minor: 1 }, { next: () => 20 });
    registration.dispose();
    expect(pinned.next()).toBe(1);
    expect(registry.use(contract).next()).toBe(20);
  });

  it("发现较新契约损坏时显式失败，不悄悄回退到另一对象", () => {
    const registry = new AgentLocalContractRegistry();
    registry.register({ id: contract.id, major: 1, minor: 1 }, { next: () => 1 });
    registry.register({ id: contract.id, major: 1, minor: 2 }, { next: false });
    expect(() => registry.use(contract)).toThrow(
      expect.objectContaining({ code: "CONTRACT_MISMATCH" })
    );
    expect(() => registry.register({ id: contract.id, major: 1, minor: 1 }, {})).toThrow(
      expect.objectContaining({ code: "CONTRACT_CONFLICT" })
    );
  });

  it("关闭作用域后拒绝发现和新注册，外部修改版本描述不改变选择", () => {
    const registry = new AgentLocalContractRegistry();
    registry.register({ id: contract.id, major: 1, minor: 1 }, { next: () => 1 });
    const descriptions = registry.describe();
    Object.assign(descriptions[0], { minor: 100 });
    expect(() => registry.use({ ...contract, minMinor: 100 })).toThrow(
      expect.objectContaining({ code: "CONTRACT_UNAVAILABLE" })
    );
    registry.dispose();
    expect(() => registry.describe()).toThrow(expect.objectContaining({ code: "SESSION_CLOSED" }));
    expect(() => registry.use(contract)).toThrow(
      expect.objectContaining({ code: "SESSION_CLOSED" })
    );
    expect(() => registry.register({ id: contract.id, major: 1, minor: 1 }, {})).toThrow(
      expect.objectContaining({ code: "SESSION_CLOSED" })
    );
  });
});
