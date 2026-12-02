# 复制存储声明

公开入口为 `@tau/db-schema/replication`。本目录只包含纯类型、规范编码、schema 编译和确定性规划，不加载 SQLite、Node 或编辑器。宿主提供实际 catalog、摘要函数、约束核验和合并类型；传输提供方只处理不可变字节。

`replica_capture_state`／`replica_capture_batches`／`replica_capture_parts` 属于宿主原生事务的本机原材料，已列入复制元数据的local范围。它们保存配置依据及有序原始changeset分片，不能直接当成稳定身份事件或网络载荷。宿主转换时恢复每份批次的准确观察状态，再使用同一捕获规范化规则生成事件；只在元数据与准确队首删除原子提交后确认消费。添加本机捕获表不扩大用户事实profile。原生与规划边界见 [写入与安装](/docs/architecture/database-replication.md#写入与安装)。

## 普通表与身份

普通表列默认是事实；真实外键自动生成引用。自然主键要求非空；独立整数主键使用 `AUTOINCREMENT`，线上身份不使用本机整数。整数主键完整对应另一张表的真实外键、没有自增或显式分配器时，自动采用依附于父记录的自然身份；其他没有自增的整数地址必须声明共享分配器。存在触发器时必须逐项声明角色，不能按命名猜测。

例如 `owner_id INTEGER PRIMARY KEY REFERENCES owners(id)` 的附属表不需要额外的身份配置。它的键包含父记录的全局身份和生命期，接收时与父记录一起重映射为本机地址；多个附属层级沿同一规则推导。显式身份／分配器声明优先，已有显式自然身份与相同SQL推导得到的指纹一致。

`scope` 可把整张表标为 `local` 或 `projection`。混合表用 `columnScopes` 排除本机／投影列；接收保留已有本机值，新行使用 SQL 默认值、可空值或显式 `columnDefaults`。主键和复制引用不能跨越本机列。按行混放的凭据与用户资料必须先在存储层明确范围，不能仅靠整列排除解决，也不能用 key 的名称猜密钥。

计数的起点语义由合并类型声明：counter@1将首次SQL值作为共同起点；counter-zero@1仅在共同基线保存已有起点，来源事务首次创建的值从零累计为actor贡献，适合同一自然槽位可在两端独立首次产生的次数。max-integer@1对SQLite整数取最大值，来源只能不变或增加；它不把整数转成JS number，也不能用于允许调小的普通设置。类型标识进入profile，旧日志不能仅换声明重新解释。

整数地址之外还有稳定逻辑键的表使用 `keyed`，例如同一拥有者的描述槽位：

```sql
CREATE TABLE owned_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id INTEGER NOT NULL REFERENCES owners(id),
  slot TEXT NOT NULL,
  state BLOB NOT NULL,
  UNIQUE(owner_id, slot)
);
```

```ts
const policies = {
  owned_documents: {
    identity: "keyed",
    identityKey: ["owner_id", "slot"],
    codecs: { state: "node-document@1" },
  },
} satisfies Record<string, TablePolicy>;
```

键包含稳定拥有者引用，拥有者的不同生命期不会共用槽位。逻辑键列必须非空，普通更新不能改换键。正文的初始二进制仍须由共同生成器或已有检查点提供；逻辑键相同不代表两份随机生成的 Y.Doc 能安全拼接。

## 引用与 JSON

`references` 补充 SQL 未表达的外键，可声明空值、判别列和历史目标。默认要求目标存在；`required: false` 仅用于允许目标退役的历史关系，不能用它掩盖应当存在的业务数据。缺失历史目标获得独立未解析地址，不绑定接收方同号记录。

拥有者列与目标列不必有相同亲和性。协议保留目标类型，SQLite宿主在物化时按拥有者列还原实际存储类型，例如TEXT列中的整数地址保持十进制文本；宽整数不得先变成JavaScript number。事实对账仍核对实际SQL类型，不把所有文本数值视为等价。

二进制等合并类型用 `codecReferences` 声明可引用的事实表和是否要求存活目标，codec 实现 `references(value)` 从完整状态读取稳定行引用。该声明参与指纹，不可与同列 JSON 路径或普通外键混用。捕获从完整 SQL 状态生成规范清单并保存已观察目标的事件依赖，接收在合并后重算清单，新增的依赖不能靠空清单绕过；检查点安装同时复核载荷与清单。必需目标被删除时，来源整笔回滚；引用与目标可以在同一事务移除。接收规划纳入受影响的引用者，不能因它没有被本次事件直接修改就跳过约束。

`node-document@2` 复用正文 Yjs 增量并提取宿主声明的 `entityRef`，包括删除后仍可恢复的节点。引用指向 `entity_identities` 的自然身份，保留正文原来的来源和实体名；别名允许退役或来自其他资料库，因此声明为历史可用性引用，已知别名仍携带来源事件依赖。别名不是实体持有计数，也不替代对应正文／白板／表格的权威状态和关系投影。完整主库准入及拥有者接线仍由宿主负责。

`node-document@3` 继续同一基线和实体规则，并从契约声明的资源位置提取 `tau-resource:<rootHash>`，包括删除后可恢复节点的资源；资源目标必须是 `resource_blobs` 的稳定自然身份。文件字节不在该字段中，清单先成为引用依赖，消费端按原资料库解析本机已校验文件。来源宿主负责把托管路径在原文档队列中准备成稳定引用，并在发布前复核准备水位；外部共享不能把个人资料库引用当作房间资产。

`history-resources@1` 保存封口历史版本的不可变 JSON：`payloadHash` 绑定除本机序号之外的版本身份、前序／目标、元数据与原载荷，`stateHash` 绑定回放状态，`resources` 声明必需的 `resource_blobs` 引用，`unresolved` 保留无法证明来源的旧路径摘要。已退役且没有载荷的版本使用空状态摘要并标记不可恢复。宿主通过该类型的行准入核验原版本与身份链回放，来源、候选安装和两种检查点均执行；清单的版本外键允许父版本删除时同步释放，不把它声明为永不删除的事实。

存储类型可提供同步 `rowValidation`，`reads` 列出沿必需引用读取的事实表，`validate(row, read)` 只收到已物化的 SQL 值及按本机主键读取事实的端口，没有数据库写入／网络能力，本机与投影列不进入该端口。缺少声明内事实表或越界读取拒绝接管。宿主跟踪实际读到的行，祖先改变时复核引用者；接收规划把这些表的必需引用者一并纳入范围。依赖依据在事务提交后确认，失败候选不污染下一次校验；类型实现及读取关系属于 codec 版本指代的契约，传输提供方不识别业务表。

JSON 中的本机编号通过 `jsonReferences` 明确路径；`*` 遍历一层数组或对象。只有声明位置被转换，其他数字和字符串保持原义。

```ts
const policy: TablePolicy = {
  codecs: { rows: "record-list@1" },
  jsonReferences: {
    rows: [
      {
        path: ["*", "targetId"],
        targetTable: "notes",
        discriminator: "kind",
        variants: { note: "notes", folder: "folders", url: null },
      },
    ],
  },
};
```

上例的每个 JSON 记录有稳定字符串 `id`，`kind` 是 `targetId` 的同级属性。`url: null` 明确表示外部值，不改写网址。未知判别类型、重叠路径、非安全数字地址或不存在的必需目标会拒绝事务。引用目标目前要求单列主键；数字与字符串地址的表现类型分别保留。

JSON 引用先转换为可移植值，再交给合并类型；接收按本机映射还原。载荷携带引用清单供依赖调度，物化时重新读取实际 JSON。不能把所有数字字段当对象编号，也不能把动态单元格类型的声明省略为任意路径。

## 合并类型

`atomicGroups` 把相互依赖的列作为一组更新，例如完成状态与完成时间。未指定 codec 的普通字段按逻辑版本选择一致结果；集合、计数、排序与协同正文由宿主注入类型。

`codecGroups` 让一个存储类型共同读取和物化多列，例如 `{ columns: ["columns", "rows"], codec: "data-table@1" }`。列顺序就是 `fromSql`／`toSql` 的值顺序，并参与字段身份和结构指纹。组只能使用互不重叠的普通列，不能包含身份键、外键、本机列或已声明其他类型／引用的列；原子组必须覆盖完整存储字段。线上编码仍保持同样的值槽数量，存储类型负责解释编码槽位，不能直接把变化值当 SQL 值安装。

`@tau/collaboration/replication` 提供 Yjs 文本／二进制更新、NodeTree 正文、观察删除集合、计数与稳定行记录列表。记录列表以顶层字段为合并单位，不自动推断嵌套对象内的业务意图。正文类型保留原结构和删除信息；相同可见内容的独立基线会被拒绝。完整文档准入、持久日志和投影仍需宿主装配，codec 不替代这些职责。

`data-table@1` 共同处理列和行 JSON：稳定行列的生命期、元数据、单元格与顺序分别合并，未观察删除的旧单元格修改不复活行列；同一稳定行列的首次创建也共享记录，独立单元格输入不会因容器竞争而互相替代。列类型／配置／校验共同竞争；更换类型建立新的单元格槽位，旧类型输入保留在原共享结构中。每个单元格保存完整 JSON 值，不猜测未知插件对象内部的合并意图。该类型本身不转换正文编号或传输附件，动态引用、拥有者、视图与资源准入仍由主库声明及宿主负责。

每种 codec 的 `fromSql` 产生变化值，`merge` 合并完整状态与变化，`toSql` 返回物化 SQL 值。宿主在本机提交前核验 round-trip；合并结果必须还原实际本机意图，不能丢掉旧输入或重建随机基线。`normalizeSql` 只能用于语义等价的表示差异，不能吞掉业务字段。

结构指纹同时包含 SQL 语义和声明；迁移、身份、引用或 codec 协议不兼容时保留输入并通过软件升级处理，不能直接替换指纹绕过门禁。完整运行时边界见 [复制架构](/docs/architecture/database-replication.md)。

## 资源清单

`resource_blobs.manifest` 使用宿主注入的 `resource-manifest@1`，解析及摘要规则由 `readResourceManifest` 共用。清单固定名称 `resource`，每个分片保存长度和 SHA-256，根摘要覆盖版本、名称、总长度与有序分片；`tau-resource:<rootHash>` 不含本机地址。描述只能追加，字节走资料库提供方的独立分片对象。`resource_local_files` 是本机就绪回执，不能作为远端可用性的证明，也不参与用户事实复制。

## 延后准备的事务组

`ReplicaPublicationGroup` 声明一组相关逻辑事件；`reconcileReplicaEvents` 的最后一个可选参数接收已经核验和耐久保存的清单。组内每个事件按原时钟计算合并，只有全部成员和外部依赖齐全才共同形成最终候选并校验；缺成员或依赖时整组等待，约束失败时整组冲突，独立事务继续。宿主不能在只到达部分成员时先提交其中一部分。

`readReplicaPublicationGroup` 验证预算、成员身份、重复与同 actor 边界；`wrapReplicaPublicationFrame`／`readReplicaPublicationFrame` 在每份事件外携带完整清单，成员不改写原事件身份或编码。它们不负责宿主的就绪检查、开放组归并、持久发件队列或超大清单分片。元数据事务和接收前提由宿主负责，相关事实及成本边界见复制架构。

`reconcileReplicaEvents` 的 `deferredEvents` 参数供宿主注入本机尚未就绪的范围依赖，相关事件或发布组留在 waiting，独立事务继续。该映射不是线上事件，不得据此改写收到的事件或撤销已经接纳的观察前提；条件解除后宿主重新规划。
