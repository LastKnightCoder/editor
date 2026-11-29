import { useState } from "react";
import { FilePlus2, FileText, FolderPlus, FolderOpen, Layers } from "lucide-react";
import type { Descendant } from "slate";
import { Button, Dialog, Input, Menu } from "@tau/ui";
import InsertNoteToTreeModal from "@/components/InsertNoteToTreeModal";
import { useVideoNoteShareI18n } from "../i18n";
import {
  addNoteAsArticle,
  addNoteAsCard,
  openHolder,
  refreshNoteSharing,
  useNoteSharing,
} from "../useNoteSharing";

interface ShareNote {
  contentId: number;
  title: string;
}

const iconProps = { className: "size-4", strokeWidth: 1.75 } as const;

/**
 * 笔记 ⋯ 菜单里的「在别处使用」组：已添加的入口直接给「打开」，未添加的给「添加为…」。
 * 返回菜单项与两个浮层（标题输入、选项目），宿主把 dialogs 放在 Menu 之外。
 */
export function useShareMenu(
  note: ShareNote | null,
  options: { videoTitle: string; onTitleChange(title: string): Promise<void> }
) {
  const { t } = useVideoNoteShareI18n();
  const { data: sharing } = useNoteSharing(note?.contentId);
  const [titleFor, setTitleFor] = useState<"article" | "project" | null>(null);
  const [draft, setDraft] = useState("");
  const [projectOpen, setProjectOpen] = useState(false);
  const [savingTitle, setSavingTitle] = useState(false);

  const holders = sharing?.holders ?? [];
  const card = holders.find(holder => holder.ref.kind === "card");
  const article = holders.find(holder => holder.ref.kind === "article");
  const projects = holders.filter(holder => holder.ref.kind === "project-item");

  const needTitle = (next: "article" | "project") => {
    if (!note) return;
    if (note.title.trim()) {
      if (next === "article") void addNoteAsArticle(note.contentId, note.title.trim());
      else setProjectOpen(true);
      return;
    }
    setDraft(t("title.suffix", { video: options.videoTitle }));
    setTitleFor(next);
  };

  const confirmTitle = async () => {
    const title = draft.trim();
    const target = titleFor;
    if (!note || !title || !target || savingTitle) return;
    setSavingTitle(true);
    try {
      await options.onTitleChange(title);
      setTitleFor(null);
      if (target === "article") await addNoteAsArticle(note.contentId, title);
      else setProjectOpen(true);
    } catch (error) {
      console.error("[video-note] 保存标题后添加入口失败", error);
    } finally {
      setSavingTitle(false);
    }
  };

  const items = note && (
    <>
      <Menu.Group>{t("group")}</Menu.Group>
      <div className="text-ink-3 text-tau-tiny px-2.5 pb-1.5 leading-[1.5]">{t("hint")}</div>
      {card ? (
        <Menu.Item icon={<Layers {...iconProps} />} onSelect={() => openHolder(card.ref)}>
          <span className="flex w-full items-center justify-between gap-3">
            {t("openCard")}
            <span className="text-ink-3 text-tau-meta">{t("added")}</span>
          </span>
        </Menu.Item>
      ) : (
        <Menu.Item
          icon={<Layers {...iconProps} />}
          onSelect={() => void addNoteAsCard(note.contentId)}
        >
          {t("addCard")}
        </Menu.Item>
      )}
      {article ? (
        <Menu.Item icon={<FileText {...iconProps} />} onSelect={() => openHolder(article.ref)}>
          <span className="flex w-full min-w-0 items-center justify-between gap-3">
            <span className="truncate">{t("openArticle", { title: article.title })}</span>
            <span className="text-ink-3 text-tau-meta shrink-0">{t("added")}</span>
          </span>
        </Menu.Item>
      ) : (
        <Menu.Item icon={<FilePlus2 {...iconProps} />} onSelect={() => needTitle("article")}>
          {t("addArticle")}
        </Menu.Item>
      )}
      {projects.map(holder => (
        <Menu.Item
          key={holder.ref.id}
          icon={<FolderOpen {...iconProps} />}
          onSelect={() => openHolder(holder.ref)}
        >
          <span className="truncate">
            {t("openProjectItem", { project: holder.meta || holder.title })}
          </span>
        </Menu.Item>
      ))}
      <Menu.Item icon={<FolderPlus {...iconProps} />} onSelect={() => needTitle("project")}>
        {projects.length ? t("addProjectAgain") : t("addProject")}
      </Menu.Item>
    </>
  );

  const dialogs = note && (
    <>
      <Dialog
        open={titleFor !== null}
        onOpenChange={open => !open && setTitleFor(null)}
        title={t("title.label")}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setTitleFor(null)}>
              {t("title.cancel")}
            </Button>
            <Button
              variant="primary"
              loading={savingTitle}
              disabled={!draft.trim()}
              onClick={() => void confirmTitle()}
            >
              {t("title.confirm")}
            </Button>
          </>
        }
      >
        <Input
          data-autofocus
          value={draft}
          onChange={event => setDraft(event.target.value)}
          onFocus={event => event.currentTarget.select()}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void confirmTitle();
            }
          }}
        />
      </Dialog>
      <InsertNoteToTreeModal
        mode="project"
        open={projectOpen}
        noteTitle={note.title.trim() || draft.trim()}
        noteContent={[] as Descendant[]}
        sourceContentId={note.contentId}
        insertMode="shared-content"
        onCancel={() => setProjectOpen(false)}
        onSuccess={() => {
          setProjectOpen(false);
          void refreshNoteSharing(note.contentId);
        }}
      />
    </>
  );

  return { items, dialogs };
}
