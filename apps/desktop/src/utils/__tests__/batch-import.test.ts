import { readFrontmatter } from "@/importers/metadata";
import { scanFixture, type FixtureScanIo } from "@/importers/__tests__/scan-fixture";
import { mapAssetUrls } from "../content-transfer/assets";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import AdmZip from "adm-zip";
import { ImportWorkspace } from "../../../src-electron/main/services/import-workspace";
import { importSourceFixture as memorySource } from "./import-source-fixture";
import type { Descendant } from "slate";
import { describe, expect, it, vi } from "vitest";
import {
  readPlanDocument,
  runImport,
  summarizePlan,
  buildPlanTree,
  type ImportDeps,
} from "@tau/content-import";
import { normalizeRelativePath } from "../content-transfer/source";

vi.mock("@/commands/file", () => ({
  readBinaryFile: vi.fn(),
  readTextFile: vi.fn(),
  readDirectory: vi.fn(),
  getDirectoryName: vi.fn(),
  getFileBaseName: vi.fn(),
  getHomeDir: vi.fn(),
  resolvePathFrom: vi.fn(),
}));
vi.mock("@/utils/localMediaPath", () => ({
  resolveLocalMediaPath: vi.fn(),
  getMediaMimeType: () => "application/octet-stream",
}));
vi.mock("@/hooks/useUploadResource", () => ({ uploadResource: vi.fn() }));

const scanDeps = (existing: string[] = []): FixtureScanIo => ({
  pathExists: async path => existing.includes(path),
  getHomeDir: async () => "/home/me",
  resolvePathFrom: async (base, target) =>
    target.startsWith("/") ? target : `/${normalizeRelativePath(`${base}/${target}`)}`,
});

const fakeDeps = () => {
  let nextId = 1;
  const calls: string[] = [];
  const updates = new Map<number, Descendant[]>();
  const make = () => {
    const id = nextId++;
    return { id, contentId: id * 100 };
  };
  const deps: ImportDeps = {
    mapAssets: (content, mapper, contracts) =>
      mapAssetUrls(content, mapper, { uploaded: true, contracts }),
    upload: async file => `~/.editor/resources/${file.fileName}`,
    createProject: async title => {
      calls.push(`project:${title}`);
      return 99;
    },
    addProjectItem: async ({ parentItemId, title, content }) => {
      const entity = make();
      calls.push(`item:${title}<${parentItemId ?? "root"}:${content.length}`);
      return entity;
    },
    createArticle: async ({ title, tags }) => {
      calls.push(`article:${title}[${tags.join(",")}]`);
      return make();
    },
    createCard: async ({ tags }) => {
      calls.push(`card[${tags.join(",")}]`);
      return make();
    },
    replaceContent: async (contentId, content) => {
      updates.set(contentId, content);
    },
    createDatabaseStream: async ({ title, headers, pages }) => {
      const rows: string[][] = [];
      for await (const page of pages) rows.push(...page);
      calls.push(`database:${title}[${headers.join(",")}]x${rows.length}`);
      return 500;
    },
  };
  return { deps, calls, updates };
};

const findNode = (content: unknown, type: string): Record<string, unknown> | undefined => {
  if (!content || typeof content !== "object") return undefined;
  if (Array.isArray(content)) {
    for (const node of content) {
      const hit = findNode(node, type);
      if (hit) return hit;
    }
    return undefined;
  }
  const record = content as Record<string, unknown>;
  if (record.type === type) return record;
  return findNode(record.children, type);
};

describe("来源", () => {
  it("相对路径规范化，越出根目录为 null", () => {
    expect(normalizeRelativePath("a/./b/../c.md")).toBe("a/c.md");
    expect(normalizeRelativePath("a\\b.md")).toBe("a/b.md");
    expect(normalizeRelativePath("../x.md")).toBeNull();
  });

  it.each(["folder", "zip"])("%s 来源忽略隐藏目录并按相对路径读取正文", async kind => {
    const dir = await mkdtemp(join(tmpdir(), "tau-import-source-"));
    const root = join(dir, kind === "zip" ? "export.zip" : "笔记");
    const work = new ImportWorkspace(root);
    try {
      const entries = ["sub/a.md", ".obsidian/settings.json", "node_modules/x.txt"];
      if (kind === "zip") {
        const zip = new AdmZip();
        for (const path of entries) zip.addFile("笔记/" + path, Buffer.from(path));
        zip.addFile("__MACOSX/._a", Buffer.from("x"));
        zip.writeZip(root);
      } else {
        for (const path of entries) {
          await mkdir(join(root, path.split("/")[0]), { recursive: true });
          await writeFile(join(root, path), path);
        }
      }
      const meta = await work.index();
      expect(meta.name).toBe("笔记");
      expect(meta.markers).toContain(".obsidian");
      expect(work.paths(0).files).toEqual(["sub/a.md"]);
      expect((await work.bytes({ kind: "source", path: "sub/a.md" }, 1024)).toString()).toBe(
        "sub/a.md"
      );
    } finally {
      work.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("扫描", () => {
  it("frontmatter 读取 tags 与 title", () => {
    expect(readFrontmatter("---\ntags: [读书, '#方法']\ntitle: 原则\n---\n正文")).toEqual({
      tags: ["读书", "方法"],
      title: "原则",
    });
    expect(readFrontmatter("---\ntags: a, b\n---\n").tags).toEqual(["a", "b"]);
    expect(readFrontmatter("没有 frontmatter").tags).toEqual([]);
  });

  it("资源按 .md 所在目录解析并去重，缺失与越界单列；文档互链解析", async () => {
    const source = memorySource({
      "读书/原则.md":
        "![](img/radar.png)\n\n见 [反脆弱](反脆弱.md) 与 [缺失](不存在.md) 和 [外链](https://x.com)",
      "读书/反脆弱.md": "![](./img/radar.png)\n\n![](../outside.png)\n\n![](gone.png)",
      "读书/img/radar.png": "png",
      "其它.txt": "x",
    });
    const plan = await scanFixture(source, scanDeps(["/vault/outside.png"]));
    expect(new Set(plan.docs.map(doc => doc.path))).toEqual(
      new Set(["读书/反脆弱.md", "读书/原则.md"])
    );
    expect([...plan.assets.keys()].sort()).toEqual([
      "disk:/vault/outside.png",
      "source:读书/img/radar.png",
    ]);
    const principle = plan.docs.find(doc => doc.title === "原则")!;
    expect([...(await readPlanDocument(plan, principle)).links.values()]).toEqual([
      plan.docs.find(d => d.title === "反脆弱")!.key,
    ]);
    expect(principle.unresolvedLinks).toEqual(["不存在.md"]);
    expect(plan.docs.find(d => d.title === "反脆弱")!.missingAssets).toEqual(["gone.png"]);
    expect(plan.otherFileCount).toBe(1);

    const summary = summarizePlan(plan, new Set(plan.docs.map(doc => doc.key)));
    expect(summary).toMatchObject({
      docCount: 2,
      assetCount: 2,
      missingAssetCount: 1,
      linkCount: 1,
      unresolvedLinkCount: 1,
      issueDocCount: 2,
    });
  });

  it("同级 X.md 与 X/ 合并为带子级的文档节点，文件夹先于文档", async () => {
    const plan = await scanFixture(
      memorySource({ "b.md": "b", "a.md": "a", "a/c.md": "c", "z/d.md": "d" }),
      scanDeps()
    );
    const shape = (nodes: typeof plan.tree): unknown =>
      nodes.map(node => [node.title, !!node.doc, shape(node.children)]);
    expect(shape(plan.tree)).toEqual([
      ["a", true, [["c", true, []]]],
      ["z", false, [["d", true, []]]],
      ["b", true, []],
    ]);
  });
});

describe("执行", () => {
  const vault = () =>
    memorySource({
      "读书/原则.md": "![](img/p.png)\n\n见 [另一篇](反脆弱.md)",
      "读书/反脆弱.md": "---\ntags: [方法]\n---\n![](img/p.png)",
      "读书/img/p.png": "png",
      "随笔.md": "随笔",
    });

  it("项目：建项目与文档树，资源只传一次，链接回填为 content-link 并保留原文字", async () => {
    const plan = await scanFixture(vault(), scanDeps());
    const { deps, calls, updates } = fakeDeps();
    const upload = vi.spyOn(deps, "upload");
    const result = await runImport(
      plan,
      {
        target: "project",
        projectTitle: "我的库",
        selected: new Set(plan.docs.map(doc => doc.key)),
        useSourceTags: true,
        importTables: false,
      },
      deps
    );
    expect(result.stopped).toBeUndefined();
    expect(upload).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([
      "project:我的库",
      "item:读书<root:0",
      "item:反脆弱<1:1",
      "item:原则<1:2",
      "item:随笔<root:1",
    ]);
    expect(result).toMatchObject({ projectId: 99, docCount: 3, assetCount: 1, linkCount: 1 });

    const principleContentId = 300; // 第 3 个建出的实体
    const link = findNode(updates.get(principleContentId), "content-link");
    expect(link).toMatchObject({
      refId: 2,
      contentId: 200,
      contentType: "project-item",
      contentTitle: "反脆弱",
      children: [{ type: "formatted", text: "另一篇" }],
    });
    expect(findNode(updates.get(principleContentId), "image")).toMatchObject({
      url: "~/.editor/resources/p.png",
    });
  });

  it("文章：顶层文件夹 + frontmatter 为标签；只导选中，指向未选中文档的链接不回填", async () => {
    const plan = await scanFixture(vault(), scanDeps());
    const principle = plan.docs.find(doc => doc.title === "原则")!;
    const essay = plan.docs.find(doc => doc.title === "随笔")!;
    const { deps, calls, updates } = fakeDeps();
    const result = await runImport(
      plan,
      {
        target: "article",
        projectTitle: "",
        selected: new Set([principle.key, essay.key]),
        useSourceTags: true,
        importTables: false,
      },
      deps
    );
    expect(calls).toEqual(["article:原则[读书]", "article:随笔[]"]);
    expect(result.entityIds).toEqual([1, 2]);
    expect(result.linkCount).toBe(0);
    expect(updates.size).toBe(0);
  });

  it("扫描后来源被修改时，写入与回填都使用已预览的正文", async () => {
    const files = { "a.md": "原稿 [下一篇](b.md)", "b.md": "下一篇正文" };
    const plan = await scanFixture(memorySource(files), scanDeps());
    files["a.md"] = "改稿";
    const { deps, updates } = fakeDeps();
    const created: string[] = [];
    deps.createArticle = async ({ content }) => {
      created.push(JSON.stringify(content));
      return { id: created.length, contentId: created.length };
    };
    const result = await runImport(
      plan,
      {
        target: "article",
        projectTitle: "",
        selected: new Set([0, 1]),
        useSourceTags: false,
        importTables: false,
      },
      deps
    );
    expect(result.stopped).toBeUndefined();
    expect(created[0]).toContain("原稿");
    const linked = updates.get(1);
    expect(JSON.stringify(linked)).toContain("原稿");
    expect(findNode(linked, "content-link")).toMatchObject({ refId: 2 });
  });

  it("卡片：完整文件夹路径作层级标签，关闭 frontmatter 标签", async () => {
    const plan = await scanFixture(
      memorySource({ "a/b/c.md": "---\ntags: x\n---\nc" }),
      scanDeps()
    );
    const { deps, calls } = fakeDeps();
    await runImport(
      plan,
      {
        target: "card",
        projectTitle: "",
        selected: new Set([0]),
        useSourceTags: false,
        importTables: false,
      },
      deps
    );
    expect(calls).toEqual(["card[a/b]"]);
  });

  it("停止或写库前检查失败时保留已写入部分，标记中断", async () => {
    const plan = await scanFixture(vault(), scanDeps());
    const { deps } = fakeDeps();
    let writes = 0;
    const result = await runImport(
      plan,
      {
        target: "card",
        projectTitle: "",
        selected: new Set(plan.docs.map(d => d.key)),
        useSourceTags: false,
        importTables: false,
      },
      deps,
      {
        beforeWrite: () => {
          writes += 1;
          if (writes > 2) throw new Error("数据库已切换");
        },
      }
    );
    expect(result).toMatchObject({ stopped: "failed", error: "数据库已切换", entityIds: [1] });

    const controller = new AbortController();
    controller.abort();
    const canceled = await runImport(
      await scanFixture(vault(), scanDeps()),
      {
        target: "card",
        projectTitle: "",
        selected: new Set([0]),
        useSourceTags: false,
        importTables: false,
      },
      fakeDeps().deps,
      { signal: controller.signal }
    );
    expect(canceled.stopped).toBe("canceled");
    expect(canceled.entityIds).toEqual([]);
  });

  it("资源上传失败记警告，正文保留原地址", async () => {
    const plan = await scanFixture(
      memorySource({ "a.md": "![](p.png)", "p.png": "x" }),
      scanDeps()
    );
    const { deps } = fakeDeps();
    deps.upload = async () => null;
    const result = await runImport(
      plan,
      {
        target: "card",
        projectTitle: "",
        selected: new Set([0]),
        useSourceTags: false,
        importTables: false,
      },
      deps
    );
    expect(result.assetCount).toBe(0);
    expect(result.warnings[0]).toContain("上传失败");
  });
  it("rejects a second execution of the same preview without duplicating committed objects", async () => {
    const plan = await scanFixture(memorySource({ "a.md": "正文" }), scanDeps());
    const { deps, calls } = fakeDeps();
    const options = {
      target: "article" as const,
      projectTitle: "",
      selected: new Set([0]),
      useSourceTags: false,
      importTables: false,
    };
    await runImport(plan, options, deps);
    await expect(runImport(plan, options, deps)).rejects.toThrow("已开始执行");
    expect(calls).toEqual(["article:a[]"]);
  });

  it("preserves edits on a link conflict and continues the remaining link backfill", async () => {
    const plan = await scanFixture(
      memorySource({ "a.md": "[乙](b.md)", "b.md": "[甲](a.md)" }),
      scanDeps()
    );
    const { deps, updates } = fakeDeps();
    const replace = deps.replaceContent;
    deps.createArticle = async input => ({
      id: input.title === "a" ? 1 : 2,
      contentId: input.title === "a" ? 100 : 200,
      revision: "observed",
    });
    deps.replaceContent = async (id, body, revision) => {
      expect(revision).toBe("observed");
      if (id === 100) throw new Error("CONTENT_VERSION_CONFLICT: 用户修改");
      return replace(id, body, revision);
    };
    const result = await runImport(
      plan,
      {
        target: "article",
        projectTitle: "",
        selected: new Set([0, 1]),
        useSourceTags: false,
        importTables: false,
      },
      deps
    );
    expect(result.stopped).toBeUndefined();
    expect(result.linkCount).toBe(1);
    expect(
      result.warnings.some(warning => warning.includes("a.md") && warning.includes("已修改"))
    ).toBe(true);
    expect(updates.has(100)).toBe(false);
    expect(findNode(updates.get(200), "content-link")).toMatchObject({ refId: 1 });
  });

  it("inserts under the selected existing project parent and retains committed partial results on cancel", async () => {
    const plan = await scanFixture(memorySource({ "a.md": "甲", "b.md": "乙" }), scanDeps());
    const { deps, calls } = fakeDeps();
    const controller = new AbortController();
    const commits: number[] = [];
    const result = await runImport(
      plan,
      {
        target: "project",
        projectId: 42,
        parentItemId: 77,
        projectTitle: "",
        selected: new Set([0, 1]),
        useSourceTags: false,
        importTables: false,
      },
      deps,
      {
        signal: controller.signal,
        async onCommit(result) {
          if (result.docCount) {
            commits.push(result.docCount);
            controller.abort();
          }
        },
      }
    );
    expect(result).toMatchObject({ stopped: "canceled", docCount: 1, entityIds: [1] });
    expect(result.projectId).toBeUndefined();
    expect(calls).toEqual(["item:a<77:1"]);
    expect(commits[0]).toBe(1);
  });
});

it("retains source titles in cards and keeps them when internal links are backfilled", async () => {
  const source = memorySource({
    "one.md": "Body with [target](two.md)",
    "two.md": "# two\n\nTarget body",
  });
  const plan = await scanFixture(source, scanDeps());
  const { deps, updates } = fakeDeps();
  const bodies: Descendant[][] = [];
  deps.createCard = async input => {
    bodies.push(input.content);
    return { id: bodies.length, contentId: bodies.length * 100 };
  };
  const result = await runImport(
    plan,
    {
      target: "card",
      projectTitle: "",
      selected: new Set(plan.docs.map(doc => doc.key)),
      useSourceTags: true,
      importTables: false,
    },
    deps
  );
  expect(result.docCount).toBe(2);
  for (const [index, doc] of plan.docs.entries()) {
    expect(bodies[index][0]).toMatchObject({ type: "header", children: [{ text: doc.title }] });
    expect(bodies[index].filter(node => node.type === "header")).toHaveLength(1);
  }
  expect(updates.get(100)?.[0]).toMatchObject({ type: "header", children: [{ text: "one" }] });
  expect(findNode(updates.get(100), "content-link")).toMatchObject({
    contentType: "card",
    contentTitle: "two",
  });
});

it("keeps same-titled source parents distinct when explicit source identities define the hierarchy", async () => {
  const plan = await scanFixture(
    memorySource({ "one.md": "one", "two.md": "two", "child.md": "child" }),
    scanDeps()
  );
  const [one, two, child] = plan.docs;
  one.title = "Same";
  two.title = "Same";
  child.parentSourceId = two.path;
  const tree = buildPlanTree(plan.docs);
  expect(tree.find(node => node.doc?.path === one.path)?.children).toEqual([]);
  expect(
    tree.find(node => node.doc?.path === two.path)?.children.map(node => node.doc?.path)
  ).toEqual([child.path]);
  one.parentSourceId = child.path;
  two.parentSourceId = one.path;
  expect(() => buildPlanTree(plan.docs)).toThrow("循环");
});
