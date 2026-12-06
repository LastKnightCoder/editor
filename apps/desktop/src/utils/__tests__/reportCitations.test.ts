import { describe, expect, it } from "vitest";
import {
  TAU_REPORT_CITATION_CONSOLE_PREFIX,
  TAU_REPORT_CITATION_MESSAGE_TYPE,
  enhanceReportHtmlWithCitations,
  exportReportHtmlWithCitations,
  collectReportCitations,
  parseReportCitationBridgePayload,
  sanitizeVLCitationsInHtml,
} from "../reportCitations";

describe("reportCitations", () => {
  it("sanitizeVLCitationsInHtml 只清洗文本节点，跳过 script/style/code 与属性", () => {
    const html = `<!DOCTYPE html><html><head><style>.a::after{content:":vlref[css]{resourceId=99}"}</style></head><body>
      <p data-raw=":vlref[attr]{resourceId=99}">结论 :vlref[合法 L10｜摘要]{resourceId=2 startLine=10} 与 :vlref[幻觉]{resourceId=99}</p>
      <pre><code>:vlref[代码示例]{resourceId=99}</code></pre>
      <script>const s = ":vlref[js]{resourceId=99}";</script>
    </body></html>`;

    const result = sanitizeVLCitationsInHtml(html, {
      allowedResourceIds: [2],
      databaseName: "main.db",
      projectId: 7,
    });

    expect(result).toContain(
      ":vlref[合法 L10｜摘要]{resourceId=2 databaseName=main.db projectId=7 startLine=10}"
    );
    expect(result).not.toContain(":vlref[幻觉]");
    expect(result).toContain('data-raw=":vlref[attr]{resourceId=99}"');
    expect(result).toContain("<code>:vlref[代码示例]{resourceId=99}</code>");
    expect(result).toContain('const s = ":vlref[js]{resourceId=99}";');
    expect(result).toContain('content:":vlref[css]{resourceId=99}"');
  });

  it("enhanceReportHtmlWithCitations 渲染暖纸角标并安全转义特殊字符，未含引用时原样返回", () => {
    const plain = "<html><body><p>普通报告</p></body></html>";
    expect(enhanceReportHtmlWithCitations(plain, { databaseName: "main.db", projectId: 1 })).toBe(
      plain
    );

    const withCitation =
      "<html><body><p>结论 :vlref[Raft L4｜\"Leader\" & 'Follower' a < b]{resourceId=3 startLine=4}</p></body></html>";
    const enhanced = enhanceReportHtmlWithCitations(withCitation, {
      databaseName: "main.db",
      projectId: 1,
      resourceNames: new Map([[3, "Raft 论文.pdf"]]),
    });

    expect(enhanced).toContain('class="tau-vl-cite"');
    expect(enhanced).toContain("Raft 论文 · L4");
    expect(enhanced).toContain(
      'data-vl-preview="&quot;Leader&quot; &amp; &#39;Follower&#39; a &lt; b"'
    );
    expect(enhanced).toContain("<style data-tau-vl-cite>");
    expect(enhanced).toContain("<script data-tau-vl-cite>");
  });

  it("parseReportCitationBridgePayload 校验 console-message 与 postMessage 并拒绝跨库/跨项目载荷", () => {
    const origin = { databaseName: "main.db", projectId: 4 };
    const valid = {
      databaseName: "main.db",
      projectId: 4,
      resourceId: 12,
      startLine: 8,
      endLine: 15,
      label: "论文 L8–15",
    };

    expect(
      parseReportCitationBridgePayload(
        `${TAU_REPORT_CITATION_CONSOLE_PREFIX}${JSON.stringify(valid)}`,
        origin
      )
    ).toEqual(valid);

    expect(
      parseReportCitationBridgePayload(
        { type: TAU_REPORT_CITATION_MESSAGE_TYPE, citation: valid },
        origin
      )
    ).toEqual(valid);

    // 跨项目拒绝
    expect(
      parseReportCitationBridgePayload(
        { type: TAU_REPORT_CITATION_MESSAGE_TYPE, citation: { ...valid, projectId: 99 } },
        origin
      )
    ).toBeNull();

    // 跨数据库拒绝
    expect(
      parseReportCitationBridgePayload(
        `${TAU_REPORT_CITATION_CONSOLE_PREFIX}${JSON.stringify({ ...valid, databaseName: "other.db" })}`,
        origin
      )
    ).toBeNull();

    // 非法 resourceId 拒绝
    expect(
      parseReportCitationBridgePayload(
        { type: TAU_REPORT_CITATION_MESSAGE_TYPE, citation: { ...valid, resourceId: 0 } },
        origin
      )
    ).toBeNull();
  });
});

it.each([
  "for(let i=0;i<rows.length;i++) count++;",
  'const tag="<code>"; const style="<style>";',
  "const comparison = x < y; // </body> is just text here",
])("脚本中的比较符和标签字符串不吞掉后续正文引用：%s", script => {
  // 回归：手写标签扫描曾把脚本内容当成 HTML，导致后续正文永远留在跳过态。
  const source = `<script>${script}</script><p>:vlref[来源]{resourceId=1}</p>`;
  const html = enhanceReportHtmlWithCitations(source, { databaseName: "main.db", projectId: 1 });
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector("script")?.textContent).toBe(script);
  expect(
    JSON.parse(doc.querySelector("button[data-vlref]")?.getAttribute("data-vlref") ?? "null")
  ).toMatchObject({ resourceId: 1, projectId: 1, databaseName: "main.db" });
});

it("保留代码、属性、SVG CDATA 与动画计数，只转换普通正文", () => {
  const literal = ":vlref[示例]{resourceId=1}";
  const protectedHtml = `<svg><text><![CDATA[${literal}]]></text></svg><pre>${literal}</pre><span data-count="10">${literal}</span><i data-value="${literal}"></i>`;
  const html = enhanceReportHtmlWithCitations(protectedHtml + `<p>${literal}</p>`, {
    databaseName: "main.db",
    projectId: 1,
  });
  expect(html.slice(0, protectedHtml.length)).toBe(protectedHtml);
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector("p button")?.getAttribute("data-vlref")).not.toBeNull();
  expect(doc.querySelector("svg button, pre button, [data-count] button")).toBeNull();
});

it("实体解码一次，引用内容不能创建额外 HTML 节点", () => {
  const html = enhanceReportHtmlWithCitations(
    "<p>:vlref[A &amp; B｜x &lt; y &lt;img src=x onerror=alert(1)&gt;]{resourceId=1}</p>",
    { databaseName: "main.db", projectId: 1 }
  );
  const doc = new DOMParser().parseFromString(html, "text/html");
  const button = doc.querySelector("button[data-vlref]");
  expect(button?.textContent).toBe("A & B");
  expect(JSON.parse(button?.getAttribute("data-vlref") ?? "null").previewText).toBe(
    "x < y <img src=x onerror=alert(1)>"
  );
  expect(doc.querySelector("img")).toBeNull();
});

it("编辑保留原稿已验证定位，同时拒绝范围外的新定位及跨来源引用", () => {
  const origin = { databaseName: "main.db", projectId: 1 };
  const old = ":vlref[A]{resourceId=1 startLine=10}";
  const html = sanitizeVLCitationsInHtml(
    `<p>${old} :vlref[新坐标]{resourceId=1 startLine=20} :vlref[B]{resourceId=2} :vlref[跨库]{resourceId=1 startLine=10 databaseName=other.db}</p>`,
    {
      ...origin,
      allowedResourceIds: [2],
      retainedCitations: collectReportCitations(`<p>${old}</p>`, {
        ...origin,
        allowedResourceIds: [1, 2],
      }),
    }
  );
  expect(
    collectReportCitations(html, origin).map(target => [target.resourceId, target.startLine])
  ).toEqual([
    [1, 10],
    [2, undefined],
  ]);
  expect(
    collectReportCitations(
      sanitizeVLCitationsInHtml(`<p>${old}</p>`, {
        ...origin,
        allowedResourceIds: [],
        retainedCitations: collectReportCitations(`<p>${old}</p>`, origin),
      }),
      origin
    )
  ).toHaveLength(1);
});

it("报告导出可独立阅读且不携带定位身份或桥接脚本", () => {
  const html = exportReportHtmlWithCitations(
    "<html><body><p>结论 :vlref[A &amp; B｜摘要]{resourceId=1 databaseName=private.db projectId=7}</p></body></html>"
  );
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector("p")?.textContent).toBe("结论 [A & B]");
  expect(html).not.toMatch(/:vlref|private\.db|data-vlref|postMessage/);
  expect(doc.querySelector("script, button")).toBeNull();
});

it("报告编辑不能借用保留引用的身份改写范围外 PDF 页码或标注", () => {
  const origin = { databaseName: "main.db", projectId: 1 };
  const old = ":vlref[原引用]{resourceId=1 page=3 annotationId=99}";
  const html = sanitizeVLCitationsInHtml(
    `<p>${old} :vlref[改页码]{resourceId=1 page=200 annotationId=99} :vlref[改标注]{resourceId=1 page=3 annotationId=8888} :vlref[范围内]{resourceId=2 page=5}</p>`,
    {
      ...origin,
      allowedResourceIds: [2],
      retainedCitations: collectReportCitations(`<p>${old}</p>`, origin),
    }
  );
  expect(
    collectReportCitations(html, origin).map(({ resourceId, page, annotationId }) => ({
      resourceId,
      page,
      annotationId,
    }))
  ).toEqual([
    { resourceId: 1, page: 3, annotationId: 99 },
    { resourceId: 2, page: 5, annotationId: undefined },
  ]);
});
