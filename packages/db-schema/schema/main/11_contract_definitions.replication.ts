import type { MainReplicationDeclarations } from "../../main-replication";

export default {
  content_contract_definitions: {
    policy: { scope: "projection" },
    pending: ["尚无完整协同检查点的旧字典须先进入共同正文基线，不能直接当缓存丢弃"],
  },
} satisfies MainReplicationDeclarations;
