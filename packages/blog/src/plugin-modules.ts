import * as react from "react";
import * as reactDom from "react-dom";
import * as reactDomClient from "react-dom/client";
import * as jsx from "react/jsx-runtime";
import * as jsxDev from "react/jsx-dev-runtime";
import * as ui from "@tau/ui";
import * as uiCharts from "@tau/ui/charts";
import * as sdk from "@tau/plugins";
import { sourceEditorRuntime, inlineSourceRuntime, elementRuntime } from "@tau/editor/source";
import { blogMediaRuntime } from "./media-runtime";

/** 与桌面端同一份 SDK 契约；源码与媒体组件直接使用发布站实现，不经全局运行时配置。 */
export const pluginModules: Readonly<Record<string, unknown>> = Object.freeze({
  "@tau/plugins": Object.freeze({
    ...sdk,
    ...sourceEditorRuntime,
    ...inlineSourceRuntime,
    ...elementRuntime,
    ...blogMediaRuntime,
  }),
  "@tau/ui": ui,
  "@tau/ui/charts": uiCharts,
  react,
  "react-dom": reactDom,
  "react-dom/client": reactDomClient,
  "react/jsx-runtime": jsx,
  "react/jsx-dev-runtime": jsxDev,
});
