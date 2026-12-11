import { actionsTranslator } from "../actions.i18n";
/**
 * 内容脚本的总控：连接后台、维护本页标注与对话、跟踪选区与页面变化、响应 Tau 的页面工具请求。
 * UI 组件只读 store、调用这里的动作。
 */
import {
  BROWSER_COMPANION_DEEP_LINK,
  COMPANION_METHODS,
  HIGHLIGHT_COLORS,
  WEB_HIGHLIGHT_HASH,
  type AnnotationToCardResult,
  type ClipEventNotification,
  type CompanionFlashcardCreateResult,
  type CompanionFlashcardDecksResult,
  type CompanionRunEventNotification,
  type HighlightColor,
  type WebAnnotation,
} from "@tau/shared/browser-companion";
import {
  annotationsToMarkdown,
  formatAnnotations,
  copyMarkdown,
  formatAnnotationExcerpt,
} from "../../shared/annotations-export";
import { pageKeyOf, type OpenPageOption } from "../../shared/messages";
import {
  hostSupportsCapability,
  hostSupportsMethod,
  isUnsupportedMethodError,
} from "../../shared/compat";
import { storageGet, storageSet } from "../../shared/chrome-storage";
import {
  legacyHiddenKey,
  parseReadingPrefs,
  parseSitePref,
  READING_PREFS_KEY,
  readReadingPrefs,
  readSitePref,
  sitePrefKey,
  writeReadingPrefs,
  writeSitePref,
  type ReadingPrefs,
  type SitePref,
} from "../../shared/reading-prefs";

import { BackgroundBridge } from "../bridge";
import { pageAsPrompt, readBlocks } from "../page/extract";
import { findAcademicPdfMeta } from "../page/media";
import { PageAnnotations } from "./annotations";
import { configureToolInteractions, registerInteractionRenderers } from "@tau/chat-ui/conversation";
import { PageChat, QUICK_REQUEST_LABELS } from "./chat";
import { PageClip } from "./clip";
import { createInteractionHost } from "./interactions";
import {
  getState,
  patchChat,
  patchClip,
  setState,
  showToast,
  toRect,
  type PanelTab,
  type QuickKind,
  type QuoteContext,
} from "./store";

const MUTATION_DEBOUNCE_MS = 800;
const URL_POLL_MS = 1000;

const isEditable = (node: Node | null) => {
  const element = node instanceof Element ? node : node?.parentElement;
  return Boolean(
    (element instanceof HTMLElement && element.isContentEditable) ||
    element?.closest(
      "input, textarea, [contenteditable=''], [contenteditable='true'], [contenteditable='plaintext-only']"
    )
  );
};

export class CompanionController {
  readonly bridge: BackgroundBridge;
  readonly annotations: PageAnnotations;
  readonly chat: PageChat;
  readonly clip: PageClip;
  private url = location.href;
  private selectionRange: Range | null = null;
  /** 快答气泡对应的原文，「存为批注」时用 */
  private bubbleRange: Range | null = null;
  private disposers: Array<() => void> = [];
  private noteFlusher: (() => Promise<void>) | undefined;
  private imageRequestId = 0;

  registerNoteFlusher(flush: () => Promise<void>): () => void {
    this.noteFlusher = flush;
    return () => {
      if (this.noteFlusher === flush) this.noteFlusher = undefined;
    };
  }

  constructor(private readonly host: HTMLElement) {
    this.bridge = new BackgroundBridge({
      onStatus: status => {
        const previous = getState().status.state;
        setState({ status });
        if (status.state === "ready" && previous !== "ready") void this.onReady();
      },
      onNotify: (method, data) => {
        if (method === "annotations.cardCreated") {
          const result = data as AnnotationToCardResult & { url: string; annotationId: string };
          if (pageKeyOf(this.url) === pageKeyOf(result.url)) {
            setState(state => ({
              annotations: state.annotations.map(item =>
                item.id === result.annotationId
                  ? { ...item, cardId: result.cardId, connectionId: result.connectionId }
                  : item
              ),
            }));
          }
        }
        if (method === COMPANION_METHODS.runEvent)
          this.chat.onEvent(data as CompanionRunEventNotification);
        if (method === COMPANION_METHODS.clipEvent)
          this.clip.onEvent(data as ClipEventNotification);
      },
      onPageTool: (name, args) => this.runPageTool(name, args),
      onToggle: () => this.togglePanel(),
    });
    this.annotations = new PageAnnotations(host, items =>
      this.bridge.call("annotations.save", {
        url: pageKeyOf(this.url),
        title: document.title,
        items,
      })
    );
    this.chat = new PageChat(this.bridge);
    this.clip = new PageClip(this.bridge);
  }

  async start(): Promise<void> {
    const onAction = (
      message: { kind?: string },
      sender: chrome.runtime.MessageSender,
      reply: (result: unknown) => void
    ) => {
      if (message?.kind !== "tau:toggle-companion" || sender.id !== chrome.runtime.id) return false;
      this.togglePanel();
      reply({ html: true });
      return false;
    };
    chrome.runtime.onMessage.addListener(onAction);
    this.disposers.push(() => chrome.runtime.onMessage.removeListener(onAction));
    // 审批条与提问卡与桌面同一套，状态取自本页对话
    configureToolInteractions(createInteractionHost(this.chat));
    registerInteractionRenderers();
    this.bridge.start();
    this.bridge.setPage(this.url, document.title);
    setState({ pageUrl: this.url });
    this.chat.setPage(this.url);
    this.clip.setPage(this.url);
    await this.loadPrefs();
    await this.loadPage();
    this.observe();
  }

  dispose(): void {
    this.imageRequestId += 1;
    configureToolInteractions(null);
    this.disposers.forEach(dispose => dispose());
    this.annotations.dispose();
    this.chat.dispose();
    this.clip.dispose();
  }

  // ———————— 页面与偏好 ————————

  private siteKey() {
    return location.hostname || "local";
  }

  private async loadPrefs(): Promise<void> {
    const site = this.siteKey();
    const [position, sitePref, readingPrefs, coachSeen] = await Promise.all([
      storageGet<{ side: "left" | "right"; ratio: number }>(`orb:${site}`),
      readSitePref(site),
      readReadingPrefs(),
      storageGet<boolean>("coach.seen"),
    ]);
    setState({
      side: position?.side ?? "right",
      orbRatio: position?.ratio ?? 0.62,
      hiddenOnSite: sitePref.hideOrb,
      muteSelection: sitePref.muteSelection,
      readingPrefs,
      coachSeen: coachSeen === true,
    });
  }

  saveOrbPosition(side: "left" | "right", ratio: number): void {
    setState({ side, orbRatio: ratio });
    void storageSet(`orb:${this.siteKey()}`, { side, ratio });
  }

  dismissCoach(): void {
    setState({ coachSeen: true });
    void storageSet("coach.seen", true);
  }

  async setSitePref(patch: Partial<SitePref>, silent = false): Promise<void> {
    const site = this.siteKey();
    const next = await writeSitePref(site, patch);
    setState(state => ({
      hiddenOnSite: next.hideOrb,
      muteSelection: next.muteSelection,
      selection: next.muteSelection ? null : state.selection,
    }));
    if (silent) return;
    if (next.hideOrb && next.muteSelection) {
      showToast(actionsTranslator.t("toast.siteDndOn", { site }));
    } else if (!next.hideOrb && !next.muteSelection) {
      showToast(actionsTranslator.t("toast.siteDndOff", { site }));
    } else if (patch.hideOrb === true) {
      showToast(actionsTranslator.t("toast.hidden", { site }));
    } else if (patch.muteSelection === true) {
      showToast(actionsTranslator.t("toast.selectionMuted", { site }));
    }
  }

  async toggleSiteDnd(): Promise<void> {
    const { hiddenOnSite, muteSelection } = getState();
    const enable = !(hiddenOnSite && muteSelection);
    await this.setSitePref({ hideOrb: enable, muteSelection: enable });
  }

  async setReadingPrefs(patch: Partial<ReadingPrefs>): Promise<void> {
    const next = await writeReadingPrefs(patch);
    setState({ readingPrefs: next });
  }

  hideOnSite(): void {
    setState({ panelOpen: false });
    void this.setSitePref({ hideOrb: true });
  }

  /** 在伴读库里打开本页 */
  openLibrary(): void {
    void this.bridge.call("library.open", { page: pageKeyOf(this.url) });
  }

  private async loadPage(): Promise<void> {
    const key = pageKeyOf(this.url);
    const items = await this.bridge.call("annotations.load", { url: key }).catch(() => []);
    if (key !== pageKeyOf(this.url)) return;
    this.annotations.replaceAll(items);
    this.revealHashTarget();
  }

  /** 从 Tau 打开网页划线：URL 带 #tau-hl=<id> 时滚到那一条 */
  private revealHashTarget(): void {
    const id = new URLSearchParams(location.hash.slice(1)).get(WEB_HIGHLIGHT_HASH);
    if (id) {
      const url = location.href;
      setTimeout(() => {
        if (location.href === url) this.annotations.scrollTo(id);
      }, 300);
    }
  }

  private async onReady(): Promise<void> {
    // 离线期间本机的标注已由后台补发；这里以 Tau 为准重新载入
    await this.loadPage();
    if (getState().panelOpen) {
      void this.chat.load();
      if (getState().clip.open) void this.clip.loadTargets();
      else void this.clip.refreshArchivesSilently();
    }
  }

  private onUrlChange(): void {
    if (pageKeyOf(location.href) === pageKeyOf(this.url)) {
      const changed = this.url !== location.href;
      this.url = location.href;
      if (changed) this.revealHashTarget();
      return;
    }
    this.url = location.href;
    setState({ pageUrl: this.url, annotations: [], unlocated: [], handoffView: null });
    this.bridge.setPage(this.url, document.title);
    this.chat.setPage(this.url);
    this.clip.setPage(this.url);
    setState({ selection: null, bubble: null, editingNoteId: null, pinnedNoteId: null });
    void this.loadPage().then(() => {
      if (getState().panelOpen) {
        void this.chat.load();
        void this.clip.refreshArchivesSilently();
      }
    });
  }

  private observe(): void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(records => {
      if (records.every(record => this.host.contains(record.target))) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        this.chat.invalidateContent();
        this.annotations.relocate();
      }, MUTATION_DEBOUNCE_MS);
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    const metadataSnapshot = () => JSON.stringify([document.title, findAcademicPdfMeta(document)]);
    let metadata = metadataSnapshot();
    const metadataObserver = new MutationObserver(() => {
      const next = metadataSnapshot();
      if (metadata === next) return;
      metadata = next;
      this.bridge.setPage(this.url, document.title);
      setState(state => ({ layoutVersion: state.layoutVersion + 1 }));
    });
    if (document.head)
      metadataObserver.observe(document.head, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["name", "content"],
      });
    this.disposers.push(() => metadataObserver.disconnect());

    const poll = setInterval(() => {
      if (location.href !== this.url) this.onUrlChange();
    }, URL_POLL_MS);

    let frame = 0;
    const relayout = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        setState(state => ({ layoutVersion: state.layoutVersion + 1 }));
        this.refreshSelectionRect();
      });
    };
    addEventListener("scroll", relayout, { passive: true, capture: true });
    addEventListener("resize", relayout);

    const onPointerUp = (event: MouseEvent) => {
      if (event.composedPath().includes(this.host)) return;
      setTimeout(() => this.onPagePointerUp(event), 0);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.composedPath().includes(this.host)) return;
      if (event.shiftKey || event.key.startsWith("Arrow"))
        setTimeout(() => this.captureSelection(), 0);
    };
    const onShortcutKeyDown = (event: KeyboardEvent) => this.onSelectionShortcut(event);
    const onStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string
    ) => {
      if (area !== "local") return;
      const site = this.siteKey();
      const sKey = sitePrefKey(site);
      const lKey = legacyHiddenKey(site);
      if (sKey in changes || lKey in changes) {
        const nextPref = parseSitePref(changes[sKey]?.newValue, changes[lKey]?.newValue);
        if (sKey in changes) {
          setState(state => ({
            hiddenOnSite: nextPref.hideOrb,
            muteSelection: nextPref.muteSelection,
            selection: nextPref.muteSelection ? null : state.selection,
          }));
        } else {
          void readSitePref(site).then(pref =>
            setState(state => ({
              hiddenOnSite: pref.hideOrb,
              muteSelection: pref.muteSelection,
              selection: pref.muteSelection ? null : state.selection,
            }))
          );
        }
      }
      if (READING_PREFS_KEY in changes) {
        setState({ readingPrefs: parseReadingPrefs(changes[READING_PREFS_KEY]?.newValue) });
      }
    };
    document.addEventListener("mouseup", onPointerUp);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("keydown", onShortcutKeyDown, true);
    chrome.storage?.onChanged?.addListener(onStorageChange);

    this.disposers.push(
      () => observer.disconnect(),
      () => clearInterval(poll),
      () => removeEventListener("scroll", relayout, { capture: true }),
      () => removeEventListener("resize", relayout),
      () => document.removeEventListener("mouseup", onPointerUp),
      () => document.removeEventListener("keyup", onKeyUp),
      () => document.removeEventListener("keydown", onShortcutKeyDown, true),
      () => chrome.storage?.onChanged?.removeListener(onStorageChange)
    );
  }

  // ———————— 选区 ————————

  private onSelectionShortcut(event: KeyboardEvent): void {
    const { selection, readingPrefs, editingNoteId } = getState();
    if (!selection || !readingPrefs.selectionShortcuts || editingNoteId) return;
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.shiftKey ||
      event.isComposing ||
      event.repeat
    )
      return;
    if (
      event.composedPath().includes(this.host) ||
      isEditable(event.target as Node | null) ||
      event.composedPath().some(node => node instanceof Node && isEditable(node))
    ) {
      return;
    }
    const key = event.key.toLowerCase();
    if (key >= "1" && key <= "5") {
      const color = HIGHLIGHT_COLORS[Number(key) - 1];
      if (!color) return;
      event.preventDefault();
      event.stopPropagation();
      this.highlight(color);
      return;
    }
    if (key === "n") {
      event.preventDefault();
      event.stopPropagation();
      this.annotate();
      return;
    }
    if (key === "q") {
      event.preventDefault();
      event.stopPropagation();
      if (selection.annotationId) {
        this.excerptAnnotation(selection.annotationId);
        this.clearSelection();
      } else {
        this.excerpt();
      }
      return;
    }
    if (key === "a") {
      event.preventDefault();
      event.stopPropagation();
      void this.quickAsk("free");
      return;
    }
    if (key === "c" && selection.annotationId) {
      event.preventDefault();
      event.stopPropagation();
      const id = selection.annotationId;
      this.clearSelection();
      void this.annotationToCard(id);
      return;
    }
    if ((event.key === "Backspace" || event.key === "Delete") && selection.annotationId) {
      event.preventDefault();
      event.stopPropagation();
      this.removeAnnotation(selection.annotationId);
      this.clearSelection();
    }
  }

  private onPagePointerUp(event: MouseEvent): void {
    if (getState().muteSelection) {
      if (getState().selection) setState({ selection: null });
      return;
    }
    if (this.captureSelection()) return;
    const id = this.annotations.hitTest(event.clientX, event.clientY);
    if (id) this.selectAnnotation(id);
    else if (getState().selection) setState({ selection: null });
  }

  /** 页面上有非空选区就显示工具条；返回是否有选区 */
  private captureSelection(): boolean {
    if (getState().muteSelection) return false;
    const selection = getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return false;
    const range = selection.getRangeAt(0);
    if (
      this.host.contains(range.commonAncestorContainer) ||
      isEditable(range.commonAncestorContainer)
    )
      return false;
    const text = selection.toString().trim();
    if (!text) return false;
    this.selectionRange = range.cloneRange();
    setState({
      selection: {
        rect: toRect(range.getBoundingClientRect()),
        text,
        annotationId: null,
        block: this.blockOf(range),
      },
      bubble: null,
    });
    if (!getState().coachSeen) this.dismissCoach();
    return true;
  }

  private selectAnnotation(id: string): void {
    const range = this.annotations.rangeOf(id);
    const item = getState().annotations.find(annotation => annotation.id === id);
    if (!range || !item) return;
    this.selectionRange = range;
    setState({
      selection: {
        rect: toRect(range.getBoundingClientRect()),
        text: item.text,
        annotationId: id,
        block: this.blockOf(range),
      },
    });
  }

  private refreshSelectionRect(): void {
    const { selection } = getState();
    if (!selection || !this.selectionRange) return;
    setState({
      selection: { ...selection, rect: toRect(this.selectionRange.getBoundingClientRect()) },
    });
  }

  private blockOf(range: Range): number | null {
    const node = range.startContainer;
    const element = node instanceof Element ? node : node.parentElement;
    const block = this.chat.content().blocks.find(item => item.element.contains(element));
    return block?.index ?? null;
  }

  clearSelection(): void {
    this.selectionRange = null;
    getSelection()?.removeAllRanges();
    setState({ selection: null });
  }

  private currentQuote(): QuoteContext | null {
    const { selection } = getState();
    return selection ? { text: selection.text, block: selection.block } : null;
  }

  // ———————— 标注动作 ————————

  highlight(color: HighlightColor): void {
    const { selection } = getState();
    if (!selection) return;
    if (selection.annotationId) {
      this.annotations.update(selection.annotationId, { color });
      setState({ selection: null });
      return;
    }
    if (!this.selectionRange) return;
    const created = this.annotations.create(this.selectionRange, color);
    if (!created) showToast(actionsTranslator.t("toast.cannotAnnotate"));
    this.clearSelection();
  }

  /** 批注：新选区先以黄色高亮，再打开批注编辑 */
  annotate(): void {
    const { selection } = getState();
    if (!selection) return;
    let id = selection.annotationId;
    if (!id && this.selectionRange)
      id = this.annotations.create(this.selectionRange, "yellow")?.id ?? null;
    this.clearSelection();
    if (id) setState({ editingNoteId: id, pinnedNoteId: null });
  }

  saveNoteOf(id: string, note: string): void {
    this.annotations.update(id, { note: note.trim() });
    setState({ editingNoteId: null });
    if (note.trim()) showToast(actionsTranslator.t("toast.annotationSaved"));
  }

  removeAnnotation(id: string): void {
    this.annotations.remove(id);
    showToast(actionsTranslator.t("toast.annotationDeleted"));
  }

  locateAnnotation(id: string): void {
    this.annotations.scrollTo(id);
  }

  openCard(cardId: number, connectionId?: string): void {
    void this.bridge
      .rpc(COMPANION_METHODS.noteOpen, { cardId, connectionId })
      .then(() => showToast(actionsTranslator.t("toast.cardOpened")))
      .catch(error =>
        showToast(
          error instanceof Error && getState().status.state === "ready"
            ? error.message
            : actionsTranslator.t("toast.openFailed")
        )
      );
  }

  async annotationToCard(id: string): Promise<void> {
    const { status } = getState();
    if (status.state !== "ready") {
      showToast(actionsTranslator.t("toast.toCardOffline"));
      return;
    }
    if (!hostSupportsMethod(status, COMPANION_METHODS.annotationsToCard)) {
      showToast(actionsTranslator.t("toast.toCardUnsupported"));
      return;
    }
    const item = getState().annotations.find(annotation => annotation.id === id);
    if (!item || getState().converting.includes(id)) return;
    const url = pageKeyOf(this.url);
    setState(state => ({ converting: [...state.converting, id] }));
    try {
      const { cardId, connectionId } = await this.bridge.rpc<AnnotationToCardResult>(
        COMPANION_METHODS.annotationsToCard,
        {
          url,
          connectionId: item.connectionId,
          title: document.title,
          annotationId: item.id,
          text: item.text,
          note: item.note,
        }
      );
      if (url !== pageKeyOf(this.url)) return;
      showToast(actionsTranslator.t("toast.toCardDone"), {
        label: `${actionsTranslator.t("toast.openInTau")} ↗`,
        onClick: () => this.openCard(cardId, connectionId),
      });
    } catch (error) {
      showToast(
        isUnsupportedMethodError(error)
          ? actionsTranslator.t("toast.toCardUnsupported")
          : error instanceof Error && error.message
            ? error.message
            : actionsTranslator.t("toast.toCardFailed")
      );
    } finally {
      setState(state => ({ converting: state.converting.filter(item => item !== id) }));
    }
  }

  private extractContextText(range: Range | null, fallbackText: string): string {
    if (!range) return fallbackText;
    const node = range.startContainer;
    const el = node instanceof Element ? node : node.parentElement;
    const block = this.chat.content().blocks.find(item => item.element.contains(el));
    const blockText = block?.element.textContent?.replace(/\s+/g, " ").trim();
    if (blockText && blockText.includes(fallbackText) && blockText.length <= 420) {
      return blockText;
    }
    const container = el?.closest("p, li, blockquote, dd, td, article, section, div");
    const containerText = container?.textContent?.replace(/\s+/g, " ").trim();
    if (containerText && containerText.includes(fallbackText)) {
      if (containerText.length <= 420) return containerText;
      const idx = containerText.indexOf(fallbackText);
      const start = Math.max(0, idx - 120);
      const end = Math.min(containerText.length, idx + fallbackText.length + 120);
      return containerText.slice(start, end).trim();
    }
    return fallbackText;
  }

  getLastFlashcardDeckId(): number | null {
    try {
      const raw = localStorage.getItem("tau-companion:last-flashcard-deck");
      const n = raw ? Number(raw) : NaN;
      return Number.isSafeInteger(n) && n > 0 ? n : null;
    } catch {
      return null;
    }
  }

  private saveLastFlashcardDeckId(deckId: number): void {
    try {
      localStorage.setItem("tau-companion:last-flashcard-deck", String(deckId));
    } catch {
      // ignore storage quota/privacy mode errors
    }
  }

  async listFlashcardDecks(): Promise<CompanionFlashcardDecksResult | null> {
    const { status } = getState();
    if (status.state !== "ready") return null;
    if (!hostSupportsMethod(status, COMPANION_METHODS.flashcardsDecks)) return null;
    try {
      const res = await this.bridge.rpc<CompanionFlashcardDecksResult>(
        COMPANION_METHODS.flashcardsDecks,
        {}
      );
      return res;
    } catch (error) {
      console.warn("[companion] 闪卡卡组加载失败", error);
      showToast(actionsTranslator.t("toast.toFlashcardFailed"));
      return null;
    }
  }

  async selectionToFlashcard(opts: {
    connectionId: string;
    text: string;
    contextText?: string;
    deckId?: number;
    mode?: "cloze" | "qa" | "reversible";
    answer?: string;
  }): Promise<void> {
    const trimmed = opts.text.trim();
    if (!trimmed) return;
    const { status } = getState();
    if (status.state !== "ready") {
      showToast(actionsTranslator.t("toast.toFlashcardOffline"));
      return;
    }
    if (!hostSupportsMethod(status, COMPANION_METHODS.flashcardsCreate)) {
      showToast(actionsTranslator.t("toast.toFlashcardUnsupported"));
      return;
    }
    const url = pageKeyOf(this.url);
    const contextText =
      opts.contextText?.trim() || this.extractContextText(this.selectionRange, trimmed);
    const deckId = opts.deckId ?? this.getLastFlashcardDeckId() ?? undefined;
    try {
      const result = await this.bridge.rpc<CompanionFlashcardCreateResult>(
        COMPANION_METHODS.flashcardsCreate,
        {
          connectionId: opts.connectionId,
          ...(deckId ? { deckId } : {}),
          mode: opts.mode ?? "cloze",
          text: trimmed,
          contextText,
          ...(opts.answer?.trim() ? { answer: opts.answer.trim() } : {}),
          url,
          title: document.title || url,
        }
      );
      if (url !== pageKeyOf(this.url)) return;
      if (result.deckId) this.saveLastFlashcardDeckId(result.deckId);
      showToast(
        result.createdCount && result.createdCount > 1
          ? actionsTranslator.t("toast.toFlashcardDoneCount", {
              count: result.createdCount,
              deck: result.deckName,
            })
          : actionsTranslator.t("toast.toFlashcardDone", { deck: result.deckName })
      );
    } catch (error) {
      showToast(
        isUnsupportedMethodError(error)
          ? actionsTranslator.t("toast.toFlashcardUnsupported")
          : error instanceof Error && error.message
            ? error.message
            : actionsTranslator.t("toast.toFlashcardFailed")
      );
    }
  }

  async annotationToFlashcard(
    id: string,
    opts: {
      connectionId: string;
      deckId?: number;
      mode?: "cloze" | "qa" | "reversible";
      answer?: string;
    }
  ): Promise<void> {
    const item = getState().annotations.find(annotation => annotation.id === id);
    if (!item) return;
    const range = this.annotations.rangeOf(id);
    const anchorQuote = item.anchor?.quote
      ? `${item.anchor.quote.prefix}${item.anchor.quote.exact}${item.anchor.quote.suffix}`.trim()
      : "";
    const contextText =
      this.extractContextText(range ?? null, item.text) || anchorQuote || item.text;
    const answer = opts?.answer?.trim() || item.note?.trim() || undefined;
    await this.selectionToFlashcard({
      connectionId: opts.connectionId,
      text: item.text,
      contextText,
      deckId: opts?.deckId,
      mode: opts?.mode ?? "cloze",
      answer,
    });
  }

  excerptAnnotation(id: string): void {
    const item = getState().annotations.find(annotation => annotation.id === id);
    if (!item) return;
    const chunk = formatAnnotationExcerpt(item);
    if (!chunk) return;
    void this.appendToNote(chunk, actionsTranslator.t("toast.excerpted"));
  }

  async annotationsToNote(items: readonly WebAnnotation[]): Promise<void> {
    if (getState().appending) return;
    const url = pageKeyOf(this.url);
    const { count, markdown } = formatAnnotations(items);
    if (!count) return;
    setState({ appending: true });
    try {
      await this.bridge.call("note.append", { url, markdown });
      if (url === pageKeyOf(this.url)) {
        this.setTab("note");
        showToast(actionsTranslator.t("toast.batchToNote", { count }));
      }
    } catch {
      showToast(actionsTranslator.t("toast.appendFailed"));
    } finally {
      setState({ appending: false });
    }
  }

  async copyAnnotationsMarkdown(items: readonly WebAnnotation[]): Promise<void> {
    if (!items.length) return;
    try {
      await copyMarkdown(
        annotationsToMarkdown(
          { title: document.title || location.hostname, url: pageKeyOf(this.url) },
          items,
          actionsTranslator.t("source")
        )
      );
      showToast(actionsTranslator.t("toast.copiedMd", { count: items.length }));
    } catch {
      showToast(actionsTranslator.t("toast.copyFailed"));
    }
  }

  excerpt(): void {
    const quote = this.currentQuote();
    if (!quote) return;
    const source = quote.block ? `（第 ${quote.block} 段）` : "";
    void this.appendToNote(
      `> ${quote.text.replace(/\n/g, "\n> ")}\n> ${source}`.trimEnd(),
      actionsTranslator.t("toast.excerpted")
    );
    this.clearSelection();
  }

  copySelection(): void {
    const quote = this.currentQuote();
    if (quote)
      void navigator.clipboard
        .writeText(quote.text)
        .then(() => showToast(actionsTranslator.t("toast.copied")));
    this.clearSelection();
  }

  // ———————— 提问 ————————

  private ensureConnected(): boolean {
    const { state } = getState().status;
    if (state === "ready") return true;
    showToast(
      state === "pairing"
        ? actionsTranslator.t("toast.confirmConnection")
        : actionsTranslator.t("toast.offline")
    );
    this.openPanel("chat");
    return false;
  }

  /** 选区快答：解释 / 翻译在原处气泡回答，概括与自由提问进面板 */
  async quickAsk(kind: QuickKind | "free"): Promise<void> {
    const quote = this.currentQuote();
    const rect = getState().selection?.rect;
    this.bubbleRange = this.selectionRange?.cloneRange() ?? null;
    this.clearSelection();
    if (!quote || !this.ensureConnected()) return;
    if (kind === "free") {
      patchChat({ quote });
      this.openPanel("chat");
      return;
    }
    if (kind === "summarize") {
      this.openPanel("chat");
      await this.chat.ask(QUICK_REQUEST_LABELS[kind], { quote, quick: kind });
      return;
    }
    setState({ bubble: { kind, quote, rect: rect!, runId: null, text: "", status: "streaming" } });
    const runId = await this.chat.ask(QUICK_REQUEST_LABELS[kind], { quote, quick: kind });
    const { bubble, chat } = getState();
    if (bubble?.quote !== quote) return;
    setState({
      bubble: runId
        ? { ...bubble, runId }
        : { ...bubble, status: "error", error: chat.error ?? { kind: "ask-failed" } },
    });
  }

  closeBubble(): void {
    setState({ bubble: null });
  }

  /** 把快答的回答存成那段原文的批注 */
  bubbleToAnnotation(): void {
    const { bubble } = getState();
    if (!bubble || !this.bubbleRange) return;
    const created = this.annotations.create(this.bubbleRange, "purple", stripCites(bubble.text));
    this.bubbleRange = null;
    setState({ bubble: null });
    if (created) showToast(actionsTranslator.t("toast.asAnnotation"));
  }

  // ———————— 面板 ————————

  togglePanel(): void {
    if (getState().panelOpen) this.closePanel();
    else this.openPanel();
  }

  openPanel(tab?: PanelTab): void {
    setState(state => ({ panelOpen: true, tab: tab ?? state.tab }));
    this.dismissCoach();
    const { state } = getState().status;
    if (state === "unpaired" || state === "offline" || state === "revoked")
      void this.bridge.call("connect", undefined);
    void this.chat.load();
    void this.clip.refreshArchivesSilently();
  }

  openClip(): void {
    setState({ panelOpen: true, handoffView: null });
    patchClip({ open: true });
    this.dismissCoach();
    const { state } = getState().status;
    if (state === "unpaired" || state === "offline" || state === "revoked")
      void this.bridge.call("connect", undefined);
    void this.clip.loadTargets();
  }

  closeClip(): void {
    patchClip({ open: false, picking: false });
  }

  openPdfHandoff(): void {
    patchClip({ open: false, picking: false });
    setState({ panelOpen: true, handoffView: "pdf" });
    this.dismissCoach();
    const { state } = getState().status;
    if (state === "unpaired" || state === "offline" || state === "revoked")
      void this.bridge.call("connect", undefined);
  }

  openVideoHandoff(): void {
    const url = this.url;
    void Promise.resolve(this.noteFlusher?.())
      .then(() => {
        if (url !== this.url) return;
        patchClip({ open: false, picking: false });
        setState({ panelOpen: true, handoffView: "video" });
        this.dismissCoach();
        const { state } = getState().status;
        if (state === "unpaired" || state === "offline" || state === "revoked")
          void this.bridge.call("connect", undefined);
      })
      .catch(error => {
        console.warn("[browser-companion] 同步页面笔记失败", error);
        showToast(actionsTranslator.t("toast.appendFailed"));
      });
  }

  // ———————— 正文图片与多页对比 ————————

  async askImage(src: string, alt: string): Promise<void> {
    const trimmed = src.trim();
    if (!trimmed) return;
    const { status } = getState();
    if (status.state === "ready" && !hostSupportsCapability(status, "chat.images")) {
      showToast(actionsTranslator.t("toast.imageAskUnsupported"));
      return;
    }
    const requestId = ++this.imageRequestId;
    const contextVersion = this.chat.contextVersion;
    const isCurrent = () =>
      requestId === this.imageRequestId && contextVersion === this.chat.contextVersion;
    try {
      let dataUrl: string;
      let mimeType: string;
      let bytes: number;
      if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(trimmed)) {
        const mimeMatch = /^data:(image\/[^;]+);base64,(.+)$/i.exec(trimmed);
        if (!mimeMatch) throw new Error("图片数据无效");
        mimeType =
          mimeMatch[1].toLowerCase() === "image/jpg" ? "image/jpeg" : mimeMatch[1].toLowerCase();
        dataUrl = trimmed;
        bytes = Math.floor((mimeMatch[2].length * 3) / 4);
      } else {
        const fetched = await this.bridge.call("image.fetch", { url: trimmed });
        dataUrl = fetched.dataUrl;
        mimeType = fetched.mimeType;
        bytes = fetched.bytes;
      }
      if (!isCurrent()) return;
      patchChat({
        attachedImage: {
          dataUrl,
          mimeType,
          alt: alt.trim(),
          url: trimmed,
          bytes,
        },
      });
      this.openPanel("chat");
    } catch (error) {
      if (!isCurrent()) return;
      showToast(
        error instanceof Error && error.message
          ? error.message
          : actionsTranslator.t("toast.imageFetchFailed")
      );
    }
  }

  excerptImage(src: string, alt: string): void {
    const trimmed = src.trim();
    if (!trimmed || !/^https?:\/\//i.test(trimmed)) {
      showToast(actionsTranslator.t("toast.imageExcerptUnsupported"));
      return;
    }
    const cleanAlt = alt.replace(/[\r\n[\]]+/g, " ").trim() || "image";
    void this.appendToNote(
      `![${cleanAlt}](${trimmed})`,
      actionsTranslator.t("toast.imageExcerpted")
    );
  }

  listOpenPages(): Promise<OpenPageOption[]> {
    return this.bridge.call("pages.listOpen", { excludeUrl: this.url });
  }

  readPageExcerpt(
    url: string,
    maxChars = 6000
  ): Promise<{ url: string; title: string; text: string }> {
    return this.bridge.call("pages.readExcerpt", { url, maxChars });
  }

  closeHandoff(): void {
    setState({ handoffView: null });
  }

  callRpc<T>(method: string, params?: unknown): Promise<T> {
    return this.bridge.call("rpc", { method, params }) as Promise<T>;
  }

  pdfImportState(url: string) {
    return this.bridge.call("pdf.importState", { url });
  }

  closePanel(): void {
    patchClip({ picking: false });
    setState({ panelOpen: false, handoffView: null });
  }

  setTab(tab: PanelTab): void {
    setState({ tab });
  }

  retryConnect(): void {
    void this.bridge
      .call("connect", undefined)
      .catch(() => showToast(actionsTranslator.t("toast.connectFailed")));
  }

  openTau(): void {
    // 保留点击手势，避免异步消息返回后浏览器拦截外部协议。
    window.location.assign(BROWSER_COMPANION_DEEP_LINK);
    void this.bridge
      .call("connect.after-launch", undefined)
      .catch(() => showToast(actionsTranslator.t("toast.launchFailed")));
  }

  scrollToBlock(index: number): void {
    const block = this.chat.content().blocks.find(item => item.index === index);
    if (!block) return;
    block.element.scrollIntoView({ behavior: "smooth", block: "center" });
    const range = document.createRange();
    range.selectNodeContents(block.element);
    this.annotations.pulse(range);
  }

  // ———————— 页面笔记 ————————

  /**
   * 追加到页面笔记：草稿由笔记页（编辑器）独占写入，这里只往待追加队列放 Markdown，
   * 笔记页转换成编辑器节点后接到末尾（笔记页没打开时，下次打开再并入）。
   */
  async appendToNote(
    markdown: string,
    success = actionsTranslator.t("toast.noteSaved")
  ): Promise<void> {
    if (!markdown.trim()) return;
    try {
      await this.bridge.call("note.append", { url: pageKeyOf(this.url), markdown });
      showToast(success);
    } catch {
      showToast(actionsTranslator.t("toast.appendFailed"));
    }
  }

  /** 笔记页地址（扩展页面，带当前网页与标题） */
  noteUrl(pageUrl: string): string {
    const query = new URLSearchParams({ url: pageKeyOf(pageUrl), title: document.title });
    return `${chrome.runtime.getURL("/note.html")}?${query}`;
  }

  // ———————— 页面工具（Tau 反向请求） ————————

  private async runPageTool(name: string, args: unknown): Promise<string> {
    const value = (args ?? {}) as { from?: number; to?: number; maxChars?: number };
    if (name === "read_page") {
      const from = Number(value.from) || 1;
      const to = Math.min(Number(value.to) || from + 39, from + 39);
      return readBlocks(this.chat.content(), from, to);
    }
    if (name === "read_excerpt") {
      const maxChars = Math.max(500, Math.min(Number(value.maxChars) || 6000, 32_000));
      return pageAsPrompt(this.chat.content(), maxChars);
    }
    if (name === "get_annotations") {
      const items = getState().annotations;
      if (!items.length) return "用户还没有在本页做标注。";
      return items
        .map(item => `- 「${item.text}」${item.note ? `　批注：${item.note}` : ""}`)
        .join("\n");
    }
    throw new Error(`未知的页面工具：${name}`);
  }
}

/** 存批注时去掉回答里的 [n] 段落引用 */
export const stripCites = (text: string) => text.replace(/\s*\[\d{1,3}\]/g, "").trim();
