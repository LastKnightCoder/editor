// flashcard-blank 行内节点的编辑态渲染：填空胶囊 + ✎ 配置入口（BottomSheet，
// 内置返回手势拦截）。配置写回 Slate 节点按 blankId 全树定位，不依赖选区。

import { flashcardTranslator, useFlashcardI18n } from "../i18n";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { InlineChromiumBugfix } from "@tau/editor";
import { useClozeReviewContext } from "@tau/shared/flashcard-cloze-context";
import { judgeClozeBlank } from "@tau/shared/flashcard-cloze";
import type { RenderElementProps } from "slate-react";
import { useSlateStatic } from "slate-react";
import { Editor, Transforms } from "slate";
import { BottomSheet } from "../../../components/BottomSheet";
import { isBlankElement, type FlashcardBlankElement } from "./flashcardBlankTransforms";

const inputClass = "input-base w-full px-3.5 py-2.5 font-semibold placeholder:font-medium";

function MobileClozeBlankInput({
  value,
  placeholder,
  onChange,
}: {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  const measureRef = useRef<HTMLSpanElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    if (measureRef.current) setWidth(measureRef.current.offsetWidth);
  }, [value, placeholder]);
  const sharedFont: CSSProperties = {
    fontFamily: "inherit",
    fontSize: "inherit",
    fontWeight: 700,
  };
  return (
    <span className="inline-block align-baseline">
      <span
        ref={measureRef}
        aria-hidden
        style={{
          ...sharedFont,
          position: "absolute",
          visibility: "hidden",
          whiteSpace: "pre",
          pointerEvents: "none",
        }}
      >
        {value || placeholder}
      </span>
      <input
        data-cloze-input
        value={value}
        placeholder={placeholder}
        onClick={event => event.stopPropagation()}
        onChange={event => onChange(event.target.value)}
        autoComplete="off"
        style={{
          ...sharedFont,
          display: "inline-block",
          width: width > 0 ? `${width + 14}px` : "4.5ch",
          maxWidth: "70vw",
          border: "none",
          borderBottom: "2px solid var(--tau-accent)",
          background: "transparent",
          color: "var(--tau-accent)",
          textAlign: "center",
          outline: "none",
          padding: "0 4px 1px",
          borderRadius: 0,
        }}
      />
    </span>
  );
}

export function FlashcardBlankInline({
  attributes,
  children,
  element,
}: {
  attributes: RenderElementProps["attributes"];
  children: React.ReactNode;
  element: FlashcardBlankElement;
}) {
  useFlashcardI18n();
  const [configOpen, setConfigOpen] = useState(false);
  const reviewCtx = useClozeReviewContext();

  if (reviewCtx) {
    const blankGroup = element.group ?? 1;
    const isActiveBlank = reviewCtx.activeGroup == null || blankGroup === reviewCtx.activeGroup;
    if (!isActiveBlank) {
      return (
        <span {...attributes} style={{ display: "inline", verticalAlign: "baseline" }}>
          <span style={{ display: "none" }}>{children}</span>
          <span contentEditable={false} className="text-ink-1 font-bold">
            {element.answer}
          </span>
        </span>
      );
    }

    const value = reviewCtx.values[element.blankId] ?? "";
    const tapped = Boolean(reviewCtx.tappedBlanks?.[element.blankId]);
    let control: React.ReactNode;

    if (!reviewCtx.revealed) {
      if (reviewCtx.mode === "reveal") {
        const prefix = reviewCtx.activeGroup != null ? `c${blankGroup} · ` : "";
        control = (
          <button
            type="button"
            onClick={event => {
              event.stopPropagation();
              reviewCtx.onToggleTap?.(element.blankId);
            }}
            style={{
              display: "inline-flex",
              alignItems: "center",
              padding: "1px 10px",
              margin: "0 2px",
              borderRadius: 8,
              fontWeight: 700,
              lineHeight: 1.5,
              border: tapped ? "1.5px dashed var(--tau-tag-1)" : "1.5px dashed var(--tau-accent)",
              background: tapped ? "var(--tau-tag-1-soft)" : "var(--tau-accent-soft)",
              color: tapped ? "var(--tau-tag-1)" : "var(--tau-accent)",
            }}
          >
            {tapped ? element.answer : `[ ${prefix}${element.placeholder || "···"} ]`}
          </button>
        );
      } else {
        control = (
          <MobileClozeBlankInput
            value={value}
            placeholder={element.placeholder || flashcardTranslator.t("ui.cloze")}
            onChange={next => reviewCtx.onChange(element.blankId, next)}
          />
        );
      }
    } else if (reviewCtx.mode === "reveal") {
      control = (
        <span
          style={{
            display: "inline-block",
            padding: "0 8px 1px",
            margin: "0 2px",
            borderRadius: 8,
            border: "1.5px dashed var(--tau-tag-1)",
            fontWeight: 700,
            lineHeight: 1.5,
            background: "var(--tau-tag-1-soft)",
            color: "var(--tau-tag-1)",
          }}
        >
          {element.answer}
        </span>
      );
    } else {
      const verdict = reviewCtx.judge
        ? reviewCtx.judge(element.blankId, element.answer, element.alternativeAnswers)
        : judgeClozeBlank(element, value, { fuzzy: reviewCtx.fuzzy });
      if (verdict === "exact") {
        control = (
          <span
            style={{
              display: "inline-block",
              padding: "0 8px 1px",
              margin: "0 2px",
              borderRadius: 8,
              border: "1.5px dashed var(--tau-tag-1)",
              fontWeight: 700,
              lineHeight: 1.5,
              background: "var(--tau-tag-1-soft)",
              color: "var(--tau-tag-1)",
            }}
          >
            {value.trim() || element.answer}
          </span>
        );
      } else if (verdict === "fuzzy") {
        control = (
          <span
            style={{
              display: "inline-flex",
              alignItems: "baseline",
              gap: 4,
              padding: "0 8px 1px",
              margin: "0 2px",
              borderRadius: 8,
              border: "1.5px dashed var(--tau-tag-4)",
              fontWeight: 700,
              lineHeight: 1.5,
              background: "var(--tau-tag-4-soft)",
              color: "var(--tau-tag-4)",
            }}
          >
            <span>{value.trim()}</span>
            <span style={{ fontSize: "0.82em", opacity: 0.85 }}>({element.answer})</span>
          </span>
        );
      } else {
        control = (
          <>
            {value.trim() ? (
              <span
                style={{
                  display: "inline-block",
                  padding: "0 8px 1px",
                  margin: "0 2px",
                  borderRadius: 8,
                  fontWeight: 700,
                  lineHeight: 1.5,
                  textDecoration: "line-through",
                  background: "var(--tau-tag-5-soft)",
                  color: "var(--tau-danger)",
                }}
              >
                {value.trim()}
              </span>
            ) : null}
            <span
              style={{
                display: "inline-block",
                padding: "0 8px 1px",
                margin: "0 2px",
                borderRadius: 8,
                border: "1.5px dashed var(--tau-tag-1)",
                fontWeight: 700,
                lineHeight: 1.5,
                background: "var(--tau-tag-1-soft)",
                color: "var(--tau-tag-1)",
              }}
            >
              {element.answer}
            </span>
          </>
        );
      }
    }

    return (
      <span {...attributes} style={{ display: "inline", verticalAlign: "baseline" }}>
        <span style={{ display: "none" }}>{children}</span>
        <span contentEditable={false} style={{ display: "inline" }}>
          {control}
        </span>
      </span>
    );
  }

  return (
    <span
      {...attributes}
      style={{
        background: "var(--tau-accent-soft)",
        color: "var(--tau-accent)",
        border: "1.5px dashed var(--tau-accent)",
        borderRadius: 8,
        padding: "1px 8px",
        margin: "0 2px",
        fontWeight: 700,
        lineHeight: "inherit",
        verticalAlign: "baseline",
      }}
    >
      <span
        contentEditable={false}
        style={{ marginRight: 4, fontSize: 10, opacity: 0.72, fontWeight: 800, userSelect: "none" }}
      >
        c{element.group ?? 1}
      </span>
      <InlineChromiumBugfix />
      {children}
      <InlineChromiumBugfix />
      <span
        contentEditable={false}
        onClick={() => setConfigOpen(true)}
        style={{ marginLeft: 5, fontSize: 11, opacity: 0.65, userSelect: "none" }}
        title={flashcardTranslator.t("ui.configureBlank")}
      >
        ✎
      </span>
      {element.placeholder ? (
        <span
          contentEditable={false}
          style={{
            marginLeft: 4,
            fontSize: 10,
            opacity: 0.6,
            fontStyle: "italic",
            fontWeight: 400,
          }}
        >
          {element.placeholder}
        </span>
      ) : null}
      <BlankConfigSheet element={element} open={configOpen} onClose={() => setConfigOpen(false)} />
    </span>
  );
}

/** 填空配置：答案/备选答案/提示文本，写回 Slate 节点（答案必填，按钮禁用态兜底） */
function BlankConfigSheet({
  element,
  open,
  onClose,
}: {
  element: FlashcardBlankElement;
  open: boolean;
  onClose: () => void;
}) {
  useFlashcardI18n();
  const editor = useSlateStatic();
  const [placeholder, setPlaceholder] = useState(element.placeholder);
  const [answer, setAnswer] = useState(element.answer);
  const [group, setGroup] = useState(element.group ?? 1);
  const [alternatives, setAlternatives] = useState<string[]>(element.alternativeAnswers ?? []);

  // 每次打开重置为节点当前值，取消后再开不残留上次草稿
  useEffect(() => {
    if (open) {
      setPlaceholder(element.placeholder);
      setAnswer(element.answer);
      setGroup(element.group ?? 1);
      setAlternatives(element.alternativeAnswers ?? []);
    }
  }, [open, element]);

  const save = () => {
    const trimmedAnswer = answer.trim();
    if (!trimmedAnswer) return;
    const [entry] = Editor.nodes(editor, {
      at: [],
      match: node => isBlankElement(node) && node.blankId === element.blankId,
    });
    if (!entry) {
      onClose();
      return;
    }
    Transforms.setNodes(
      editor,
      {
        placeholder: placeholder.trim(),
        answer: trimmedAnswer,
        group,
        alternativeAnswers: alternatives.map(item => item.trim()).filter(Boolean),
      } as Partial<FlashcardBlankElement>,
      { at: entry[1] }
    );
    onClose();
  };

  return (
    <BottomSheet open={open} title={flashcardTranslator.t("ui.configureBlank")} onClose={onClose}>
      <div className="flex flex-col gap-3.5 pb-2">
        <div>
          <div className="text-ink-2 mb-1.5 text-[12px] font-extrabold">
            {flashcardTranslator.t("blank.groupLabel")}
          </div>
          <div className="grid grid-cols-6 gap-1.5">
            {[1, 2, 3, 4, 5, 6].map(g => (
              <button
                key={g}
                type="button"
                onClick={() => setGroup(g)}
                className={`rounded-[10px] border py-1.5 text-[12px] font-extrabold transition-colors ${
                  group === g
                    ? "border-accent bg-accent-soft text-accent"
                    : "border-line-1 bg-surface text-ink-2"
                }`}
              >
                c{g}
              </button>
            ))}
          </div>
        </div>
        <div>
          <div className="text-ink-2 mb-1.5 text-[12px] font-extrabold">
            {flashcardTranslator.t("ui.correctAnswer")}
          </div>
          <input
            value={answer}
            onChange={event => setAnswer(event.target.value)}
            placeholder={flashcardTranslator.t("ui.answerToEnterDuringReview")}
            className={inputClass}
          />
        </div>
        <div>
          <div className="text-ink-2 mb-1.5 text-[12px] font-extrabold">
            {flashcardTranslator.t("ui.alternativeAnswersOptional")}
          </div>
          <div className="flex flex-col gap-2">
            {alternatives.map((alternative, index) => (
              <div key={index} className="flex items-center gap-2">
                <input
                  value={alternative}
                  onChange={event =>
                    setAlternatives(prev =>
                      prev.map((item, i) => (i === index ? event.target.value : item))
                    )
                  }
                  placeholder={flashcardTranslator.t("blank.alternative", { number: index + 1 })}
                  className={`${inputClass} flex-1`}
                />
                <button
                  type="button"
                  aria-label={flashcardTranslator.t("ui.removeAlternativeAnswer")}
                  onClick={() => setAlternatives(prev => prev.filter((_, i) => i !== index))}
                  className="text-ink-3 active:text-danger flex-none text-[15px] font-bold"
                >
                  ✕
                </button>
              </div>
            ))}
            {alternatives.length < 4 ? (
              <button
                type="button"
                onClick={() => setAlternatives(prev => [...prev, ""])}
                className="border-line-1 text-ink-2 active:bg-hover rounded-[14px] border-2 border-dashed py-2 text-[12.5px] font-extrabold"
              >
                {flashcardTranslator.t("ui.addAlternativeAnswer")}
              </button>
            ) : null}
          </div>
        </div>
        <div>
          <div className="text-ink-2 mb-1.5 text-[12px] font-extrabold">
            {flashcardTranslator.t("ui.placeholderOptional")}
          </div>
          <input
            value={placeholder}
            onChange={event => setPlaceholder(event.target.value)}
            placeholder={flashcardTranslator.t("ui.forExampleCountryPersonOrYear")}
            className={inputClass}
          />
          <div className="text-ink-3 mt-1.5 text-[11px] font-semibold">
            {flashcardTranslator.t("ui.shownAsAHintInsideTheBlankWhileAnswering")}
          </div>
        </div>
        <button
          type="button"
          disabled={!answer.trim()}
          onClick={save}
          className="bg-accent text-ink-inverse rounded-[16px] py-3 text-[14.5px] font-extrabold active:opacity-80 disabled:opacity-45"
        >
          {flashcardTranslator.t("ui.save")}
        </button>
      </div>
    </BottomSheet>
  );
}
