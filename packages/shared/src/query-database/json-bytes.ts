/** 计量查询协议的 JSON 字节数，超限时停止，不分配整包 JSON 字符串。 */
export function queryJsonBytes(value: unknown, limit: number): number {
  let bytes = 0;
  const add = (count: number) => {
    bytes += count;
    if (bytes > limit) throw new Error("查询数据体积过大，请缩小范围");
  };
  const string = (text: string) => {
    add(2);
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (
        code === 34 ||
        code === 92 ||
        code === 8 ||
        code === 9 ||
        code === 10 ||
        code === 12 ||
        code === 13
      )
        add(2);
      else if (code < 32) add(6);
      else if (code < 0x80) add(1);
      else if (code < 0x800) add(2);
      else if (code >= 0xd800 && code <= 0xdbff) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          add(4);
          i++;
        } else add(6);
      } else if (code >= 0xdc00 && code <= 0xdfff) add(6);
      else add(3);
    }
  };
  const omitted = (item: unknown) =>
    item === undefined || typeof item === "function" || typeof item === "symbol";
  const visit = (item: unknown, depth: number) => {
    // 单元格自身允许 20 层；整包计量还包含行、结果与消息信封。
    if (depth > 64) throw new Error("查询值嵌套过深");
    if (item === null) add(4);
    else if (typeof item === "string") string(item);
    else if (typeof item === "boolean") add(item ? 4 : 5);
    else if (typeof item === "number") add(Number.isFinite(item) ? String(item).length : 4);
    else if (Array.isArray(item)) {
      add(2);
      for (let i = 0; i < item.length; i++) {
        if (i) add(1);
        const child = item[i];
        if (omitted(child)) add(4);
        else visit(child, depth + 1);
      }
    } else if (
      item &&
      typeof item === "object" &&
      (Object.getPrototypeOf(item) === Object.prototype || Object.getPrototypeOf(item) === null)
    ) {
      add(2);
      let first = true;
      for (const key of Object.keys(item)) {
        const child = (item as Record<string, unknown>)[key];
        if (omitted(child)) continue;
        if (!first) add(1);
        first = false;
        string(key);
        add(1);
        visit(child, depth + 1);
      }
    } else if (!omitted(item)) throw new Error("查询值不是可序列化的 JSON 数据");
  };
  visit(value, 0);
  return bytes;
}
