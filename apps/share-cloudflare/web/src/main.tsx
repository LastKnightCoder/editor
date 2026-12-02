import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { initScrollbarAutoHide, ToastHost, UiProvider } from "@tau/ui";
import { App } from "./App";
import { resolveMockFlag } from "./env";
import { locale } from "./i18n";
import { initShareTheme } from "./theme";

async function bootstrap() {
  // DEV 为构建期常量：生产产物中这一分支与模拟数据一起被移除
  if (import.meta.env.DEV && resolveMockFlag(import.meta.env)) {
    const { installMockApi } = await import("./mock");
    installMockApi();
  }
  document.documentElement.lang = locale;
  initShareTheme();
  initScrollbarAutoHide();
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <UiProvider>
        <App />
        <ToastHost />
      </UiProvider>
    </StrictMode>
  );
}

void bootstrap();
