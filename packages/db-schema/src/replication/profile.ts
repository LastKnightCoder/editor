import type { Digest } from "../chunked-storage";
import { canonicalJson, compareText } from "./value";
import type { SqlValue } from "./value";
import { canonicalSql, canonicalTableSql } from "./schema-shape";
import { normalizeChunkedBlob, validateChunkedBlobTables } from "./chunked-profile";

export interface ColumnDefinition {
  readonly name: string;
  readonly type: string;
  readonly notNull: boolean;
  readonly primaryKey: number;
  readonly defaultValue: string | null;
}
export interface ForeignKeyDefinition {
  readonly columns: readonly string[];
  readonly targetTable: string;
  readonly targetColumns: readonly string[];
  readonly required?: boolean;
  readonly discriminator?: string;
  readonly variants?: Readonly<Record<string, string>>;
  readonly retains?: true;
}
export interface TableDefinition {
  readonly name: string;
  readonly sql: string;
  readonly columns: readonly ColumnDefinition[];
  readonly foreignKeys: readonly ForeignKeyDefinition[];
  readonly indexes: readonly { readonly name: string; readonly sql: string }[];
  readonly triggers: readonly { readonly name: string; readonly sql: string }[];
}
export interface JsonReferenceDefinition {
  readonly path: readonly string[];
  readonly targetTable: string;
  readonly required?: boolean;
  readonly emptyValues?: readonly (string | number | null)[];
  readonly discriminator?: string;
  readonly variants?: Readonly<Record<string, string | null>>;
  readonly targetCatalog?: "single-key-facts";
  readonly relation?: { readonly table: string; readonly owner: string; readonly target: string };
}
export interface CodecReferenceDefinition {
  readonly targetTable: string;
  readonly required: boolean;
  readonly retains?: true;
}
function validCodecRetention(
  reference: CodecReferenceDefinition,
  catalog: readonly TableDefinition[]
) {
  return (
    reference.retains === undefined ||
    (reference.retains === true &&
      reference.required &&
      catalog
        .find(table => table.name === reference.targetTable)
        ?.columns.filter(column => column.primaryKey > 0).length === 1)
  );
}
export interface TablePolicy {
  readonly scope?: "fact" | "local" | "projection";
  readonly appendOnly?: boolean;
  readonly chunkedBlob?: ChunkedBlobDefinition;
  readonly identity?: "allocated" | "natural" | "keyed";
  readonly identityKey?: readonly string[];
  readonly slotKey?: string;
  readonly allocator?: string;
  readonly atomicGroups?: readonly (readonly string[])[];
  readonly unique?: readonly (readonly string[])[];
  readonly hierarchy?: {
    readonly parent: string;
    readonly partition?: readonly string[];
  };
  readonly triggerRoles?: Readonly<
    Record<string, "notification" | "projection" | "guard" | "fact">
  >;
  readonly codecs?: Readonly<Record<string, string>>;
  readonly codecGroups?: readonly {
    readonly columns: readonly string[];
    readonly codec: string;
    readonly references?: readonly CodecReferenceDefinition[];
  }[];
  readonly jsonReferences?: Readonly<Record<string, readonly JsonReferenceDefinition[]>>;
  readonly codecReferences?: Readonly<Record<string, readonly CodecReferenceDefinition[]>>;
  readonly references?: readonly (ForeignKeyDefinition & {
    readonly emptyValues?: readonly (readonly SqlValue[])[];
  })[];
  readonly columnScopes?: Readonly<Record<string, "local" | "projection">>;
  readonly columnDefaults?: Readonly<Record<string, SqlValue>>;
}
export interface ChunkedBlobDefinition {
  readonly partsTable: string;
  readonly owner: string;
  readonly index: string;
  readonly data: string;
  readonly hash: string;
  readonly byteLength: string;
  readonly partCount: string;
  readonly chunkBytes: number;
  readonly format?: {
    readonly type: "sqlite-row@1";
    readonly source: string;
    readonly component: string;
    readonly reason: string;
    readonly table: string;
  };
}
export interface ReplicationField {
  readonly id: string;
  readonly columns: readonly string[];
  readonly reference?: {
    readonly table: string;
    readonly columns: readonly string[];
    readonly required?: boolean;
    readonly discriminator?: string;
    readonly variants?: Readonly<Record<string, string>>;
    readonly emptyValues?: readonly (readonly SqlValue[])[];
    readonly retains?: true;
  };
  readonly codec?: string;
  readonly jsonReferences?: readonly JsonReferenceDefinition[];
  readonly codecReferences?: readonly CodecReferenceDefinition[];
}
export interface ReplicationTable extends TableDefinition {
  readonly appendOnly?: true;
  readonly chunkedBlob?: ChunkedBlobDefinition;
  readonly identity: "allocated" | "natural" | "keyed";
  readonly allocator: string;
  readonly primaryKey: readonly string[];
  readonly keyFields: readonly string[];
  readonly slotKey?: string;
  readonly fields: readonly ReplicationField[];
  readonly groups: readonly (readonly string[])[];
  readonly unique?: readonly (readonly string[])[];
  readonly hierarchy?: NonNullable<TablePolicy["hierarchy"]>;
  readonly triggerRoles: NonNullable<TablePolicy["triggerRoles"]>;
  readonly columnScopes: NonNullable<TablePolicy["columnScopes"]>;
  readonly columnDefaults: NonNullable<TablePolicy["columnDefaults"]>;
}
export interface ReplicationProfile {
  readonly version: 1;
  readonly hash: string;
  readonly tables: readonly ReplicationTable[];
}

export async function compileReplicationProfile(
  catalog: readonly TableDefinition[],
  policies: Readonly<Record<string, TablePolicy>>,
  digest: Digest
): Promise<ReplicationProfile> {
  if (!catalog.length) throw new Error("复制 schema 扫描为空");
  const names = new Set(catalog.map(table => table.name));
  if (names.size !== catalog.length) throw new Error("复制 schema 表名重复");
  for (const name of Object.keys(policies))
    if (!names.has(name)) throw new Error(`复制声明没有对应表: ${name}`);
  const included = catalog.filter(table => (policies[table.name]?.scope ?? "fact") === "fact");
  if (!included.length) throw new Error("复制事实表为空");
  const factNames = new Set(included.map(table => table.name));
  const tables = included
    .map(table => {
      const policy = policies[table.name] ?? {};
      if (policy.appendOnly !== undefined && typeof policy.appendOnly !== "boolean")
        throw new Error(`只追加声明无效: ${table.name}`);
      const primaryKey = [...table.columns]
        .filter(column => column.primaryKey)
        .sort((a, b) => a.primaryKey - b.primaryKey)
        .map(column => column.name);
      if (!primaryKey.length) throw new Error(`复制表缺少主键: ${table.name}`);
      for (const column of Object.keys(policy.columnScopes ?? {})) {
        const definition = table.columns.find(item => item.name === column);
        if (!definition || primaryKey.includes(column))
          throw new Error(`本机列不存在或属于主键: ${table.name}.${column}`);
        if (
          definition.notNull &&
          definition.defaultValue === null &&
          !policy.columnDefaults?.[column]
        )
          throw new Error(`本机非空列缺少默认值: ${table.name}.${column}`);
      }
      for (const column of Object.keys(policy.columnDefaults ?? {}))
        if (!policy.columnScopes?.[column])
          throw new Error(`只能为本机或投影列声明默认值: ${table.name}.${column}`);
      if (new Set(table.columns.map(column => column.name)).size !== table.columns.length)
        throw new Error(`复制列重复: ${table.name}`);
      const address = table.columns.find(column => column.name === primaryKey[0]);
      const integerAddress = address?.type.toUpperCase() === "INTEGER";
      const inheritedKey =
        !policy.allocator &&
        !/\bAUTOINCREMENT\b/i.test(table.sql) &&
        table.foreignKeys.some(
          reference =>
            reference.targetTable !== table.name &&
            canonicalJson(reference.columns) === canonicalJson(primaryKey)
        );
      const identity =
        policy.identity ??
        (primaryKey.length === 1 && integerAddress && !inheritedKey ? "allocated" : "natural");
      if (
        identity !== "natural" &&
        (primaryKey.length !== 1 ||
          (!integerAddress &&
            !(identity === "keyed" && address?.type.toUpperCase() === "TEXT" && address.notNull)))
      )
        throw new Error(`分配身份要求单整数主键，逻辑槽位也可使用非空文本主键: ${table.name}`);
      if (
        identity !== "natural" &&
        integerAddress &&
        !/\bAUTOINCREMENT\b/i.test(table.sql) &&
        !policy.allocator
      )
        throw new Error(`复制分配器未声明: ${table.name}`);
      if (
        identity === "natural" &&
        primaryKey.some(key => !table.columns.find(column => column.name === key)?.notNull)
      )
        throw new Error(`自然主键必须非空: ${table.name}`);
      if (identity === "keyed" ? !policy.identityKey?.length : Boolean(policy.identityKey))
        throw new Error(`逻辑槽位身份声明不完整: ${table.name}`);
      if (
        policy.slotKey !== undefined &&
        (identity !== "allocated" ||
          primaryKey.includes(policy.slotKey) ||
          table.columns.find(column => column.name === policy.slotKey)?.type.toUpperCase() !==
            "TEXT" ||
          policy.columnScopes?.[policy.slotKey] ||
          policy.codecs?.[policy.slotKey] ||
          policy.jsonReferences?.[policy.slotKey])
      )
        throw new Error(`可选逻辑槽位必须是分配实体的普通文本列: ${table.name}`);
      if (
        policy.identityKey?.some(
          key =>
            primaryKey.includes(key) ||
            !table.columns.find(column => column.name === key)?.notNull ||
            policy.columnScopes?.[key] ||
            policy.codecs?.[key] ||
            policy.jsonReferences?.[key]
        )
      )
        throw new Error(`逻辑槽位键必须是非空普通列或引用: ${table.name}`);
      for (const trigger of table.triggers)
        if (!policy.triggerRoles?.[trigger.name])
          throw new Error(`触发器角色未声明: ${trigger.name}`);
      const claimed = new Set<string>();
      const fields: ReplicationField[] = [];
      const discriminatorGroups: string[][] = [];
      const references: (ForeignKeyDefinition & {
        readonly emptyValues?: readonly (readonly SqlValue[])[];
      })[] = [...table.foreignKeys];
      for (const reference of policy.references ?? []) {
        const index = references.findIndex(
          existing => canonicalJson(existing.columns) === canonicalJson(reference.columns)
        );
        if (index >= 0) {
          const existing = references[index];
          if (
            !existing ||
            existing.targetTable !== reference.targetTable ||
            canonicalJson(existing.targetColumns) !== canonicalJson(reference.targetColumns)
          )
            throw new Error(`复制引用声明与外键冲突: ${table.name}`);
          references[index] = reference;
        } else references.push(reference);
      }
      for (const foreignKey of references) {
        if (foreignKey.retains !== undefined && foreignKey.retains !== true)
          throw new Error(`持有引用声明无效: ${table.name}`);
        if (foreignKey.columns.some(column => policy.columnScopes?.[column])) {
          if (foreignKey.retains) throw new Error(`持有引用不能只在本机: ${table.name}`);
          if (!foreignKey.columns.every(column => policy.columnScopes?.[column]))
            throw new Error(`本机列跨越复制引用: ${table.name}`);
          continue;
        }
        const targets = foreignKey.variants
          ? Object.values(foreignKey.variants)
          : [foreignKey.targetTable];
        if (!targets.length || targets.some(target => !factNames.has(target)))
          throw new Error(`复制引用指向非事实表: ${table.name}`);
        if (
          foreignKey.retains &&
          (foreignKey.columns.length !== 1 ||
            targets.some(name => {
              const keys = catalog
                .find(table => table.name === name)
                ?.columns.filter(column => column.primaryKey);
              return keys?.length !== 1 || keys[0]?.name !== foreignKey.targetColumns[0];
            }))
        )
          throw new Error(`持有引用需要单列目标主键: ${table.name}`);
        if (foreignKey.variants) {
          if (
            !foreignKey.discriminator ||
            !table.columns.some(column => column.name === foreignKey.discriminator) ||
            policy.columnScopes?.[foreignKey.discriminator] ||
            !targets.includes(foreignKey.targetTable)
          )
            throw new Error(`多态引用判别列无效: ${table.name}`);
          discriminatorGroups.push([foreignKey.discriminator, ...foreignKey.columns]);
        } else if (foreignKey.discriminator) throw new Error(`多态引用缺少目标声明: ${table.name}`);
        if (
          foreignKey.columns.length !== foreignKey.targetColumns.length ||
          !foreignKey.columns.length
        )
          throw new Error("复合外键声明不完整");
        if (
          targets.some(targetName =>
            foreignKey.targetColumns.some(
              column =>
                !catalog
                  .find(table => table.name === targetName)
                  ?.columns.some(item => item.name === column) ||
                policies[targetName]?.columnScopes?.[column]
            )
          )
        )
          throw new Error(`复制引用目标列不存在或仅在本机: ${table.name}`);
        if (foreignKey.emptyValues?.some(values => values.length !== foreignKey.columns.length))
          throw new Error(`空引用列数不匹配: ${table.name}`);
        for (const column of foreignKey.columns) {
          if (claimed.has(column) || !table.columns.some(item => item.name === column))
            throw new Error(`复制外键列重叠或不存在: ${table.name}.${column}`);
          claimed.add(column);
        }
        fields.push({
          id: `$ref:${canonicalJson(foreignKey.columns)}`,
          columns: [...foreignKey.columns],
          reference: {
            table: foreignKey.targetTable,
            columns: [...foreignKey.targetColumns],
            ...(foreignKey.required === false ? { required: false } : {}),
            ...(foreignKey.variants
              ? { variants: foreignKey.variants, discriminator: foreignKey.discriminator }
              : {}),
            ...(foreignKey.emptyValues ? { emptyValues: foreignKey.emptyValues } : {}),
            ...(foreignKey.retains ? { retains: true as const } : {}),
          },
        });
      }
      for (const column of table.columns)
        if (
          !claimed.has(column.name) &&
          !policy.columnScopes?.[column.name] &&
          !(identity !== "natural" && primaryKey.includes(column.name))
        )
          fields.push({ id: column.name, columns: [column.name] });
      for (const group of policy.codecGroups ?? []) {
        if (
          group.columns.length < 2 ||
          new Set(group.columns).size !== group.columns.length ||
          typeof group.codec !== "string" ||
          !group.codec ||
          group.columns.some(column => {
            const field = fields.find(field => field.columns.includes(column));
            return (
              !field ||
              field.columns.length !== 1 ||
              field.reference ||
              field.codec ||
              primaryKey.includes(column) ||
              policy.identityKey?.includes(column) ||
              policy.slotKey === column ||
              policy.codecs?.[column] ||
              policy.jsonReferences?.[column] ||
              policy.codecReferences?.[column]
            );
          })
        )
          throw new Error(`复合合并类型必须使用互不重叠的普通列: ${table.name}`);
        const indices = fields.flatMap((field, index) =>
          group.columns.includes(field.columns[0] ?? "") ? [index] : []
        );
        for (const index of indices.reverse()) fields.splice(index, 1);
        if (
          group.references &&
          (!group.references.length ||
            group.references.some(
              reference =>
                !factNames.has(reference.targetTable) ||
                typeof reference.required !== "boolean" ||
                !validCodecRetention(reference, catalog)
            ) ||
            new Set(group.references.map(reference => canonicalJson(reference))).size !==
              group.references.length)
        )
          throw new Error(`复合存储类型引用目标或约束无效: ${table.name}`);
        fields.push({
          id: `$codec:${canonicalJson(group.columns)}`,
          columns: [...group.columns],
          codec: group.codec,
          ...(group.references
            ? {
                codecReferences: [...group.references].sort((a, b) =>
                  compareText(canonicalJson(a), canonicalJson(b))
                ),
              }
            : {}),
        });
      }
      for (const [column, codec] of Object.entries(policy.codecs ?? {})) {
        const index = fields.findIndex(
          field => field.columns.length === 1 && field.columns[0] === column
        );
        const field = fields[index];
        if (!field || field.reference || primaryKey.includes(column))
          throw new Error(`合并类型只能用于普通数据列: ${table.name}.${column}`);
        fields[index] = { ...field, codec };
      }
      for (const [column, requestedReferences] of Object.entries(policy.jsonReferences ?? {})) {
        const references = requestedReferences.map(reference => {
          const { targetCatalog, ...definition } = reference;
          if (!targetCatalog) return reference;
          if (
            targetCatalog !== "single-key-facts" ||
            reference.variants ||
            !reference.discriminator
          )
            throw new Error(`JSON 目标清单声明无效: ${table.name}.${column}`);
          const targets = included
            .filter(target => target.columns.filter(column => column.primaryKey > 0).length === 1)
            .map(target => target.name)
            .sort(compareText);
          return { ...definition, variants: Object.fromEntries(targets.map(name => [name, name])) };
        });
        const index = fields.findIndex(
          field => field.columns.length === 1 && field.columns[0] === column
        );
        const field = fields[index];
        if (!field || field.reference || primaryKey.includes(column) || !references.length)
          throw new Error(`JSON 引用只能用于普通数据列: ${table.name}.${column}`);
        for (const reference of references) {
          const targets = reference.variants
            ? Object.values(reference.variants).filter(target => target !== null)
            : [reference.targetTable];
          if (
            reference.path.some(part => typeof part !== "string") ||
            !targets.length ||
            !targets.includes(reference.targetTable) ||
            Boolean(reference.variants) !== Boolean(reference.discriminator) ||
            targets.some(target => {
              const definition = catalog.find(item => item.name === target);
              return (
                !factNames.has(target) ||
                definition?.columns.filter(item => item.primaryKey > 0).length !== 1
              );
            })
          )
            throw new Error(`JSON 引用目标或路径无效: ${table.name}.${column}`);
        }
        for (let left = 0; left < references.length; left++)
          for (let right = left + 1; right < references.length; right++) {
            const a = references[left]?.path ?? [],
              b = references[right]?.path ?? [];
            if (
              a
                .slice(0, Math.min(a.length, b.length))
                .every((part, index) => part === "*" || b[index] === "*" || part === b[index])
            )
              throw new Error(`JSON 引用路径重叠: ${table.name}.${column}`);
          }
        fields[index] = { ...field, jsonReferences: references };
      }
      for (const [column, references] of Object.entries(policy.codecReferences ?? {})) {
        const index = fields.findIndex(
          field => field.columns.length === 1 && field.columns[0] === column
        );
        const field = fields[index];
        if (
          !field?.codec ||
          field.reference ||
          field.jsonReferences ||
          primaryKey.includes(column) ||
          !references.length
        )
          throw new Error(`存储类型引用只能声明于独立的合并列: ${table.name}.${column}`);
        if (
          references.some(
            reference =>
              !factNames.has(reference.targetTable) ||
              typeof reference.required !== "boolean" ||
              !validCodecRetention(reference, catalog)
          ) ||
          new Set(references.map(reference => canonicalJson(reference))).size !== references.length
        )
          throw new Error(`存储类型引用目标或约束无效: ${table.name}.${column}`);
        fields[index] = {
          ...field,
          codecReferences: [...references].sort((a, b) =>
            compareText(canonicalJson(a), canonicalJson(b))
          ),
        };
      }
      if (new Set(fields.map(field => field.id)).size !== fields.length)
        throw new Error(`复制字段名冲突: ${table.name}`);
      if (
        policy.slotKey &&
        !fields.some(
          field => field.id === policy.slotKey && !field.reference && field.columns.length === 1
        )
      )
        throw new Error(`可选逻辑槽位不能是引用列: ${table.name}`);
      const identityColumns = policy.slotKey
        ? [policy.slotKey]
        : identity === "keyed"
          ? (policy.identityKey ?? [])
          : primaryKey;
      const keyFields =
        identity !== "allocated" || policy.slotKey
          ? fields
              .filter(field => field.columns.some(column => identityColumns.includes(column)))
              .map(field => field.id)
              .sort(compareText)
          : [];
      if (
        keyFields.some(id =>
          fields
            .find(field => field.id === id)
            ?.columns.some(column => !identityColumns.includes(column))
        )
      )
        throw new Error(`自然键外键跨越非主键列: ${table.name}`);
      const grouped = new Set<string>();
      const requested = (policy.atomicGroups ?? []).map(columns => [...columns]);
      for (const group of discriminatorGroups)
        if (!requested.some(existing => group.every(column => existing.includes(column))))
          requested.push(group);
      const groups = requested.map(columns => {
        const group = fields.filter(field =>
          field.columns.some(column => columns.includes(column))
        );
        if (
          !columns.length ||
          columns.some(column => policy.columnScopes?.[column]) ||
          columns.some(column => !table.columns.some(item => item.name === column)) ||
          group.some(field => field.columns.some(column => !columns.includes(column)))
        )
          throw new Error(`原子组必须覆盖完整字段: ${table.name}`);
        for (const field of group) {
          if (grouped.has(field.id)) throw new Error(`原子组重叠: ${table.name}`);
          grouped.add(field.id);
        }
        return group.map(field => field.id).sort(compareText);
      });
      for (const field of fields) if (!grouped.has(field.id)) groups.push([field.id]);
      const unique = (policy.unique ?? [])
        .map(columns => {
          if (
            !columns.length ||
            new Set(columns).size !== columns.length ||
            columns.some(
              column =>
                !table.columns.some(item => item.name === column) || policy.columnScopes?.[column]
            ) ||
            fields.some(
              field =>
                field.columns.some(column => columns.includes(column)) &&
                (field.codec ||
                  field.jsonReferences ||
                  field.columns.some(column => !columns.includes(column)))
            )
          )
            throw new Error(`唯一约束必须使用完整的普通字段或引用: ${table.name}`);
          return [...columns].sort(compareText);
        })
        .sort((left, right) => compareText(canonicalJson(left), canonicalJson(right)));
      if (new Set(unique.map(columns => canonicalJson(columns))).size !== unique.length)
        throw new Error(`复制唯一约束重复: ${table.name}`);
      const hierarchy = policy.hierarchy;
      if (hierarchy) {
        const parent = fields.find(field => field.columns.includes(hierarchy.parent));
        if (
          primaryKey.length !== 1 ||
          !parent?.reference ||
          parent.columns.length !== 1 ||
          parent.reference.table !== table.name ||
          parent.reference.variants ||
          parent.reference.required === false ||
          canonicalJson(parent.reference.columns) !== canonicalJson(primaryKey) ||
          (hierarchy.partition ?? []).some(
            column =>
              column === hierarchy.parent ||
              primaryKey.includes(column) ||
              !fields.some(field => field.columns.includes(column))
          ) ||
          new Set(hierarchy.partition ?? []).size !== (hierarchy.partition?.length ?? 0)
        )
          throw new Error(`树约束必须使用同表主键引用及有效分区列: ${table.name}`);
      }
      return {
        ...table,
        identity,
        ...(policy.appendOnly ? { appendOnly: true as const } : {}),
        ...(policy.chunkedBlob ? { chunkedBlob: normalizeChunkedBlob(policy.chunkedBlob) } : {}),
        allocator: policy.allocator ?? table.name,
        primaryKey,
        keyFields,
        ...(policy.slotKey ? { slotKey: policy.slotKey } : {}),
        fields: fields.sort((a, b) => compareText(a.id, b.id)),
        groups: groups.sort((a, b) => compareText(canonicalJson(a), canonicalJson(b))),
        ...(unique.length ? { unique } : {}),
        ...(hierarchy
          ? {
              hierarchy: {
                parent: hierarchy.parent,
                ...(hierarchy.partition?.length
                  ? { partition: [...hierarchy.partition].sort(compareText) }
                  : {}),
              },
            }
          : {}),
        triggerRoles: policy.triggerRoles ?? {},
        columnScopes: policy.columnScopes ?? {},
        columnDefaults: policy.columnDefaults ?? {},
      } satisfies ReplicationTable;
    })
    .sort((a, b) => compareText(a.name, b.name));
  const description = { version: 1 as const, tables };
  validateChunkedBlobTables(tables);
  for (const table of tables)
    for (const field of table.fields)
      for (const reference of field.jsonReferences ?? []) {
        const relation = reference.relation;
        if (!relation) continue;
        const link = tables.find(item => item.name === relation.table),
          target = tables.find(item => item.name === reference.targetTable);
        const linked = (column: string, to: string) =>
          link?.fields.some(
            field =>
              field.columns.length === 1 &&
              field.columns[0] === column &&
              field.reference?.table === to &&
              !field.reference.variants &&
              field.reference.required !== false &&
              field.reference.columns.length === 1 &&
              field.reference.columns[0] === tables.find(item => item.name === to)?.primaryKey[0]
          );
        if (
          table.primaryKey.length !== 1 ||
          target?.primaryKey.length !== 1 ||
          reference.variants ||
          reference.required === false ||
          relation.owner === relation.target ||
          !linked(relation.owner, table.name) ||
          !linked(relation.target, reference.targetTable)
        )
          throw new Error(`JSON 引用归属需要同源的拥有者及目标关系: ${table.name}.${field.id}`);
      }
  const allocatorPools = [...new Set(tables.map(table => table.allocator))]
    .filter(name => names.has(name) && !factNames.has(name))
    .sort(compareText)
    .map(name => {
      const pool = catalog.find(table => table.name === name);
      const keys = pool?.columns.filter(column => column.primaryKey);
      if (
        !pool ||
        keys?.length !== 1 ||
        keys[0]?.type.toUpperCase() !== "INTEGER" ||
        !/\bAUTOINCREMENT\b/i.test(pool.sql)
      )
        throw new Error(`本机编号池必须有不复用的单整数主键: ${name}`);
      return {
        name,
        sql: canonicalTableSql(pool.sql, pool.columns, [
          ...names,
          ...pool.columns.map(column => column.name),
        ]),
      };
    });
  const shape = (table: TableDefinition) => {
    const known = [
      ...names,
      ...table.columns.map(column => column.name),
      ...table.foreignKeys.flatMap(key => [...key.targetColumns]),
      ...table.indexes.map(index => index.name),
      ...table.triggers.map(trigger => trigger.name),
    ];
    return {
      ...table,
      sql: canonicalTableSql(table.sql, table.columns, known),
      columns: [...table.columns]
        .sort((a, b) => compareText(a.name, b.name))
        .map(column => ({
          ...column,
          type: canonicalSql(column.type),
          defaultValue: canonicalSql(column.defaultValue ?? "NULL", known),
        })),
      foreignKeys: [...table.foreignKeys].sort((a, b) =>
        compareText(canonicalJson(a), canonicalJson(b))
      ),
      indexes: table.indexes.map(index => ({ ...index, sql: canonicalSql(index.sql, known) })),
      triggers: table.triggers.map(trigger => ({
        ...trigger,
        sql: canonicalSql(trigger.sql, known),
      })),
    };
  };
  const shapes = tables.map(shape);
  const projections = catalog
    .filter(table => policies[table.name]?.scope === "projection")
    .sort((a, b) => compareText(a.name, b.name))
    .map(shape);
  const hash = await digest(
    new TextEncoder().encode(
      canonicalJson({
        ...description,
        tables: shapes,
        ...(allocatorPools.length ? { allocatorPools } : {}),
        ...(projections.length ? { projections } : {}),
      })
    )
  );
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("复制 schema 指纹无效");
  return { ...description, hash };
}

export function isEmptyReplicationReference(
  field: ReplicationField,
  values: readonly SqlValue[]
): boolean {
  return (
    values.some(value => value.kind === "null") ||
    Boolean(
      field.reference?.emptyValues?.some(empty => canonicalJson(empty) === canonicalJson(values))
    )
  );
}

export function replicationTable(profile: ReplicationProfile, name: string): ReplicationTable {
  const table = profile.tables.find(table => table.name === name);
  if (!table) throw new Error(`未知复制表: ${name}`);
  return table;
}
