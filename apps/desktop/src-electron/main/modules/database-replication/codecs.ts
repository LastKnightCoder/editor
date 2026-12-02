import {
  standardReplicaCodecs,
  whiteboardReplicaCodec,
  tableReferenceReplicaCodec,
  immutableJsonValueReplicaCodec,
} from "@tau/collaboration/replication";
import { dataFieldModels } from "../tables/field-models";
import { validateContentContractsSync } from "@tau/db-schema/content-contracts-node";
import {
  readResourceManifest,
  validateHistoryResourceSet,
  type ReplicaCodecs,
} from "@tau/db-schema/replication";
import { createHash } from "node:crypto";
import { historyResourceRowValidation } from "../collaboration/history-resource-admission";

export const desktopReplicaCodecs: ReplicaCodecs = {
  ...standardReplicaCodecs,
  "history-resources@1": {
    ...immutableJsonValueReplicaCodec(validateHistoryResourceSet),
    rowValidation: historyResourceRowValidation,
  },
  "resource-manifest@1": immutableJsonValueReplicaCodec(value => {
    readResourceManifest(value, bytes => createHash("sha256").update(bytes).digest("hex"));
  }),
  "whiteboard-state@1": whiteboardReplicaCodec(validateContentContractsSync),
  "data-table@2": tableReferenceReplicaCodec(
    Object.fromEntries(
      dataFieldModels.flatMap(model => {
        if (model.contentRefs && !model.contentRefPaths)
          throw new Error(`表格字段 ${model.type} 尚未声明正文引用路径`);
        return model.contentRefPaths ? [[model.type, model.contentRefPaths]] : [];
      })
    ),
    dataFieldModels.map(model => model.type)
  ),
};
