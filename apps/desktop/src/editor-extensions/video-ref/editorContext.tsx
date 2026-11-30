import { useLayoutEffect } from "react";
import { Editor, Element, Transforms, type Descendant } from "slate";
import { ReactEditor, useSlateSelector, useSlateStatic } from "slate-react";
import type { Plugin } from "@tau/editor";
import { isVideoSourceRef, type VideoSourceRef } from "@/types/video-source";
import { useVideoRefHost } from "./context";
import { documentVideoSources } from "./documentSources";
import { useInferredVideoSource } from "./queries";

const hosts = new WeakMap<Editor, { contentId?: number; inferred?: VideoSourceRef | null }>();
export const videoRefEditorHost = (editor: Editor) => hosts.get(editor);

export function restoreVideoRefSelection(editor: Editor, element: Element) {
  const id = "collabId" in element ? element.collabId : undefined;
  const [entry] = Editor.nodes(editor, {
    at: [],
    voids: true,
    match: node =>
      Element.isElement(node) &&
      (node === element || (!!id && "collabId" in node && node.collabId === id)),
  });
  if (!entry) return;
  Transforms.select(editor, entry[1]);
  ReactEditor.focus(editor as ReactEditor);
}

export function VideoRefEditorContext() {
  const editor = useSlateStatic();
  const { contentId } = useVideoRefHost();
  const needed = useSlateSelector(editor => documentVideoSources(editor.children).unlinked);
  const inferred = useInferredVideoSource(contentId, needed);
  useLayoutEffect(() => {
    hosts.set(editor, { contentId, inferred });
    return () => {
      hosts.delete(editor);
    };
  }, [editor, contentId, inferred]);
  return null;
}

/** 只补复制片段中的来源，不改原正文和协作身份。 */
export const withVideoRefCopy: Plugin = editor => {
  const { getFragment } = editor;
  editor.getFragment = () => {
    const fragment = getFragment();
    const source = videoRefEditorHost(editor)?.inferred;
    if (!source) return fragment;
    const copy = (node: Descendant): Descendant => {
      if (!Element.isElement(node)) return node;
      const children = node.children.map(copy);
      if (
        (node.type === "video-timestamp" || node.type === "video-screenshot") &&
        !isVideoSourceRef(node.source)
      )
        return { ...node, source };
      return children.some((child, index) => child !== node.children[index])
        ? ({ ...node, children } as Element)
        : node;
    };
    return fragment.map(copy);
  };
  return editor;
};
