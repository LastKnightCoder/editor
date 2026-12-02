/**
 * 导入笔记：点「选择文件夹…」读入 Obsidian 的「读书笔记」→ 只读检查（左侧勾选 / 搜索 / 只看有提醒，
 * 右侧选导入到哪，用第一篇勾选的笔记示范）→「导入 N 篇」按步骤写入，可停止 → 结果页可撤销。
 * 结构按 features/transfer/import 的 ImportDialog、RouteLine、SourcePane、ReviewPane（ContentTree、
 * DestinationPanel）、RunPane、ResultPane（IssueGroups、UndoStatus）重建；示例数据写死，时间压缩。
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  FileText,
  Folder,
  FolderOpen,
  Import,
  Info,
  Search,
  Square,
  Undo2,
  X,
} from "lucide-react";
import { Button, Checkbox, FilterPill, Radio, RadioGroup, Switch, cn } from "@tau/ui";

interface Doc {
  key: number;
  title: string;
  folder: string[];
  tags: string[];
  assets: string[];
  missing: string[];
  links: number;
  unresolved: string[];
}

const SOURCE = "读书笔记";

const note = (
  key: number,
  path: string,
  extra: Partial<Omit<Doc, "key" | "title" | "folder">> = {}
): Doc => {
  const segments = path.split("/");
  return {
    key,
    title: segments.pop()!,
    folder: segments,
    tags: [],
    assets: [],
    missing: [],
    links: 1,
    unresolved: [],
    ...extra,
  };
};

const DOCS: Doc[] = [
  note(0, "文学/拉美文学/百年孤独", {
    tags: ["小说"],
    assets: ["马孔多地图.png", "布恩迪亚家谱.jpg"],
  }),
  note(1, "文学/拉美文学/霍乱时期的爱情", { tags: ["小说"] }),
  note(2, "文学/中国当代/活着", { tags: ["小说"], unresolved: ["[[余华访谈]]"] }),
  note(3, "心理学/思考，快与慢", {
    tags: ["认知"],
    assets: ["锚定效应.png"],
    missing: ["系统1与系统2.png"],
    links: 2,
  }),
  note(4, "心理学/影响力", { tags: ["认知"] }),
  note(5, "方法论/如何阅读一本书", { links: 2 }),
  note(6, "方法论/卡片笔记写作法", { tags: ["写作"], assets: ["卡片盒.jpg"], links: 2 }),
  note(7, "读书清单", { links: 6 }),
];

/** 来源里的文件数：笔记 + 能找到的附件 */
const SOURCE_FILES = DOCS.length + DOCS.reduce((sum, doc) => sum + doc.assets.length, 0);

const hasIssue = (doc: Doc) => doc.missing.length + doc.unresolved.length > 0;
const pathOf = (doc: Doc) => [...doc.folder, `${doc.title}.md`].join("/");

interface TreeNode {
  id: string;
  title: string;
  depth: number;
  doc?: Doc;
  children: TreeNode[];
}

function buildTree(docs: Doc[]): TreeNode[] {
  const root: TreeNode = { id: "", title: "", depth: -1, children: [] };
  for (const doc of docs) {
    let parent = root;
    doc.folder.forEach((segment, index) => {
      const id = doc.folder.slice(0, index + 1).join("/");
      let next = parent.children.find(child => child.id === id);
      if (!next) {
        next = { id, title: segment, depth: index, children: [] };
        parent.children.push(next);
      }
      parent = next;
    });
    parent.children.push({
      id: `#${doc.key}`,
      title: doc.title,
      depth: doc.folder.length,
      doc,
      children: [],
    });
  }
  return root.children;
}

const TREE = buildTree(DOCS);
const docsOf = (node: TreeNode): number[] =>
  node.doc ? [node.doc.key] : node.children.flatMap(docsOf);
const FOLDER_IDS = (function collect(nodes: TreeNode[]): string[] {
  return nodes.flatMap(node => (node.doc ? [] : [node.id, ...collect(node.children)]));
})(TREE);

type Kind = "new-project" | "existing-project" | "article" | "card";

const KINDS: { kind: Kind; label: string; hint: string }[] = [
  { kind: "new-project", label: "新项目", hint: "保留文件夹结构，成为项目里的文档树" },
  { kind: "existing-project", label: "已有项目", hint: "放在所选文档下面，保留文件夹结构" },
  { kind: "article", label: "文章", hint: "每篇笔记一篇文章，顶层文件夹成为标签" },
  { kind: "card", label: "卡片", hint: "每篇笔记一张卡片，文件夹路径成为层级标签" },
];

interface Place {
  project: string;
  parent?: string;
}

/** 已有项目的示例：项目与其中的文档 */
const PLACES: Place[] = [
  { project: "阅读计划" },
  { project: "阅读计划", parent: "书目" },
  { project: "阅读计划", parent: "读后感" },
  { project: "写作课" },
];

const amount = (n: number, kind: Kind) => (kind === "card" ? `${n} 张` : `${n} 篇`);

function destinationText(kind: Kind, projectTitle: string, place: Place) {
  if (kind === "new-project") return `新项目「${projectTitle || SOURCE}」`;
  if (kind === "existing-project")
    return place.parent ? `项目「${place.project}」› ${place.parent}` : `项目「${place.project}」`;
  return kind === "article" ? "文章" : "卡片";
}

const SEGMENT =
  "text-ink-1 inline-flex max-w-[320px] items-center gap-[5px] rounded-[7px] px-2 py-px font-semibold";

function Segment({ label, value, muted }: { label: string; value: string; muted?: boolean }) {
  return (
    <span className={SEGMENT}>
      <span className="text-ink-3 shrink-0 font-normal">{label}</span>
      <span className={cn("truncate", muted && "text-ink-3 font-normal")}>{value}</span>
    </span>
  );
}

/** 标题下的路线句：来源 · 格式 → 导入到 */
function RouteLine({ format, destination }: { format: string; destination?: string }) {
  return (
    <div className="text-ink-2 text-tau-body flex flex-wrap items-center gap-x-1.5 gap-y-1 px-[22px] pt-2 pb-3">
      <Segment label="来源" value={SOURCE} />
      <Segment label="格式" value={format} muted={format === "识别中"} />
      <span aria-hidden className="text-ink-3">
        →
      </span>
      <Segment label="导入到" value={destination ?? "检查完成后选择"} muted={!destination} />
    </div>
  );
}

function DialogShell({
  subtitle,
  locked,
  onClose,
  route,
  impact,
  footer,
  overlay,
  children,
}: {
  subtitle?: string;
  locked?: boolean;
  onClose: () => void;
  route?: ReactNode;
  impact?: string;
  footer: ReactNode;
  overlay?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="bg-surface border-line-1 shadow-float rounded-tau-lg font-tau text-ink-2 text-tau-body relative flex h-[540px] flex-col overflow-hidden border select-none">
      <button
        type="button"
        aria-label="关闭"
        disabled={locked}
        onClick={onClose}
        className="text-ink-2 hover:bg-hover absolute top-3 right-3 grid size-[28px] place-items-center rounded-[8px] disabled:opacity-45"
      >
        <X className="size-[14px]" />
      </button>
      <h3 className="text-ink-1 pt-[22px] pr-12 pl-6 text-[16px] leading-[1.45] font-[650] tracking-[-0.01em]">
        导入笔记
      </h3>
      {subtitle && <p className="text-ink-3 text-tau-meta mt-[3px] pr-12 pl-6">{subtitle}</p>}
      {route ?? <div className="h-2" />}
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      <div className="border-line-2 flex items-center gap-2 border-t px-6 py-[14px]">
        <div className="text-ink-3 min-w-0 flex-1 text-[11.5px] leading-[1.5]">{impact}</div>
        {footer}
      </div>
      {overlay && (
        <div className="bg-overlay animate-doc-in absolute inset-0 z-10 grid place-items-center p-4 backdrop-blur-[4px]">
          {overlay}
        </div>
      )}
    </div>
  );
}

/** 对话框内的确认框（停止导入、撤销这次导入） */
function Confirm({
  title,
  children,
  impact,
  cancel,
  confirm,
  danger,
  onCancel,
  onConfirm,
}: {
  title: string;
  children: ReactNode;
  impact: string;
  cancel: string;
  confirm: string;
  danger?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="bg-surface border-line-1 shadow-float rounded-tau-lg w-[380px] max-w-full border">
      <h4 className="text-ink-1 px-6 pt-[22px] text-[16px] font-[650]">{title}</h4>
      <div className="text-ink-2 text-tau-body px-6 pt-2 leading-relaxed">{children}</div>
      <p className="text-ink-3 px-6 pt-2 pb-4 text-[11.5px] leading-[1.5]">{impact}</p>
      <div className="border-line-2 flex justify-end gap-2 border-t px-6 py-[14px]">
        <Button size="sm" onClick={onCancel}>
          {cancel}
        </Button>
        <Button size="sm" variant={danger ? "danger" : "primary"} onClick={onConfirm}>
          {confirm}
        </Button>
      </div>
    </div>
  );
}

const ONLINE = [
  { name: "Airtable", mark: "A", hint: "读取一个 Base 里的表和记录" },
  { name: "Notion", mark: "N", hint: "读取一个页面或数据库及其子页面" },
];

const FORMATS = [
  "通用 Markdown",
  "Obsidian",
  "Notion",
  "Bear",
  "Google Keep",
  "Logseq",
  "Evernote ENEX",
  "Apple Notes",
  "OneNote",
];

function SourcePane({ onPick }: { onPick: () => void }) {
  return (
    <div className="scrollbar-hide flex min-h-0 flex-col gap-[18px] overflow-y-auto px-[22px] pt-1.5 pb-2">
      <div className="rounded-tau-md border-line-1 bg-surface flex flex-col items-center gap-3 border-[1.5px] border-dashed px-6 py-[22px] text-center">
        <Import className="text-ink-2 size-[26px]" strokeWidth={1.5} />
        <div>
          <div className="text-ink-1 text-[15px] font-semibold">
            把笔记文件夹、ZIP 或文件拖到这里
          </div>
          <div className="text-ink-3 text-tau-meta">先只读检查，确认内容和去向后才会写入资料库</div>
        </div>
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            icon={FolderOpen}
            onClick={onPick}
            className="ring-accent/40 animate-pulse ring-2"
          >
            选择文件夹…
          </Button>
          <Button icon={FileText} onClick={onPick}>
            选择文件或 ZIP…
          </Button>
        </div>
      </div>

      <section>
        <h4 className="text-ink-2 text-tau-body mb-1.5 font-semibold">从在线服务读取</h4>
        {ONLINE.map(item => (
          <div key={item.name} className="flex items-center gap-3 rounded-[9px] px-2.5 py-2">
            <span className="border-line-1 text-ink-2 grid size-7 shrink-0 place-items-center rounded-[7px] border text-[13px] font-bold">
              {item.mark}
            </span>
            <span className="min-w-0 flex-1">
              <span className="text-ink-1 block font-semibold">{item.name}</span>
              <span className="text-ink-3 text-tau-meta block">{item.hint}</span>
            </span>
            <ChevronRight className="text-ink-3 size-4" strokeWidth={1.75} />
          </div>
        ))}
      </section>

      <section>
        <h4 className="text-ink-2 text-tau-body flex items-baseline gap-2 font-semibold">
          能识别的格式
          <span className="text-ink-3 text-tau-meta font-normal">
            自动识别，识别错了可以在检查时更换
          </span>
        </h4>
        <ul className="text-ink-2 text-tau-meta mt-1.5 columns-3 gap-6 px-2.5">
          {FORMATS.map(name => (
            <li key={name} className="break-inside-avoid py-0.5">
              {name}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function ScanningPane({ done }: { done: number }) {
  return (
    <div className="text-ink-2 flex flex-1 flex-col items-center justify-center gap-2.5 px-6 pb-10 text-center">
      <div className="text-ink-1 text-[15px] font-semibold tabular-nums">
        正在检查来源 · 已读 {done} / {SOURCE_FILES}
      </div>
      <div className="bg-track h-1 w-[280px] max-w-full overflow-hidden rounded-full">
        <i
          className="bg-accent block h-full rounded-full transition-[width] duration-200"
          style={{ width: `${(done / SOURCE_FILES) * 100}%` }}
        />
      </div>
      <div className="text-ink-3 text-tau-meta">只读取来源，不写入资料库。可以随时换一个来源。</div>
    </div>
  );
}

type Filter = "all" | "issues";

function IssueTag({ doc }: { doc: Doc }) {
  const label = doc.missing.length
    ? `${doc.missing.length} 个找不到`
    : doc.unresolved.length
      ? `${doc.unresolved.length} 处找不到目标`
      : null;
  if (!label) return null;
  return (
    <span className="bg-warn-soft text-warn text-tau-tiny ml-auto shrink-0 rounded-full px-[7px] whitespace-nowrap">
      {label}
    </span>
  );
}

const ROW = "hover:bg-hover flex h-[30px] cursor-pointer items-center gap-[7px] rounded-[7px] pr-2";

function DocRow({
  doc,
  checked,
  onToggle,
  withPath,
}: {
  doc: Doc;
  checked: boolean;
  onToggle: () => void;
  withPath?: boolean;
}) {
  return (
    <div
      role="treeitem"
      aria-checked={checked}
      className={ROW}
      style={{ paddingLeft: withPath ? 4 : doc.folder.length * 18 + 4 }}
      onClick={onToggle}
    >
      {!withPath && <span className="size-4 shrink-0" />}
      <Checkbox
        checked={checked}
        aria-label={doc.title}
        onClick={event => event.stopPropagation()}
        onChange={onToggle}
      />
      <FileText className="text-ink-3 size-[14px] shrink-0" strokeWidth={1.75} />
      <span className={cn("text-tau-body min-w-0 truncate", checked ? "text-ink-1" : "text-ink-3")}>
        {doc.title}
      </span>
      {withPath && (
        <span className="text-ink-3 text-tau-meta min-w-0 truncate">{doc.folder.join("/")}</span>
      )}
      <IssueTag doc={doc} />
    </div>
  );
}

function IssueDetail({ doc }: { doc: Doc }) {
  const missing = doc.missing.length > 0;
  return (
    <div className="border-line-1 text-ink-2 text-tau-meta mt-0.5 mb-1.5 ml-[30px] flex flex-col rounded-[9px] border px-3 py-1.5">
      <span className="text-ink-1 font-semibold">
        {missing
          ? "导入后图片和附件位置保留文件名，可以之后手动补上"
          : "保留为普通链接文字，不会跳转"}
      </span>
      <span className="font-tau-mono truncate">
        {(missing ? doc.missing : doc.unresolved).join("、")}
      </span>
    </div>
  );
}

function ContentTree({
  selected,
  onSelected,
  filter,
  onFilter,
}: {
  selected: ReadonlySet<number>;
  onSelected: (next: Set<number>) => void;
  filter: Filter;
  onFilter: (filter: Filter) => void;
}) {
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(() => new Set(FOLDER_IDS));
  const issueDocs = DOCS.filter(hasIssue);
  const needle = query.trim().toLocaleLowerCase();

  const toggle = (keys: number[], on: boolean) => {
    const next = new Set(selected);
    for (const key of keys) {
      if (on) next.add(key);
      else next.delete(key);
    }
    onSelected(next);
  };
  const toggleDoc = (doc: Doc) => toggle([doc.key], !selected.has(doc.key));

  const renderNode = (node: TreeNode): ReactNode => {
    if (node.doc)
      return (
        <DocRow
          key={node.id}
          doc={node.doc}
          checked={selected.has(node.doc.key)}
          onToggle={() => toggleDoc(node.doc!)}
        />
      );
    const keys = docsOf(node);
    const on = keys.filter(key => selected.has(key)).length;
    const state = on === 0 ? "off" : on === keys.length ? "on" : "mixed";
    const open = expanded.has(node.id);
    return (
      <div key={node.id}>
        <div
          role="treeitem"
          aria-expanded={open}
          aria-checked={state === "mixed" ? "mixed" : state === "on"}
          className={ROW}
          style={{ paddingLeft: node.depth * 18 + 4 }}
          onClick={() => toggle(keys, state !== "on")}
        >
          <button
            type="button"
            aria-label={open ? `收起 ${node.title}` : `展开 ${node.title}`}
            className="text-ink-3 hover:text-ink-1 grid size-4 shrink-0 place-items-center"
            onClick={event => {
              event.stopPropagation();
              const next = new Set(expanded);
              if (open) next.delete(node.id);
              else next.add(node.id);
              setExpanded(next);
            }}
          >
            <ChevronRight
              className={cn("size-3 transition-transform duration-150", open && "rotate-90")}
              strokeWidth={2.2}
            />
          </button>
          <Checkbox
            checked={state === "on"}
            indeterminate={state === "mixed"}
            aria-label={node.title}
            onClick={event => event.stopPropagation()}
            onChange={() => toggle(keys, state !== "on")}
          />
          <Folder className="text-ink-3 size-[14px] shrink-0" strokeWidth={1.75} />
          <span
            className={cn(
              "text-tau-body min-w-0 truncate",
              state === "off" ? "text-ink-3" : "text-ink-1"
            )}
          >
            {node.title}
          </span>
          <span className="text-ink-3 text-tau-meta shrink-0 tabular-nums">{keys.length}</span>
          {state === "mixed" && (
            <span className="border-line-1 text-ink-3 text-tau-tiny ml-auto shrink-0 rounded-full border px-[7px] whitespace-nowrap">
              未选 {keys.length - on} 篇
            </span>
          )}
        </div>
        {open && node.children.map(renderNode)}
      </div>
    );
  };

  let rows: ReactNode;
  if (needle) {
    const hits = DOCS.filter(doc => pathOf(doc).toLocaleLowerCase().includes(needle));
    rows = hits.length
      ? hits.map(doc => (
          <DocRow
            key={doc.key}
            doc={doc}
            withPath
            checked={selected.has(doc.key)}
            onToggle={() => toggleDoc(doc)}
          />
        ))
      : null;
  } else if (filter === "issues") {
    rows = issueDocs.map(doc => (
      <div key={doc.key}>
        <DocRow
          doc={doc}
          withPath
          checked={selected.has(doc.key)}
          onToggle={() => toggleDoc(doc)}
        />
        <IssueDetail doc={doc} />
      </div>
    ));
  } else rows = TREE.map(renderNode);

  const selection =
    filter === "issues" && !needle
      ? `${issueDocs.length} 篇有提醒`
      : `已选 ${DOCS.filter(doc => selected.has(doc.key)).length} 篇`;

  return (
    <div className="flex min-h-0 flex-col pl-[22px] max-sm:pr-[22px]">
      <div className="flex items-center gap-1.5 pr-3.5 pb-2">
        <label className="border-line-1 bg-surface focus-within:border-accent flex h-7 w-[200px] min-w-[120px] shrink items-center gap-1.5 rounded-[8px] border px-2">
          <Search className="text-ink-3 size-3.5 shrink-0" strokeWidth={1.75} />
          <input
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="搜索标题或路径"
            aria-label="搜索标题或路径"
            className="text-ink-1 placeholder:text-ink-3 min-w-0 flex-1 bg-transparent text-[12.5px] outline-none"
          />
          {query && (
            <button
              type="button"
              aria-label="清空"
              onClick={() => setQuery("")}
              className="text-ink-3 hover:text-ink-1"
            >
              <X className="size-3" />
            </button>
          )}
        </label>
        <FilterPill
          active={!needle && filter === "all"}
          onClick={() => {
            setQuery("");
            onFilter("all");
          }}
          label="全部"
          count={DOCS.length}
        />
        <FilterPill
          active={!needle && filter === "issues"}
          onClick={() => {
            setQuery("");
            onFilter("issues");
          }}
          label="有提醒"
          count={issueDocs.length}
        />
      </div>
      <div className="border-line-1 text-ink-2 text-tau-meta mr-3.5 flex items-center gap-2.5 rounded-[9px] border px-2.5 py-1.5">
        <span className="tabular-nums">{selection}</span>
        <span className="ml-auto flex gap-3">
          <button
            type="button"
            className="text-accent-text hover:underline"
            onClick={() => onSelected(new Set(DOCS.map(doc => doc.key)))}
          >
            全选
          </button>
          <button
            type="button"
            className="text-accent-text hover:underline"
            onClick={() => onSelected(new Set())}
          >
            全不选
          </button>
        </span>
      </div>
      <div
        role="tree"
        aria-multiselectable
        aria-label="来源内容"
        className="scrollbar-hide min-h-0 flex-1 overflow-y-auto pt-1 pr-3.5 pb-3"
      >
        {rows ?? (
          <div className="text-ink-3 text-tau-meta px-2 py-6 text-center">没有符合条件的条目</div>
        )}
      </div>
    </div>
  );
}

function Sample({
  doc,
  kind,
  where,
  sourceTags,
}: {
  doc: Doc;
  kind: Kind;
  where: string;
  sourceTags: boolean;
}) {
  const own = sourceTags ? doc.tags : [];
  const tags =
    kind === "card"
      ? [...(doc.folder.length ? [doc.folder.join("/")] : []), ...own]
      : kind === "article"
        ? [...(doc.folder.length ? [doc.folder[0]] : []), ...own]
        : [];
  return (
    <section className="border-line-1 text-tau-meta flex flex-col gap-1.5 rounded-[10px] border px-3 py-2.5">
      <span className="text-ink-3 text-tau-tiny">导入后的样子 · 用「{doc.title}」示范</span>
      {kind === "card" || kind === "article" ? (
        <div key={kind} className="bg-surface shadow-card animate-doc-in rounded-[8px] px-2.5 py-2">
          <div className="text-ink-1 truncate text-[13px] font-[650]">
            {kind === "card" ? `# ${doc.title}` : doc.title}
          </div>
          {tags.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {tags.map(tag => (
                <span
                  key={tag}
                  className="bg-accent-soft text-accent-text text-tau-tiny rounded-full px-1.5"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div key={kind} className="text-ink-2 animate-doc-in leading-[1.75]">
          {where}
          {doc.folder.map((segment, index) => (
            <div key={index} style={{ paddingLeft: (index + 1) * 12 }}>
              └ {segment}
            </div>
          ))}
          <div
            className="text-ink-1 font-semibold"
            style={{ paddingLeft: (doc.folder.length + 1) * 12 }}
          >
            └ {doc.title}
          </div>
        </div>
      )}
      <span className="text-ink-3 text-tau-tiny">
        {kind === "card"
          ? "卡片没有标题栏，原标题作为正文第一行的一级标题。"
          : "正文里的笔记链接转为 Tau 内的链接"}
      </span>
    </section>
  );
}

function KeepLine({
  label,
  hint,
  value,
  problem,
  onProblem,
}: {
  label: string;
  hint?: string;
  value: string;
  problem?: string;
  onProblem?: () => void;
}) {
  return (
    <div className="text-tau-meta flex items-start gap-2.5 px-0.5 py-1.5">
      <span className="min-w-0 flex-1">
        <span className="text-ink-1 block">{label}</span>
        {hint && <span className="text-ink-3 block">{hint}</span>}
      </span>
      <span className="shrink-0 text-right tabular-nums">
        <span className="text-ink-2 block">{value}</span>
        {problem && (
          <button type="button" className="text-warn block hover:underline" onClick={onProblem}>
            {problem}
          </button>
        )}
      </span>
    </div>
  );
}

interface Draft {
  kind: Kind;
  projectTitle: string;
  place: Place;
  sourceTags: boolean;
}

function PlacePicker({ value, onChange }: { value: Place; onChange: (place: Place) => void }) {
  return (
    <div className="flex flex-col">
      {PLACES.map(place => {
        const active = place.project === value.project && place.parent === value.parent;
        const open = place.parent !== undefined || place.project === value.project;
        if (place.parent && value.project !== place.project) return null;
        return (
          <button
            key={`${place.project}/${place.parent ?? ""}`}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(place)}
            className={cn(
              "text-tau-meta flex h-7 w-full items-center gap-1.5 rounded-[7px] pr-2 text-left",
              active ? "bg-selected text-ink-1" : "text-ink-2 hover:bg-hover hover:text-ink-1"
            )}
            style={{ paddingLeft: place.parent ? 18 : 4 }}
          >
            <ChevronRight
              className={cn(
                "text-ink-3 size-3 shrink-0 transition-transform",
                open && !place.parent && "rotate-90",
                place.parent && "invisible"
              )}
              strokeWidth={2}
            />
            {place.parent && (
              <FileText className="text-ink-3 size-[13px] shrink-0" strokeWidth={1.75} />
            )}
            <span className="truncate">{place.parent ?? place.project}</span>
            {active && !place.parent && <span className="text-ink-3 ml-auto">项目根目录</span>}
          </button>
        );
      })}
    </div>
  );
}

function DestinationPanel({
  draft,
  onDraft,
  selected,
  onFilter,
}: {
  draft: Draft;
  onDraft: (patch: Partial<Draft>) => void;
  selected: ReadonlySet<number>;
  onFilter: (filter: Filter) => void;
}) {
  const docs = DOCS.filter(doc => selected.has(doc.key));
  const sample = docs[0];
  const assets = docs.reduce((sum, doc) => sum + doc.assets.length, 0);
  const missing = docs.reduce((sum, doc) => sum + doc.missing.length, 0);
  const links = docs.reduce((sum, doc) => sum + doc.links, 0);
  const unresolved = docs.reduce((sum, doc) => sum + doc.unresolved.length, 0);
  const where = destinationText(draft.kind, draft.projectTitle, draft.place);

  return (
    <aside className="scrollbar-hide flex min-h-0 flex-col gap-[18px] overflow-y-auto pr-[22px] pb-3 pl-[18px] max-sm:pt-3">
      <section className="flex flex-col gap-2">
        <RadioGroup
          label="导入到"
          orientation="vertical"
          value={draft.kind}
          onValueChange={kind => onDraft({ kind })}
          className="[&>legend]:text-tau-body [&>legend]:text-ink-2 [&>legend]:font-semibold"
        >
          {KINDS.map(item => (
            <Radio key={item.kind} value={item.kind} label={item.label} description={item.hint} />
          ))}
        </RadioGroup>
        {draft.kind === "new-project" && (
          <label className="flex flex-col gap-1">
            <span className="text-ink-2 text-tau-meta font-semibold">项目名称</span>
            <input
              value={draft.projectTitle}
              onChange={event => onDraft({ projectTitle: event.target.value })}
              className="border-line-1 bg-surface text-ink-1 focus:border-accent h-7 rounded-[8px] border px-2.5 text-[12.5px] outline-none"
            />
          </label>
        )}
        {draft.kind === "existing-project" && (
          <PlacePicker value={draft.place} onChange={place => onDraft({ place })} />
        )}
      </section>

      {sample && (
        <Sample doc={sample} kind={draft.kind} where={where} sourceTags={draft.sourceTags} />
      )}

      <section>
        <h4 className="text-ink-2 text-tau-body mb-0.5 font-semibold">会一起带上</h4>
        <KeepLine label="正文和格式" value={amount(docs.length, draft.kind)} />
        <KeepLine
          label="附件"
          hint="保存到本地资源存储"
          value={`${assets} 个附件`}
          problem={missing ? `${missing} 个找不到` : undefined}
          onProblem={() => onFilter("issues")}
        />
        <KeepLine
          label="笔记之间的链接"
          hint="变成 Tau 内的链接"
          value={`${links} 项`}
          problem={unresolved ? `${unresolved} 处找不到目标` : undefined}
          onProblem={() => onFilter("issues")}
        />
        {(draft.kind === "article" || draft.kind === "card") && (
          <label className="text-tau-meta flex items-center gap-2.5 px-0.5 py-1.5">
            <span className="min-w-0 flex-1">
              <span className="text-ink-1 block">原来的标签</span>
              <span className="text-ink-3 block">frontmatter tags 和正文 #标签</span>
            </span>
            <Switch
              size="sm"
              checked={draft.sourceTags}
              aria-label="原来的标签"
              onCheckedChange={sourceTags => onDraft({ sourceTags })}
            />
          </label>
        )}
      </section>
    </aside>
  );
}

interface Phase {
  name: string;
  items: string[];
}

/** 这次真的会经过的步骤：没有附件或链接时不显示对应步骤 */
function plannedPhases(docs: Doc[]): Phase[] {
  return [
    { name: "保存附件", items: docs.flatMap(doc => doc.assets) },
    { name: "创建笔记", items: docs.map(doc => doc.title) },
    {
      name: "连接笔记之间的链接",
      items: docs.filter(doc => doc.links > 0).map(doc => doc.title),
    },
  ].filter(phase => phase.items.length > 0);
}

interface Progress {
  phase: number;
  done: number;
}

function committedOf(phases: Phase[], progress: Progress) {
  const count = (name: string) => {
    const index = phases.findIndex(phase => phase.name === name);
    if (index < 0 || progress.phase < index) return 0;
    return progress.phase > index ? phases[index].items.length : progress.done;
  };
  return { assets: count("保存附件"), docs: count("创建笔记") };
}

function RunPane({
  phases,
  progress,
  docs,
  kind,
}: {
  phases: Phase[];
  progress: Progress;
  docs: Doc[];
  kind: Kind;
}) {
  const committed = committedOf(phases, progress);
  const issues = docs.slice(0, committed.docs).filter(hasIssue).length;
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_240px] gap-8 px-[22px] pt-2 pb-3 max-sm:grid-cols-1 max-sm:gap-3">
      <ol className="flex flex-col gap-1">
        {phases.map((phase, index) => {
          const state =
            index < progress.phase ? "done" : index === progress.phase ? "active" : "pending";
          const total = phase.items.length;
          return (
            <li
              key={phase.name}
              className="grid grid-cols-[22px_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 py-2.5"
            >
              <span
                className={cn(
                  "grid size-[18px] place-items-center rounded-full border-[1.5px]",
                  state === "done" && "bg-ok-soft text-ok border-transparent",
                  state === "active" && "border-accent",
                  state === "pending" && "border-line-1"
                )}
              >
                {state === "done" && <Check className="size-[11px]" strokeWidth={2.5} />}
                {state === "active" && <i className="bg-accent block size-2 rounded-full" />}
              </span>
              <span className={cn(state === "pending" ? "text-ink-3" : "text-ink-1 font-semibold")}>
                {phase.name}
              </span>
              <span
                className={cn(
                  "text-tau-meta tabular-nums",
                  state === "active" ? "text-ink-1" : "text-ink-3"
                )}
              >
                {state === "done"
                  ? "完成"
                  : state === "active"
                    ? `${progress.done} / ${total}`
                    : "等待"}
              </span>
              {state === "active" && (
                <>
                  <div className="bg-track col-[2/4] h-1 overflow-hidden rounded-full">
                    <i
                      className="bg-accent block h-full rounded-full transition-[width] duration-200"
                      style={{ width: `${(progress.done / total) * 100}%` }}
                    />
                  </div>
                  <span className="text-ink-3 text-tau-meta col-[2/4] truncate">
                    正在处理：{phase.items[Math.min(progress.done, total - 1)]}
                  </span>
                </>
              )}
            </li>
          );
        })}
      </ol>
      <aside className="border-line-1 flex flex-col gap-2.5 self-start rounded-[12px] border px-4 py-3.5">
        <span className="text-ink-3 text-tau-meta">已经写入资料库</span>
        <span className="text-ink-1 text-[26px] leading-tight font-[650] tabular-nums">
          {amount(committed.docs, kind)}
        </span>
        <hr className="border-line-1" />
        <div className="text-ink-2 text-tau-meta flex justify-between">
          <span>附件</span>
          <span className="tabular-nums">{committed.assets}</span>
        </div>
        <div className="text-ink-2 text-tau-meta flex justify-between">
          <span>提醒</span>
          <span className="tabular-nums">{issues}</span>
        </div>
        <hr className="border-line-1" />
        <span className="text-ink-3 text-tau-meta">
          停止后，已经写入的内容会保留，可以之后整批撤销。导入期间请保持窗口打开。
        </span>
      </aside>
    </div>
  );
}

interface Outcome {
  kind: Kind;
  where: string;
  planned: number;
  docs: Doc[];
  assets: number;
  links: number;
}

type Undo =
  | { phase: "idle" }
  | { phase: "running"; done: number; total: number }
  | { phase: "done" };

function IssueGroup({ title, effect, items }: { title: string; effect: string; items: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-line-1 rounded-[10px] border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2.5 px-3 py-2 text-left"
      >
        <ChevronRight
          className={cn("text-ink-3 size-3.5 shrink-0 transition-transform", open && "rotate-90")}
          strokeWidth={2}
        />
        <span className="min-w-0">
          <b className="text-ink-1 block">{title}</b>
          <span className="text-ink-3 text-tau-meta block">{effect}</span>
        </span>
        <span className="text-ink-3 text-tau-meta ml-auto shrink-0 tabular-nums">
          {items.length} 篇 · {items.length} 项
        </span>
      </button>
      {open && (
        <div className="text-ink-2 text-tau-meta flex flex-col gap-0.5 pr-3 pb-2.5 pl-[34px]">
          {items.map(item => (
            <div key={item} className="break-all">
              {item}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ResultPane({ outcome, undo }: { outcome: Outcome; undo: Undo }) {
  const count = outcome.docs.length;
  const nothing = count === 0;
  const stopped = !nothing && count < outcome.planned;
  const missing = outcome.docs.flatMap(doc => doc.missing.map(name => `${pathOf(doc)}：${name}`));
  const unresolved = outcome.docs.flatMap(doc =>
    doc.unresolved.map(link => `${pathOf(doc)}：${link}`)
  );
  const issues = missing.length + unresolved.length;
  const Badge = nothing ? AlertTriangle : stopped ? Info : Check;
  const title = nothing
    ? "导入在写入前停止了"
    : stopped
      ? `已停止，导入了 ${count} / ${amount(outcome.planned, outcome.kind)}`
      : `已导入 ${amount(count, outcome.kind)}到${outcome.where}`;
  const subtitle = nothing
    ? "资料库里没有任何改动。"
    : stopped
      ? `已导入的部分保留在${outcome.where}里。还没导入的笔记之间的链接不会建立。`
      : issues
        ? `有 ${issues} 条提醒，可以之后再处理。`
        : "没有需要处理的提醒。";
  const facts: [number, string][] = [
    [count, "篇笔记"],
    [outcome.assets, "个附件"],
    [outcome.links, "处链接"],
  ];

  return (
    <div className="scrollbar-hide flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-[22px] pt-1 pb-2.5">
      <div className="flex items-start gap-3.5">
        <span
          className={cn(
            "grid size-[34px] shrink-0 place-items-center rounded-full",
            nothing
              ? "bg-danger-soft text-danger"
              : stopped
                ? "bg-warn-soft text-warn"
                : "bg-ok-soft text-ok"
          )}
        >
          <Badge className="size-[18px]" strokeWidth={2} />
        </span>
        <div className="min-w-0">
          <h4 className="text-ink-1 text-[18px] leading-snug font-[650] tabular-nums">{title}</h4>
          <p className="text-ink-2 mt-0.5">{subtitle}</p>
        </div>
      </div>
      {!nothing && (
        <dl className="flex flex-wrap gap-x-7 gap-y-1.5 pl-12">
          {facts.map(([value, label]) => (
            <div key={label} className="flex flex-col-reverse">
              <dt className="text-ink-3 text-tau-meta">{label}</dt>
              <dd className="text-ink-1 text-[16px] font-[650] tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {undo.phase === "running" && (
        <div className="ml-12 flex flex-col gap-1.5">
          <span className="text-ink-1 tabular-nums">
            正在撤销 {undo.done} / {undo.total} 项
          </span>
          <div className="bg-track h-1 overflow-hidden rounded-full">
            <i
              className="bg-danger block h-full rounded-full transition-[width] duration-200"
              style={{ width: `${(undo.done / undo.total) * 100}%` }}
            />
          </div>
        </div>
      )}
      {undo.phase === "done" && (
        <div className="border-line-1 text-ink-1 text-tau-meta ml-12 flex items-center gap-2 rounded-[10px] border px-3 py-2.5">
          <Undo2 className="text-ink-2 size-[15px] shrink-0" strokeWidth={1.75} />
          已撤销这次导入，这批内容已从资料库删除，附件文件保留。
        </div>
      )}
      {issues > 0 && undo.phase !== "done" && (
        <div className="ml-12 flex flex-col gap-1.5">
          {missing.length > 0 && (
            <IssueGroup
              title="附件找不到"
              effect="导入后图片和附件位置保留文件名，可以之后手动补上"
              items={missing}
            />
          )}
          {unresolved.length > 0 && (
            <IssueGroup
              title="链接找不到目标"
              effect="保留为普通链接文字，不会跳转"
              items={unresolved}
            />
          )}
        </div>
      )}
    </div>
  );
}

type Stage = "pick" | "scan" | "review" | "run" | "done";

const ALL_KEYS = () => new Set(DOCS.map(doc => doc.key));
const INITIAL_DRAFT: Draft = {
  kind: "new-project",
  projectTitle: SOURCE,
  place: PLACES[1],
  sourceTags: true,
};

export default function ImportDemo() {
  const [stage, setStage] = useState<Stage>("pick");
  const [scanned, setScanned] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(ALL_KEYS);
  const [filter, setFilter] = useState<Filter>("all");
  const [draft, setDraft] = useState<Draft>(INITIAL_DRAFT);
  const [progress, setProgress] = useState<Progress>({ phase: 0, done: 0 });
  const [confirmStop, setConfirmStop] = useState(false);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [undo, setUndo] = useState<Undo>({ phase: "idle" });

  const runDocs = useMemo(() => DOCS.filter(doc => selected.has(doc.key)), [selected]);
  const phases = useMemo(() => plannedPhases(runDocs), [runDocs]);
  const where = destinationText(draft.kind, draft.projectTitle, draft.place);

  const finish = (final: Progress) => {
    const committed = committedOf(phases, final);
    const linkIndex = phases.findIndex(phase => phase.name === "连接笔记之间的链接");
    const linked = runDocs.filter(doc => doc.links > 0);
    const linkedDone =
      linkIndex < 0 || final.phase < linkIndex
        ? 0
        : final.phase > linkIndex
          ? linked.length
          : final.done;
    setOutcome({
      kind: draft.kind,
      where,
      planned: runDocs.length,
      docs: runDocs.slice(0, committed.docs),
      assets: committed.assets,
      links: linked.slice(0, linkedDone).reduce((sum, doc) => sum + doc.links, 0),
    });
    setConfirmStop(false);
    setStage("done");
  };

  useEffect(() => {
    if (stage !== "scan") return;
    const timer = setTimeout(
      () => (scanned < SOURCE_FILES ? setScanned(scanned + 1) : setStage("review")),
      scanned < SOURCE_FILES ? 90 : 300
    );
    return () => clearTimeout(timer);
  }, [stage, scanned]);

  useEffect(() => {
    if (stage !== "run") return;
    const timer = setTimeout(() => {
      const phase = phases[progress.phase];
      if (progress.done < phase.items.length) setProgress({ ...progress, done: progress.done + 1 });
      else if (progress.phase + 1 < phases.length)
        setProgress({ phase: progress.phase + 1, done: 0 });
      else finish({ phase: phases.length, done: 0 });
    }, 380);
    return () => clearTimeout(timer);
    // finish 读当前渲染的快照；进度每变一次就重排下一拍
  }, [stage, progress, phases]);

  useEffect(() => {
    if (undo.phase !== "running") return;
    const timer = setTimeout(
      () =>
        setUndo(undo.done + 1 < undo.total ? { ...undo, done: undo.done + 1 } : { phase: "done" }),
      160
    );
    return () => clearTimeout(timer);
  }, [undo]);

  const restart = () => {
    setStage("pick");
    setScanned(0);
    setSelected(ALL_KEYS());
    setFilter("all");
    setDraft(INITIAL_DRAFT);
    setProgress({ phase: 0, done: 0 });
    setConfirmStop(false);
    setConfirmUndo(false);
    setOutcome(null);
    setUndo({ phase: "idle" });
  };

  if (stage === "pick" || stage === "scan")
    return (
      <DialogShell
        onClose={restart}
        route={stage === "scan" ? <RouteLine format="识别中" /> : undefined}
        impact="扫描只读取来源，不会写入资料库"
        footer={
          stage === "scan" ? (
            <Button size="sm" onClick={restart}>
              换一个来源
            </Button>
          ) : (
            <Button size="sm" onClick={restart}>
              取消
            </Button>
          )
        }
      >
        {stage === "pick" ? (
          <SourcePane onPick={() => setStage("scan")} />
        ) : (
          <ScanningPane done={scanned} />
        )}
      </DialogShell>
    );

  if (stage === "review") {
    const canStart =
      runDocs.length > 0 && (draft.kind !== "new-project" || !!draft.projectTitle.trim());
    return (
      <DialogShell
        onClose={restart}
        route={<RouteLine format="Obsidian" destination={where} />}
        impact="导入后可在 设置 › 导入与导出 整批撤销"
        footer={
          <>
            <Button size="sm" onClick={restart}>
              取消
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!canStart}
              onClick={() => {
                setProgress({ phase: 0, done: 0 });
                setStage("run");
              }}
            >
              导入 {amount(runDocs.length, draft.kind)}
            </Button>
          </>
        }
      >
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_280px] max-sm:flex max-sm:flex-col max-sm:overflow-y-auto">
          <div className="flex min-h-0 flex-col max-sm:h-[300px] max-sm:shrink-0">
            <ContentTree
              selected={selected}
              onSelected={setSelected}
              filter={filter}
              onFilter={setFilter}
            />
          </div>
          <DestinationPanel
            draft={draft}
            onDraft={patch => setDraft({ ...draft, ...patch })}
            selected={selected}
            onFilter={setFilter}
          />
        </div>
      </DialogShell>
    );
  }

  if (stage === "run") {
    const committed = committedOf(phases, progress);
    return (
      <DialogShell
        locked
        onClose={restart}
        subtitle="导入进行中，窗口暂时不能关闭"
        route={<RouteLine format="Obsidian" destination={where} />}
        footer={
          <Button size="sm" icon={Square} onClick={() => setConfirmStop(true)}>
            停止
          </Button>
        }
        overlay={
          confirmStop && (
            <Confirm
              title="停止导入？"
              impact="停止不会删除已导入的内容。需要删除时，在结果页或导入记录里撤销这次导入。"
              cancel="继续导入"
              confirm="停止导入"
              onCancel={() => setConfirmStop(false)}
              onConfirm={() => finish(progress)}
            >
              已经写入的 {amount(committed.docs, draft.kind)}会留在资料库里，剩下的{" "}
              {amount(runDocs.length - committed.docs, draft.kind)}不再导入。
            </Confirm>
          )
        }
      >
        <RunPane phases={phases} progress={progress} docs={runDocs} kind={draft.kind} />
      </DialogShell>
    );
  }

  if (!outcome) return null;
  const imported = outcome.docs.length;
  const removes =
    outcome.kind === "new-project"
      ? `新项目「${draft.projectTitle || SOURCE}」和其中的笔记`
      : outcome.kind === "existing-project"
        ? `放进已有项目的 ${imported} 篇，项目本身和原有文档不受影响`
        : outcome.kind === "article"
          ? `导入的 ${imported} 篇文章`
          : `导入的 ${imported} 张卡片`;
  const undoing = undo.phase === "running";
  return (
    <DialogShell
      locked={undoing}
      onClose={restart}
      subtitle={undoing ? "撤销进行中，窗口暂时不能关闭" : undefined}
      route={<RouteLine format="Obsidian" destination={outcome.where} />}
      impact={imported && !undoing ? "这次导入记在 设置 › 导入与导出" : undefined}
      footer={
        <>
          {imported > 0 && undo.phase !== "done" && (
            <Button
              size="sm"
              variant="ghost"
              icon={Undo2}
              disabled={undoing}
              onClick={() => setConfirmUndo(true)}
            >
              撤销这次导入
            </Button>
          )}
          <Button size="sm" variant="primary" disabled={undoing} onClick={restart}>
            重新开始
          </Button>
        </>
      }
      overlay={
        confirmUndo && (
          <Confirm
            title="撤销这次导入？"
            impact="已保存的附件文件会保留。撤销后不能恢复。"
            cancel="取消"
            confirm="撤销导入"
            danger
            onCancel={() => setConfirmUndo(false)}
            onConfirm={() => {
              setConfirmUndo(false);
              setUndo({
                phase: "running",
                done: 0,
                total: imported + (outcome.kind === "new-project" ? 1 : 0),
              });
            }}
          >
            会删除：
            <ul className="mt-1 list-disc pl-5">
              <li>{removes}</li>
              <li>导入后在这些内容里做的修改</li>
            </ul>
          </Confirm>
        )
      }
    >
      <ResultPane outcome={outcome} undo={undo} />
    </DialogShell>
  );
}
