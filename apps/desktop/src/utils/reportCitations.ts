import { parse, type DefaultTreeAdapterMap } from "parse5";
import { DEFAULT_THEME_KEY, getTheme, type SemanticTokens, type ThemeMode } from "@tau/themes";
import {
  VL_CITATION_DIRECTIVE_REGEX,
  formatVLCitationDirective,
  formatVLCitationLocation,
  parseVLCitationDirective,
  isVLCitationInScope,
  type VLCitationScope,
  type VLCitationTarget,
} from "./vlCitation";

export const TAU_REPORT_CITATION_CONSOLE_PREFIX = "__TAU_VL_CITATION__:";
export const TAU_REPORT_CITATION_MESSAGE_TYPE = "tau-vl-citation";

const SKIP_TEXT_TAGS = new Set(["script", "style", "code", "pre", "textarea", "title"]);

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** 按 HTML 解析结果改写文本的源码区间，未改动的 JS、CSS、属性与实体保持原字节。 */
export function transformHtmlTextNodes(
  html: string,
  transform: (text: string) => string | undefined
): string {
  const edits: { start: number; end: number; value: string }[] = [];
  const visit = (node: DefaultTreeAdapterMap["node"]) => {
    if (
      "tagName" in node &&
      (node.namespaceURI !== "http://www.w3.org/1999/xhtml" ||
        SKIP_TEXT_TAGS.has(node.tagName) ||
        node.tagName === "template" ||
        node.attrs.some(attr => attr.name === "data-count"))
    )
      return;
    if (node.nodeName === "#text" && "value" in node && node.sourceCodeLocation) {
      const value = transform(node.value);
      if (value !== undefined) {
        const { startOffset: start, endOffset: end } = node.sourceCodeLocation;
        edits.push({ start, end, value });
      }
    }
    if ("childNodes" in node) node.childNodes.forEach(visit);
  };
  visit(parse(html, { sourceCodeLocationInfo: true }));
  for (const edit of edits.sort((a, b) => b.start - a.start)) {
    html = html.slice(0, edit.start) + edit.value + html.slice(edit.end);
  }
  return html;
}

const replaceCitations = (text: string, replace: (raw: string) => string): string | undefined => {
  const matches = [...text.matchAll(VL_CITATION_DIRECTIVE_REGEX)];
  if (!matches.length) return undefined;
  let result = "";
  let offset = 0;
  for (const match of matches) {
    const index = match.index;
    result += escapeHtml(text.slice(offset, index)) + replace(match[0]);
    offset = index + match[0].length;
  }
  return result + escapeHtml(text.slice(offset));
};

const citationCoordinates = (target: VLCitationTarget): string =>
  JSON.stringify([
    target.resourceId,
    target.startLine,
    target.endLine,
    target.startOffset,
    target.endOffset,
    target.timeMs,
    target.page,
    target.annotationId,
  ]);

/** 编辑报告只豁免原稿已校验过的定位，不扩大本轮新增引用的资料范围。 */
export function sanitizeVLCitationsInHtml(
  html: string,
  options: VLCitationScope & {
    databaseName: string;
    projectId: number;
    retainedCitations?: readonly VLCitationTarget[];
  }
): string {
  const retained = new Set(
    (options.retainedCitations ?? [])
      .filter(target =>
        isVLCitationInScope(target, {
          databaseName: options.databaseName,
          projectId: options.projectId,
        })
      )
      .map(citationCoordinates)
  );
  return transformHtmlTextNodes(html, text =>
    replaceCitations(text, raw => {
      const parsed = parseVLCitationDirective(raw, options);
      if (
        !parsed ||
        !isVLCitationInScope(parsed, {
          databaseName: options.databaseName,
          projectId: options.projectId,
        })
      )
        return "";
      if (!isVLCitationInScope(parsed, options) && !retained.has(citationCoordinates(parsed)))
        return "";
      return escapeHtml(formatVLCitationDirective(parsed));
    })
  );
}

export function collectReportCitations(html: string, scope: VLCitationScope): VLCitationTarget[] {
  const citations: VLCitationTarget[] = [];
  transformHtmlTextNodes(html, text => {
    for (const match of text.matchAll(VL_CITATION_DIRECTIVE_REGEX)) {
      const parsed = parseVLCitationDirective(match[0], scope);
      if (parsed && isVLCitationInScope(parsed, scope)) citations.push(parsed);
    }
    return undefined;
  });
  return citations;
}

/** 可独立阅读的报告导出只保留来源标签，不包含宿主桥接与定位身份。 */
export function exportReportHtmlWithCitations(html: string): string {
  return transformHtmlTextNodes(html, text =>
    replaceCitations(text, raw => {
      const target = parseVLCitationDirective(raw);
      return target
        ? escapeHtml(`[${target.label || target.resourceName || `#${target.resourceId}`}]`)
        : "";
    })
  );
}

const buildCitationRuntimeBlock = (jumpHint: string, tokens: SemanticTokens): string => {
  const safeJumpHint = JSON.stringify(jumpHint).replace(/</g, "\\u003c");
  const safePrefix = JSON.stringify(TAU_REPORT_CITATION_CONSOLE_PREFIX);
  const safeMsgType = JSON.stringify(TAU_REPORT_CITATION_MESSAGE_TYPE);
  return `
<style data-tau-vl-cite>
:root {
  ${(["accent", "accent-soft", "accent-text", "bg-selected", "bg-surface", "ink-1", "focus-ring", "shadow-float"] as const).map(word => `--tau-${word}: ${tokens[word]};`).join("\n  ")}
}
.tau-vl-cite {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin: 0 2px;
  padding: 1px 6px;
  border: 1px solid color-mix(in srgb, var(--tau-accent) 24%, transparent);
  border-radius: 5px;
  background: var(--tau-accent-soft);
  color: var(--tau-accent-text);
  font-family: inherit;
  font-size: 0.78em;
  font-weight: 500;
  line-height: 1.45;
  vertical-align: 0.08em;
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
}
.tau-vl-cite:hover {
  background: var(--tau-bg-selected);
  border-color: color-mix(in srgb, var(--tau-accent) 42%, transparent);
}
.tau-vl-cite:focus-visible {
  outline: 2px solid var(--tau-focus-ring);
  outline-offset: 1px;
}
.tau-vl-cite-tip {
  position: fixed;
  z-index: 2147483647;
  max-width: 280px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--tau-bg-surface);
  color: var(--tau-ink-1);
  font-size: 12px;
  line-height: 1.45;
  box-shadow: var(--tau-shadow-float);
  pointer-events: none;
  opacity: 0;
  transition: opacity 120ms ease;
}
.tau-vl-cite-tip.open { opacity: 1; }
.tau-vl-cite-tip-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
  font-weight: 600;
  margin-bottom: 3px;
}
.tau-vl-cite-tip-loc {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  opacity: 0.75;
  flex-shrink: 0;
}
.tau-vl-cite-tip-preview {
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  opacity: 0.88;
}
.tau-vl-cite-tip-hint {
  margin-top: 4px;
  font-size: 11px;
  opacity: 0.65;
}
@media print {
  .tau-vl-cite {
    border: none;
    background: transparent;
    color: inherit;
    padding: 0;
  }
  .tau-vl-cite-tip { display: none !important; }
}
</style>
<script data-tau-vl-cite>
(function () {
  if (window.__tauVlCitationInit) return;
  window.__tauVlCitationInit = true;
  var PREFIX = ${safePrefix};
  var MSG_TYPE = ${safeMsgType};
  var JUMP_HINT = ${safeJumpHint};
  var tip = null;

  function ensureTip() {
    if (tip) return tip;
    tip = document.createElement("div");
    tip.className = "tau-vl-cite-tip";
    document.body.appendChild(tip);
    return tip;
  }

  function hideTip() {
    if (tip) tip.classList.remove("open");
  }

  function showTip(btn) {
    var el = ensureTip();
    var title = btn.getAttribute("data-vl-title") || "";
    var loc = btn.getAttribute("data-vl-loc") || "";
    var preview = btn.getAttribute("data-vl-preview") || "";
    el.textContent = "";
    var head = document.createElement("div");
    head.className = "tau-vl-cite-tip-head";
    var titleSpan = document.createElement("span");
    titleSpan.textContent = title;
    head.appendChild(titleSpan);
    if (loc) {
      var locSpan = document.createElement("span");
      locSpan.className = "tau-vl-cite-tip-loc";
      locSpan.textContent = loc;
      head.appendChild(locSpan);
    }
    el.appendChild(head);
    if (preview) {
      var previewDiv = document.createElement("div");
      previewDiv.className = "tau-vl-cite-tip-preview";
      previewDiv.textContent = preview;
      el.appendChild(previewDiv);
    }
    var hintDiv = document.createElement("div");
    hintDiv.className = "tau-vl-cite-tip-hint";
    hintDiv.textContent = JUMP_HINT;
    el.appendChild(hintDiv);

    var rect = btn.getBoundingClientRect();
    el.classList.add("open");
    var tipW = el.offsetWidth || 240;
    var tipH = el.offsetHeight || 60;
    var left = Math.max(8, Math.min(window.innerWidth - tipW - 8, rect.left + rect.width / 2 - tipW / 2));
    var top = rect.top - tipH - 8;
    if (top < 8) top = rect.bottom + 8;
    el.style.left = left + "px";
    el.style.top = top + "px";
  }

  document.addEventListener("mouseover", function (e) {
    var btn = e.target && e.target.closest ? e.target.closest(".tau-vl-cite") : null;
    if (btn) showTip(btn);
  });
  document.addEventListener("mouseout", function (e) {
    var btn = e.target && e.target.closest ? e.target.closest(".tau-vl-cite") : null;
    if (btn) hideTip();
  });
  window.addEventListener("scroll", hideTip, true);

  document.addEventListener("click", function (e) {
    var btn = e.target && e.target.closest ? e.target.closest(".tau-vl-cite") : null;
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    var raw = btn.getAttribute("data-vlref");
    if (!raw) return;
    try {
      var citation = JSON.parse(raw);
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: MSG_TYPE, citation: citation }, "*");
      }
      console.info(PREFIX + JSON.stringify(citation));
    } catch (_) {}
  });
})();
</script>`;
};

/**
 * 将报告 HTML 文本节点中的 :vlref[...] 渲染为可交互的暖纸角标按钮，并注入
 * 悬停预览与安全点击桥接脚本。原始 HTML 未包含 :vlref 时原样返回。
 */
export function enhanceReportHtmlWithCitations(
  html: string,
  options: {
    databaseName: string;
    projectId: number;
    resourceNames?: ReadonlyMap<number, string>;
    jumpHint?: string;
    missingLabel?: string;
    theme?: { key: string; mode: ThemeMode };
  }
): string {
  if (!html || !html.includes(":vlref[")) return html;
  let replacedCount = 0;

  const transformed = transformHtmlTextNodes(html, text => {
    return replaceCitations(text, match => {
      const parsed = parseVLCitationDirective(match, {
        databaseName: options.databaseName,
        projectId: options.projectId,
      });
      if (!parsed || !isVLCitationInScope(parsed, options)) return "";

      replacedCount += 1;
      const resourceName = options.resourceNames?.get(parsed.resourceId);
      const locationText = formatVLCitationLocation(parsed);
      const shortName = resourceName?.replace(/\.[^.]+$/, "");
      const badgeLabel = shortName
        ? locationText
          ? `${shortName.slice(0, 10)}${shortName.length > 10 ? "…" : ""} · ${locationText}`
          : `${shortName.slice(0, 12)}${shortName.length > 12 ? "…" : ""}`
        : parsed.label || `#${parsed.resourceId}`;

      const payload: VLCitationTarget = {
        ...parsed,
        databaseName: parsed.databaseName || options.databaseName,
        projectId: parsed.projectId ?? options.projectId,
        ...(resourceName ? { resourceName } : {}),
      };

      const titleAttr = escapeHtml(
        resourceName || parsed.label || options.missingLabel || `#${parsed.resourceId}`
      );
      const locAttr = escapeHtml(locationText || "");
      const previewAttr = escapeHtml(parsed.previewText || "");
      const payloadAttr = escapeHtml(JSON.stringify(payload));
      const ariaAttr = escapeHtml(
        [resourceName || parsed.label || `#${parsed.resourceId}`, locationText]
          .filter(Boolean)
          .join(" ")
      );

      return `<button type="button" class="tau-vl-cite" data-vlref="${payloadAttr}" data-vl-title="${titleAttr}" data-vl-loc="${locAttr}" data-vl-preview="${previewAttr}" aria-label="${ariaAttr}">${escapeHtml(badgeLabel)}</button>`;
    });
  });

  if (replacedCount === 0) return transformed;

  const theme = getTheme(options.theme?.key ?? DEFAULT_THEME_KEY) ?? getTheme(DEFAULT_THEME_KEY);
  if (!theme) throw new Error("Report citation theme is unavailable");
  const runtimeBlock = buildCitationRuntimeBlock(
    options.jumpHint || "点击跳转到原文定位",
    theme[options.theme?.mode ?? "light"].tokens
  );
  const document = parse(transformed, { sourceCodeLocationInfo: true });
  const htmlNode = document.childNodes.find(node => "tagName" in node && node.tagName === "html");
  const body =
    htmlNode && "childNodes" in htmlNode
      ? htmlNode.childNodes.find(node => "tagName" in node && node.tagName === "body")
      : undefined;
  const bodyCloseIndex =
    body && "tagName" in body ? (body.sourceCodeLocation?.endTag?.startOffset ?? -1) : -1;
  if (bodyCloseIndex !== -1) {
    return `${transformed.slice(0, bodyCloseIndex)}${runtimeBlock}\n${transformed.slice(bodyCloseIndex)}`;
  }
  return `${transformed}\n${runtimeBlock}`;
}

const toPositiveInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;

const toNonNegativeInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

/** 严格校验来自报告 webview/iframe 桥接通道的引用点击载荷 */
export function parseReportCitationBridgePayload(
  raw: unknown,
  expectedOrigin: { databaseName: string; projectId: number }
): VLCitationTarget | null {
  let obj: Record<string, unknown> | null = null;
  if (typeof raw === "string") {
    if (!raw.startsWith(TAU_REPORT_CITATION_CONSOLE_PREFIX)) return null;
    try {
      const parsed = JSON.parse(raw.slice(TAU_REPORT_CITATION_CONSOLE_PREFIX.length));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        obj = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const envelope = raw as Record<string, unknown>;
    if (envelope.type !== TAU_REPORT_CITATION_MESSAGE_TYPE) return null;
    if (
      envelope.citation &&
      typeof envelope.citation === "object" &&
      !Array.isArray(envelope.citation)
    ) {
      obj = envelope.citation as Record<string, unknown>;
    }
  }

  if (!obj) return null;

  const resourceId = toPositiveInt(obj.resourceId);
  if (!resourceId) return null;

  const databaseName =
    typeof obj.databaseName === "string" && obj.databaseName.trim()
      ? obj.databaseName.trim()
      : expectedOrigin.databaseName;
  const projectId = toPositiveInt(obj.projectId) ?? expectedOrigin.projectId;

  // 严格限定当前库与当前项目，拒绝跨来源伪造载荷
  if (
    databaseName.replace(/\.db$/, "") !== expectedOrigin.databaseName.replace(/\.db$/, "") ||
    projectId !== expectedOrigin.projectId
  ) {
    return null;
  }

  const startLine = toPositiveInt(obj.startLine);
  const endLine = toPositiveInt(obj.endLine);
  const startOffset = toNonNegativeInt(obj.startOffset);
  const endOffset = toNonNegativeInt(obj.endOffset);
  const timeMs = toNonNegativeInt(obj.timeMs);
  const label =
    typeof obj.label === "string" && obj.label.trim() ? obj.label.trim().slice(0, 120) : undefined;
  const previewText =
    typeof obj.previewText === "string" && obj.previewText.trim()
      ? obj.previewText.trim().slice(0, 300)
      : undefined;
  const resourceName =
    typeof obj.resourceName === "string" && obj.resourceName.trim()
      ? obj.resourceName.trim().slice(0, 160)
      : undefined;

  return {
    databaseName,
    projectId,
    resourceId,
    ...(resourceName ? { resourceName } : {}),
    ...(startLine !== undefined ? { startLine } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    ...(startOffset !== undefined ? { startOffset } : {}),
    ...(endOffset !== undefined ? { endOffset } : {}),
    ...(timeMs !== undefined ? { timeMs } : {}),
    ...(label ? { label } : {}),
    ...(previewText ? { previewText } : {}),
  };
}
