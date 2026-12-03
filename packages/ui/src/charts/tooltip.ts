/** ECharts 的 HTML formatter 会直接写入 innerHTML，所有业务文本都必须先转义。 */
export function escapeTooltipText(value: unknown): string {
  const entities: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return String(value ?? "").replace(/[&<>"']/g, character => entities[character]);
}
