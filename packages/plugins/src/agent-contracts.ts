import type { Disposable } from "./contract";
import type { AgentContractVersion, AgentLocalContract, AgentLocalContracts } from "./agent";
import { AgentProtocolError } from "./agent-protocol";

interface Registration {
  version: AgentContractVersion;
  value: unknown;
}

function versionNumber(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new AgentProtocolError("INVALID_CONTRACT", "契约版本必须是非负整数");
}

function contractId(id: string): void {
  if (typeof id !== "string" || !id.trim())
    throw new AgentProtocolError("INVALID_CONTRACT", "契约缺少身份");
}

/** 注册仅影响后续发现；已取得的本地对象仍由其运行作用域持有。 */
export class AgentLocalContractRegistry implements AgentLocalContracts, Disposable {
  private readonly registrations = new Set<Registration>();
  private closed = false;

  register<T>(version: AgentContractVersion, value: T): Disposable {
    this.assertOpen();
    contractId(version.id);
    versionNumber(version.major);
    versionNumber(version.minor);
    if (
      [...this.registrations].some(
        entry =>
          entry.version.id === version.id &&
          entry.version.major === version.major &&
          entry.version.minor === version.minor
      )
    )
      throw new AgentProtocolError(
        "CONTRACT_CONFLICT",
        "同一契约版本已注册",
        "not-started",
        false,
        { ...version }
      );
    const registration = {
      version: Object.freeze({ id: version.id, major: version.major, minor: version.minor }),
      value,
    };
    this.registrations.add(registration);
    return {
      dispose: () => {
        this.registrations.delete(registration);
      },
    };
  }

  describe(): readonly AgentContractVersion[] {
    this.assertOpen();
    return [...this.registrations].map(entry => ({ ...entry.version }));
  }

  use<T>(contract: AgentLocalContract<T>): T {
    this.assertOpen();
    contractId(contract.id);
    versionNumber(contract.major);
    versionNumber(contract.minMinor);
    if (typeof contract.is !== "function")
      throw new AgentProtocolError("INVALID_CONTRACT", "契约缺少本地类型校验");
    let match: Registration | undefined;
    for (const entry of this.registrations) {
      if (
        entry.version.id === contract.id &&
        entry.version.major === contract.major &&
        entry.version.minor >= contract.minMinor &&
        (!match || entry.version.minor > match.version.minor)
      )
        match = entry;
    }
    if (!match)
      throw new AgentProtocolError(
        "CONTRACT_UNAVAILABLE",
        "当前运行时不提供兼容契约",
        "not-started",
        false,
        { id: contract.id, major: contract.major, minMinor: contract.minMinor }
      );
    if (!contract.is(match.value))
      throw new AgentProtocolError(
        "CONTRACT_MISMATCH",
        "本地契约对象与声明不符",
        "not-started",
        false,
        { ...match.version }
      );
    return match.value;
  }

  dispose(): void {
    this.closed = true;
    this.registrations.clear();
  }

  private assertOpen(): void {
    if (this.closed) throw new AgentProtocolError("SESSION_CLOSED", "本地契约作用域已关闭");
  }
}
