import { createRoot } from "react-dom/client";
import { I18nRuntimeProvider } from "@tau/i18n/react";
import { extensionI18n, bindExtensionLanguage } from "../../shared/i18n";
import { HandoffApp } from "../../handoff/HandoffApp";
import "./style.css";

bindExtensionLanguage(document.documentElement);
const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(
    <I18nRuntimeProvider runtime={extensionI18n}>
      <HandoffApp />
    </I18nRuntimeProvider>
  );
}
