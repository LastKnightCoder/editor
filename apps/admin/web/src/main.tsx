import "./styles.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { ToastHost, UiProvider } from "@tau/ui";
import { initThemeRuntime } from "@tau/themes/react";
import { queryClient } from "./api";
import { createAdminRouter } from "./app/router";

initThemeRuntime();
const root = document.getElementById("root");
if (!root) throw new Error("管理后台挂载节点不存在");
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <UiProvider>
        <RouterProvider router={createAdminRouter()} />
        <ToastHost />
      </UiProvider>
    </QueryClientProvider>
  </StrictMode>
);
