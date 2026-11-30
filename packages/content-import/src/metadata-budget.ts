export class ImportMetadataLimit extends Error {
  constructor() {
    super("导入来源或预览元信息超过容量预算，请拆分后导入");
  }
}

/** Conservative heap accounting for retained indexes, tree labels and diagnostics; bodies stay on disk. */
export class ImportMetadataBudget {
  private cost = 0;
  private items = 0;
  add(value: unknown, items = 0) {
    this.items += items;
    if (this.items > 100000) throw new ImportMetadataLimit();
    const charge = (value: unknown, depth: number) => {
      if (depth > 16) throw new ImportMetadataLimit();
      this.cost += typeof value === "string" ? 32 + value.length * 2 : 64;
      if (this.cost > 64 * 1024 * 1024) throw new ImportMetadataLimit();
      if (Array.isArray(value)) for (const item of value) charge(item, depth + 1);
      else if (value && typeof value === "object")
        for (const [key, item] of Object.entries(value)) {
          charge(key, depth + 1);
          charge(item, depth + 1);
        }
    };
    charge(value, 0);
  }
}
