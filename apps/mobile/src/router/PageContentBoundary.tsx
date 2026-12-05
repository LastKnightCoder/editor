import { useShellI18n } from "../app/shell.i18n";
import { useState, type ReactNode } from "react";
import { ErrorBoundary } from "@tau/ui";
import { ErrorScreen } from "../components/ErrorScreen";
import { usePageResourceReset } from "./PageResourceScope";

export function PageContentBoundary({ children, onBack }: { children: ReactNode; onBack(): void }) {
  const { t } = useShellI18n();
  const [attempt, setAttempt] = useState(0);
  const releaseResources = usePageResourceReset();
  return (
    <ErrorBoundary
      key={attempt}
      onError={error => {
        console.error("[mobile-page] render error", error);
        releaseResources();
      }}
      fallback={
        <ErrorScreen
          title={t("failure.open")}
          description={t("failure.pageHint")}
          retryLabel={t("action.retry")}
          onRetry={() => setAttempt(value => value + 1)}
          onBack={onBack}
        />
      }
    >
      {children}
    </ErrorBoundary>
  );
}
