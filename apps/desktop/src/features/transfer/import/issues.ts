import type { ImportIssue, ImportPlan, PlanDoc } from "@tau/content-import";
import { isSkippedImportDiagnostic } from "@tau/content-import";

export type IssueKind = ImportIssue["kind"];

/** 展示顺序：先影响内容完整的，再是表达损失 */
export const ISSUE_ORDER: IssueKind[] = [
  "skipped",
  "missing-asset",
  "asset-failed",
  "unresolved-link",
  "modified",
  "conversion",
  "other",
];

export interface IssueGroup {
  kind: IssueKind;
  items: ImportIssue[];
  /** 涉及的不同来源条目数 */
  paths: number;
}

export function groupIssues(issues: readonly ImportIssue[]): IssueGroup[] {
  const groups = new Map<IssueKind, ImportIssue[]>();
  for (const issue of issues) {
    const list = groups.get(issue.kind) ?? [];
    list.push(issue);
    groups.set(issue.kind, list);
  }
  return ISSUE_ORDER.filter(kind => groups.has(kind)).map(kind => {
    const items = groups.get(kind)!;
    return { kind, items, paths: new Set(items.map(item => item.path)).size };
  });
}

/** 旧记录只有文字提醒：整体归入「其它」 */
export const legacyIssues = (warnings: readonly string[]): ImportIssue[] =>
  warnings.map(text => ({ kind: "other", path: "", detail: text }));

export const docIssueCount = (doc: PlanDoc) =>
  doc.missingAssets.length + doc.unresolvedLinks.length + doc.notes.length;

/** 检查阶段的单篇问题（与导入结果的分类一致） */
export function docIssues(doc: PlanDoc): ImportIssue[] {
  return [
    ...doc.missingAssets.map(detail => ({
      kind: "missing-asset" as const,
      path: doc.path,
      detail,
    })),
    ...doc.unresolvedLinks.map(detail => ({
      kind: "unresolved-link" as const,
      path: doc.path,
      detail,
    })),
    ...doc.notes.map(detail => ({ kind: "conversion" as const, path: doc.path, detail })),
  ];
}

/** Source omissions and general notices both remain inspectable before writing. */
export const skippedEntries = (plan: ImportPlan) =>
  (plan.diagnostics ?? []).filter(isSkippedImportDiagnostic);
export const sourceNotes = (plan: ImportPlan) =>
  (plan.diagnostics ?? []).filter(item => !isSkippedImportDiagnostic(item));
