/** Bound DOM allocation before parsing source-controlled markup. */
export function assertMarkupBudget(markup: string): void {
  let count = 0;
  const tags = /<\/?[a-z][^>]*>/gi;
  while (tags.exec(markup)) if (++count > 50_000) throw new Error("单篇标记数量超过处理预算");
}
