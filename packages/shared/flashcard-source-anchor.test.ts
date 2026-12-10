import { expect, it } from "vitest";
import { extractSourceAnchor } from "./flashcard-source-anchor";
it("validates structured sourceAnchor and rejects malformed payloads", () => {
  expect(
    extractSourceAnchor({
      sourceAnchor: {
        kind: "entity",
        entityKind: "card",
        entityId: 42,
        block: 3,
        title: "虚拟内存",
      },
    })
  ).toEqual({
    kind: "entity",
    entityKind: "card",
    entityId: 42,
    block: 3,
    taskId: undefined,
    title: "虚拟内存",
    excerpt: undefined,
  });
  expect(extractSourceAnchor({ sourceAnchor: { kind: "entity", entityId: -1 } })).toBeNull();
});

it.each(["javascript:alert(1)", "file:///tmp/example", "tau://run", "not a URL"])(
  "拒绝非网页出处 %s",
  url => {
    expect(
      extractSourceAnchor({ sourceAnchor: { kind: "web-url", url, title: "来源" } })
    ).toBeNull();
  }
);
