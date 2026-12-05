import { useShellI18n } from "./shell.i18n";
import { parseUpgradeRequiredError } from "@tau/shared/upgrade-prompt";
import { ErrorScreen } from "../components/ErrorScreen";
import { mapErrorToMessage } from "../services/errors";
import { MobileStartupUpgradeCard } from "../features/upgradePrompt/UpgradePromptSheet";

export function StartupLoadingText() {
  const { t } = useShellI18n();
  return <p style={{ fontSize: 14, color: "var(--tau-ink-2)" }}>{t("startup.loading")}</p>;
}

export function StartupCodeFailure({
  code,
  detail,
  onRetry,
}: {
  code: string;
  detail: string;
  onRetry(): void;
}) {
  const { t } = useShellI18n();
  const upgradeMatch = parseUpgradeRequiredError(detail) ?? parseUpgradeRequiredError(code);
  if (upgradeMatch) {
    return (
      <MobileStartupUpgradeCard
        request={{
          reason: upgradeMatch.reason,
          minAppVersion: upgradeMatch.minAppVersion,
          rawError: upgradeMatch.rawMessage,
          critical: true,
        }}
        onRetry={onRetry}
      />
    );
  }
  return (
    <StartupFailure
      message={mapErrorToMessage(code, t("startup.failed"))}
      detail={detail}
      onRetry={onRetry}
    />
  );
}

/** 启动必需步骤（读取设置、打开数据库）失败时替代主界面，避免各模块拿着空数据库继续启动。 */
export function StartupFailure({
  message,
  detail,
  onRetry,
}: {
  message: string;
  detail?: string;
  onRetry: () => void;
}) {
  const { t } = useShellI18n();
  return (
    <ErrorScreen
      title={t("failure.title")}
      description={message}
      detail={detail}
      retryLabel={t("action.retry")}
      onRetry={onRetry}
    />
  );
}
