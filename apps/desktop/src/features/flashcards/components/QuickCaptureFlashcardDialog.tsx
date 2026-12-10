import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, FileText, Globe, Sparkles } from "lucide-react";
import { Button, Dialog, DialogBody, Input, Segmented, Select, Textarea, toast } from "@tau/ui";
import { expandFlashcardDraft } from "@tau/shared/flashcard-variants";
import { extractClozeGroupsFromNodes } from "@tau/shared/flashcard-cloze";
import { formatSourceAnchorLocation } from "@tau/shared/flashcard-source-anchor";
import { createFlashcards, listFlashcardDecks } from "@/commands/flashcard";
import { queryClient } from "@/queryClient";
import {
  closeQuickCaptureFlashcard,
  assertQuickCaptureFlashcardRequest,
  useQuickCaptureFlashcardRequest,
  type QuickCaptureFlashcardRequest,
} from "@/services/flashcard-quick-capture";
import { bindDatabaseCommands } from "@/services/command-context";
import { assertFlashcardDraft } from "../validateDraft";
import { extractPlainText, parseTextWithBlanks, textToDescendants } from "@/utils/flashcard";
import type { FlashcardDeck } from "@/types";
import { flattenDeckTree } from "../deckTree";
import { invalidateFlashcardViews } from "../queries";
import { flashcardsTranslator, useFlashcardsI18n } from "../i18n";

type QuickCardMode = "cloze" | "qa" | "reversible";

function buildInitialClozeText(contextText: string, selectedText: string): string {
  const ctx = contextText.trim();
  const sel = selectedText.trim();
  if (!ctx || ctx === sel) return `{{c1::${sel}}}`;
  const idx = ctx.indexOf(sel);
  if (idx >= 0) {
    return `${ctx.slice(0, idx)}{{c1::${sel}}}${ctx.slice(idx + sel.length)}`;
  }
  return `${ctx}\n{{c1::${sel}}}`;
}

export function QuickCaptureFlashcardDialog() {
  const request = useQuickCaptureFlashcardRequest();
  if (!request) return null;
  return <QuickCaptureFlashcardDialogInner request={request} />;
}

function QuickCaptureFlashcardDialogInner({ request }: { request: QuickCaptureFlashcardRequest }) {
  useFlashcardsI18n();
  const databaseName = request.scope.databaseName;
  const commands = useMemo(
    () => bindDatabaseCommands({ createFlashcards, listFlashcardDecks }, request.scope),
    [request]
  );
  const [decks, setDecks] = useState<FlashcardDeck[]>([]);

  useEffect(() => {
    let cancelled = false;
    void commands
      .listFlashcardDecks()
      .then(list => {
        if (!cancelled && Array.isArray(list)) setDecks(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [commands]);

  const deckOptions = useMemo(
    () =>
      flattenDeckTree(decks).map(item => ({
        value: String(item.deck.id),
        label: item.path,
      })),
    [decks]
  );

  const [deckId, setDeckId] = useState<string>("");
  const [mode, setMode] = useState<QuickCardMode>("cloze");
  const [promptText, setPromptText] = useState("");
  const [answerText, setAnswerText] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  useEffect(() => {
    if (!request) return;
    const initMode = request.defaultMode ?? "cloze";
    setMode(initMode);
    if (initMode === "cloze") {
      setPromptText(
        buildInitialClozeText(request.contextText ?? request.selectedText, request.selectedText)
      );
      setAnswerText(request.selectedText);
    } else {
      setPromptText(request.selectedText);
      setAnswerText(
        request.contextText && request.contextText !== request.selectedText
          ? request.contextText
          : ""
      );
    }
    if (request.defaultDeckId) {
      setDeckId(String(request.defaultDeckId));
    }
  }, [request]);

  useEffect(() => {
    if (!deckOptions.length) return;
    if (!deckId || !deckOptions.some(o => o.value === deckId)) {
      setDeckId(deckOptions[0].value);
    }
  }, [deckOptions, deckId]);

  const handleModeChange = (next: QuickCardMode) => {
    setMode(next);
    if (next === "cloze") {
      setPromptText(
        buildInitialClozeText(request.contextText ?? request.selectedText, request.selectedText)
      );
      setAnswerText(request.selectedText);
    } else if (mode === "cloze") {
      setPromptText(request.selectedText);
      setAnswerText(
        request.contextText && request.contextText !== request.selectedText
          ? request.contextText
          : ""
      );
    }
  };

  const detectedClozeGroups = useMemo(() => {
    if (mode !== "cloze" || !promptText.trim()) return [];
    const textWithBlank = /\{\{(?:c[1-6]::|blank:)/.test(promptText.trim())
      ? promptText.trim()
      : `{{c1::${promptText.trim()}}}`;
    return extractClozeGroupsFromNodes(parseTextWithBlanks(textWithBlank));
  }, [mode, promptText]);

  const handleSave = async () => {
    if (savingRef.current) return;
    const targetDeckId = Number(deckId);
    if (!Number.isSafeInteger(targetDeckId) || targetDeckId <= 0) {
      toast.error(flashcardsTranslator.t("ui.createADeckFirst"));
      return;
    }
    const trimmedPrompt = promptText.trim();
    if (!trimmedPrompt) return;
    if (mode !== "cloze" && !answerText.trim()) {
      toast.error(flashcardsTranslator.t("reversible.needsAnswer"));
      return;
    }

    savingRef.current = true;
    setSaving(true);
    try {
      assertQuickCaptureFlashcardRequest(request);
      const refs =
        request.contentId && request.contentId > 0
          ? [
              {
                refType: "content" as const,
                contentId: request.contentId,
                title: request.sourceAnchor.title,
              },
            ]
          : undefined;

      const textWithBlank = /\{\{(?:c[1-6]::|blank:)/.test(trimmedPrompt)
        ? trimmedPrompt
        : `{{c1::${trimmedPrompt}}}`;
      const input = {
        deckId: targetDeckId,
        type: mode === "cloze" ? ("cloze" as const) : ("qa" as const),
        prompt:
          mode === "cloze" ? parseTextWithBlanks(textWithBlank) : textToDescendants(trimmedPrompt),
        data: {
          ...(mode !== "cloze" ? { answer: answerText.trim() } : {}),
          sourceAnchor: request.sourceAnchor,
        },
        difficulty: "standard" as const,
        references: refs,
      };
      assertFlashcardDraft(input);
      const cards = await commands.createFlashcards(
        expandFlashcardDraft(input, {
          reversible: mode === "reversible",
          textToNodes: textToDescendants,
          plainText: extractPlainText,
        })
      );
      const splitGroupCount = mode === "cloze" ? cards.length : 0;
      assertQuickCaptureFlashcardRequest(request);

      void invalidateFlashcardViews(queryClient, databaseName);
      toast.success(
        splitGroupCount > 1
          ? flashcardsTranslator.t("blank.splitCreated", { count: splitGroupCount })
          : mode === "reversible"
            ? flashcardsTranslator.t("reversible.savedPair")
            : flashcardsTranslator.t("capture.saved")
      );
      closeQuickCaptureFlashcard();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : flashcardsTranslator.t("ui.couldNotSave")
      );
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const loc = formatSourceAnchorLocation(request.sourceAnchor);
  const AnchorIcon =
    request.sourceAnchor.kind === "web-url"
      ? Globe
      : request.sourceAnchor.kind === "material"
        ? BookOpen
        : FileText;

  return (
    <Dialog
      open
      onOpenChange={next => {
        if (!next && !saving) closeQuickCaptureFlashcard();
      }}
      title={flashcardsTranslator.t("capture.title")}
      icon={<Sparkles />}
      width={540}
      locked={saving}
      footer={
        <>
          <Button variant="secondary" onClick={closeQuickCaptureFlashcard} disabled={saving}>
            {flashcardsTranslator.t("ui.cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={() => void handleSave()}
            loading={saving}
            disabled={saving || deckOptions.length === 0}
          >
            {flashcardsTranslator.t("capture.saveToDeck")}
          </Button>
        </>
      }
    >
      <DialogBody>
        <div
          className="flex flex-col gap-3.5"
          onKeyDown={e => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleSave();
            }
          }}
        >
          <div className="bg-hover text-ink-2 flex items-center gap-2 rounded-[9px] px-3 py-2 text-[12px]">
            <AnchorIcon className="size-3.5 flex-none" strokeWidth={1.75} />
            <span className="text-ink-1 truncate font-medium">{request.sourceAnchor.title}</span>
            {loc && <span className="text-ink-3 flex-none">· {loc}</span>}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <div className="text-ink-2 mb-1.5 text-[12px] font-medium">
                {flashcardsTranslator.t("ui.deck")}
              </div>
              {deckOptions.length > 0 ? (
                <Select
                  value={deckId}
                  onValueChange={setDeckId}
                  options={deckOptions}
                  placeholder={flashcardsTranslator.t("ui.chooseDeck")}
                />
              ) : (
                <Input value={flashcardsTranslator.t("ui.createADeckFirst")} readOnly />
              )}
            </div>
            <div>
              <div className="text-ink-2 mb-1.5 text-[12px] font-medium">
                {flashcardsTranslator.t("ui.questionType")}
              </div>
              <Segmented
                size="sm"
                label={flashcardsTranslator.t("ui.questionType")}
                value={mode}
                onValueChange={v => handleModeChange(v as QuickCardMode)}
              >
                <Segmented.Item value="cloze" label={flashcardsTranslator.t("ui.cloze")} />
                <Segmented.Item value="qa" label={flashcardsTranslator.t("ui.questionAndAnswer")} />
                <Segmented.Item
                  value="reversible"
                  label={flashcardsTranslator.t("reversible.short")}
                />
              </Segmented>
            </div>
          </div>

          <div>
            <div className="text-ink-2 mb-1.5 text-[12px] font-medium">
              {mode === "cloze"
                ? flashcardsTranslator.t("blank.promptLabel")
                : flashcardsTranslator.t("ui.prompt")}
            </div>
            <Textarea
              value={promptText}
              onChange={e => setPromptText(e.target.value)}
              rows={3}
              className="text-[13.5px]"
            />
            {mode === "cloze" && detectedClozeGroups.length > 1 && (
              <div className="text-accent-text mt-1.5 text-[11.5px]">
                {flashcardsTranslator.t("capture.splitHint", {
                  count: detectedClozeGroups.length,
                  groups: detectedClozeGroups.map(g => `c${g}`).join(" / "),
                })}
              </div>
            )}
          </div>

          {mode !== "cloze" && (
            <div>
              <div className="text-ink-2 mb-1.5 text-[12px] font-medium">
                {flashcardsTranslator.t("ui.referenceAnswer")}
              </div>
              <Textarea
                value={answerText}
                onChange={e => setAnswerText(e.target.value)}
                rows={3}
                className="text-[13.5px]"
              />
            </div>
          )}
        </div>
      </DialogBody>
    </Dialog>
  );
}
