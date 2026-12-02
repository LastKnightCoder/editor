import {
  immutableJsonValueReplicaCodec,
  standardReplicaCodecs,
} from "@tau/collaboration/replication";
import { readResourceManifest, type ReplicaCodecs } from "@tau/db-schema/replication";
import { bytesHash } from "@tau/database-replication/transport";

export const mobileReplicaCodecs: ReplicaCodecs = {
  ...standardReplicaCodecs,
  "resource-manifest@1": immutableJsonValueReplicaCodec(value => {
    readResourceManifest(value, bytesHash);
  }),
};
