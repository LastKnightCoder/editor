// @vitest-environment node
import { expect, it } from "vitest";
import { prepareContentContract } from "@tau/db-schema/content-contracts";
import { prepareLibraryContentResources } from "../library-content-resources";

it("冷写资源按契约改写嵌套属性，异步期间的后续输入不污染已捕获候选", async () => {
  const contract = await prepareContentContract("test.figure", {
      type: "figure",
      kind: "block",
      dataVersion: 1,
      resources: [
        { path: "url", kind: "image" },
        { path: "items[].src", kind: "file" },
      ],
    }),
    original = [
      {
        type: "figure",
        tauContract: contract.id,
        url: "~/.editor/resources/a.png",
        ordinary: "~/.editor/resources/private.db",
        items: [{ src: "~/.editor/resources/b.pdf" }],
        children: [{ text: "body" }],
      },
    ],
    contracts = { [contract.id]: contract.contract };
  const before = structuredClone(original),
    calls: string[] = [];
  const result = await prepareLibraryContentResources(original, contracts, {
    check: () => undefined,
    prepare: async reference => {
      calls.push(reference);
      original[0].url = "later-input";
      return `tau-resource:${(reference.endsWith("a.png") ? "a" : "b").repeat(64)}`;
    },
  });
  expect(result.content[0]?.url).toBe(`tau-resource:${"a".repeat(64)}`);
  expect(result.content[0]?.ordinary).toBe(before[0].ordinary);
  expect(result.content[0]?.items).toEqual([{ src: `tau-resource:${"b".repeat(64)}` }]);
  expect(calls).toEqual([before[0].url, before[0].items[0].src]);
  expect(contracts).toEqual({ [contract.id]: contract.contract });
});
it("任何附件失败或作用域失效时不交付半份候选，原节点原件保留", async () => {
  const contract = await prepareContentContract("test.image", {
      type: "image",
      kind: "block",
      dataVersion: 1,
      isVoid: true,
      resources: [{ path: "url", kind: "image" }],
    }),
    content = [
      { type: "image", tauContract: contract.id, url: "local-file", children: [{ text: "" }] },
    ],
    before = structuredClone(content);
  await expect(
    prepareLibraryContentResources(
      content,
      { [contract.id]: contract.contract },
      {
        check: () => undefined,
        prepare: async () => {
          throw new Error("file unavailable");
        },
      }
    )
  ).rejects.toThrow("file unavailable");
  expect(content).toEqual(before);
  let active = true;
  await expect(
    prepareLibraryContentResources(
      content,
      { [contract.id]: contract.contract },
      {
        check: () => {
          if (!active) throw new Error("DATABASE_REPLACED");
        },
        prepare: async () => {
          active = false;
          return "prepared";
        },
      }
    )
  ).rejects.toThrow("DATABASE_REPLACED");
  expect(content).toEqual(before);
});
