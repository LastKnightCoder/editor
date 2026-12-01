import type { ContentNode, PublishedData } from "@tau/plugins/publish-data";
import type { PublicShareUnavailable, ShareErrorBody } from "../../contracts";

/**
 * dev:web 的模拟分享服务（VITE_MOCK_API=true）：替换 window.fetch 里 /api 的请求。
 * /demo 为可读正文；/missing、/cancelled、/disabled、/down 分别对应四种无法查看页面。
 */
const text = (value: string): ContentNode => ({ type: "formatted", text: value });
const paragraph = (value: string): ContentNode => ({ type: "paragraph", children: [text(value)] });

const chart = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300"><rect width="600" height="300" fill="#eef3f6"/><polyline fill="none" stroke="#c0703a" stroke-width="4" points="0,270 90,252 180,234 270,210 360,174 450,120 540,66 600,78"/></svg>`;

const demo: PublishedData = {
  version: 1,
  key: "demo",
  meta: { type: "doc", publishTime: Date.UTC(2026, 10, 28) },
  content: {
    id: 0,
    projectId: 0,
    title: "《置身事内》读书笔记",
    breadcrumb: [],
    createTime: Date.UTC(2026, 10, 20),
    updateTime: Date.UTC(2026, 10, 28),
    content: [
      paragraph(
        "这本书把地方政府放在经济发展的中心位置来讲。读完最深的印象是：土地、财政与基建三件事是一套连在一起的机制。"
      ),
      { type: "header", level: 2, children: [text("一、土地财政")] },
      paragraph("分税制改革后，地方财政收入占比下降，但支出责任没有同步下降。缺口靠土地出让来补。"),
      {
        type: "image",
        url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(chart)}`,
        naturalWidth: 600,
        naturalHeight: 300,
        description: "图 1　土地出让收入走势",
        children: [text("")],
      },
      {
        type: "blockquote",
        children: [paragraph("土地出让收入不是税，却比很多税更像地方政府的「第二财政」。")],
      },
      { type: "header", level: 2, children: [text("二、城投与债务")] },
      { type: "classroom.timeline", children: [text("")] },
      { type: "math.figure", children: [text("")] },
      paragraph("上面两块无法显示时，这一段照常可读。"),
    ],
  },
  pluginRenderers: [
    {
      runtimeVersion: 1,
      entry: "/api/v1/public/shares/demo/p/center/math.figure/1.0.0/mock/main.js",
      nodeTypes: ["math.figure"],
      manifest: {
        formatVersion: 3,
        apiVersion: 1,
        platform: "portable",
        profile: "web-v1",
        targets: { desktop: { minAppVersion: "0.59.1" }, android: { minAppVersion: "0.2.2" } },
        format: "cjs",
        id: "math.figure",
        name: "数学图形",
        version: "1.0.0",
        main: "main.js",
        integrity: { "main.js": "0".repeat(64) },
      } as unknown as NonNullable<PublishedData["pluginRenderers"]>[number]["manifest"],
    },
  ],
};

const shortCard: PublishedData = {
  version: 1,
  key: "card",
  meta: { type: "card", publishTime: Date.UTC(2026, 11, 1) },
  content: {
    id: 0,
    tags: [],
    createTime: Date.UTC(2026, 11, 1),
    updateTime: Date.UTC(2026, 11, 1),
    content: [
      paragraph(
        "写卡片的时候最舒服的状态，其实是根本不用先想标题。一个刚冒出来的念头，直接落第一句话就好。"
      ),
      paragraph(
        "如果系统硬把第一句话拎出来放大当标题，反而把原本自然连贯的语气打断了——读者会以为第一句是总领全篇的口号，其实它只是随手起个头。"
      ),
      paragraph(
        "真正成熟的笔记工具应该接受「无标题」是一种常态，而不是把它当成需要自动修补的残缺。"
      ),
    ],
  },
};

const UNAVAILABLE: Record<string, [number, PublicShareUnavailable["status"]]> = {
  missing: [404, "not_found"],
  cancelled: [410, "cancelled"],
  disabled: [451, "disabled"],
  down: [503, "unavailable"],
};

const delay = () => new Promise(resolve => setTimeout(resolve, 400));

function failure(status: number, shareStatus: PublicShareUnavailable["status"]) {
  const body: ShareErrorBody = {
    error: { code: "NOT_FOUND", message: "mock", details: { status: shareStatus } },
  };
  return Response.json(body, { status });
}

export function installMockApi() {
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/"))
      return realFetch(input, init);
    await delay();
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    if (url.pathname === "/api/v1/public/reports" && method === "POST")
      return Response.json({ data: { ok: true } }, { status: 201 });
    const [, , , , , shareId, ...rest] = url.pathname.split("/");
    if (rest.length) return new Response("", { status: 503 });
    if (shareId === "demo") return Response.json({ data: demo });
    if (shareId === "card") return Response.json({ data: shortCard });
    const [status, shareStatus] = UNAVAILABLE[shareId] ?? [404, "not_found"];
    return failure(status, shareStatus);
  };
}
