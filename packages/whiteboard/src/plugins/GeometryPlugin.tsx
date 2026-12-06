import { menuText } from "../menu-i18n";
import { geometryMenuText } from "../tool-i18n";
import { Shapes } from "lucide-react";
import {
  Board,
  ContextMenuContext,
  IElementCapabilities,
  PluginContextMenuItem,
  SketchFillStyle,
} from "../types";
import { GEOMETRY_TOOL_ID } from "../constants/tools";
import Geometry from "../components/Geometry";
import { CommonPlugin, CommonElement } from "./CommonPlugin";
import { Descendant } from "slate";
import { geometryItems } from "../components/Toolbar/Geometry/config";
import { transformPath } from "../utils";

export interface GeometryElement extends CommonElement {
  type: "geometry";
  geometryType: string;
  theme?: "light" | "dark";
  color?: string;
  fill?: string;
  fillOpacity?: number;
  stroke?: string;
  strokeWidth?: number;
  strokeOpacity?: number;
  /** 手绘模式下的填充样式；普通模式一律按实色渲染，缺省 solid */
  fillStyle?: SketchFillStyle;
  paths: string[];
  /** 渲染器按图形类型读取附加参数（如矩形圆角）；未知键原样保留 */
  extraInfo?: { cornerRadius?: number } & Record<string, unknown>;
  /** 相对全局正文字号的倍率（缺省为 1） */
  fontScale?: number;
  text: {
    align: "left" | "center" | "right";
    content: Descendant[];
  };
}

export class GeometryPlugin extends CommonPlugin {
  name = "geometry";

  constructor() {
    super();
  }

  getCapabilities(): IElementCapabilities {
    return {
      search: {
        getSearchText: (element, ctx) =>
          ctx.extractRichText((element as GeometryElement).text?.content),
      },
    };
  }

  getContextMenu(context: ContextMenuContext): PluginContextMenuItem[] {
    const { targetElements } = context;
    const items: PluginContextMenuItem[] = [];

    // 场景1: 右键空白区域 → 添加「创建形状」菜单
    if (targetElements.length === 0) {
      items.push({
        key: "create-geometry",
        ...menuText(context.board, "toolbar.geometry"),
        icon: <Shapes size={14} />,
        priority: 100,
        children: geometryItems.map((item, index) => ({
          key: `create-geometry-${item.geometryType}`,
          ...geometryMenuText(context.board, item.geometryType, item.name),
          icon: (
            <svg width={14} height={14} viewBox="0 0 16 16" style={{ overflow: "visible" }}>
              {item.paths.map((path, pathIndex) => {
                const pathString = transformPath(path, 16, 16);
                return (
                  <path
                    d={pathString}
                    key={pathIndex}
                    fill="none"
                    strokeWidth="2"
                    stroke="currentColor"
                  />
                );
              })}
            </svg>
          ),
          priority: index,
          onSelect: (ctx: ContextMenuContext) => {
            ctx.board.setActiveTool(GEOMETRY_TOOL_ID, {
              ...item,
              geometryType: item.geometryType,
              defaultExtraInfo: item.defaultExtraInfo || {},
            });
          },
        })),
        onSelect: () => {},
      });
    }

    return items;
  }

  render(_board: Board, { element }: { element: GeometryElement }) {
    return (
      <Geometry
        key={element.id}
        element={element}
        onResizeStart={this.onResizeStart.bind(this)}
        onResize={this.onResize.bind(this)}
        onResizeEnd={this.onResizeEnd.bind(this)}
      />
    );
  }
}

export default GeometryPlugin;
