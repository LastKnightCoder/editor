import { resetAfterEach } from "../../../../src-electron/main/modules/collaboration/__tests__/manager-node-document.mocks";
import { openContentToolHost } from "./content-edit-tool-host";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { Transforms } from "slate";
import { moveRow, setRowColor } from "@tau/editor/extensions/table";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { useContentEditReviewStore } from "@/services/content-editing/proposal-store";
import {
  initial,
  children,
  row,
  cell,
  leaf,
  read,
  colorRequest,
  apply,
  applied,
  expired,
  saved,
  undo,
} from "./table-collaboration-fixtures";

const { ipc } = vi.hoisted(() => {
  const ipc = vi.fn();
  Object.defineProperty(window, "electron", {
    configurable: true,
    value: { platform: "win32", invoke: ipc, on: vi.fn(), off: vi.fn(), send: vi.fn() },
  });
  return { ipc };
});
afterEach(async () => {
  useContentEditReviewStore.setState({ proposals: {}, checkpoints: {} });
  await resetAfterEach();
});
const enabled = process.env.TAU_TABLE_COEDIT_STRESS === "1";
const count = Number(process.env.TAU_TABLE_COEDIT_SEEDS ?? 24);
if (!Number.isSafeInteger(count) || count < 1 || count > 128) throw new Error("压力种子数无效");
const report: Array<{
  seed: number;
  cycles: number;
  accepted: number;
  expired: number;
  undo: number;
  ok: boolean;
  elapsedMs: number;
}> = [];
afterAll(() => {
  if (enabled && process.env.TAU_TABLE_COEDIT_REPORT_DIR)
    writeFileSync(
      join(process.env.TAU_TABLE_COEDIT_REPORT_DIR, "pressure.json"),
      JSON.stringify({ cases: report }, null, 2)
    );
});
it.runIf(enabled).each(Array.from({ length: count }, (_, i) => i + 1))(
  "人工与双 Agent 表格混合交错 seed=%i",
  async seed => {
    const host = await openContentToolHost(initial(), ipc);
    const stats = { seed, cycles: 0, accepted: 0, expired: 0, undo: 0, ok: false, elapsedMs: 0 };
    report.push(stats);
    const started = performance.now();
    let state = seed >>> 0,
      stage = "初始化";
    const random = (max: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % max;
    };
    const expected = await host.current();
    try {
      for (let cycle = 0; cycle < 12; cycle++) {
        stage = "cycle=" + cycle + ",kind=" + ((seed + cycle) % 4);
        const [a, b] = await Promise.all([read(host, "甲"), read(host, "乙")]);
        const r = random(3),
          other = (r + 1) % 3,
          c = random(2),
          d = random(2);
        if ((seed + cycle) % 4 === 0) {
          const one = leaf(expected, r, c).text === "甲" ? "乙" : "甲";
          const two = leaf(expected, other, d).text === "丙" ? "丁" : "丙";
          const humanRow = random(3),
            color = row(expected, humanRow).color === "yellow" ? "blue" : "yellow";
          const human = await host.prepareHumanEdit(editor => {
            expect(setRowColor(editor, [1], humanRow, humanRow, color)).toBe(true);
          });
          const requests = [
            {
              snapshotId: a.snapshotId,
              operations: [
                { op: "replace", locator: { kind: "slate-path", path: [1, r, c, 0] }, text: one },
              ],
            },
            {
              snapshotId: b.snapshotId,
              operations: [
                {
                  op: "replace",
                  locator: { kind: "slate-path", path: [1, other, d, 0] },
                  text: two,
                },
              ],
            },
          ];
          const [left, right] = await Promise.all([
            apply(host, requests[0], "甲"),
            apply(host, requests[1], "乙"),
            human.commit(),
          ]);
          [left, right].forEach(applied);
          leaf(expected, r, c).text = one;
          leaf(expected, other, d).text = two;
          row(expected, humanRow).color = color;
          stats.accepted += 2;
        } else if ((seed + cycle) % 4 === 1) {
          const one = row(expected, r).color === "red" ? "blue" : "red";
          const two = row(expected, other).color === "orange" ? "green" : "orange";
          const requests = await Promise.all([
            colorRequest(a, r, one),
            colorRequest(b, other, two),
          ]);
          const human = await host.prepareHumanEdit(editor =>
            Transforms.insertText(editor, "人", { at: { path: [2, 0], offset: 0 } })
          );
          await human.commit();
          children(expected[2])[0].text = "人" + children(expected[2])[0].text;
          const results = await Promise.all([
            apply(host, requests[0], "甲"),
            apply(host, requests[1], "乙"),
          ]);
          const wins = results
            .map((result, index) => ({ result, index }))
            .filter(item => item.result.items?.[0]?.status === "accepted");
          expect(wins, JSON.stringify(results)).toHaveLength(1);
          const winner = wins[0].index;
          expired(results[1 - winner]);
          row(expected, winner === 0 ? r : other).color = winner === 0 ? one : two;
          stats.accepted++;
          stats.expired++;
        } else if ((seed + cycle) % 4 === 2) {
          const requests = await Promise.all([
            colorRequest(a, r, "red"),
            colorRequest(b, other, "orange"),
          ]);
          const human = await host.prepareHumanEdit(editor => {
            expect(moveRow(editor, [1], 0, 2)).toBe(true);
          });
          await human.commit();
          const rows = children(expected[1]);
          rows.push(...rows.splice(0, 1));
          const results = await Promise.all([
            apply(host, requests[0], "甲"),
            apply(host, requests[1], "乙"),
          ]);
          results.forEach(expired);
          stats.expired += 2;
        } else {
          const human = await host.prepareHumanEdit(editor =>
            Transforms.insertText(editor, "迟", {
              at: { path: [1, 0, 0, 0], offset: String(leaf(expected, 0, 0).text).length },
            })
          );
          const competing = await colorRequest(b, r, "orange");
          const result = await apply(
            host,
            {
              snapshotId: a.snapshotId,
              operations: [
                { op: "delete", locator: { kind: "block-id", blockId: expected[1].collabId } },
              ],
            },
            "甲"
          );
          applied(result);
          expired(await apply(host, competing, "乙"));
          await human.commit();
          await saved(host, [expected[0], expected[2]]);
          await undo(host, result);
          leaf(expected, 0, 0).text += "迟";
          const [item] = host.agent.suggestions.list(host.fixture.db, {
            proposalId: result.proposalId,
          });
          await Promise.all([
            host.agent.suggestions.accept(host.fixture.db, 7, [item.id]),
            host.agent.suggestions.accept(host.fixture.db, 7, [item.id]),
          ]);
          await Promise.all([
            host.agent.suggestions.undo(host.fixture.db, 7, [item.id]),
            host.agent.suggestions.undo(host.fixture.db, 7, [item.id]),
          ]);
          stats.accepted++;
          stats.expired++;
          stats.undo++;
        }
        await saved(host, expected);
        const ids = new Set<string>();
        const visit = (nodes: typeof expected) => {
          for (const node of nodes) {
            if (!node.children) continue;
            expect(typeof node.collabId).toBe("string");
            expect(ids.has(String(node.collabId))).toBe(false);
            ids.add(String(node.collabId));
            visit(node.children);
          }
        };
        visit(expected);
        expect(cell(expected, 0, 0).tauContract).toEqual(expect.any(String));
        stats.cycles++;
      }
      stats.ok = true;
    } catch (cause) {
      if (process.env.TAU_TABLE_COEDIT_REPORT_DIR)
        await host.fixture.db.backup(
          join(process.env.TAU_TABLE_COEDIT_REPORT_DIR, "failure-seed-" + seed + ".db")
        );
      throw new Error("seed=" + seed + "," + stage, { cause });
    } finally {
      stats.elapsedMs = performance.now() - started;
      console.info("table-coedit-pressure", JSON.stringify(stats));
      host.stop();
    }
  },
  120000
);
