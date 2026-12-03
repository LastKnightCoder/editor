import { createEditor, Editor, Element, Node, Transforms, type Descendant } from "slate";
import { expect, it } from "vitest";
import { getNoteKit } from "../kit";
import { insertVideoTimestamp } from "../timestamps";

const text = (value: string) => ({ type: "formatted" as const, text: value });
const create = (children: Descendant[]) => {
  const editor = getNoteKit().assembly.plugins.reduce(
    (value, plugin) => plugin(value),
    createEditor()
  );
  editor.children = children;
  return editor;
};

it("在旧链接中插入时间戳时保留两侧地址，并且不产生嵌套链接", () => {
  const editor = create([
    {
      type: "paragraph",
      children: [
        text(""),
        { type: "link", url: "https://old.example", children: [text("原链接")] },
        text(""),
      ],
    },
  ]);
  Transforms.select(editor, { path: [0, 1, 0], offset: 1 });
  insertVideoTimestamp(editor, "https://course.example/lesson?id=1", 30);
  const links = [
    ...Editor.nodes(editor, {
      at: [],
      match: node => Element.isElement(node) && node.type === "link",
    }),
  ];
  const inserted = links.find(
    ([node]) => "url" in node && node.url === "https://course.example/lesson?id=1#t=30"
  );
  expect(inserted?.[0]).toMatchObject({ url: "https://course.example/lesson?id=1#t=30" });
  expect(
    links
      .filter(([node]) => "url" in node && node.url === "https://old.example")
      .map(([node]) => Node.string(node))
      .join("")
  ).toBe("原链接");
  for (const [, path] of links)
    expect(
      Editor.above(editor, {
        at: path,
        match: node => Element.isElement(node) && node.type === "link",
      })
    ).toBeUndefined();
  expect(Node.string(editor)).toContain("⏱ 00:30");
});

it("代码块选区的时间戳落在块后段落，保留原代码", () => {
  const editor = create([
    {
      type: "code-block",
      uuid: "code",
      code: "const value = 1",
      language: "ts",
      children: [text("")],
    },
  ]);
  Transforms.select(editor, { path: [0, 0], offset: 0 });
  insertVideoTimestamp(editor, "https://a.com/video.mp4", 10);
  expect(editor.children[0]).toMatchObject({ code: "const value = 1" });
  expect(Node.string(editor.children[1])).toContain("⏱ 00:10");
});

it("空文档且无选区时仍可插入，并产生可继续输入的链接外选区", () => {
  const editor = create([]);
  insertVideoTimestamp(editor, "https://a.com/video.mp4", 0);
  Transforms.insertText(editor, "继续输入");
  const links = [
    ...Editor.nodes(editor, {
      at: [],
      match: node => Element.isElement(node) && node.type === "link",
    }),
  ];
  expect(links.map(([node]) => Node.string(node))).toEqual(["⏱ 00:00"]);
  expect(Node.string(editor)).toContain("继续输入");
});
