import { useState } from "react";
import { RenderElementProps } from "slate-react";
import { InlineChromiumBugfix } from "@tau/editor";
import { useClozeReviewContext } from "@tau/shared/flashcard-cloze-context";
import { judgeClozeBlank } from "@tau/shared/flashcard-cloze";
import type { FlashcardBlankElement } from "../types";
import { useFlashcardBlankI18n } from "../i18n";
import BlankConfigPopover from "./BlankConfigPopover";

interface FlashcardBlankProps {
  attributes: RenderElementProps["attributes"];
  children: React.ReactNode;
  element: FlashcardBlankElement;
}

const FlashcardBlank = ({ attributes, children, element }: FlashcardBlankProps) => {
  const [showConfig, setShowConfig] = useState(false);
  const reviewCtx = useClozeReviewContext();

  // 复习态：直接嵌入只读 <Editor /> 内，保留公式/代码块/列表/图片等完整节点渲染
  if (reviewCtx) {
    const blankGroup = element.group ?? 1;
    if (typeof reviewCtx.activeGroup === "number" && blankGroup !== reviewCtx.activeGroup) {
      return (
        <span {...attributes} className="inline align-baseline">
          <span style={{ display: "none" }}>{children}</span>
          <span contentEditable={false} className="text-ink-1 font-semibold">
            {element.answer}
          </span>
        </span>
      );
    }

    const value = reviewCtx.values[element.blankId] ?? "";
    const tapped = Boolean(reviewCtx.tappedBlanks?.[element.blankId]);

    const focusNext = (from: HTMLInputElement) => {
      const scope = from.closest("[data-cloze]") ?? document;
      const inputs = [...scope.querySelectorAll<HTMLInputElement>("input[data-cloze-input]")];
      const next = inputs[inputs.indexOf(from) + 1];
      if (next && !next.value) next.focus();
      else reviewCtx.onSubmit?.();
    };

    let control: React.ReactNode;
    if (!reviewCtx.revealed) {
      if (reviewCtx.mode === "reveal") {
        control = (
          <button
            type="button"
            onClick={() => reviewCtx.onToggleTap?.(element.blankId)}
            className={
              tapped
                ? "bg-ok-soft text-ok mx-[3px] inline-flex h-8 items-center rounded-[8px] px-2.5 align-[1px] text-[16px] font-semibold transition-colors"
                : "bg-accent-soft text-accent-text hover:bg-selected mx-[3px] inline-flex h-8 items-center rounded-[8px] px-2.5 align-[1px] text-[15px] font-medium transition-colors"
            }
          >
            {tapped ? element.answer : `[ ${element.placeholder || "···"} ]`}
          </button>
        );
      } else {
        control = (
          <input
            data-cloze-input
            value={value}
            placeholder={element.placeholder || undefined}
            onChange={e => reviewCtx.onChange(element.blankId, e.target.value)}
            onKeyDown={e => {
              if (e.key !== "Escape") e.stopPropagation();
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                focusNext(e.currentTarget);
              }
            }}
            autoComplete="off"
            style={{
              width: `${Math.max(4, Math.max(element.answer.length, element.placeholder?.length ?? 0) + 2)}em`,
            }}
            className="bg-surface border-line-1 text-accent-text focus:border-accent mx-[3px] inline-block h-8 max-w-full rounded-[8px] border px-2.5 text-center align-[1px] text-[16px] font-medium outline-none focus:shadow-[var(--tau-focus-ring)]"
          />
        );
      }
    } else if (reviewCtx.mode === "reveal") {
      control = (
        <span className="bg-ok-soft text-ok mx-[3px] inline-block rounded-[8px] px-2.5 text-[16px] leading-8 font-semibold">
          {element.answer}
        </span>
      );
    } else {
      const verdict = reviewCtx.judge
        ? reviewCtx.judge(element.blankId, element.answer, element.alternativeAnswers)
        : judgeClozeBlank(element, value, { fuzzy: reviewCtx.fuzzy });
      if (verdict === "exact") {
        control = (
          <span className="bg-ok-soft text-ok mx-[3px] inline-block rounded-[8px] px-2.5 text-[16px] leading-8 font-medium">
            {value.trim()}
          </span>
        );
      } else if (verdict === "fuzzy") {
        control = (
          <span
            title={element.answer}
            className="bg-warn-soft text-warn mx-[3px] inline-flex items-baseline gap-1.5 rounded-[8px] px-2.5 text-[16px] leading-8 font-medium"
          >
            <span>{value.trim()}</span>
            <span className="text-[12px] opacity-85">({element.answer})</span>
          </span>
        );
      } else {
        control = (
          <>
            {value.trim() && (
              <span className="bg-danger-soft text-danger mx-[3px] inline-block rounded-[8px] px-2.5 text-[16px] leading-8 font-medium line-through">
                {value.trim()}
              </span>
            )}
            <span className="text-ok mx-[3px] font-semibold">{element.answer}</span>
          </>
        );
      }
    }

    return (
      <span {...attributes} className="inline align-baseline">
        {/* 保留 Slate children 挂载点，视觉完全交给上方复习控件 */}
        <span style={{ display: "none" }}>{children}</span>
        <span contentEditable={false} className="inline">
          {control}
        </span>
      </span>
    );
  }

  return (
    <span
      {...attributes}
      className="flashcard-blank-inline"
      style={{
        backgroundColor: "var(--ed-info-soft)",
        padding: "1px 8px",
        borderRadius: "4px",
        border: "1px solid var(--ed-info)",
        position: "relative",
        display: "inline",
        margin: "0 1px",
        verticalAlign: "baseline",
        lineHeight: "inherit",
        fontWeight: "500",
        color: "var(--ed-info)",
      }}
    >
      <span
        contentEditable={false}
        style={{
          marginRight: "5px",
          fontSize: "10.5px",
          fontWeight: 700,
          opacity: 0.78,
          userSelect: "none",
        }}
      >
        c{element.group ?? 1}
      </span>
      <InlineChromiumBugfix />
      {children}
      <InlineChromiumBugfix />

      {/* 配置按钮 - 始终显示 */}
      <ConfigureIcon onToggle={() => setShowConfig(!showConfig)} />

      {/* 提示文本显示 - 更简洁 */}
      {element.placeholder && (
        <span
          contentEditable={false}
          className="blank-hint"
          style={{
            marginLeft: "4px",
            fontSize: "10px",
            opacity: 0.6,
            fontStyle: "italic",
            fontWeight: "normal",
          }}
        >
          {element.placeholder}
        </span>
      )}

      {/* 配置弹窗 */}
      {showConfig && <BlankConfigPopover element={element} onClose={() => setShowConfig(false)} />}
    </span>
  );
};

function ConfigureIcon({ onToggle }: { onToggle: () => void }) {
  const { t } = useFlashcardBlankI18n();
  return (
    <span
      contentEditable={false}
      onClick={onToggle}
      className="blank-config-icon"
      style={{
        marginLeft: "6px",
        cursor: "pointer",
        fontSize: "12px",
        userSelect: "none",
        opacity: 0.7,
        transition: "opacity 0.2s",
      }}
      onMouseEnter={e => (e.currentTarget.style.opacity = "1")}
      onMouseLeave={e => (e.currentTarget.style.opacity = "0.7")}
      title={t("configure")}
    >
      ⚙️
    </span>
  );
}

export default FlashcardBlank;
