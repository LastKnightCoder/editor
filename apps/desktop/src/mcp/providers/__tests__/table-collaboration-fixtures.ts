import { expect } from "vitest";
import type { Descendant } from "slate";
import type { TableElement } from "@tau/editor/extensions/table";
import type { ContentNode } from "@tau/collaboration";
import { decodeTauMarkdown, encodeTauMarkdown } from "@tau/markdown";
import { desktopMarkdown } from "@/utils/markdown";
import { must } from "../../../../src-electron/main/test-support";
import type { openContentToolHost } from "./content-edit-tool-host";
type Host = Awaited<ReturnType<typeof openContentToolHost>>;
type Nodes = ContentNode[];
const paragraph = (text: string) => ({
  type: "paragraph" as const,
  children: [{ type: "formatted" as const, text }],
});
const makeTable = (): TableElement => ({
  type: "table",
  align: ["center", "right"],
  children: ["blue", "green", "purple"].map((color, row) => ({
    type: "table-row",
    color: color as "blue" | "green" | "purple",
    children: ["A", "B"].map(column => ({
      type: "table-cell",
      children: [{ type: "formatted", text: column + (row + 1) }],
    })),
  })),
});
const initial = (): Descendant[] => {
  const table = makeTable();
  Object.assign(table, { future: { retain: [true, { n: 7 }] } });
  return [paragraph("前文"), table, paragraph("后文")];
};
const children = (node: ContentNode) => must(node.children, "子树");
const row = (nodes: Nodes, index: number) => children(nodes[1])[index];
const cell = (nodes: Nodes, r: number, c: number) => children(row(nodes, r))[c];
const leaf = (nodes: Nodes, r: number, c: number) => children(cell(nodes, r, c))[0];
const read = (host: Host, actor = "甲") =>
  host.run("get_content_markdown", { contentId: 7 }, "library", actor);
async function colorRequest(snapshot: Awaited<ReturnType<typeof read>>, r: number, color: string) {
  const parsed = decodeTauMarkdown(snapshot.markdown, { processor: desktopMarkdown })
    .content as ContentNode[];
  row(parsed, r).color = color;
  return {
    snapshotId: snapshot.snapshotId,
    operations: [
      {
        op: "replace",
        locator: { kind: "block-id", blockId: parsed[1].collabId },
        text: encodeTauMarkdown([parsed[1]], { processor: desktopMarkdown, fragment: true }),
      },
    ],
  };
}
async function textRequest(
  host: Host,
  snapshot: Awaited<ReturnType<typeof read>>,
  query: string,
  text: string,
  actor = "甲"
) {
  const found = await host.run(
    "find_content_ranges",
    {
      snapshotId: snapshot.snapshotId,
      queryText: query,
      matchMode: "exact",
    },
    "library",
    actor
  );
  expect(found.candidates, JSON.stringify(found)).toHaveLength(1);
  return {
    snapshotId: snapshot.snapshotId,
    operations: [
      { op: "replace", locator: { kind: "match-id", matchId: found.candidates[0].matchId }, text },
    ],
  };
}
const apply = (host: Host, args: Record<string, unknown>, actor = "甲") =>
  host.run("apply_content_edit_operations", args, "library", actor);
const applied = (result: Awaited<ReturnType<typeof apply>>) =>
  expect(result, JSON.stringify(result)).toMatchObject({ action: "applied" });
const expired = (result: Awaited<ReturnType<typeof apply>>) =>
  expect(result.items, JSON.stringify(result)).toMatchObject([{ status: "expired" }]);
async function saved(host: Host, expected: Nodes) {
  await host.reopen();
  expect(await host.current()).toEqual(expected);
  expect(host.diskContent()).toEqual(expected);
}
async function undo(host: Host, result: Awaited<ReturnType<typeof apply>>, status = "undone") {
  const [item] = host.agent.suggestions.list(host.fixture.db, { proposalId: result.proposalId });
  expect(item).toMatchObject({ status: "accepted" });
  const outcomes = await host.agent.suggestions.undo(host.fixture.db, 7, [item.id]);
  expect(outcomes).toMatchObject([{ status }]);
  if (status === "accepted") expect(outcomes[0].error).toEqual(expect.any(String));
}

export {
  initial,
  children,
  row,
  cell,
  leaf,
  read,
  colorRequest,
  textRequest,
  apply,
  applied,
  expired,
  saved,
  undo,
};
export type { Host, Nodes };
