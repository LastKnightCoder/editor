import { memo, useRef, useEffect, useId } from "react";

import { EMarkerType, Point, EArrowLineType, CustomOffset, ResolvedSketch } from "../../types";
import { useArrowMarkers } from "../ArrowMarkers/useArrowMarkers";
import { ArrowUtil } from "../../utils";
import type { OrthogonalRouteContext } from "../../utils/orthogonalRouter";
import SketchArrow from "./SketchArrow";

interface ArrowProps {
  sourceMarker: EMarkerType;
  targetMarker: EMarkerType;
  lineType: EArrowLineType;
  lineColor: string;
  lineWidth: number;
  points: Point[];
  /** 调用方预计算的 SVG 路径字符串；提供后跳过重复路由计算 */
  path?: string;
  sourceConnectId?: string;
  targetConnectId?: string;
  sourceCustomOffset?: CustomOffset;
  targetCustomOffset?: CustomOffset;
  /** 生效画风；手绘时改由 SketchArrow 渲染 */
  sketch?: ResolvedSketch;
  dashed?: boolean;
  dashArray?: number[];
  animated?: boolean;
  animationSpeed?: number;
  midPoint?: Point;
  waypoints?: Point[];
  sourceRotation?: number;
  targetRotation?: number;
  routeContext?: OrthogonalRouteContext;
}

const getBrighterColor = (color: string): string => {
  if (color.toLowerCase() === "#000000" || color.toLowerCase() === "black") {
    return "#3366ff";
  }
  if (color.toLowerCase() === "#ffffff" || color.toLowerCase() === "white") {
    return "#ffff66";
  }

  const hex = color.replace("#", "");
  if (hex.length === 6) {
    const r = Math.min(255, parseInt(hex.slice(0, 2), 16) + 80);
    const g = Math.min(255, parseInt(hex.slice(2, 4), 16) + 80);
    const b = Math.min(255, parseInt(hex.slice(4, 6), 16) + 80);
    return `rgb(${r}, ${g}, ${b})`;
  }

  return color;
};

const createGlowFilter = (id: string, offset: string, size: string, stdDeviation: string) => {
  const filter = document.createElementNS("http://www.w3.org/2000/svg", "filter");
  filter.setAttribute("id", id);
  filter.setAttribute("x", offset);
  filter.setAttribute("y", offset);
  filter.setAttribute("width", size);
  filter.setAttribute("height", size);

  const blur = document.createElementNS("http://www.w3.org/2000/svg", "feGaussianBlur");
  blur.setAttribute("stdDeviation", stdDeviation);
  blur.setAttribute("result", "coloredBlur");

  const merge = document.createElementNS("http://www.w3.org/2000/svg", "feMerge");
  const mergeNode1 = document.createElementNS("http://www.w3.org/2000/svg", "feMergeNode");
  mergeNode1.setAttribute("in", "coloredBlur");
  const mergeNode2 = document.createElementNS("http://www.w3.org/2000/svg", "feMergeNode");
  mergeNode2.setAttribute("in", "SourceGraphic");

  merge.appendChild(mergeNode1);
  merge.appendChild(mergeNode2);
  filter.appendChild(blur);
  filter.appendChild(merge);
  return filter;
};

const Arrow = memo((props: ArrowProps) => {
  const {
    sourceMarker,
    targetMarker,
    lineColor,
    lineWidth,
    sketch,
    dashed = false,
    dashArray,
    animated = false,
    animationSpeed = 3,
  } = props;

  const markers = useArrowMarkers(sourceMarker, targetMarker);
  const pathRef = useRef<SVGPathElement>(null);
  const svgRef = useRef<SVGGElement>(null);
  const glowPrefix = `ag${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const strongGlowId = `${glowPrefix}-strong`;
  const mediumGlowId = `${glowPrefix}-medium`;
  const lightGlowId = `${glowPrefix}-light`;

  const pathData = props.path ?? ArrowUtil.getArrowPath(props);
  const prefersReducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const shouldAnimate = animated && !prefersReducedMotion;
  const speed = animationSpeed || 3;
  const effectiveDashArray = dashArray || [5, 5];
  const dashLength = effectiveDashArray.reduce((sum, val) => sum + val, 0);

  useEffect(() => {
    if (!shouldAnimate || dashed || sketch?.enabled || !pathRef.current || !svgRef.current) return;
    if (!pathData) return;

    const flowDuration = 6 / speed;
    const pathElement = pathRef.current;
    const container = svgRef.current;
    const pathLength =
      typeof pathElement.getTotalLength === "function" ? pathElement.getTotalLength() : 0;
    const flowCount = Math.max(1, Math.min(4, Math.floor(pathLength / 150)));

    container.querySelectorAll(".flow-light").forEach(flow => flow.remove());

    let defs = container.querySelector("defs");
    if (!defs) {
      defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
      container.appendChild(defs);
    }
    const filters = [
      createGlowFilter(strongGlowId, "-100%", "300%", "4"),
      createGlowFilter(mediumGlowId, "-75%", "250%", "3"),
      createGlowFilter(lightGlowId, "-50%", "200%", "2"),
    ];
    filters.forEach(filter => defs.appendChild(filter));

    const brightColor = getBrighterColor(lineColor);
    const createdFlows: SVGGElement[] = [];

    for (let i = 0; i < flowCount; i++) {
      const delay = (i / flowCount) * flowDuration;
      const flowGroup = document.createElementNS("http://www.w3.org/2000/svg", "g");
      flowGroup.setAttribute("class", "flow-light");
      flowGroup.setAttribute("opacity", "0");

      const mainDot = document.createElementNS("http://www.w3.org/2000/svg", "ellipse");
      mainDot.setAttribute("rx", `${Math.max(5, lineWidth * 1.5)}`);
      mainDot.setAttribute("ry", `${Math.max(2.5, lineWidth * 0.75)}`);
      mainDot.setAttribute("fill", brightColor);
      mainDot.setAttribute("filter", `url(#${strongGlowId})`);

      const tail1 = document.createElementNS("http://www.w3.org/2000/svg", "ellipse");
      tail1.setAttribute("rx", `${Math.max(3, lineWidth * 1.0)}`);
      tail1.setAttribute("ry", `${Math.max(1.5, lineWidth * 0.5)}`);
      tail1.setAttribute("fill", brightColor);
      tail1.setAttribute("opacity", "0.8");
      tail1.setAttribute("filter", `url(#${mediumGlowId})`);
      tail1.setAttribute("transform", "translate(-10, 0)");

      const tail2 = document.createElementNS("http://www.w3.org/2000/svg", "ellipse");
      tail2.setAttribute("rx", `${Math.max(2, lineWidth * 0.7)}`);
      tail2.setAttribute("ry", `${Math.max(1, lineWidth * 0.35)}`);
      tail2.setAttribute("fill", brightColor);
      tail2.setAttribute("opacity", "0.5");
      tail2.setAttribute("filter", `url(#${lightGlowId})`);
      tail2.setAttribute("transform", "translate(-20, 0)");

      flowGroup.appendChild(tail2);
      flowGroup.appendChild(tail1);
      flowGroup.appendChild(mainDot);

      const animateMotion = document.createElementNS("http://www.w3.org/2000/svg", "animateMotion");
      animateMotion.setAttribute("dur", `${flowDuration}s`);
      animateMotion.setAttribute("repeatCount", "indefinite");
      animateMotion.setAttribute("begin", `${delay}s`);
      animateMotion.setAttribute("path", pathData);
      animateMotion.setAttribute("rotate", "auto");

      const animateOpacity = document.createElementNS("http://www.w3.org/2000/svg", "animate");
      animateOpacity.setAttribute("attributeName", "opacity");
      animateOpacity.setAttribute("values", "0;1;1;0");
      animateOpacity.setAttribute("keyTimes", "0;0.2;0.8;1");
      animateOpacity.setAttribute("dur", `${flowDuration}s`);
      animateOpacity.setAttribute("repeatCount", "indefinite");
      animateOpacity.setAttribute("begin", `${delay}s`);

      flowGroup.appendChild(animateMotion);
      flowGroup.appendChild(animateOpacity);
      container.appendChild(flowGroup);
      createdFlows.push(flowGroup);
    }

    return () => {
      createdFlows.forEach(flow => flow.remove());
      filters.forEach(filter => filter.remove());
      if (defs && defs.children.length === 0) {
        defs.remove();
      }
    };
  }, [
    shouldAnimate,
    dashed,
    sketch?.enabled,
    pathData,
    speed,
    lineColor,
    lineWidth,
    strongGlowId,
    mediumGlowId,
    lightGlowId,
  ]);

  if (sketch?.enabled) {
    return (
      <SketchArrow
        d={pathData}
        sourceMarker={sourceMarker}
        targetMarker={targetMarker}
        lineColor={lineColor}
        lineWidth={lineWidth}
        sketch={sketch}
        dashed={dashed}
        dashArray={dashArray}
        animated={shouldAnimate}
        animationSpeed={animationSpeed}
      />
    );
  }

  return (
    <g ref={svgRef}>
      <path
        ref={pathRef}
        d={pathData}
        stroke={lineColor}
        strokeWidth={lineWidth}
        fill={"none"}
        strokeDasharray={dashed ? effectiveDashArray.join(",") : "none"}
        {...markers}
      >
        {shouldAnimate && dashed && dashLength > 0 && (
          <animate
            attributeName="stroke-dashoffset"
            from={dashLength}
            to={0}
            dur={`${1 / speed}s`}
            repeatCount="indefinite"
          />
        )}
      </path>
    </g>
  );
});

export default Arrow;
