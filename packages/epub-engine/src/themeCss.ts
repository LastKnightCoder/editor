import type {
  EbookColumnWidth,
  EbookFontFamily,
  EbookPageTheme,
  EbookPaletteColors,
  EbookRendererElement,
  EbookTypographyPrefs,
} from "./types";

const FONT_STACK: Record<EbookFontFamily, string | null> = {
  default:
    '"PingFang SC", "Noto Sans SC", -apple-system, BlinkMacSystemFont, "Helvetica Neue", "Microsoft YaHei", sans-serif',
  serif:
    '"Songti SC", "Noto Serif SC", "Source Han Serif SC", "STSong", Georgia, "Times New Roman", serif',
  sans: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Helvetica Neue", "Microsoft YaHei", sans-serif',
  kai: '"Kaiti SC", "STKaiti", "KaiTi", "BiauKai", serif',
  publisher: null,
};

export const PAGE_THEME_PRESETS: Record<Exclude<EbookPageTheme, "paper">, EbookPaletteColors> = {
  white: {
    background: "#ffffff",
    foreground: "#222222",
    muted: "#767676",
    accent: "#a05236",
    selection: "rgba(217, 119, 87, 0.22)",
    line: "#e8e8e8",
    isDark: false,
  },
  green: {
    background: "#e9f0e4",
    foreground: "#2b392a",
    muted: "#627560",
    accent: "#4e7a52",
    selection: "rgba(97, 121, 95, 0.24)",
    line: "#d3dfd0",
    isDark: false,
  },
  night: {
    background: "#1a1714",
    foreground: "#ddd3c3",
    muted: "#8f8373",
    accent: "#df916a",
    selection: "rgba(223, 145, 106, 0.26)",
    line: "#332c24",
    isDark: true,
  },
};

export function resolveEbookPalette(
  pageTheme: EbookPageTheme,
  hostPaperColors: EbookPaletteColors
): EbookPaletteColors {
  if (pageTheme === "paper") return hostPaperColors;
  return PAGE_THEME_PRESETS[pageTheme];
}

export function columnMaxInlineSize(width: EbookColumnWidth): number {
  switch (width) {
    case "narrow":
      return 600;
    case "wide":
      return 860;
    case "medium":
    default:
      return 720;
  }
}

export function buildEbookContentCss(
  prefs: EbookTypographyPrefs,
  palette: EbookPaletteColors
): string {
  const font = FONT_STACK[prefs.fontFamily];
  const fontRule = font ? `font-family: ${font} !important;` : "";
  const alignRule = prefs.justify ? "text-align: justify;" : "text-align: start;";
  return `
@namespace epub "http://www.idpf.org/2007/ops";
html {
  color-scheme: ${palette.isDark ? "dark" : "light"};
  background: ${palette.background} !important;
  color: ${palette.foreground} !important;
  font-size: ${prefs.fontSize}px !important;
}
body {
  background: transparent !important;
  color: ${palette.foreground} !important;
  ${fontRule}
  line-height: ${prefs.lineHeight} !important;
  -webkit-font-smoothing: antialiased;
  overflow-wrap: break-word;
  word-break: normal;
}
p, li, blockquote, dd {
  line-height: ${prefs.lineHeight} !important;
  ${alignRule}
}
p {
  margin-top: 0;
  margin-bottom: ${prefs.paragraphSpacing}em !important;
}
${font ? `p, div, span, li, blockquote, h1, h2, h3, h4, h5, h6 { ${fontRule} }` : ""}
h1, h2, h3, h4, h5, h6 {
  color: ${palette.foreground} !important;
  line-height: 1.38 !important;
}
a:any-link {
  color: ${palette.accent} !important;
  text-decoration-thickness: 1px;
  text-underline-offset: 2px;
}
blockquote {
  border-left: 3px solid ${palette.line};
  padding-left: 1em;
  margin-left: 0;
  color: ${palette.muted};
}
pre, code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace !important;
}
img, svg, video {
  max-width: 100% !important;
  height: auto;
}
img {
  cursor: zoom-in;
}
::selection {
  background: ${palette.selection};
}
`;
}

export function applyRendererLayout(
  renderer: EbookRendererElement | null | undefined,
  prefs: EbookTypographyPrefs,
  css: string
): void {
  if (!renderer) return;
  renderer.setAttribute("flow", prefs.flow);
  const maxInline = columnMaxInlineSize(prefs.columnWidth);
  const columns = prefs.flow === "paginated" && prefs.spread ? 2 : 1;
  renderer.setAttribute("max-column-count", String(columns));
  renderer.setAttribute(
    "max-inline-size",
    `${columns === 2 ? Math.round(maxInline * 0.78) : maxInline}px`
  );
  renderer.setAttribute("gap", columns === 2 ? "6%" : "4%");
  renderer.setAttribute("margin", prefs.flow === "scrolled" ? "28px" : "40px");
  renderer.setStyles?.(css);
}
