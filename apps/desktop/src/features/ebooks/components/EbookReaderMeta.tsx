/**
 * 电子书阅读页面包屑右侧的「信息 / 状态」轻入口：改状态、归档、打标签或打开电子书信息弹窗。
 * 写入走 ebook:patch-meta / ebook:batch-update，不动 updateTime，阅读器不重载。
 */

import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Check, ChevronDown, Info, Scissors, Tag } from "lucide-react";
import { Popover, cn, toast } from "@tau/ui";
import type { Ebook, EbookIndexStatus, EbookReadingStatus } from "@/types";
import { pdfText, pdfValue, usePdfI18n } from "@/features/pdfs/i18n";
import { tagLeaf } from "@/features/pdfs/model";
import { useDatabaseReady, usePdfTagTree } from "@/features/pdfs/queries";
import { STATUS_DOT, tagTone } from "@/features/pdfs/components/pdfMetaStyles";
import { PdfTagPicker } from "@/features/pdfs/components/PdfTagPicker";
import { ebookText, useEbookI18n } from "../i18n";
import { toUnifiedEbookEntry } from "../model";
import { ebookIndexOneKey, useEbookActions } from "../queries";
import { EbookInfoDialog } from "./EbookInfoDialog";

const READER_STATUSES = ["done", "reading", "unread"] as const;

export function EbookReaderMeta({ book, onResplit }: { book: Ebook; onResplit?: () => void }) {
  usePdfI18n();
  useEbookI18n();
  const { database } = useDatabaseReady();
  const actions = useEbookActions();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);

  const { tree } = usePdfTagTree(menuOpen || tagsOpen || infoOpen);
  const indexQuery = useQuery<EbookIndexStatus | null>({
    queryKey: ebookIndexOneKey(database, book.id),
    queryFn: () => null,
    enabled: false,
  });

  const entry = useMemo(
    () =>
      toUnifiedEbookEntry(
        {
          ...book,
          annotationCount: 0,
          coverVersion: null,
          fileMissing: false,
        },
        indexQuery.data ?? undefined
      ),
    [book, indexQuery.data]
  );

  const status = entry.status;
  const archived = status === "archived";

  const setStatus = async (next: EbookReadingStatus | "unarchive") => {
    setMenuOpen(false);
    const before = status;
    try {
      await actions.batchUpdate({ ids: [book.id], readingStatus: next });
      const count = pdfValue(1);
      const message =
        next === "unarchive"
          ? pdfText("batch.unarchived", { count })
          : next === "archived"
            ? pdfText("batch.archived", { count })
            : pdfText("batch.statusDone", { count, status: pdfText(`status.${next}`) });
      toast.success(message, {
        action: {
          label: pdfText("action.undo"),
          onClick: () => {
            void actions.patchMeta(book.id, { readingStatus: before }).catch(() => {
              toast.error(pdfText("batch.failed"));
            });
          },
        },
      });
    } catch (error) {
      console.error("[ebooks] 更新阅读状态失败", error);
      toast.error(pdfText("batch.failed"));
    }
  };

  const toggleTag = (tagPath: string, add: boolean) => {
    void actions
      .batchUpdate({
        ids: [book.id],
        ...(add ? { addTags: [tagPath] } : { removeTags: [tagPath] }),
      })
      .catch(error => {
        console.error("[ebooks] 更新标签失败", error);
        toast.error(pdfText("batch.failed"));
      });
  };

  const itemClass =
    "text-tau-body text-ink-1 hover:bg-hover flex h-8 w-full items-center gap-2 rounded-[8px] px-2.5 text-left transition-colors";

  return (
    <>
      <Popover
        open={menuOpen}
        onOpenChange={setMenuOpen}
        placement="bottom-start"
        arrow={false}
        className="w-[232px]"
        trigger={
          <button
            ref={triggerRef}
            type="button"
            aria-label={pdfText("reader.infoEntry")}
            className={cn(
              "text-tau-sm text-ink-2 hover:bg-hover hover:text-ink-1 ease-tau-out ml-1 inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-full px-2.5 transition-[background,color] duration-150 outline-none focus-visible:shadow-[var(--tau-focus-ring)]",
              (menuOpen || tagsOpen) && "bg-hover text-ink-1"
            )}
          >
            <span className={cn("size-[7px] shrink-0 rounded-full", STATUS_DOT[status])} />
            <span>{pdfText(`status.${status}`)}</span>
            <ChevronDown className="text-ink-3 size-3" strokeWidth={1.75} />
          </button>
        }
      >
        <div className="flex flex-col p-1.5">
          {entry.tags.length > 0 ? (
            <div className="flex flex-wrap gap-1 px-2 pt-1 pb-2">
              {entry.tags.map(tag => (
                <span
                  key={tag}
                  title={tag}
                  className={cn(
                    "text-tau-micro max-w-[180px] truncate rounded-full px-2 py-px font-medium",
                    tagTone(tag)
                  )}
                >
                  {tagLeaf(tag)}
                </span>
              ))}
            </div>
          ) : (
            <div className="text-tau-sm text-ink-3 px-2.5 py-1.5">{pdfText("reader.noTags")}</div>
          )}
          <div className="bg-line-1 my-1 h-px" />
          {READER_STATUSES.map(item => (
            <button
              key={item}
              type="button"
              className={itemClass}
              onClick={() => void setStatus(item)}
            >
              <span className={cn("size-[7px] shrink-0 rounded-full", STATUS_DOT[item])} />
              <span className="flex-1 truncate">{pdfText(`status.mark.${item}`)}</span>
              {status === item && (
                <Check className="text-accent-text size-3.5 shrink-0" strokeWidth={2} />
              )}
            </button>
          ))}
          <div className="bg-line-1 my-1 h-px" />
          <button
            type="button"
            className={itemClass}
            onClick={() => void setStatus(archived ? "unarchive" : "archived")}
          >
            {archived ? (
              <ArchiveRestore className="text-ink-2 size-[15px] shrink-0" strokeWidth={1.75} />
            ) : (
              <Archive className="text-ink-2 size-[15px] shrink-0" strokeWidth={1.75} />
            )}
            <span className="flex-1 truncate">
              {archived ? pdfText("status.unarchive") : pdfText("status.archive")}
            </span>
          </button>
          <button
            type="button"
            className={itemClass}
            onClick={() => {
              setMenuOpen(false);
              setTagsOpen(true);
            }}
          >
            <Tag className="text-ink-2 size-[15px] shrink-0" strokeWidth={1.75} />
            <span className="flex-1 truncate">
              {entry.tags.length > 0 ? pdfText("reader.editTags") : pdfText("reader.addTags")}
            </span>
          </button>
          <button
            type="button"
            className={itemClass}
            onClick={() => {
              setMenuOpen(false);
              setInfoOpen(true);
            }}
          >
            <Info className="text-ink-2 size-[15px] shrink-0" strokeWidth={1.75} />
            <span className="flex-1 truncate">{ebookText("info.menu")}</span>
          </button>
          {book.format === "txt" && onResplit && (
            <button
              type="button"
              className={itemClass}
              onClick={() => {
                setMenuOpen(false);
                onResplit();
              }}
            >
              <Scissors className="text-ink-2 size-[15px] shrink-0" strokeWidth={1.75} />
              <span className="flex-1 truncate">{ebookText("reader.resplitMenu")}</span>
            </button>
          )}
        </div>
      </Popover>

      <PdfTagPicker
        anchor={triggerRef.current}
        open={tagsOpen}
        onOpenChange={setTagsOpen}
        entries={[entry]}
        tree={tree}
        onToggle={toggleTag}
      />

      <EbookInfoDialog
        entry={infoOpen ? entry : null}
        tree={tree}
        onClose={() => setInfoOpen(false)}
      />
    </>
  );
}
