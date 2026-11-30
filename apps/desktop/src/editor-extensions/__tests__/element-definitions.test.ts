import { beforeAll, expect, it } from "vitest";
import useDynamicExtensionsStore from "@/stores/useDynamicExtensionsStore";
import {
  getArrowLabelKit,
  getContentKit,
  getDescriptionKit,
  getFlashcardKit,
  getMarkdownFileKit,
  getSkillFileKit,
  prepareContentContracts,
} from "@/services/editorKit";
import { skillRefExtension } from "@/editor-extensions";
import { desktopContentPlugins } from "../../../shared/content-plugins";
import { hostElementGroups } from "../element-definitions";
import { createSummaryTimestampExtension } from "@/components/VideoNotePanel/extensions/SummaryTimestamp";
import { VideoController } from "@/components/VideoNotePanel/VideoController";

beforeAll(() => useDynamicExtensionsStore.getState().initExtensions(), 30_000);

it("可保存正文的编辑器装配不会有被契约目录跳过的节点", async () => {
  const kits = [
    getContentKit(),
    getDescriptionKit(),
    getFlashcardKit(),
    getMarkdownFileKit(),
    getSkillFileKit(),
    getArrowLabelKit(),
    getContentKit().extend({
      extensions: [createSummaryTimestampExtension(new VideoController(() => null))],
    }),
  ];
  for (const kit of kits) {
    const elements = kit.extensions.flatMap(extension => extension.elements ?? []);
    expect(elements.length).toBeGreaterThan(0);
    const catalog = await desktopContentPlugins.prepareEditorContracts(kit.extensions);
    for (const element of elements) {
      expect(catalog.current(element.type)?.contract, element.type).toMatchObject({
        type: element.type,
        dataVersion: element.dataVersion,
      });
    }
  }
});

it("声明组与界面扩展归属一致：无界面转换与正文编辑器得到同一份契约", async () => {
  const kit = [...getContentKit().extensions, skillRefExtension];
  for (const group of hostElementGroups) {
    const extension = kit.find(item => item.elements?.some(e => e.type === group.elements[0].type));
    if (!extension) continue;
    expect(extension.id).toBe(group.id);
    for (const element of group.elements)
      expect(extension.elements?.find(e => e.type === element.type)).toMatchObject(element);
  }
  const editor = await desktopContentPlugins.prepareEditorContracts(getContentKit().extensions);
  const conversion = await prepareContentContracts();
  for (const [id, contract] of Object.entries(editor.dictionary))
    expect(conversion.dictionary[id]).toEqual(contract);
});
