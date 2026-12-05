/**
 * 侧栏「PDF」入口的子项：层级标签树（`a/b` 按段拆层，计数含子标签），结构同卡片库 CardsNav。
 * PDF 页在栈顶时于入口下方展开，点击经页面参数 id（标签路径）收窄，再点当前项回到全部。
 * 末行「新建标签」与行内「新建子标签」只登记草稿标签，给文件打上后才算真正存在。
 */

import { pdfText, usePdfI18n } from "../i18n";
import { useMemo, useState } from "react";
import { ChevronRight, Plus } from "lucide-react";
import { Button, Dialog, DialogBody, FadeScroll, Input, cn } from "@tau/ui";
import { TagRowCountSlot } from "@/components/AddTag/TagRowMenu";
import { useTagManage } from "@/components/AddTag/useTagManage";
import type { TagManageTarget } from "@/components/AddTag/TagManageDialogs";
import { usePdfTagMutations, usePdfTagTree } from "../queries";
import type { PdfTagNode } from "../model";

const flatten = (nodes: PdfTagNode[]): TagManageTarget[] =>
  nodes.flatMap(node => [{ tag: node.path, count: node.count }, ...flatten(node.children)]);
const within = (tag: string, root: string) => tag === root || tag.startsWith(root + "/");

export function PdfsNavTags({
  selectedId,
  onSelect,
}: {
  selectedId?: string;
  onSelect: (id: string) => void;
}) {
  usePdfI18n();
  const { tree } = usePdfTagTree();
  const existing = useMemo(() => flatten(tree), [tree]);
  const mutations = usePdfTagMutations();
  const activeTag = selectedId ?? "";
  /** 新建对话框：parent 为 null 时建顶层标签 */
  const [creating, setCreating] = useState<{ parent: string | null } | null>(null);
  const manage = useTagManage({
    existing,
    entity: "pdf",
    hierarchical: true,
    rename: mutations.rename,
    remove: mutations.remove,
    onRenamed: (from, to) => {
      if (within(activeTag, from)) onSelect(to + activeTag.slice(from.length));
    },
    onRemoved: tag => {
      if (within(activeTag, tag)) onSelect("");
    },
  });

  return (
    <>
      <FadeScroll className="mt-0.5 -mr-1.5 mb-1 max-h-[236px]">
        <div className="space-y-px pr-1.5" role="tree" aria-label={pdfText("tags.tree")}>
          {tree.map(node => (
            <TagNode
              key={node.path}
              node={node}
              depth={0}
              activeTag={activeTag}
              onSelect={onSelect}
              onCreateChild={parent => setCreating({ parent })}
              manage={manage}
            />
          ))}
          <div className="flex gap-2.5">
            <span aria-hidden className="text-tau-body w-[1.06em] shrink-0" />
            <button
              type="button"
              onClick={() => setCreating({ parent: null })}
              className="text-tau-meta text-ink-3 hover:bg-hover hover:text-ink-1 ease-tau-out flex h-[calc(1.5em+10px)] min-w-0 flex-1 items-center gap-1 rounded-[9px] pr-1.5 pl-1 text-left transition-[background,color] duration-[160ms]"
            >
              <span className="grid size-[21px] shrink-0 place-items-center">
                <Plus className="size-[13px]" strokeWidth={1.75} />
              </span>
              <span className="truncate pl-1">{pdfText("tags.new")}</span>
            </button>
          </div>
        </div>
      </FadeScroll>
      {manage.dialogs}
      <CreateTagDialog
        parent={creating?.parent ?? null}
        open={creating !== null}
        existing={existing}
        onClose={() => setCreating(null)}
        onCreate={path => {
          const tag = mutations.create(path);
          if (tag) onSelect(tag);
          setCreating(null);
        }}
      />
    </>
  );
}

const INDENT = 14;

function TagNode({
  node,
  depth,
  activeTag,
  onSelect,
  onCreateChild,
  manage,
}: {
  node: PdfTagNode;
  depth: number;
  activeTag: string;
  onSelect: (id: string) => void;
  onCreateChild: (parent: string) => void;
  manage: Pick<ReturnType<typeof useTagManage>, "startRename" | "startDelete">;
}) {
  usePdfI18n();
  const [expanded, setExpanded] = useState(() => activeTag.startsWith(node.path + "/"));
  const active = activeTag === node.path;
  const hasKids = node.children.length > 0;

  return (
    <div role="treeitem" aria-expanded={hasKids ? expanded : undefined} aria-selected={active}>
      <div className="flex gap-2.5">
        <span aria-hidden className="text-tau-body w-[1.06em] shrink-0" />
        <div
          className={cn(
            "group/tag text-tau-meta ease-tau-out flex h-[calc(1.5em+10px)] min-w-0 flex-1 items-center rounded-[9px] pr-1.5 transition-[background,color] duration-[160ms]",
            active
              ? "bg-selected text-ink-1 font-medium"
              : "text-ink-2 hover:bg-hover hover:text-ink-1"
          )}
          style={{ paddingLeft: 4 + depth * INDENT }}
        >
          {hasKids ? (
            <button
              type="button"
              aria-label={pdfText(expanded ? "tags.collapse" : "tags.expand")}
              onClick={() => setExpanded(value => !value)}
              className="text-ink-3 hover:text-ink-1 grid size-[21px] shrink-0 place-items-center rounded-[6px]"
            >
              <ChevronRight
                className={cn(
                  "ease-tau-out size-[13px] transition-transform duration-150",
                  expanded && "rotate-90"
                )}
                strokeWidth={1.75}
              />
            </button>
          ) : (
            <span
              aria-hidden
              className={cn(
                "grid size-[21px] shrink-0 place-items-center text-[12px]",
                active ? "text-accent-text" : "text-ink-3"
              )}
            >
              #
            </span>
          )}
          <button
            type="button"
            onClick={() => onSelect(active ? "" : node.path)}
            aria-current={active ? "page" : undefined}
            title={active ? pdfText("tags.all") : pdfText("tags.only", { tag: node.path })}
            className="flex h-full min-w-0 flex-1 items-center gap-2.5 pr-1 pl-1 text-left"
          >
            <span className="min-w-0 flex-1 truncate">{node.name}</span>
          </button>
          <TagRowCountSlot
            count={node.count}
            label={node.path}
            onRename={() => manage.startRename({ tag: node.path, count: node.count })}
            onDelete={() => manage.startDelete({ tag: node.path, count: node.count })}
            onCreateChild={() => {
              setExpanded(true);
              onCreateChild(node.path);
            }}
          />
        </div>
      </div>
      {hasKids && expanded && (
        <div className="mt-px space-y-px">
          {node.children.map(child => (
            <TagNode
              key={child.path}
              node={child}
              depth={depth + 1}
              activeTag={activeTag}
              onSelect={onSelect}
              onCreateChild={onCreateChild}
              manage={manage}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function CreateTagDialog({
  open,
  parent,
  existing,
  onClose,
  onCreate,
}: {
  open: boolean;
  parent: string | null;
  existing: TagManageTarget[];
  onClose: () => void;
  onCreate: (path: string) => void;
}) {
  usePdfI18n();
  const [value, setValue] = useState("");
  const name = value.trim();
  const path = parent && name ? `${parent}/${name}` : name;
  const exists = existing.some(item => item.tag === path);
  const submit = () => {
    if (!name || exists) return;
    onCreate(path);
    setValue("");
  };
  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next) {
          setValue("");
          onClose();
        }
      }}
      title={parent ? pdfText("tags.newUnder", { tag: parent }) : pdfText("tags.newTitle")}
      subtitle={pdfText("tags.newHint")}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {pdfText("action.cancel")}
          </Button>
          <Button variant="primary" disabled={!name || exists} onClick={submit}>
            {pdfText("tags.create")}
          </Button>
        </>
      }
    >
      <DialogBody>
        <Input
          data-autofocus
          value={value}
          placeholder={pdfText("tags.namePlaceholder")}
          aria-label={pdfText("tags.namePlaceholder")}
          onChange={event => setValue(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
        />
        {exists && <p className="text-tau-sm text-ink-3 mt-2.5">{pdfText("tags.exists")}</p>}
      </DialogBody>
    </Dialog>
  );
}
