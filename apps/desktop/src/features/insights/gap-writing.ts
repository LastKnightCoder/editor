/** 删除、空白输入和撤销回原文都不算补写。 */
export function hasGapAddition(before: string, after: string): boolean {
  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = after.length;
  let oldEnd = before.length;
  while (end > start && oldEnd > start && after[end - 1] === before[oldEnd - 1]) {
    end--;
    oldEnd--;
  }
  return after.slice(start, end).trim().length > 0;
}
