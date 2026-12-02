import type { MainReplicationDeclarations } from "../../main-replication";

export default {
  plugin_kv: {
    policy: { identity: "natural", atomicGroups: [["value", "update_time"]] },
  },
  plugin_records: {
    pending: ["记录data中的宿主实体引用尚未声明，旧载荷的稳定引用转换未装配"],
    policy: {
      identity: "natural",
      atomicGroups: [["plugin_id", "collection", "data", "create_time", "update_time"]],
      columnScopes: { orphaned_time: "local" },
    },
  },
  plugin_entity_kinds: {
    policy: { identity: "natural", atomicGroups: [["label", "icon", "update_time"]] },
  },
  plugin_element_resources: {
    policy: { identity: "natural", atomicGroups: [["resources", "update_time"]] },
  },
  plugin_ref_grants: { policy: { scope: "local" } },
  plugin_entities: { pending: ["正文持有、逻辑键与类型化元数据及完整拥有者尚未装配"] },
  plugin_links: { pending: ["判别目标的稳定身份、出生保护与有序关系尚未装配"] },
  plugin_operations: { pending: ["撤销载荷中的稳定引用与本机执行状态尚未分型"] },
  plugin_create_receipts: { pending: ["跨端请求身份与目标生命期回执尚未装配"] },
} satisfies MainReplicationDeclarations;
