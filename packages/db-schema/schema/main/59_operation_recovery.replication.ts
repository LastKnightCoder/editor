import type { MainReplicationDeclarations } from "../../main-replication";
export default {
  operation_recovery: {
    pending: ["旧活动两端自动准备与完整包准入已实现，完整主库服务及旧日志转换尚未装配"],
    policy: {
      identity: "natural",
      appendOnly: true,
      references: [
        { columns: ["record_id"], targetTable: "recovery_records", targetColumns: ["id"] },
      ],
      codecs: { subject: "operation-subject@2" },
      triggerRoles: { trg_operation_recovery_daily_insert: "projection" },
    },
  },
} satisfies MainReplicationDeclarations;
