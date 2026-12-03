import { Columns2, Columns3, Columns4 } from "lucide-react";
import type { Editor as LocaleEditor } from "slate";
import { editorAliases, editorT } from "../../../../i18n-runtime";
import { insertColumns, isInsideColumns } from "../operations";
import type { IBlockPanelListItem } from "../types";

const getItems = (editor: LocaleEditor): IBlockPanelListItem[] => {
  if (isInsideColumns(editor)) return [];

  const columnChildren: IBlockPanelListItem[] = [
    {
      icon: Columns2,
      get title() {
        return editorT(editor, "block.columns2");
      },
      keywords: [
        "columns",
        "two columns",
        "2col",
        "两列",
        "双栏",
        "分栏",
        "平行布局",
        "lianglie",
        "shuanglan",
        "fenlan",
        "pingxingbuju",
        ...editorAliases("block.columns2"),
      ],
      get description() {
        return editorT(editor, "block.columns2");
      },
      onClick: targetEditor => {
        insertColumns(targetEditor, 2);
      },
    },
    {
      icon: Columns3,
      get title() {
        return editorT(editor, "block.columns3");
      },
      keywords: [
        "columns",
        "three columns",
        "3col",
        "三列",
        "三栏",
        "分栏",
        "平行布局",
        "sanlie",
        "sanlan",
        "fenlan",
        ...editorAliases("block.columns3"),
      ],
      get description() {
        return editorT(editor, "block.columns3");
      },
      onClick: targetEditor => {
        insertColumns(targetEditor, 3);
      },
    },
    {
      icon: Columns4,
      get title() {
        return editorT(editor, "block.columns4");
      },
      keywords: [
        "columns",
        "four columns",
        "4col",
        "四列",
        "四栏",
        "分栏",
        "平行布局",
        "silie",
        "silan",
        "fenlan",
        ...editorAliases("block.columns4"),
      ],
      get description() {
        return editorT(editor, "block.columns4");
      },
      onClick: targetEditor => {
        insertColumns(targetEditor, 4);
      },
    },
  ];

  return [
    {
      id: "tau.columns",
      icon: Columns2,
      get title() {
        return editorT(editor, "block.columns");
      },
      keywords: [
        "columns",
        "column",
        "layout",
        "split",
        "parallel",
        "分栏",
        "多列",
        "平行布局",
        "并排",
        "两列",
        "三列",
        "fenlan",
        "duolie",
        "pingxingbuju",
        "bingpai",
        ...editorAliases("block.columns"),
      ],
      get description() {
        return editorT(editor, "block.insertColumns");
      },
      onClick: targetEditor => {
        insertColumns(targetEditor, 2);
      },
      children: columnChildren,
    },
  ];
};

export default getItems;
