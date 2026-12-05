import { useEditorI18n } from "../../../../../i18n";
import React, { useEffect, useRef, useState } from "react";
import { Tooltip } from "@tau/ui";
import { CircleAlert, Code, Copy, Download, Eye, Loader2, Maximize2, RotateCw } from "lucide-react";
import { measurePerformance } from "@tau/shared/performance";
import { useDebounce, useCreation } from "ahooks";
import { LazySyntaxHighlighter, FullscreenPortal, useDocumentTheme } from "@tau/shared";
import { renderMermaidSvg } from "../mermaid-render-core";

export interface MermaidRendererProps {
  code: string;
  /** 是否为暗色主题 */
  isDark?: boolean;
  /** antd message 实例，由消费端通过 App.useApp() 获取后传入 */
  /** 结构兼容 antd message 与 @tau/ui toast（success/error 单参调用同构） */
  messageApi?: { success(msg: string): unknown; error(msg: string): unknown };
  /** 可选的 key 用于刷新 */
  refreshKey?: number;
}

const MermaidRenderer: React.FC<MermaidRendererProps> = ({
  code,
  isDark = false,
  messageApi,
  refreshKey,
}) => {
  const { t } = useEditorI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const [svgContent, setSvgContent] = useState<string>("");
  const [error, setError] = useState<string | true>("");
  const errorText = error === true ? t("code.renderFailed") : error;
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [internalRefreshKey, setInternalRefreshKey] = useState(0);
  // 配色取 <html> 上的 --tau-*，主题族变化也要重绘
  const documentTheme = useDocumentTheme();
  const debouncedCode = useDebounce(code, {
    wait: 500,
  });

  const mermaidId = useCreation(() => {
    return `mermaid-${Math.random().toString(36).substring(2, 11)}`;
  }, []);
  const renderSeqRef = useRef(0);

  useEffect(() => {
    const perf = measurePerformance("mermaid-render");
    let isMounted = true;
    const renderId = `${mermaidId}-${++renderSeqRef.current}`;

    const renderMermaid = async () => {
      try {
        if (!isMounted) return;
        setIsLoading(true);
        setError("");

        const svg = await renderMermaidSvg({
          code: debouncedCode,
          mermaidId: renderId,
          isDark,
        });

        if (isMounted) {
          setError("");
          setSvgContent(svg);
          if (containerRef.current) {
            containerRef.current.innerHTML = svg;
          }
        }
      } catch (err) {
        if (isMounted) {
          setError(err instanceof Error && err.message ? err.message : true);
        }
      } finally {
        if (isMounted) {
          setIsLoading(false);
          perf.end();
        }
      }
    };

    if (debouncedCode) {
      renderMermaid();
    }

    return () => {
      isMounted = false;
    };
  }, [debouncedCode, isDark, documentTheme, mermaidId, refreshKey, internalRefreshKey]);

  const handleRefresh = () => {
    setInternalRefreshKey(prev => prev + 1);
  };

  const handleCopySource = () => {
    navigator.clipboard.writeText(code).then(
      () => {
        messageApi?.success(t("code.sourceCopied"));
      },
      () => {
        messageApi?.error(t("code.clipboardFailed"));
      }
    );
  };

  const handleDownload = async () => {
    if (!containerRef.current) {
      messageApi?.error(t("code.diagramNotRendered"));
      return;
    }

    try {
      const svgElement = containerRef.current.querySelector("svg");
      if (!svgElement) {
        messageApi?.error(t("code.diagramMissing"));
        return;
      }

      // 克隆 SVG 元素以避免修改原始元素
      const clonedSvg = svgElement.cloneNode(true) as SVGElement;

      const bbox = svgElement.getBBox();
      const width = bbox.width || svgElement.clientWidth || 800;
      const height = bbox.height || svgElement.clientHeight || 600;

      clonedSvg.setAttribute("width", String(width));
      clonedSvg.setAttribute("height", String(height));
      clonedSvg.setAttribute("viewBox", `${bbox.x || 0} ${bbox.y || 0} ${width} ${height}`);

      const canvas = document.createElement("canvas");
      const scale = 2; // 提高分辨率
      canvas.width = width * scale;
      canvas.height = height * scale;

      const ctx = canvas.getContext("2d");
      if (!ctx) {
        messageApi?.error(t("code.canvasFailed"));
        return;
      }

      ctx.scale(scale, scale);
      ctx.fillStyle = isDark ? "#000000" : "#ffffff";
      ctx.fillRect(0, 0, width, height);

      // 将 SVG 转换为图片
      const svgString = new XMLSerializer().serializeToString(clonedSvg);
      const svgBlob = new Blob([svgString], {
        type: "image/svg+xml;charset=utf-8",
      });
      const url = URL.createObjectURL(svgBlob);

      const img = new Image();
      img.onload = () => {
        ctx.drawImage(img, 0, 0, width, height);
        URL.revokeObjectURL(url);

        canvas.toBlob(blob => {
          if (blob) {
            const downloadUrl = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = downloadUrl;
            a.download = "mermaid-diagram.png";
            a.click();
            URL.revokeObjectURL(downloadUrl);
            messageApi?.success(t("code.downloaded"));
          } else {
            messageApi?.error(t("code.downloadFailed"));
          }
        });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        messageApi?.error(t("code.imageConversionFailed"));
      };
      img.src = url;
    } catch (err) {
      console.error("Download error:", err);
      messageApi?.error(t("code.downloadFailed"));
    }
  };

  const renderContent = () => {
    if (viewMode === "preview") {
      if (isLoading) {
        return (
          <div className="flex min-h-[320px] items-center justify-center">
            <Loader2 size={28} className="animate-spin text-gray-400" />
          </div>
        );
      }

      if (error) {
        return (
          <div className="m-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm dark:border-red-900/50 dark:bg-red-950/50">
            <div className="flex items-center gap-2 font-medium text-red-600 dark:text-red-400">
              <CircleAlert size={16} />
              {t("code.renderError")}
            </div>
            <p className="mt-1 pl-6 text-xs text-red-500/90 dark:text-red-400/80">{errorText}</p>
          </div>
        );
      }

      return (
        <div className="bg-surface flex-1 overflow-auto">
          <div
            ref={containerRef}
            dangerouslySetInnerHTML={{ __html: svgContent }}
            className="flex min-h-[320px] items-center justify-center p-5 [&_svg]:h-auto [&_svg]:max-w-full"
          />
        </div>
      );
    } else {
      return (
        <div className="flex-1 overflow-auto bg-gray-50 p-3 dark:bg-neutral-900">
          <LazySyntaxHighlighter language="mermaid" isDark={isDark}>
            {code}
          </LazySyntaxHighlighter>
        </div>
      );
    }
  };

  return (
    <>
      <div className="flex h-full flex-col overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm dark:border-neutral-700 dark:bg-neutral-900">
        {/* 顶部工具栏 */}
        <div className="flex items-center justify-between gap-3 border-b border-gray-200 bg-gray-50 px-3 py-2 dark:border-neutral-700 dark:bg-neutral-800">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-gray-700 dark:text-gray-200">
              {t("code.mermaidTitle")}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <Tooltip content={t("code.refresh")}>
              <button
                className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-sm font-medium text-gray-600 transition hover:bg-gray-100 hover:text-gray-900 active:translate-y-px dark:text-gray-300 dark:hover:bg-neutral-700 dark:hover:text-white"
                onClick={handleRefresh}
              >
                <RotateCw size={16} />
              </button>
            </Tooltip>
            <Tooltip content={t(viewMode === "preview" ? "code.viewSource" : "code.viewPreview")}>
              <button
                className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-sm font-medium text-gray-600 transition hover:bg-gray-100 hover:text-gray-900 active:translate-y-px dark:text-gray-300 dark:hover:bg-neutral-700 dark:hover:text-white"
                onClick={() => setViewMode(viewMode === "preview" ? "source" : "preview")}
              >
                {viewMode === "preview" ? <Code size={16} /> : <Eye size={16} />}
              </button>
            </Tooltip>
            {viewMode === "source" && (
              <Tooltip content={t("code.copySource")}>
                <button
                  className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-sm font-medium text-gray-600 transition hover:bg-gray-100 hover:text-gray-900 active:translate-y-px dark:text-gray-300 dark:hover:bg-neutral-700 dark:hover:text-white"
                  onClick={handleCopySource}
                >
                  <Copy size={16} />
                </button>
              </Tooltip>
            )}
            {viewMode === "preview" && svgContent && (
              <Tooltip content={t("code.downloadImage")}>
                <button
                  className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-sm font-medium text-gray-600 transition hover:bg-gray-100 hover:text-gray-900 active:translate-y-px dark:text-gray-300 dark:hover:bg-neutral-700 dark:hover:text-white"
                  onClick={handleDownload}
                >
                  <Download size={16} />
                </button>
              </Tooltip>
            )}
            <Tooltip content={t("code.fullscreen")}>
              <button
                className="inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 text-sm font-medium text-gray-600 transition hover:bg-gray-100 hover:text-gray-900 active:translate-y-px dark:text-gray-300 dark:hover:bg-neutral-700 dark:hover:text-white"
                onClick={() => setIsFullscreen(true)}
              >
                <Maximize2 size={16} />
              </button>
            </Tooltip>
          </div>
        </div>

        {/* 内容区 */}
        {renderContent()}
      </div>

      {/* 全屏模式 */}
      {isFullscreen && (
        <FullscreenPortal title={t("code.mermaidTitle")} onClose={() => setIsFullscreen(false)}>
          {renderContent()}
        </FullscreenPortal>
      )}
    </>
  );
};

export default MermaidRenderer;
