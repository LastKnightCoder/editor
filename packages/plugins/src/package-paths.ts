/** 包文件路径只约束文件系统边界，不约束模板的公开 URL。 */
export function assertPackagePath(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    !value ||
    /[\\:%?#]/.test(value) ||
    [...value].some(char => char.charCodeAt(0) < 0x20) ||
    value.split("/").some(part => !part || part === "." || part === "..")
  )
    throw new Error("插件资源路径无效");
}

export function assertPublishPath(value: unknown): asserts value is string {
  assertPackagePath(value);
  if (value.split("/").some(part => part.toLowerCase() === ".git"))
    throw new Error("发布文件不能覆盖 Git 元数据");
}
