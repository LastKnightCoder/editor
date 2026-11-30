import { expect, it } from "vitest";
import {
  libraryResourceUrl,
  normalizeLocalResourcePath,
  resolveLibraryResourcePath,
  toLibraryResourceReference,
} from "./resource-path";

it.each([
  [String.raw`~\.editor\resources\图片.png`, "~/.editor/resources/图片.png"],
  [String.raw`~.editor\resources\图片.png`, "~/.editor/resources/图片.png"],
  ["~.editor/resources/图片.png", "~/.editor/resources/图片.png"],
  [String.raw`C:\Users\test\.editor\resources\a.png`, "C:/Users/test/.editor/resources/a.png"],
  [String.raw`\\server\share\a.png`, "//server/share/a.png"],
  ["~/.editor/resources/a.png", "~/.editor/resources/a.png"],
])("本地资源引用规范化且幂等：%s", (source, expected) => {
  expect(normalizeLocalResourcePath(source)).toBe(expected);
  expect(normalizeLocalResourcePath(expected)).toBe(expected);
});

it.each([
  "https://images.test/a.png?signature=%5C.foo&key=a%2Fb",
  String.raw`https://images.test/a.png?token=\signature`,
  "data:image/svg+xml,<svg></svg>",
  "blob:https://images.test/id",
  "tau-collab-asset:123",
  "file:///C:/Users/test/.editor/resources/a.png",
  "~.editor-other/resources/a.png",
  "~alice/resources/a.png",
  "relative/editor.png",
  "",
])("不改写协议地址或相似的合法路径：%s", source => {
  expect(normalizeLocalResourcePath(source)).toBe(source);
});

const work = {
  directory: "D:/TauData/工作资料",
  home: "C:/Users/user",
  locationId: "work-location-1",
  historicalDirectories: ["C:/Users/user/.editor"],
};
const personal = { ...work, directory: "E:/私人", locationId: "personal-location-2" };

it("两库同名资源分别绑定自己的目录，序列化往返不落本机盘符", () => {
  const reference = "~/.editor/resources/图片 100%.png";
  const a = resolveLibraryResourcePath(reference, work);
  const b = resolveLibraryResourcePath(reference, personal);
  expect(a).toBe("D:/TauData/工作资料/resources/图片 100%.png");
  expect(b).toBe("E:/私人/resources/图片 100%.png");
  expect(toLibraryResourceReference(a, work.directory)).toBe(reference);
  expect(toLibraryResourceReference(b, personal.directory)).toBe(reference);
});

it("HOME 外上传经稳定引用可在其他平台的库目录重新定位", () => {
  const reference = toLibraryResourceReference(
    "D:\\TauData\\工作资料\\resources\\a.png",
    work.directory
  );
  expect(
    resolveLibraryResourcePath(reference, {
      directory: "/Users/mobile/.editor",
      home: "/Users/mobile",
      locationId: "mobile",
    })
  ).toBe("/Users/mobile/.editor/resources/a.png");
});

it.each([
  "C:/Users/user/.editor/resources/a.png",
  "file:///C:/Users/user/.editor/resources/a.png",
  "ltoh:///C%3A/Users/user/.editor/resources/a.png",
  "http://localhost:24678/resources/a.png",
  "http://127.0.0.1:24678/resources/a.png?cache=1#preview",
  "http://[::1]:24678/resources/a.png",
])("历史资源在明确的本库上下文内绑定新位置：%s", reference => {
  expect(resolveLibraryResourcePath(reference, work)).toBe("D:/TauData/工作资料/resources/a.png");
});

it.each([
  ["~/Documents/a.pdf", "C:/Users/user/Documents/a.pdf"],
  ["C:/Users/user/.editor-other/resources/a.png", "C:/Users/user/.editor-other/resources/a.png"],
  ["D:/Other/a.png", "D:/Other/a.png"],
  ["https://localhost:24678/resources/a.png", "https://localhost:24678/resources/a.png"],
  ["https://images.test/a.png?token=%252F", "https://images.test/a.png?token=%252F"],
  ["tau-collab-asset:abc", "tau-collab-asset:abc"],
])("不把外部文件或公网资源当成本库旧路径：%s", (reference, expected) => {
  expect(resolveLibraryResourcePath(reference, work)).toBe(expected);
});

it.each([
  "http://external.test 向 http://another.test 发起请求",
  "https://[示例地址] 请替换为自己的域名",
  "http://localhost:24678.example.test/resources/a.png",
  "http://localhost:24678@external.test/resources/a.png",
])("资源扫描中的正文示例和外部地址不会被当作本机资源解析：%s", reference => {
  // 笔记正文以公网 URL 开头时，迁移扫描曾因校验整段正文而中止。
  expect(resolveLibraryResourcePath(reference, work)).toBe(reference);
});

it("资源扫描可识别库根目录，但不能把根目录序列化或预览为资源文件", () => {
  // 历史材料中的工作目录也会进入迁移清单扫描。
  for (const directory of ["C:/Users/user/.editor", work.directory]) {
    expect(resolveLibraryResourcePath(directory, work)).toBe(work.directory);
    expect(() => libraryResourceUrl(directory, work)).toThrow();
  }
  expect(() => toLibraryResourceReference(work.directory, work.directory)).toThrow();
});

it("旧编码文件名只解码一层，预览 URL 往返保留字面百分号", () => {
  const reference = "~/.editor/resources/中文%2F名称 100%.png";
  const url = libraryResourceUrl(reference, work);
  expect(url).toContain("%252F");
  expect(toLibraryResourceReference(resolveLibraryResourcePath(url, work), work.directory)).toBe(
    reference
  );
});

it("库切换或位置代次变化后，不能用旧挂载地址读取另一库", () => {
  const url = libraryResourceUrl("~/.editor/resources/a.png", work);
  expect(() => resolveLibraryResourcePath(url, personal)).toThrow("所属数据库或位置已更改");
  expect(() => resolveLibraryResourcePath(url, { ...work, locationId: "work-location-2" })).toThrow(
    "所属数据库或位置已更改"
  );
});

it.each([
  "~/.editor/../setting.json",
  "~/.editor/resources/../../data.db",
  "~/.editor/resources/D:/file.png",
  "http://localhost:24678/resources/%2e%2e/setting.json",
  "http://localhost:24678/resources/a%2Fb.png",
  "http://localhost:24678/resources/a%5Cb.png",
])("托管资源路径越界或编码分隔符被拒绝：%s", reference => {
  expect(() => resolveLibraryResourcePath(reference, work)).toThrow();
});

it("Windows 路径按大小写不敏感匹配，POSIX 路径不混淆不同文件名", () => {
  expect(toLibraryResourceReference("d:/TAUDATA/工作资料/resources/A.png", work.directory)).toBe(
    "~/.editor/resources/A.png"
  );
  expect(() => toLibraryResourceReference("/Users/Tau/resources/a.png", "/users/Tau")).toThrow();
});
