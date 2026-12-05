/**
 * PDF 信息：标题 / 标签 / 阅读状态 / 作者 / 年份 / 出处 / 备注 + 只读事实（文件名、页数、位置、索引）。
 * DOI / arXiv「识别补全」逐字段列出差异，可「仅补空字段」或「覆盖」；「从首页提取」扫前两页文字找编号。
 * 底部次级动作：复制 / 粘贴 BibTeX。保存走 pdf:patch-meta，不动文件与 updateTime。
 */

import { pdfFileTitle, pdfText, pdfValue, usePdfI18n } from "../i18n";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ClipboardPaste, Copy, FileSearch, Plus, Sparkles, X } from "lucide-react";
import { Button, Dialog, DialogBody, Input, Select, Textarea, cn, toast } from "@tau/ui";
import { lookupPdfIdentifier } from "@/commands/pdf";
import type { PdfMetaPatch, PdfReadingStatus } from "@/types";
import { captureLibraryFiles } from "@/services/library-files";
import { sameTags } from "@/utils/tags";
import {
  findIdentifierInText,
  parseBibtex,
  tagLeaf,
  type PdfEntry,
  type PdfTagNode,
} from "../model";
import { resolvePdfPath, usePdfActions } from "../queries";
import { readLeadingText } from "../thumbnails";
import { copyBibtex } from "../bibtex";
import { PdfTagPicker } from "./PdfTagPicker";

interface Form {
  title: string;
  tags: string[];
  status: PdfReadingStatus;
  author: string;
  year: string;
  venue: string;
  summary: string;
  doi: string;
}

type BibField = "title" | "author" | "year" | "venue" | "doi";
const BIB_FIELDS: BibField[] = ["title", "author", "year", "venue", "doi"];
const STATUSES: PdfReadingStatus[] = ["unread", "reading", "done", "archived"];

const formOf = (entry: PdfEntry): Form => ({
  title: entry.raw.title ?? "",
  tags: entry.tags,
  status: entry.status,
  author: entry.author ?? "",
  year: entry.year != null ? String(entry.year) : "",
  venue: entry.venue ?? "",
  summary: entry.summary ?? "",
  doi: entry.doi ?? "",
});

/** 查询 / 粘贴得到的候选值，与表单逐字段比对 */
type Candidate = Partial<Record<BibField, string>>;

const candidateOf = (patch: PdfMetaPatch): Candidate => ({
  ...(patch.title ? { title: patch.title } : {}),
  ...(patch.author ? { author: patch.author } : {}),
  ...(patch.pubYear != null ? { year: String(patch.pubYear) } : {}),
  ...(patch.venue ? { venue: patch.venue } : {}),
  ...(patch.doi ? { doi: patch.doi } : {}),
});

export function PdfInfoDialog({
  entry,
  tree,
  onClose,
}: {
  /** null = 关闭 */
  entry: PdfEntry | null;
  tree: PdfTagNode[];
  onClose(): void;
}) {
  usePdfI18n();
  const actions = usePdfActions();
  const [draft, setDraft] = useState<{ id: number | null; fields: Partial<Form> }>({
    id: null,
    fields: {},
  });
  const latest = entry ? formOf(entry) : null;
  const form = latest ? { ...latest, ...(draft.id === entry?.id ? draft.fields : {}) } : null;
  const [lookupInput, setLookupInput] = useState("");
  const [busy, setBusy] = useState<"lookup" | "extract" | "save" | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const editingId = useRef<number | null>(null);

  useEffect(() => {
    const id = entry?.id ?? null;
    if (editingId.current === id) return;
    editingId.current = id;
    setBusy(null);
    setDraft({ id, fields: {} });
    if (!entry) return;
    setLookupInput(entry.doi ?? "");
    setLookupError(null);
    setCandidate(null);
  }, [entry]);

  const updateDraft = (fields: Partial<Form>) => {
    if (!entry) return;
    setDraft(current => ({
      id: entry.id,
      fields: { ...(current.id === entry.id ? current.fields : {}), ...fields },
    }));
  };
  const set = <K extends keyof Form>(key: K, value: Form[K]) => updateDraft({ [key]: value });

  const runLookup = async (identifier: string) => {
    if (!identifier.trim()) return;
    setBusy("lookup");
    setLookupError(null);
    setCandidate(null);
    try {
      const result = await lookupPdfIdentifier(identifier);
      if (!result.ok) {
        setLookupError(result.message);
        return;
      }
      setCandidate(
        candidateOf({
          title: result.data.title,
          author: result.data.author,
          pubYear: result.data.pubYear,
          venue: result.data.venue,
          doi: result.data.doi,
        })
      );
    } catch {
      setLookupError(pdfText("info.lookupFailed"));
    } finally {
      setBusy(null);
    }
  };

  const extractFromFirstPage = async () => {
    if (!entry) return;
    setBusy("extract");
    setLookupError(null);
    try {
      const { context, commands } = await captureLibraryFiles();
      const bytes = await commands.readBinaryFile(await resolvePdfPath(entry.raw, context));
      const found = findIdentifierInText(await readLeadingText(new Uint8Array(bytes)));
      if (!found) {
        setLookupError(pdfText("info.extractNone"));
        setBusy(null);
        return;
      }
      setLookupInput(found);
      await runLookup(found);
    } catch (error) {
      console.warn("[pdfs] 首页提取失败", error);
      setLookupError(pdfText("info.extractFailed"));
      setBusy(null);
    }
  };

  const applyCandidate = (mode: "empty" | "all") => {
    if (!candidate || !form) return;
    const next: Partial<Form> = {};
    for (const field of BIB_FIELDS) {
      const value = candidate[field];
      if (value && (mode === "all" || !form[field].trim())) next[field] = value;
    }
    updateDraft(next);
    setCandidate(null);
  };

  const pasteBibtex = async () => {
    try {
      const patch = parseBibtex(await navigator.clipboard.readText());
      if (!patch) {
        toast.warning(pdfText("bib.pasteInvalid"));
        return;
      }
      setCandidate(candidateOf(patch));
    } catch {
      toast.error(pdfText("bib.pasteFailed"));
    }
  };

  const save = async () => {
    if (!entry || !form || !latest) return;
    const year = form.year.trim();
    if (year && !/^\d{1,4}$/.test(year)) {
      toast.warning(pdfText("info.yearInvalid"));
      return;
    }
    setBusy("save");
    try {
      const patch: PdfMetaPatch = {};
      for (const field of ["title", "author", "venue", "summary", "doi"] as const) {
        if (form[field] !== latest[field]) patch[field] = form[field];
      }
      if (!sameTags(form.tags, latest.tags)) patch.tags = form.tags;
      if (form.status !== latest.status) patch.readingStatus = form.status;
      const pubYear = year ? Number(year) : null;
      if (pubYear !== (entry.year ?? null)) patch.pubYear = pubYear;
      if (Object.keys(patch).length > 0) await actions.patchMeta(entry.id, patch);
      onClose();
    } catch (error) {
      console.error("[pdfs] 保存信息失败", error);
      toast.error(pdfText("info.saveFailed"));
    } finally {
      setBusy(null);
    }
  };

  const open = entry !== null && form !== null;
  const locked = busy === "save";
  const diffs =
    candidate && form
      ? BIB_FIELDS.filter(field => candidate[field] && candidate[field] !== form[field])
      : [];

  return (
    <Dialog
      open={open}
      onOpenChange={next => !next && onClose()}
      title={pdfText("info.title")}
      size="md"
      locked={locked}
      footer={
        <>
          <div className="mr-auto flex gap-1">
            <Button
              variant="ghost"
              size="sm"
              icon={Copy}
              disabled={!entry}
              onClick={() => entry && form && void copyBibtex([formToEntryFields(form, entry)])}
            >
              {pdfText("bib.copy")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon={ClipboardPaste}
              onClick={() => void pasteBibtex()}
            >
              {pdfText("bib.paste")}
            </Button>
          </div>
          <Button variant="secondary" size="sm" disabled={locked} onClick={onClose}>
            {pdfText("action.cancel")}
          </Button>
          <Button variant="primary" size="sm" loading={locked} onClick={() => void save()}>
            {pdfText("action.save")}
          </Button>
        </>
      }
    >
      {entry && form && (
        <DialogBody className="flex flex-col gap-4">
          <section className="border-line-1 flex flex-col gap-2 rounded-md border p-3">
            <div className="text-ink-2 text-[12px] font-medium">{pdfText("info.lookupTitle")}</div>
            <div className="flex gap-2">
              <Input
                className="min-w-0 flex-1"
                size="sm"
                value={lookupInput}
                placeholder={pdfText("info.lookupPlaceholder")}
                onChange={e => setLookupInput(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) void runLookup(lookupInput);
                }}
              />
              <Button
                variant="secondary"
                size="sm"
                icon={Sparkles}
                loading={busy === "lookup"}
                disabled={!lookupInput.trim() || busy !== null}
                onClick={() => void runLookup(lookupInput)}
              >
                {pdfText("info.lookup")}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                icon={FileSearch}
                loading={busy === "extract"}
                disabled={busy !== null || entry.fileMissing}
                onClick={() => void extractFromFirstPage()}
              >
                {pdfText("info.extract")}
              </Button>
            </div>
            {lookupError && <div className="text-danger text-[12px]">{lookupError}</div>}
            {candidate && (
              <div className="flex flex-col gap-2">
                {diffs.length === 0 ? (
                  <div className="text-ink-3 text-[12px]">{pdfText("info.noDiff")}</div>
                ) : (
                  <ul className="flex flex-col gap-1 text-[12px]">
                    {diffs.map(field => (
                      <li key={field} className="grid grid-cols-[64px_1fr] gap-2">
                        <span className="text-ink-3">{pdfText(`info.field.${field}`)}</span>
                        <span className="min-w-0">
                          {form[field] && (
                            <span className="text-ink-3 mr-1 [overflow-wrap:anywhere] line-through">
                              {form[field]}
                            </span>
                          )}
                          <span className="text-ink-1 [overflow-wrap:anywhere]">
                            {candidate[field]}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" size="sm" icon={X} onClick={() => setCandidate(null)}>
                    {pdfText("info.discard")}
                  </Button>
                  {diffs.length > 0 && (
                    <>
                      <Button variant="secondary" size="sm" onClick={() => applyCandidate("empty")}>
                        {pdfText("info.fillEmpty")}
                      </Button>
                      <Button variant="primary" size="sm" onClick={() => applyCandidate("all")}>
                        {pdfText("info.overwrite")}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            )}
          </section>

          <Field label={pdfText("field.title")}>
            <Input
              data-autofocus
              size="sm"
              value={form.title}
              placeholder={pdfTitlePlaceholder(entry)}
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
            <Field label={pdfText("info.field.venue")}>
              <Input size="sm" value={form.venue} onChange={e => set("venue", e.target.value)} />
            </Field>
          </div>
          <Field label={pdfText("info.field.doi")}>
            <Input size="sm" value={form.doi} onChange={e => set("doi", e.target.value)} />
          </Field>
          <div className="grid grid-cols-[160px_1fr] gap-3">
            <Field label={pdfText("field.status")}>
              <Select<PdfReadingStatus>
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
            <dt>{pdfText("field.fileName")}</dt>
            <dd className="text-ink-2 [overflow-wrap:anywhere]">{entry.raw.fileName}</dd>
            <dt>{pdfText("field.pages")}</dt>
            <dd className="text-ink-2">{entry.pageCount ? pdfValue(entry.pageCount) : "—"}</dd>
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

const pdfTitlePlaceholder = (entry: PdfEntry) => pdfFileTitle(entry.raw.fileName);

/** 复制 BibTeX 用表单里尚未保存的值 */
const formToEntryFields = (form: Form, entry: PdfEntry) => ({
  id: entry.id,
  title: form.title.trim() || pdfFileTitle(entry.raw.fileName),
  author: form.author.trim() || null,
  year: /^\d{1,4}$/.test(form.year.trim()) ? Number(form.year.trim()) : null,
  venue: form.venue.trim() || null,
  doi: form.doi.trim() || null,
});

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      <span className="text-ink-3 text-[12px]">{label}</span>
      {children}
    </label>
  );
}
