/** 标注写入串行完成引擎变更与持久化；失败通过原生 journal 撤回原操作。 */

import type { Annotation, AnnotationBundle, AnnotationRef } from "@embedpdf/engine";
import type { AnnotationCapability } from "@embedpdf/react/annotation";
import type { PageInfo } from "@embedpdf/react/runtime";
import { annotationKey } from "@embedpdf/react/runtime";
import type { SelectionCapability } from "@embedpdf/react/selection";
import type { EHighlightColor, Note, PdfAnnotation } from "@/types";
import {
  COLOR_SPECS,
  colorFromHex,
  isEngineAnnotation,
  joinSelectedLines,
  type MarkupStyle,
} from "./annotationModel";
import type { AnnotationChange, AnnotationHistory } from "./annotationHistory";
import type { ReaderAnnotations } from "./data";
import {
  mergeEngineAnnotation,
  toAnnotationBundle,
  toEnginePatch,
  type EngineMarkupPatch,
} from "./engineAdapter";

import {
  matchesNativeSource,
  migratedNativeSource,
  isNativeMarkup as isMarkup,
} from "./nativeAnnotationSource";

function changeFor(changes: AnnotationChange[], ref: AnnotationRef): AnnotationChange {
  const change = changes.find(({ original }) =>
    original.shows.some(op =>
      op.type === "annotations.create"
        ? ref.kind === "objectNumber" &&
          op.objectNumber === ref.objectNumber &&
          op.page.objectNumber === ref.page.objectNumber
        : (op.type === "annotations.update" || op.type === "annotations.delete") &&
          annotationKey(op.ref) === annotationKey(ref)
    )
  );
  if (!change) throw new Error("标注写入未产生可撤销的引擎操作");
  return change;
}

export function createAnnotationSync({
  annotation,
  selection,
  history,
  store,
  pages,
  sourceFingerprint,
  onError,
}: {
  annotation: AnnotationCapability;
  selection: SelectionCapability;
  history: AnnotationHistory;
  store: Pick<ReaderAnnotations, "getRecords" | "upsertObject" | "remove" | "restore">;
  pages: () => readonly PageInfo[];
  sourceFingerprint: string;
  onError: (error: unknown) => void;
}) {
  // 已知身份包括已删除的标注，旧查询结果不能将待提交删除重新导入。
  const known = new Set<string>();
  const refs = new Map<string, AnnotationRef>();
  const recordOf = (nm: string) => store.getRecords().find(record => record.annotation.id === nm);
  const pageIndexOf = (ann: Annotation) =>
    pages().find(page => page.ref.objectNumber === ann.page.objectNumber)?.index;
  const attempt = async <T>(
    operation: () => Promise<T>,
    fallback: T,
    signal?: AbortSignal
  ): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (!signal?.aborted) onError(error);
      return fallback;
    }
  };

  const restore = () =>
    attempt(
      () =>
        history.run(async () => {
          for (const record of store.getRecords()) {
            for (const ann of annotation.list()) {
              const migrated = migratedNativeSource(
                ann,
                record,
                pageIndexOf(ann) ?? -1,
                sourceFingerprint
              );
              if (migrated) {
                await store.upsertObject(migrated, record.color);
                break;
              }
            }
          }
          const records = store
            .getRecords()
            .filter(record => isEngineAnnotation(record) && !known.has(record.annotation.id));
          const missing: PdfAnnotation[] = [];
          for (const record of records) {
            const existing = annotation
              .list()
              .find(
                ann =>
                  (ann.nm === record.annotation.id &&
                    pageIndexOf(ann) === record.annotation.pageIndex) ||
                  matchesNativeSource(ann, record, pageIndexOf(ann) ?? -1, sourceFingerprint)
              );
            if (existing) {
              refs.set(record.annotation.id, existing.ref);
              known.add(record.annotation.id);
              const patch = toEnginePatch(record);
              const changed = Object.entries(patch).some(
                ([field, value]) =>
                  JSON.stringify(existing[field as keyof typeof existing]) !== JSON.stringify(value)
              );
              if (changed)
                await history.applyRestore([
                  { type: "annotations.update", ref: existing.ref, patch },
                ]);
            } else missing.push(record);
          }
          const bundle: AnnotationBundle = toAnnotationBundle(missing, pages());
          if (!bundle.items.length) return;
          const result = await annotation.import(bundle, {
            history: false,
            attribution: "restore",
          });
          for (const ann of result.annotations) {
            if (ann.nm) {
              refs.set(ann.nm, ann.ref);
              known.add(ann.nm);
            }
          }
        }),
      undefined
    );

  const update = async (
    record: PdfAnnotation,
    patch: EngineMarkupPatch,
    nextColor?: EHighlightColor
  ) => {
    const existing = recordOf(record.annotation.id);
    const ref = refs.get(record.annotation.id);
    if (!existing || !ref) return null;
    const before = annotation.get(ref);
    const fields = Object.keys(patch) as Array<keyof EngineMarkupPatch>;
    if (
      before &&
      isMarkup(before) &&
      fields.every(field => JSON.stringify(before[field]) === JSON.stringify(patch[field]))
    ) {
      return existing;
    }
    const { value, changes } = await history.capture(() => annotation.update(ref, patch));
    if (!changes.length) return existing;
    const change = changeFor(changes, ref);
    try {
      const ann = value.annotation;
      if (!isMarkup(ann)) throw new Error("引擎返回了非文本标注");
      const merged = mergeEngineAnnotation(
        existing.annotation,
        ann,
        pageIndexOf(ann) ?? existing.annotation.pageIndex
      );
      const saved = await store.upsertObject(
        merged,
        nextColor ?? colorFromHex(ann.color) ?? existing.color
      );
      history.record(change, {
        undo: () => store.upsertObject(existing.annotation, existing.color),
        redo: () => store.upsertObject(saved.annotation, saved.color),
      });
      return saved;
    } catch (error) {
      await history.reverse(change, "undo");
      throw error;
    }
  };

  return {
    restore,
    createFromSelection: (
      style: MarkupStyle,
      color: EHighlightColor,
      options?: {
        snapshot: ReturnType<SelectionCapability["getSnapshot"]>;
        notes: Note[];
        signal: AbortSignal;
      }
    ) =>
      attempt(
        async () => {
          // 出队前用户可能已经划下一段，几何与文本范围必须在提交入口一起冻结。
          options?.signal.throwIfAborted();
          const snapshot = structuredClone(options?.snapshot ?? selection.getSnapshot());
          if (
            !options ||
            JSON.stringify(selection.getSnapshot().range) === JSON.stringify(snapshot.range)
          )
            selection.clear();
          const selectedPages = snapshot.pages.filter(entry => entry.segments.length > 0);
          if (!snapshot.range || selectedPages.length === 0) return [];
          const range = snapshot.range;
          return history.run(async () => {
            const text = joinSelectedLines((await selection.readTextInRange(range)).split(/\r?\n/));
            options?.signal.throwIfAborted();
            const { value, changes } = await history.capture(() =>
              Promise.all(
                selectedPages.map(entry => {
                  const fields = {
                    quadPoints: entry.segments.map(segment => segment.quad),
                    color: COLOR_SPECS[color].pdfHex,
                    opacity: 1,
                  };
                  return annotation.create(
                    entry.page,
                    style === "highlight"
                      ? { ...fields, subtype: "highlight", blendMode: "multiply" }
                      : style === "underline"
                        ? { ...fields, subtype: "underline", blendMode: "normal" }
                        : style === "squiggly"
                          ? { ...fields, subtype: "squiggly", blendMode: "normal" }
                          : { ...fields, subtype: "strikeout", blendMode: "normal" }
                  );
                })
              )
            );
            const saved: PdfAnnotation[] = [];
            for (const { annotation: ann } of value) {
              const change = changeFor(changes, ann.ref);
              try {
                options?.signal.throwIfAborted();
                if (!isMarkup(ann) || !ann.nm) throw new Error("引擎返回的文本标注缺少身份");
                const pageIndex = pageIndexOf(ann);
                if (pageIndex === undefined) throw new Error("引擎返回了未知页面的标注");
                const nm = ann.nm;
                refs.set(nm, ann.ref);
                known.add(nm);
                let record = await store.upsertObject(
                  mergeEngineAnnotation(null, ann, pageIndex, text),
                  color,
                  saved.length === 0 ? options?.notes : undefined
                );
                history.record(change, {
                  undo: async () => {
                    record = recordOf(nm) ?? record;
                    await store.remove(record);
                  },
                  redo: async () => {
                    record = await store.restore(record);
                  },
                });
                saved.push(record);
              } catch (error) {
                await history.reverse(change, "undo");
                if (!options?.signal.aborted) onError(error);
              }
            }
            return saved;
          });
        },
        [],
        options?.signal
      ),
    updateMarkup: (record: PdfAnnotation, patch: EngineMarkupPatch, color?: EHighlightColor) =>
      attempt(() => history.run(() => update(record, patch, color)), null),
    setMarkupStyle: (record: PdfAnnotation, style: MarkupStyle) =>
      attempt(
        () =>
          history.run(async () => {
            const current = recordOf(record.annotation.id);
            if (!current) return null;
            return update(current, {
              subtype: style,
              blendMode: style === "highlight" ? "multiply" : "normal",
            });
          }),
        null
      ),
    deleteMarkup: (target: PdfAnnotation) =>
      attempt(
        () =>
          history.run(async () => {
            let record = recordOf(target.annotation.id);
            const ref = refs.get(target.annotation.id);
            if (!record || !ref) return null;
            const { changes } = await history.capture(() => annotation.delete(ref));
            const change = changeFor(changes, ref);
            try {
              await store.remove(record);
            } catch (error) {
              await history.reverse(change, "undo");
              throw error;
            }
            const undo = history.record(change, {
              undo: async () => {
                record = await store.restore(record ?? target);
              },
              redo: async () => {
                record = recordOf(target.annotation.id) ?? record;
                if (record) await store.remove(record);
              },
            });
            return { undo: () => attempt(undo, false) };
          }),
        null
      ),
    undo: () => attempt(history.undo, false),
    redo: () => attempt(history.redo, false),
    selectRecord: (record: PdfAnnotation) => {
      const ref = refs.get(record.annotation.id);
      selection.clear();
      if (ref && annotation.get(ref)) annotation.selection.select([ref]);
    },
    recordForAnnotation: (ann: Annotation) => {
      const entry = [...refs].find(([, ref]) => annotationKey(ref) === annotationKey(ann.ref));
      return entry ? (recordOf(entry[0]) ?? null) : null;
    },
  };
}
