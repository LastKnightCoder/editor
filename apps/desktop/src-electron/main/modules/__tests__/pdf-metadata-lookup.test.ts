import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock("electron-log", () => ({ default: { warn: vi.fn() } }));

import {
  fromArxivAtom,
  fromCrossref,
  lookupIdentifier,
  parseIdentifier,
} from "../pdf-metadata-lookup";

describe("parseIdentifier", () => {
  it("认出 DOI、doi.org 链接、各种 arXiv 写法，arXiv 的 10.48550 DOI 走 arXiv", () => {
    expect(parseIdentifier("https://doi.org/10.1145/3292500.3330701.")).toEqual({
      kind: "doi",
      id: "10.1145/3292500.3330701",
    });
    expect(parseIdentifier("arXiv:2305.10601v2")).toEqual({ kind: "arxiv", id: "2305.10601" });
    expect(parseIdentifier("https://arxiv.org/pdf/2305.10601")).toEqual({
      kind: "arxiv",
      id: "2305.10601",
    });
    expect(parseIdentifier("2305.10601")).toEqual({ kind: "arxiv", id: "2305.10601" });
    expect(parseIdentifier("arXiv:hep-th/9901001")).toEqual({
      kind: "arxiv",
      id: "hep-th/9901001",
    });
    expect(parseIdentifier("hep-th/9901001v3")).toEqual({ kind: "arxiv", id: "hep-th/9901001" });
    expect(parseIdentifier("math.GT/0309136")).toEqual({ kind: "arxiv", id: "math.GT/0309136" });
    expect(parseIdentifier("10.48550/arXiv.2305.10601")).toEqual({
      kind: "arxiv",
      id: "2305.10601",
    });
    expect(parseIdentifier("lecture 4")).toBeNull();
  });
});

describe("响应映射", () => {
  it("Crossref：作者拼名、年份按出版日期优先、出处取期刊名", () => {
    const meta = fromCrossref(
      {
        title: ["Attention Is All You Need"],
        author: [{ given: "Ashish", family: "Vaswani" }, { name: "Google Brain" }],
        issued: { "date-parts": [[2017, 6]] },
        "published-print": { "date-parts": [[2018]] },
        "container-title": ["NeurIPS"],
        DOI: "10.5555/3295222",
      },
      "10.5555/3295222"
    );
    expect(meta).toEqual({
      title: "Attention Is All You Need",
      author: "Ashish Vaswani, Google Brain",
      pubYear: 2018,
      venue: "NeurIPS",
      doi: "10.5555/3295222",
    });
  });

  it("arXiv Atom：解码实体、折叠换行；没有 entry 视为不存在", () => {
    const xml = `<feed><entry><id>http://arxiv.org/abs/2305.10601v2</id>
      <published>2023-05-17T17:59:41Z</published>
      <title>Tree of Thoughts: Deliberate Problem
  Solving &amp; LLMs</title>
      <author><name>Shunyu Yao</name></author><author><name>Dian Yu</name></author>
    </entry></feed>`;
    expect(fromArxivAtom(xml, "2305.10601")).toEqual({
      title: "Tree of Thoughts: Deliberate Problem Solving & LLMs",
      author: "Shunyu Yao, Dian Yu",
      pubYear: 2023,
      venue: "arXiv",
      doi: "arXiv:2305.10601",
    });
    expect(fromArxivAtom("<feed></feed>", "x")).toBeNull();
  });
});

describe("lookupIdentifier", () => {
  it("404 与认不出的输入给出可区分的错误码，不抛网络原始错误", async () => {
    const notFound = vi.fn(async () => new Response("", { status: 404 }));
    await expect(lookupIdentifier("10.1234/x", { fetchImpl: notFound })).rejects.toMatchObject({
      code: "not-found",
    });
    await expect(lookupIdentifier("lecture 4")).rejects.toMatchObject({ code: "invalid" });
    const offline = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(lookupIdentifier("10.1234/x", { fetchImpl: offline })).rejects.toMatchObject({
      code: "network",
    });
  });
});
