/**
 * 在线来源连接表单：左填写、右取得令牌的步骤。失败留在原地并保留输入，按错误类别给恢复动作。
 * 令牌只存在本组件的受控输入与会话 ref 中，不写入任何持久状态。
 */

import { useId, useState, type FormEvent } from "react";
import { AlertTriangle, Eye, EyeOff, Lock } from "lucide-react";
import { Input } from "@tau/ui";
import {
  parseOnlineImportRequest,
  type OnlineImportProvider,
} from "../../../../shared/content-import-online";
import { useImportText } from "./useImportText";

type ErrorKind = "auth" | "forbidden" | "notFound" | "rateLimit" | "other";

const ERROR_CODES: Array<[RegExp, ErrorKind]> = [
  [/^ONLINE_AUTH\b/, "auth"],
  [/^ONLINE_FORBIDDEN\b/, "forbidden"],
  [/^ONLINE_NOT_FOUND\b/, "notFound"],
  [/^ONLINE_RATE_LIMIT\b/, "rateLimit"],
];

export const onlineErrorKind = (message: string): ErrorKind =>
  ERROR_CODES.find(([pattern]) => pattern.test(message))?.[1] ?? "other";

/** 原文去掉稳定代码前缀，放进详情 */
const errorDetail = (message: string) => message.replace(/^ONLINE_[A-Z_]+:\s*/, "");

const sourceError = (provider: OnlineImportProvider, source: string) => {
  if (!source.trim()) return undefined;
  try {
    parseOnlineImportRequest({ provider, source, token: "x" });
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

export function OnlineConnectPane({
  provider,
  error,
  busy,
  formId,
  initial,
  onSubmit,
}: {
  provider: OnlineImportProvider;
  error?: string;
  busy?: boolean;
  formId: string;
  initial: { source: string; token: string };
  onSubmit: (source: string, token: string) => void;
}) {
  const { t } = useImportText();
  const [source, setSource] = useState(initial.source);
  const [token, setToken] = useState(initial.token);
  const [reveal, setReveal] = useState(false);
  const [touched, setTouched] = useState(false);
  const sourceId = useId();
  const sourceErrorId = useId();
  const tokenId = useId();
  const invalid = touched ? sourceError(provider, source) : undefined;
  const kind = error ? onlineErrorKind(error) : undefined;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (busy || !source.trim() || !token.trim() || sourceError(provider, source)) return;
    onSubmit(source, token);
  };

  return (
    <div className="grid min-h-0 grid-cols-[minmax(0,1fr)_260px] gap-7 overflow-y-auto px-[22px] pt-1 pb-2 max-[720px]:grid-cols-1">
      <form id={formId} className="flex flex-col gap-3.5" onSubmit={submit} noValidate>
        {kind && (
          <div
            role="alert"
            className="bg-danger-soft text-ink-1 text-tau-meta flex gap-2.5 rounded-[10px] px-3 py-2.5"
          >
            <AlertTriangle className="text-danger mt-0.5 size-[15px] shrink-0" strokeWidth={1.75} />
            <div className="min-w-0">
              <b className="block">{t(`online.error.${kind}`)}</b>
              <span className="text-ink-2">{t(`online.error.${kind}Hint`)}</span>
              <details className="mt-1.5">
                <summary className="text-ink-3 cursor-pointer">{t("common.details")}</summary>
                <span className="font-tau-mono text-ink-2 break-all">{errorDetail(error!)}</span>
              </details>
            </div>
          </div>
        )}
        <label className="flex flex-col gap-1.5" htmlFor={sourceId}>
          <span className="text-ink-2 text-tau-meta font-semibold">
            {t(`online.${provider}.source`)}
          </span>
          <Input
            id={sourceId}
            data-autofocus
            value={source}
            onChange={event => setSource(event.target.value)}
            onBlur={() => setTouched(true)}
            aria-invalid={!!invalid || undefined}
            aria-describedby={invalid ? sourceErrorId : undefined}
            disabled={busy}
            autoComplete="off"
            spellCheck={false}
          />
          {invalid && (
            <span id={sourceErrorId} className="text-danger text-tau-meta">
              {invalid}
            </span>
          )}
        </label>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={tokenId} className="text-ink-2 text-tau-meta font-semibold">
            {t(`online.${provider}.token`)}
          </label>
          <div className="relative">
            <Input
              id={tokenId}
              type={reveal ? "text" : "password"}
              value={token}
              onChange={event => setToken(event.target.value)}
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              className="pr-9"
            />
            <button
              type="button"
              aria-label={t(reveal ? "online.hideToken" : "online.showToken")}
              aria-pressed={reveal}
              onClick={() => setReveal(!reveal)}
              className="text-ink-3 hover:text-ink-1 absolute top-1/2 right-2 grid size-6 -translate-y-1/2 place-items-center rounded-[6px] outline-none focus-visible:shadow-[var(--tau-focus-ring)]"
            >
              {reveal ? (
                <EyeOff className="size-[15px]" strokeWidth={1.75} />
              ) : (
                <Eye className="size-[15px]" strokeWidth={1.75} />
              )}
            </button>
          </div>
        </div>
        <p className="bg-hover text-ink-1 text-tau-meta flex gap-2.5 rounded-[10px] px-3 py-2.5">
          <Lock className="text-ink-2 mt-0.5 size-[14px] shrink-0" strokeWidth={1.75} />
          {t("online.privacy")}
        </p>
        <p className="text-ink-3 text-tau-meta">{t("online.readOnly")}</p>
      </form>
      <aside className="bg-hover text-ink-2 text-tau-meta flex flex-col gap-2 self-start rounded-[12px] px-4 py-3.5">
        <b className="text-ink-1">{t("online.helpTitle")}</b>
        <ol className="ml-[18px] flex list-decimal flex-col gap-1">
          <li>{t(`online.${provider}.step1`)}</li>
          <li>{t(`online.${provider}.step2`)}</li>
          <li className="text-ink-1 font-medium">{t(`online.${provider}.step3`)}</li>
        </ol>
        <span>{t(`online.${provider}.scope`)}</span>
      </aside>
    </div>
  );
}
