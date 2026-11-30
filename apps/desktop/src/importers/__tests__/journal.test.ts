import { expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  convertJournalHtml,
  journalDate,
  journalHtmlSample,
  readJournalHtml,
} from "../apple-journal";
import { collectAssetUrls } from "@/utils/content-transfer/assets";
import { resolveSourceFile } from "../source-path";

function nodes(value: unknown, type: string): Record<string, unknown>[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(child => nodes(child, type));
  const node = value as Record<string, unknown>;
  return [...(node.type === type ? [node] : []), ...nodes(node.children, type)];
}

it("preserves the upstream Journal export-shaped body, date, reflection and related records", async () => {
  const html = await readFile(
    resolve(__dirname, "fixtures/upstream/journal/entry-complex-metadata.html"),
    "utf8"
  );
  expect(journalHtmlSample(html)).toBe(true);
  const parsed = readJournalHtml(html);
  if (!parsed) throw new Error("Expected Journal markup");
  const converted = convertJournalHtml(parsed, "Entries/day.html", new Set(), new Set());
  expect(converted.title).toBe("Complex Metadata Entry");
  expect(converted.metadata?.createdAt).toBeUndefined();
  expect(converted.metadata?.properties).toMatchObject({
    date: "2023-12-17",
    related: [
      { type: "multiPinMap", values: ["Old Town Market Place"] },
      { type: "motionActivity", values: ["Walking", "2.5 km"] },
      { type: "thirdPartyMedia", values: ["Bohemian Rhapsody", "Music"] },
      { type: "thirdPartyMedia", values: ["Tech News", "Podcast"] },
    ],
  });
  const text = nodes("nodes" in converted.body ? converted.body.nodes : [], "formatted")
    .map(node => node.text)
    .join("\n");
  for (const value of [
    "How was your day?",
    "Entry body text.",
    "Old Town Market Place",
    "Bohemian Rhapsody",
    "Tech News",
  ])
    expect(text).toContain(value);
});

it("maps declared source assets without decoding HEIC, retaining literal source syntax and safe media handles", async () => {
  const html = await readFile(
    resolve(__dirname, "fixtures/upstream/journal/entry-with-assets.html"),
    "utf8"
  );
  const parsed = readJournalHtml(html);
  if (!parsed) throw new Error("Expected Journal markup");
  const files = new Set([
    "Entries/day.html",
    "Resources/IMG1.heic",
    "Resources/CONTACT1.png",
    "Resources/IMG2.heic",
  ]);
  const converted = convertJournalHtml(
    parsed,
    "Entries/day.html",
    files,
    new Set(["Entries/day.html"])
  );
  const content = "nodes" in converted.body ? converted.body.nodes : [];
  expect(converted.title).toBe("Youve Connected");
  expect(nodes(content, "file-attachment")).toHaveLength(2);
  expect(collectAssetUrls(content)).toHaveLength(3);
  expect(converted.diagnostics?.some(warning => warning.code === "journal-heic")).toBe(true);
  expect(
    nodes(content, "formatted")
      .map(node => node.text)
      .join("\n")
  ).toContain("Paragraph two.");
  const literal = readJournalHtml(
    '<div class="pageContainer"><div class="pageHeader">未知日期</div><div class="bodyText"><p>:custom[原文] $$literal$$ <b>粗体</b></p><audio src="../Resources/voice.m4a"></audio></div></div>'
  );
  if (!literal) throw new Error("Expected explicit Journal layout");
  const complex = convertJournalHtml(
    literal,
    "Entries/day.html",
    new Set(["Resources/voice.m4a"]),
    new Set()
  );
  const body = "nodes" in complex.body ? complex.body.nodes : [];
  expect(
    nodes(body, "formatted").some(node => String(node.text).includes(":custom[原文] $$literal$$"))
  ).toBe(true);
  expect(nodes(body, "formatted").some(node => node.text === "粗体" && node.bold === true)).toBe(
    true
  );
  expect(nodes(body, "audio")).toHaveLength(1);
  expect(complex.metadata?.properties?.date).toBe(null);
  expect(complex.diagnostics?.some(warning => warning.code === "journal-date")).toBe(true);
  const missing = readJournalHtml(html);
  if (!missing) throw new Error("Expected Journal markup");
  const withoutAssets = convertJournalHtml(missing, "Entries/day.html", new Set(), new Set());
  expect(withoutAssets.diagnostics?.some(warning => warning.code === "journal-resource")).toBe(
    true
  );
  expect(
    collectAssetUrls("nodes" in withoutAssets.body ? withoutAssets.body.nodes : [])
  ).toHaveLength(0);
});

it("validates date-only calendar boundaries and keeps resource traversal inside selected source paths", () => {
  expect(journalDate("Thursday, 29 February 2024")).toBe("2024-02-29");
  expect(journalDate("Sunday, November 3, 2024")).toBe("2024-11-03");
  expect(journalDate("2024年11月3日星期日")).toBe("2024-11-03");
  expect(journalDate("29 February 2023")).toBeUndefined();
  expect(journalDate("2024-13-01")).toBeUndefined();
  expect(
    resolveSourceFile("Entries/day.html", "../Resources/a.png", new Set(["Resources/a.png"]))
  ).toBe("Resources/a.png");
  expect(
    resolveSourceFile("Entries/day.html", "../../secret.png", new Set(["secret.png"]))
  ).toBeUndefined();
  expect(
    resolveSourceFile("Entries/day.html", "file:///secret.png", new Set(["secret.png"]))
  ).toBeUndefined();
});
