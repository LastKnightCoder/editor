/**
 * 电子书信息弹窗：标题 / 作者 / 出版社 / 年份 / ISBN / 语言 / 状态 / 标签 / 简介 + 只读事实。
 * 写入走 ebook:patch-meta，不动 updateTime，保活阅读器不重载。
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { Button, Dialog, DialogBody, Input, Select, Textarea, cn, toast } from "@tau/ui";
import type { EbookMetaPatch, EbookReadingStatus } from "@/types";
import { sameTags } from "@/utils/tags";
import { pdfText, pdfValue, usePdfI18n } from "@/features/pdfs/i18n";
import { tagLeaf, type PdfEntry, type PdfTagNode } from "@/features/pdfs/model";
import { PdfTagPicker } from "@/features/pdfs/components/PdfTagPicker";
import { ebookDisplayTitle, ebookText, useEbookI18n } from "../i18n";
import { useEbookActions } from "../queries";

interface Form {
  title: string;
  author: string;
  publisher: string;
  year: string;
  isbn: string;
  language: string;
  status: EbookReadingStatus;
  tags: string[];
  summary: string;
}

const STATUSES: EbookReadingStatus[] = ["unread", "reading", "done", "archived"];

const formOf = (entry: PdfEntry): Form => ({
  title: entry.ebookRaw?.title ?? entry.raw.title ?? "",
  author: entry.author ?? "",
  publisher: entry.publisher ?? entry.venue ?? "",
  year: entry.year != null ? String(entry.year) : "",
  isbn: entry.isbn ?? entry.doi ?? "",
  language: entry.language ?? "",
  status: entry.status,
  tags: entry.tags,
  summary: entry.summary ?? "",
});

export function EbookInfoDialog({
  entry,
  tree,
  onClose,
}: {
  entry: PdfEntry | null;
  tree: PdfTagNode[];
  onClose(): void;
}) {
  usePdfI18n();
  useEbookI18n();
  const actions = useEbookActions();
  const [draft, setDraft] = useState<{ id: number | null; fields: Partial<Form> }>({
    id: null,
    fields: {},
  });
  const [saving, setSaving] = useState(false);
  const editingId = useRef<number | null>(null);

  const latest = entry ? formOf(entry) : null;
  const form = latest ? { ...latest, ...(draft.id === entry?.id ? draft.fields : {}) } : null;

  useEffect(() => {
    const id = entry?.id ?? null;
    if (editingId.current === id) return;
    editingId.current = id;
    setSaving(false);
    setDraft({ id, fields: {} });
  }, [entry]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    if (!entry) return;
    setDraft(current => ({
      id: entry.id,
      fields: { ...(current.id === entry.id ? current.fields : {}), [key]: value },
    }));
  };

  const save = async () => {
    if (!entry || !form || !latest) return;
    const year = form.year.trim();
    if (year && !/^\d{1,4}$/.test(year)) {
      toast.warning(pdfText("info.yearInvalid"));
      return;
    }
    setSaving(true);
    try {
      const patch: EbookMetaPatch = {};
      if (form.title !== latest.title) patch.title = form.title;
      if (form.author !== latest.author) patch.author = form.author;
      if (form.publisher !== latest.publisher) patch.publisher = form.publisher;
      if (form.isbn !== latest.isbn) patch.isbn = form.isbn;
      if (form.language !== latest.language) patch.language = form.language;
      if (form.summary !== latest.summary) patch.summary = form.summary;
      if (!sameTags(form.tags, latest.tags)) patch.tags = form.tags;
      if (form.status !== latest.status) patch.readingStatus = form.status;
      const pubYear = year ? Number(year) : null;
      if (pubYear !== (entry.year ?? null)) patch.pubYear = pubYear;
      if (Object.keys(patch).length > 0) {
        await actions.patchMeta(entry.id, patch);
      }
      onClose();
    } catch (error) {
      console.error("[ebooks] 保存信息失败", error);
      toast.error(pdfText("info.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  const open = entry !== null && form !== null;

  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && onClose()}
      title={ebookText("info.title")}
      size="md"
      locked={saving}
      footer={
        <>
          <Button variant="secondary" size="sm" disabled={saving} onClick={onClose}>
            {pdfText("action.cancel")}
          </Button>
          <Button variant="primary" size="sm" loading={saving} onClick={() => void save()}>
            {pdfText("action.save")}
          </Button>
        </>
      }
    >
      {entry && form && (
        <DialogBody className="flex flex-col gap-4">
          <Field label={pdfText("field.title")}>
            <Input
              data-autofocus
              size="sm"
              value={form.title}
              placeholder={ebookDisplayTitle({ fileName: entry.raw.fileName })}
              onChange={e => set("title", e.target.value)}
            />
          </Field>
          <Field label={pdfText("info.field.author")}>
            <Input
              size="sm"
              value={form.author}
              placeholder={pdfText("info.authorPlaceholder")}
              onChange={e => set("author", e.target.value)}
            />
          </Field>
          <div className="grid grid-cols-[120px_1fr] gap-3">
            <Field label={pdfText("info.field.year")}>
              <Input
                size="sm"
                inputMode="numeric"
                value={form.year}
                onChange={e => set("year", e.target.value)}
              />
            </Field>
            <Field label={ebookText("info.field.publisher")}>
              <Input
                size="sm"
                value={form.publisher}
                onChange={e => set("publisher", e.target.value)}
              />
            </Field>
          </div>
          <div className="grid grid-cols-[1fr_120px] gap-3">
            <Field label={ebookText("info.field.isbn")}>
              <Input size="sm" value={form.isbn} onChange={e => set("isbn", e.target.value)} />
            </Field>
            <Field label={ebookText("info.field.language")}>
              <Input
                size="sm"
                value={form.language}
                onChange={e => set("language", e.target.value)}
              />
            </Field>
          </div>
          <div className="grid grid-cols-[160px_1fr] gap-3">
            <Field label={pdfText("field.status")}>
              <Select<EbookReadingStatus>
                size="sm"
                aria-label={pdfText("field.status")}
                value={form.status}
                options={STATUSES.map(status => ({
                  value: status,
                  label: pdfText(`status.${status}`),
                }))}
                onValueChange={status => set("status", status)}
              />
            </Field>
            <Field label={pdfText("field.tags")}>
              <div className="flex flex-wrap items-center gap-1">
                {form.tags.map(tag => (
                  <span
                    key={tag}
                    title={tag}
                    className="border-line-1 text-ink-2 inline-flex h-6 items-center gap-1 rounded-full border pr-1 pl-2 text-[12px]"
                  >
                    {tagLeaf(tag)}
                    <button
                      type="button"
                      aria-label={pdfText("tags.remove", { tag: pdfValue(tag) })}
                      className="text-ink-3 hover:text-ink-1 grid size-4 place-items-center rounded-full"
                      onClick={() =>
                        set(
                          "tags",
                          form.tags.filter(item => item !== tag)
                        )
                      }
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                ))}
                <PdfTagPicker
                  entries={[{ ...entry, tags: form.tags }]}
                  tree={tree}
                  onToggle={(tag, add) =>
                    set(
                      "tags",
                      add
                        ? [...form.tags.filter(item => item !== tag), tag]
                        : form.tags.filter(item => item !== tag)
                    )
                  }
                  trigger={
                    <Button variant="ghost" size="sm" icon={Plus}>
                      {pdfText("info.addTag")}
                    </Button>
                  }
                />
              </div>
            </Field>
          </div>
          <Field label={pdfText("info.field.summary")}>
            <Textarea
              rows={3}
              value={form.summary}
              placeholder={pdfText("info.summaryPlaceholder")}
              onChange={e => set("summary", e.target.value)}
            />
          </Field>

          <dl className="border-line-1 text-ink-3 grid grid-cols-[72px_1fr] gap-x-3 gap-y-1 border-t pt-3 text-[12px]">
            <dt>{ebookText("info.field.format")}</dt>
            <dd className="text-ink-2 uppercase">{entry.format ?? "epub"}</dd>
            <dt>{pdfText("field.fileName")}</dt>
            <dd className="text-ink-2 [overflow-wrap:anywhere]">{entry.raw.fileName}</dd>
            <dt>{ebookText("info.field.chapters")}</dt>
            <dd className="text-ink-2">
              {entry.chapterCount ? pdfValue(entry.chapterCount) : "—"}
            </dd>
            <dt>{entry.isLocal ? pdfText("info.location") : pdfText("field.link")}</dt>
            <dd
              className={cn(
                "text-ink-2 [overflow-wrap:anywhere]",
                entry.fileMissing && "text-danger"
              )}
            >
              {entry.isLocal ? entry.raw.filePath : entry.raw.remoteUrl}
              {entry.fileMissing && ` · ${pdfText("file.missing")}`}
            </dd>
            <dt>{pdfText("field.index")}</dt>
            <dd className="text-ink-2">{pdfText(`index.${entry.index}`)}</dd>
          </dl>
        </DialogBody>
      )}
    </Dialog>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-ink-3 text-[12px]">{label}</span>
      {children}
    </label>
  );
}
