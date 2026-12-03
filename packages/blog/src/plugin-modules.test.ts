import { assertContentNodes } from "@tau/plugins/content-input";
import { expect, it } from "vitest";
import { evaluatePluginPackage } from "@tau/plugins/rendering";
import { pluginModules } from "./plugin-modules";
import { ContentPluginRegistry, createPluginMarkdownProcessor } from "@tau/plugins/content";

it("发布站可以求值依赖共享图表的内容插件", () => {
  const definition = evaluatePluginPackage(
    {
      manifest: {
        formatVersion: 3,
        id: "charts.web",
        name: "Charts",
        version: "1.0.0",
        apiVersion: 1,
        platform: "portable",
        profile: "web-v1",
        targets: { desktop: { minAppVersion: "0.0.0" } },
        format: "cjs",
        main: "main.js",
        integrity: { "main.js": "a".repeat(64) },
      },
      code: 'const charts=require("@tau/ui/charts"); module.exports.default=require("@tau/plugins").definePlugin({id:"charts.web",name:"Charts",version:"1.0.0",create(){throw new Error("不能启动生命周期")},editorCodecs:[{type:"charts.web",serializer:{isBlock:true,toMarkdown:()=>charts.defaultNumberFormat(12.345)}}],editorExtensions:[{id:"charts.web",apiVersion:1,elements:[{type:"charts.web",kind:"block",render:()=>null}]}]});',
    },
    pluginModules
  );
  const registry = new ContentPluginRegistry();
  registry.install([definition]);
  const markdown = createPluginMarkdownProcessor({ codecs: [] }, registry);
  const nodes: unknown = [{ type: "charts.web", children: [{ type: "formatted", text: "" }] }];
  assertContentNodes(nodes);
  expect(markdown.getMarkdown(nodes).trim()).toBe("12.35");
});
