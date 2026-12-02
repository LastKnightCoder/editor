const record = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

function jsonEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right))
    return (
      left.length === right.length && left.every((value, index) => jsonEqual(value, right[index]))
    );
  if (!record(left) || !record(right)) return false;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(key => Object.hasOwn(right, key) && jsonEqual(left[key], right[key]))
  );
}

/** 默认文本类型与对象键序不属于编辑，节点顺序及其余 JSON 属性仍须一致。 */
export function contentProjectionsEqual(
  previous: readonly unknown[],
  next: readonly unknown[]
): boolean {
  if (previous === next) return true;
  return (
    previous.length === next.length &&
    previous.every((node, index) => {
      const candidate = next[index];
      if (node === candidate) return true;
      if (!record(node) || !record(candidate)) return false;
      const text =
        typeof node.text === "string" &&
        typeof candidate.text === "string" &&
        !node.children &&
        !candidate.children;
      if (text && (node.type ?? "formatted") !== (candidate.type ?? "formatted")) return false;
      const keys = Object.keys(node).filter(key => !text || key !== "type");
      const otherKeys = Object.keys(candidate).filter(key => !text || key !== "type");
      return (
        keys.length === otherKeys.length &&
        keys.every(key => {
          if (!Object.hasOwn(candidate, key)) return false;
          if (
            key === "children" &&
            Array.isArray(node.children) &&
            Array.isArray(candidate.children)
          )
            return contentProjectionsEqual(node.children, candidate.children);
          return jsonEqual(node[key], candidate[key]);
        })
      );
    })
  );
}
