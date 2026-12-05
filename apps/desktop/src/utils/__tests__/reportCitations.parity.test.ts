import { expect, it } from "vitest";
import { listThemes } from "@tau/themes";
import { enhanceReportHtmlWithCitations } from "../reportCitations";

it("切换主题族与明暗时预览使用该主题的语义 token", () => {
  const themes = listThemes();
  expect(themes.length).toBeGreaterThan(0);
  for (const theme of themes)
    for (const mode of ["light", "dark"] as const) {
      const html = enhanceReportHtmlWithCitations("<p>:vlref[A]{resourceId=1}</p>", {
        databaseName: "main.db",
        projectId: 1,
        theme: { key: theme.key, mode },
      });
      const doc = new DOMParser().parseFromString(html, "text/html");
      const rootRule = Array.from(doc.querySelectorAll("style"))
        .map(style => style.textContent)
        .join("\n");
      expect(rootRule).toContain(`--tau-accent-text: ${theme[mode].tokens["accent-text"]};`);
      expect(rootRule).toContain(`--tau-bg-surface: ${theme[mode].tokens["bg-surface"]};`);
    }
});
