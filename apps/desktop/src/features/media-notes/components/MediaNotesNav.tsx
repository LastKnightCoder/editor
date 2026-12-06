import { useMediaNoteI18n } from "@/components/MediaNote/i18n";
import { mediaNoteT } from "@/components/MediaNote/binding";
import { useMemo, useState } from "react";
import { ChevronRight, Plus } from "lucide-react";
import { Button, Dialog, DialogBody, FadeScroll, Input, cn, toast } from "@tau/ui";
import { TagRowCountSlot } from "@/components/AddTag/TagRowMenu";
import { useTagManage } from "@/components/AddTag/useTagManage";
import type { TagManageTarget } from "@/components/AddTag/TagManageDialogs";
import { normalizeTags } from "@/utils/tags";
import { useMediaNoteCommands } from "@/components/MediaNote/useMediaNoteCommands";
import type { MediaTagNode } from "../model";
import { useMediaNoteMutations, useMediaNoteTagMutations, useMediaNoteTagTree } from "../queries";

export const MEDIA_DRAG_MIME = "application/x-tau-media-note-ref";

const flatten = (nodes: MediaTagNode[]): TagManageTarget[] =>
  nodes.flatMap(node => [{ tag: node.path, count: node.count }, ...flatten(node.children)]);
const within = (tag: string, root: string) => tag === root || tag.startsWith(root + "/");

export function MediaNotesNavTags({
  selectedId,
  onSelect,
}: {
  selectedId?: string;
  onSelect: (id: string) => void;
}) {
  useMediaNoteI18n();
  const { databaseName, connectionId } = useMediaNoteCommands();
  const { tree } = useMediaNoteTagTree();
  const existing = useMemo(() => flatten(tree), [tree]);
  const tagMutations = useMediaNoteTagMutations();
  const mediaMutations = useMediaNoteMutations();
  const activeTag = selectedId ?? "";
  const [creating, setCreating] = useState<{ parent: string | null } | null>(null);
  const [draftName, setDraftName] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [dragOverPath, setDragOverPath] = useState<string | null>(null);

  const manage = useTagManage({
    existing,
    entity: "media-note",
    hierarchical: true,
    rename: tagMutations.rename,
    remove: tagMutations.remove,
    onRenamed: (from, to) => {
      if (mediaMutations.isCurrent() && within(activeTag, from))
        onSelect(to + activeTag.slice(from.length));
    },
    onRemoved: tag => {
      if (mediaMutations.isCurrent() && within(activeTag, tag)) onSelect("");
    },
  });

  const handleCreate = () => {
    const clean = draftName.trim().replace(/^\/+|\/+$/g, "");
    if (!clean) return;
    const full = creating?.parent ? `${creating.parent}/${clean}` : clean;
    const [normalized] = normalizeTags([full], { hierarchical: true });
    if (!normalized) return;
    tagMutations.addDraft(normalized);
    const parent = creating?.parent;
    if (parent) setExpanded(prev => new Set(prev).add(parent));
    setDraftName("");
    setCreating(null);
    onSelect(normalized);
  };

  const handleDropOnTag = async (tagPath: string, raw: string) => {
    setDragOverPath(null);
    try {
      const parsed = JSON.parse(raw) as {
        kind: "video" | "audio";
        id: number;
        databaseName: string;
        connectionId: string;
      };
      if (
        !parsed ||
        !["video", "audio"].includes(parsed.kind) ||
        !Number.isSafeInteger(parsed.id) ||
        parsed.id <= 0 ||
        parsed.databaseName !== databaseName ||
        parsed.connectionId !== connectionId
      )
        return;
      await mediaMutations.batchUpdate({
        refs: [{ kind: parsed.kind, id: parsed.id }],
        addTags: [tagPath],
      });
      toast.success(mediaNoteT("library.tags.added", { value1: tagPath }));
    } catch {
      toast.error(mediaNoteT("library.tags.failed"));
    }
  };

  const renderNode = (node: MediaTagNode, depth: number) => {
    const hasChildren = node.children.length > 0;
    const isExpanded =
      expanded.has(node.path) || (Boolean(activeTag) && within(activeTag, node.path));
    const isActive = activeTag === node.path;
    return (
      <div key={node.path}>
        <div
          role="treeitem"
          aria-selected={isActive}
          style={{ paddingLeft: `${8 + depth * 12}px` }}
          onDragOver={e => {
            if (e.dataTransfer.types.includes(MEDIA_DRAG_MIME)) {
              e.preventDefault();
              setDragOverPath(node.path);
            }
          }}
          onDragLeave={() => {
            if (dragOverPath === node.path) setDragOverPath(null);
          }}
          onDrop={e => {
            const raw = e.dataTransfer.getData(MEDIA_DRAG_MIME);
            if (!raw) return;
            e.preventDefault();
            void handleDropOnTag(node.path, raw);
          }}
          className={cn(
            "group/tag flex h-[27px] cursor-pointer items-center gap-1 rounded-[7px] pr-1.5 text-[12.5px] transition-colors",
            isActive
              ? "bg-selected text-accent-text font-medium"
              : "text-ink-2 hover:bg-hover hover:text-ink-1",
            dragOverPath === node.path && "bg-accent-soft ring-1 ring-accent"
          )}
          onClick={() => onSelect(isActive ? "" : node.path)}
        >
          <button
            type="button"
            aria-label={
              isExpanded ? mediaNoteT("library.tags.collapse") : mediaNoteT("library.tags.expand")
            }
            onClick={e => {
              e.stopPropagation();
              if (!hasChildren) return;
              setExpanded(prev => {
                const next = new Set(prev);
                if (next.has(node.path)) next.delete(node.path);
                else next.add(node.path);
                return next;
              });
            }}
            className={cn(
              "text-ink-3 grid size-4 shrink-0 place-items-center rounded",
              !hasChildren && "invisible"
            )}
          >
            <ChevronRight
              className={cn("size-3 transition-transform", isExpanded && "rotate-90")}
            />
          </button>
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
          <TagRowCountSlot
            count={node.count}
            label={node.path}
            onRename={() => manage.startRename({ tag: node.path, count: node.count })}
            onDelete={() => manage.startDelete({ tag: node.path, count: node.count })}
            onCreateChild={() => {
              setDraftName("");
              setCreating({ parent: node.path });
            }}
          />
        </div>
        {hasChildren && isExpanded && (
          <div>{node.children.map(child => renderNode(child, depth + 1))}</div>
        )}
      </div>
    );
  };

  return (
    <>
      <FadeScroll className="mt-0.5 -mr-1.5 mb-1 max-h-[236px]">
        <div className="space-y-px pr-1.5" role="tree" aria-label={mediaNoteT("library.tags.tree")}>
          {tree.map(node => renderNode(node, 0))}
          <button
            type="button"
            onClick={() => {
              setDraftName("");
              setCreating({ parent: null });
            }}
            className="text-ink-3 hover:bg-hover hover:text-ink-1 mt-0.5 flex h-[26px] w-full cursor-pointer items-center gap-1.5 rounded-[7px] px-2 text-xs transition-colors"
          >
            <Plus className="size-3.5" />
            <span>{mediaNoteT("library.tags.new")}</span>
          </button>
        </div>
      </FadeScroll>

      {manage.dialogs}

      <Dialog
        open={creating !== null}
        onOpenChange={open => !open && setCreating(null)}
        title={
          creating?.parent
            ? mediaNoteT("library.tags.newChild", { value1: creating.parent })
            : mediaNoteT("library.tags.new")
        }
        width={380}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setCreating(null)}>
              {mediaNoteT("library.cancel")}
            </Button>
            <Button variant="primary" size="sm" disabled={!draftName.trim()} onClick={handleCreate}>
              {mediaNoteT("library.confirm")}
            </Button>
          </div>
        }
      >
        <DialogBody>
          <Input
            size="sm"
            autoFocus
            value={draftName}
            onChange={e => setDraftName(e.target.value)}
            onKeyDown={e => e.key === "Enter" && handleCreate()}
            placeholder={
              creating?.parent
                ? mediaNoteT("library.tags.childPlaceholder")
                : mediaNoteT("library.tags.pathPlaceholder")
            }
          />
        </DialogBody>
      </Dialog>
    </>
  );
}
