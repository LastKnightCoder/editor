/**
 * 左板 · 卡组视图：卡组头（图标 + 名称 + 描述 + 调度配额入口 + 卡组菜单 + 复习本组）→
 * 状态分段 + 搜索 + 题型/标签/难度/排序筛选 + 多选开关 →
 * 多选态原位展开批量条（移动 / 暂停恢复 / 三态标签 / 改难度 / 删除）→
 * 分段卡片行（行点击 = 编辑或勾选；右键 = 卡片菜单）。
 */

import {
  flashcardsTranslator,
  flashcardsCount,
  flashcardsDisplayContext,
  useFlashcardsI18n,
} from "../i18n";
import {
  extractCardSrs,
  extractDeckScheduleOverride,
  type DeckTodayPlan,
} from "@tau/shared/flashcard-schedule";
import type { Flashcard, FlashcardDeck, FlashcardDifficulty, FlashcardType } from "@/types";
import { Button, Checkbox, ContextMenu, IconButton, Input, Menu, Segmented, cn } from "@tau/ui";
import {
  ArrowDownUp,
  ArrowRightLeft,
  Check,
  CheckSquare,
  ChevronDown,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
  Tag as TagIcon,
  Trash2,
  X,
} from "lucide-react";
import { Fragment, useMemo, useState, type ReactNode } from "react";
import {
  SECTION_MESSAGE,
  TYPE_MESSAGE,
  TYPE_ORDER,
  sectionOf,
  type CardSection,
  type DeckStats,
} from "../model";
import { answerSummary, promptSummary } from "../summaries";
import { TYPE_ICON } from "../typeIcons";
import { DeckMark, DueLabel, StatusDot, TypeChip } from "./FlashcardBits";

export type StatusFilter = "all" | "due" | "new" | "learning" | "review" | "suspended";
export type DeckSortKey = "due" | "stability" | "lapses";

const SECTION_ORDER: CardSection[] = ["due", "today", "week", "later", "suspended"];
const DIFFICULTY_OPTIONS: Array<
  [FlashcardDifficulty, "ui.foundation" | "ui.standard" | "ui.advanced"]
> = [
  ["foundation", "ui.foundation"],
  ["standard", "ui.standard"],
  ["advanced", "ui.advanced"],
];

export function DeckBoard({
  deck,
  allDecks,
  cards,
  stats,
  deckPlan,
  now,
  status,
  type,
  onStatusChange,
  onTypeChange,
  onStart,
  onAddCard,
  onOpenSchedule,
  onOpenCard,
  onBatchMove,
  onBatchSuspendToggle,
  onBatchOpenTags,
  onBatchDifficulty,
  onBatchDelete,
  deckMenu,
  renderCardMenu,
}: {
  deck: FlashcardDeck;
  allDecks: FlashcardDeck[];
  cards: Flashcard[];
  stats: DeckStats;
  deckPlan?: DeckTodayPlan;
  now: number;
  status: StatusFilter;
  type: FlashcardType | "all";
  onStatusChange(status: StatusFilter): void;
  onTypeChange(type: FlashcardType | "all"): void;
  onStart(): void;
  onAddCard(): void;
  onOpenSchedule(): void;
  onOpenCard(card: Flashcard): void;
  onBatchMove(cards: Flashcard[], targetDeckId: number): Promise<void>;
  onBatchSuspendToggle(cards: Flashcard[]): Promise<void>;
  onBatchOpenTags(cards: Flashcard[]): void;
  onBatchDifficulty(cards: Flashcard[], difficulty: FlashcardDifficulty): Promise<void>;
  onBatchDelete(cards: Flashcard[]): void;
  deckMenu: ReactNode;
  renderCardMenu(card: Flashcard): ReactNode;
}) {
  useFlashcardsI18n();
  const [search, setSearch] = useState("");
  const [tagFilter, setTagFilter] = useState<string>("all");
  const [difficultyFilter, setDifficultyFilter] = useState<FlashcardDifficulty | "all">("all");
  const [sortKey, setSortKey] = useState<DeckSortKey>("due");
  const [batchMode, setBatchMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const c of cards) for (const t of c.tags) set.add(t);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [cards]);

  const ctx = flashcardsDisplayContext();
  const filtered = useMemo(() => {
    const kw = search.trim().toLowerCase();
    return cards.filter(card => {
      if (type !== "all" && card.type !== type) return false;
      if (difficultyFilter !== "all" && card.difficulty !== difficultyFilter) return false;
      if (tagFilter !== "all" && !card.tags.includes(tagFilter)) return false;
      if (status !== "all") {
        if (status === "due" && sectionOf(card, now) !== "due") return false;
        if (status !== "due" && card.status !== status) return false;
      }
      if (kw) {
        const hay =
          `${promptSummary(card, ctx)} ${answerSummary(card, ctx)} ${card.tags.join(" ")}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [cards, type, difficultyFilter, tagFilter, status, search, now, ctx]);

  const sortedFlat = useMemo(() => {
    if (sortKey === "due") return null;
    return [...filtered].sort((a, b) => {
      if (sortKey === "stability") return (a.memoryStability ?? -1) - (b.memoryStability ?? -1);
      return extractCardSrs(b.data).lapses - extractCardSrs(a.data).lapses;
    });
  }, [filtered, sortKey]);

  const sections = useMemo(() => {
    if (sortedFlat) return [];
    return SECTION_ORDER.map(key => ({
      key,
      cards: filtered
        .filter(card => sectionOf(card, now) === key)
        .sort((a, b) =>
          key === "due"
            ? Number(a.status === "new") - Number(b.status === "new") || a.dueTime - b.dueTime
            : a.dueTime - b.dueTime
        ),
    })).filter(section => section.cards.length > 0);
  }, [filtered, now, sortedFlat]);

  const selectedCards = useMemo(
    () => cards.filter(c => selectedIds.has(c.id)),
    [cards, selectedIds]
  );

  const toggleSelect = (id: number) => {
    setBatchMode(true);
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const exitBatch = () => {
    setBatchMode(false);
    setSelectedIds(new Set());
  };

  const allVisibleSelected =
    filtered.length > 0 && filtered.every(card => selectedIds.has(card.id));

  const segments: [StatusFilter, string, number][] = [
    ["all", flashcardsTranslator.t("ui.all"), stats.total],
    ["due", flashcardsTranslator.t("ui.due"), stats.due],
    ["new", flashcardsTranslator.t("ui.new"), stats.fresh],
    ["learning", flashcardsTranslator.t("ui.learning"), stats.learning],
    ["review", flashcardsTranslator.t("ui.review"), stats.review],
    ["suspended", flashcardsTranslator.t("ui.suspended"), stats.suspended],
  ];

  const override = extractDeckScheduleOverride(deck.meta);
  const dueToday = deckPlan ? deckPlan.queueIds.length : stats.due;

  const renderCardRow = (card: Flashcard) => {
    const isSelected = selectedIds.has(card.id);
    const lapses = extractCardSrs(card.data).lapses;
    return (
      <ContextMenu key={card.id} content={renderCardMenu(card)}>
        <div
          role="button"
          tabIndex={0}
          onClick={() => (batchMode ? toggleSelect(card.id) : onOpenCard(card))}
          onKeyDown={e =>
            e.key === "Enter" && (batchMode ? toggleSelect(card.id) : onOpenCard(card))
          }
          className={cn(
            "hover:bg-hover ease-tau-out grid cursor-pointer items-center gap-x-3 rounded-[10px] px-2.5 py-2 outline-none transition-colors duration-150 focus-visible:shadow-[var(--tau-focus-ring)]",
            batchMode
              ? "grid-cols-[24px_58px_minmax(0,1fr)_minmax(0,0.48fr)_64px_78px]"
              : "grid-cols-[58px_minmax(0,1fr)_minmax(0,0.48fr)_64px_78px]",
            isSelected && "bg-selected"
          )}
        >
          {batchMode && (
            <div onClick={e => e.stopPropagation()}>
              <Checkbox checked={isSelected} onChange={() => toggleSelect(card.id)} />
            </div>
          )}
          <TypeChip type={card.type} />
          <div className="min-w-0">
            <div
              className={cn("truncate text-[13px]", card.status === "suspended" && "text-ink-3")}
            >
              {promptSummary(card, ctx)}
            </div>
            {(card.tags.length > 0 || lapses >= 2) && (
              <div className="text-ink-3 mt-0.5 flex items-center gap-1.5 truncate text-[11px]">
                {card.tags.slice(0, 3).map(tag => (
                  <span key={tag} className="truncate">
                    #{tag}
                  </span>
                ))}
                {lapses >= 2 && (
                  <span className="text-warn tabular-nums">
                    {flashcardsTranslator.t("ui.lapsesCount")} {lapses}
                  </span>
                )}
              </div>
            )}
          </div>
          <span className="text-ink-3 truncate text-[12px]">{answerSummary(card, ctx)}</span>
          <StatusDot status={card.status} />
          <DueLabel card={card} now={now} />
        </div>
      </ContextMenu>
    );
  };

  return (
    <div className="pr-4 pb-3 pl-[22px]">
      <div className="flex items-center gap-3.5 px-0.5 pt-2.5 pb-2.5">
        <DeckMark deck={deck} size="lg" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[17px] font-semibold tracking-[-0.01em]">{deck.name}</h2>
          <p className="text-ink-2 truncate text-[12.5px]">
            {deck.description || flashcardsTranslator.t("ui.noDescription")}
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenSchedule}
          className="border-line-1 bg-page text-ink-2 hover:text-ink-1 hover:border-accent/50 ease-tau-out inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] tabular-nums transition-colors"
        >
          <SlidersHorizontal size={12} strokeWidth={1.75} />
          <span>
            {deckPlan
              ? `R ${deckPlan.config.desiredRetention.toFixed(2)} · ${deckPlan.config.dailyNewLimit}/d`
              : flashcardsTranslator.t("ui.scheduleSettings")}
            {override ? " *" : ""}
          </span>
        </button>
        <Menu
          align="end"
          trigger={
            <IconButton
              aria-label={flashcardsTranslator.t("ui.deckActions")}
              title={flashcardsTranslator.t("ui.deckActions")}
            >
              <MoreHorizontal size={16} strokeWidth={1.75} />
            </IconButton>
          }
        >
          {deckMenu}
        </Menu>
        {dueToday > 0 && (
          <Button variant="primary" icon={Play} onClick={onStart}>
            {flashcardsTranslator.t("ui.review2")} {flashcardsCount("count.cards", dueToday)}
          </Button>
        )}
      </div>

      {/* 筛选与检索行 */}
      <div className="flex flex-wrap items-center gap-2 px-0.5 pt-1 pb-1.5">
        <Segmented
          size="sm"
          label={flashcardsTranslator.t("ui.status")}
          value={status}
          onValueChange={(v: StatusFilter) => onStatusChange(v)}
        >
          {segments.map(([key, label, count]) => (
            <Segmented.Item
              key={key}
              value={key}
              label={
                <>
                  {label}
                  <span className="ml-1 tabular-nums opacity-60">{count}</span>
                </>
              }
            />
          ))}
        </Segmented>

        <div className="relative ml-auto w-[196px] min-w-[140px]">
          <Search
            size={13}
            className="text-ink-3 pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"
          />
          <Input
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder={flashcardsTranslator.t("ui.searchCardsPlaceholder")}
            className="h-7 pr-6 pl-7 text-[12px]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="text-ink-3 hover:text-ink-1 absolute top-1/2 right-1.5 -translate-y-1/2 p-0.5"
            >
              <X size={12} />
            </button>
          )}
        </div>

        {/* 题型筛选 */}
        <Menu
          align="end"
          trigger={
            <Button size="sm" variant="ghost" className={cn(type !== "all" && "text-accent-text")}>
              <span>
                {type === "all"
                  ? flashcardsTranslator.t("ui.allQuestionTypes")
                  : flashcardsTranslator.t(TYPE_MESSAGE[type])}
              </span>
              <ChevronDown size={13} strokeWidth={1.75} />
            </Button>
          }
        >
          {(["all", ...TYPE_ORDER] as const).map(t => {
            const Icon = t === "all" ? null : TYPE_ICON[t];
            return (
              <Fragment key={t}>
                <Menu.Item
                  icon={Icon ? <Icon className="size-[15px]" strokeWidth={1.75} /> : undefined}
                  className={cn(type === t && "text-accent-text")}
                  onSelect={() => onTypeChange(t)}
                >
                  <span className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">
                      {t === "all"
                        ? flashcardsTranslator.t("ui.allQuestionTypes")
                        : flashcardsTranslator.t(TYPE_MESSAGE[t])}
                    </span>
                    {type === t && <Check className="size-[15px] flex-none" strokeWidth={2} />}
                  </span>
                </Menu.Item>
                {t === "all" && <Menu.Separator />}
              </Fragment>
            );
          })}
        </Menu>

        {/* 标签筛选 */}
        {allTags.length > 0 && (
          <Menu
            align="end"
            trigger={
              <Button
                size="sm"
                variant="ghost"
                icon={TagIcon}
                className={cn(tagFilter !== "all" && "text-accent-text")}
              >
                <span className="max-w-[90px] truncate">
                  {tagFilter === "all" ? flashcardsTranslator.t("ui.allTags") : `#${tagFilter}`}
                </span>
              </Button>
            }
          >
            <Menu.Item onSelect={() => setTagFilter("all")}>
              {flashcardsTranslator.t("ui.allTags")}
            </Menu.Item>
            <Menu.Separator />
            {allTags.map(tag => (
              <Menu.Item
                key={tag}
                className={cn(tagFilter === tag && "text-accent-text")}
                onSelect={() => setTagFilter(tag)}
              >
                #{tag}
              </Menu.Item>
            ))}
          </Menu>
        )}

        {/* 难度筛选 */}
        <Menu
          align="end"
          trigger={
            <Button
              size="sm"
              variant="ghost"
              className={cn(difficultyFilter !== "all" && "text-accent-text")}
            >
              <span>
                {difficultyFilter === "all"
                  ? flashcardsTranslator.t("ui.allDifficulties")
                  : flashcardsTranslator.t(
                      DIFFICULTY_OPTIONS.find(d => d[0] === difficultyFilter)?.[1] ?? "ui.standard"
                    )}
              </span>
              <ChevronDown size={13} strokeWidth={1.75} />
            </Button>
          }
        >
          <Menu.Item onSelect={() => setDifficultyFilter("all")}>
            {flashcardsTranslator.t("ui.allDifficulties")}
          </Menu.Item>
          <Menu.Separator />
          {DIFFICULTY_OPTIONS.map(([key, msg]) => (
            <Menu.Item
              key={key}
              className={cn(difficultyFilter === key && "text-accent-text")}
              onSelect={() => setDifficultyFilter(key)}
            >
              {flashcardsTranslator.t(msg)}
            </Menu.Item>
          ))}
        </Menu>

        {/* 排序 */}
        <Menu
          align="end"
          trigger={
            <IconButton
              aria-label={flashcardsTranslator.t("ui.sortByDue")}
              title={flashcardsTranslator.t("ui.sortByDue")}
              className={cn(sortKey !== "due" && "text-accent-text")}
            >
              <ArrowDownUp size={14} strokeWidth={1.75} />
            </IconButton>
          }
        >
          {(
            [
              ["due", "ui.sortByDue"],
              ["stability", "ui.sortByStability"],
              ["lapses", "ui.sortByLapses"],
            ] as const
          ).map(([k, msg]) => (
            <Menu.Item
              key={k}
              className={cn(sortKey === k && "text-accent-text")}
              onSelect={() => setSortKey(k)}
            >
              {flashcardsTranslator.t(msg)}
            </Menu.Item>
          ))}
        </Menu>

        {/* 多选批量开关 */}
        <Button
          size="sm"
          variant={batchMode ? "soft" : "ghost"}
          icon={CheckSquare}
          onClick={() => (batchMode ? exitBatch() : setBatchMode(true))}
        >
          {batchMode
            ? flashcardsTranslator.t("ui.doneSelecting")
            : flashcardsTranslator.t("ui.batchSelect")}
        </Button>
      </div>

      {/* 原位展开的批量操作条（不压住卡片行） */}
      {batchMode && (
        <div className="bg-page border-line-1 my-1.5 flex flex-wrap items-center gap-2 rounded-[11px] border px-3 py-2">
          <span className="text-ink-1 text-[12.5px] font-semibold tabular-nums">
            {flashcardsCount("batch.selected", selectedCards.length)}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              setSelectedIds(
                allVisibleSelected ? new Set() : new Set(filtered.map(card => card.id))
              )
            }
          >
            {allVisibleSelected
              ? flashcardsTranslator.t("ui.deselectAll")
              : flashcardsTranslator.t("ui.selectAll")}
          </Button>
          {allDecks.length > 1 && (
            <Menu
              trigger={
                <Button
                  size="sm"
                  variant="secondary"
                  icon={ArrowRightLeft}
                  disabled={selectedCards.length === 0}
                >
                  {flashcardsTranslator.t("ui.batchMove")}
                </Button>
              }
            >
              {allDecks
                .filter(d => d.id !== deck.id)
                .map(target => (
                  <Menu.Item
                    key={target.id}
                    icon={<DeckMark deck={target} size="xs" />}
                    onSelect={() => {
                      void onBatchMove(selectedCards, target.id).then(exitBatch);
                    }}
                  >
                    {target.name}
                  </Menu.Item>
                ))}
            </Menu>
          )}
          <Button
            size="sm"
            variant="secondary"
            icon={Pause}
            disabled={selectedCards.length === 0}
            onClick={() => void onBatchSuspendToggle(selectedCards).then(exitBatch)}
          >
            {flashcardsTranslator.t("ui.batchSuspendToggle")}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={TagIcon}
            disabled={selectedCards.length === 0}
            onClick={() => onBatchOpenTags(selectedCards)}
          >
            {flashcardsTranslator.t("ui.batchTags")}
          </Button>
          <Menu
            trigger={
              <Button size="sm" variant="secondary" disabled={selectedCards.length === 0}>
                {flashcardsTranslator.t("ui.batchDifficulty")}
                <ChevronDown size={13} />
              </Button>
            }
          >
            {DIFFICULTY_OPTIONS.map(([key, msg]) => (
              <Menu.Item
                key={key}
                onSelect={() => void onBatchDifficulty(selectedCards, key).then(exitBatch)}
              >
                {flashcardsTranslator.t(msg)}
              </Menu.Item>
            ))}
          </Menu>
          <Button
            size="sm"
            variant="ghost"
            icon={Trash2}
            className="text-danger hover:bg-danger-soft"
            disabled={selectedCards.length === 0}
            onClick={() => {
              onBatchDelete(selectedCards);
              exitBatch();
            }}
          >
            {flashcardsTranslator.t("ui.delete")}
          </Button>
        </div>
      )}

      {cards.length === 0 ? (
        <div className="text-ink-3 flex flex-col items-center gap-2.5 py-12 text-[12.5px]">
          {flashcardsTranslator.t("ui.thisDeckHasNoFlashcardsYet")}
          <Button size="sm" variant="soft" icon={Plus} onClick={onAddCard}>
            {flashcardsTranslator.t("ui.addTheFirstCard")}
          </Button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-ink-3 py-12 text-center text-[12.5px]">
          {flashcardsTranslator.t("ui.noFlashcardsMatchTheseFilters")}
        </div>
      ) : sortedFlat ? (
        <div className="mt-2 flex flex-col gap-0.5">{sortedFlat.map(renderCardRow)}</div>
      ) : (
        sections.map(section => (
          <section key={section.key} className="mt-1.5">
            <div className="bg-surface sticky top-0 z-[3] flex items-baseline gap-2.5 px-0.5 pt-3 pb-2">
              <span className="text-[14px] font-semibold">
                {flashcardsTranslator.t(SECTION_MESSAGE[section.key])}
              </span>
              <span className="text-ink-3 text-[11.5px] tabular-nums">{section.cards.length}</span>
            </div>
            {section.cards.map(renderCardRow)}
          </section>
        ))
      )}
    </div>
  );
}
