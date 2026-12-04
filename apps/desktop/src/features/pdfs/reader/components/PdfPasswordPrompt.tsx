/**
 * 加密 PDF 密码解锁卡：
 * 当 DocumentGate 进入 `locked` 状态时渲染在阅读区中央，调用 `useDocuments().unlock(docId, { password })`
 * 原地解锁文档，密码错误时给出行内提示并微抖动反馈。
 */

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Eye, EyeOff, Lock } from "lucide-react";
import { useDocuments } from "@embedpdf/react/runtime";
import { Button, cn } from "@tau/ui";
import { pdfFileTitle, pdfText, usePdfI18n } from "../../i18n";

export interface PdfPasswordPromptProps {
  docId: string;
  fileName: string;
  /** 引擎已记录过密码错误（例如重试状态） */
  initialError?: boolean;
  password: string;
  onPasswordChange: (password: string) => void;
  onUnlocked: (password: string) => void;
}

export function PdfPasswordPrompt({
  docId,
  fileName,
  initialError = false,
  password,
  onPasswordChange,
  onUnlocked,
}: PdfPasswordPromptProps) {
  usePdfI18n();

  const documents = useDocuments();
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(
    initialError ? pdfText("password.wrong") : null
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLFormElement>(null);
  const lifetime = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setShowPassword(false);
    setSubmitting(false);
    inputRef.current?.focus();
    return () => controller.abort();
  }, [docId]);

  useEffect(() => {
    setErrorMessage(initialError ? pdfText("password.wrong") : null);
  }, [docId, initialError]);

  useEffect(() => {
    if (!submitting && errorMessage) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [submitting, errorMessage]);

  const shake = () => {
    cardRef.current?.animate?.(
      [
        { transform: "translateX(0)" },
        { transform: "translateX(-5px)" },
        { transform: "translateX(5px)" },
        { transform: "translateX(-3px)" },
        { transform: "translateX(3px)" },
        { transform: "translateX(0)" },
      ],
      { duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const controller = lifetime.current;
    if (submitting || !controller || controller.signal.aborted) return;
    if (!password) {
      setErrorMessage(pdfText("password.empty"));
      shake();
      inputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      await documents.unlock(docId, { password, signal: controller.signal });
      onUnlocked(password);
    } catch {
      if (controller.signal.aborted) return;
      setErrorMessage(pdfText("password.wrong"));
      shake();
      inputRef.current?.focus();
      inputRef.current?.select();
    } finally {
      if (!controller.signal.aborted) setSubmitting(false);
    }
  };

  return (
    <div className="bg-surface-hover/80 flex min-h-0 min-w-0 flex-1 items-center justify-center p-6">
      <form
        ref={cardRef}
        onSubmit={e => void handleSubmit(e)}
        className="bg-surface border-line-1 shadow-float rounded-tau-lg flex w-[380px] max-w-full flex-col gap-3.5 border p-6"
      >
        <div className="flex items-center gap-3">
          <div className="bg-accent-soft text-accent rounded-tau-md grid size-10 shrink-0 place-items-center">
            <Lock size={18} strokeWidth={1.85} />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-ink-1 text-[15px] font-semibold">{pdfText("password.title")}</h2>
            <p className="text-tau-meta text-ink-3 truncate">{pdfFileTitle(fileName)}</p>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="relative flex items-center">
            <input
              ref={inputRef}
              type={showPassword ? "text" : "password"}
              value={password}
              disabled={submitting}
              autoComplete="off"
              placeholder={pdfText("password.placeholder")}
              aria-label={pdfText("password.placeholder")}
              aria-invalid={errorMessage !== null}
              onChange={e => {
                onPasswordChange(e.target.value);
                if (errorMessage) setErrorMessage(null);
              }}
              className={cn(
                "rounded-tau-sm text-tau-sm bg-canvas text-ink-1 placeholder:text-ink-3 h-9 w-full border pr-9 pl-3 outline-none transition-colors duration-150",
                errorMessage
                  ? "border-danger focus:border-danger"
                  : "border-line-1 focus:border-accent"
              )}
            />
            <button
              type="button"
              tabIndex={-1}
              aria-label={showPassword ? pdfText("password.hide") : pdfText("password.show")}
              title={showPassword ? pdfText("password.hide") : pdfText("password.show")}
              onClick={() => setShowPassword(v => !v)}
              className="rounded-tau-sm text-ink-3 hover:bg-hover hover:text-ink-1 absolute right-1 grid size-7 place-items-center transition-colors duration-150"
            >
              {showPassword ? (
                <EyeOff size={15} strokeWidth={1.75} />
              ) : (
                <Eye size={15} strokeWidth={1.75} />
              )}
            </button>
          </div>
          {errorMessage && (
            <p role="alert" className="text-tau-meta text-danger">
              {errorMessage}
            </p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-0.5">
          <Button type="submit" variant="primary" size="sm" disabled={submitting}>
            {submitting ? pdfText("password.unlocking") : pdfText("password.unlock")}
          </Button>
        </div>
      </form>
    </div>
  );
}
