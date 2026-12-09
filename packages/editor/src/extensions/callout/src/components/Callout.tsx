import React, { useState, useRef, useEffect } from "react";
import { Transforms } from "slate";
import { RenderElementProps, useSlateStatic, useReadOnly } from "slate-react";
import { getCommandElementPath } from "@tau/editor/api";
import { cn } from "@tau/ui";

import type { CalloutElement } from "../types";
import { AddParagraph } from "@tau/editor/api";
import { useIsLastElement } from "@tau/editor/api";

import { DEFAULT_TITLE } from "../constants";
import { useMemoizedFn } from "ahooks";

interface ICalloutProps {
  attributes: RenderElementProps["attributes"];
  element: CalloutElement;
}

const Callout: React.FC<React.PropsWithChildren<ICalloutProps>> = props => {
  const { attributes, element, children } = props;
  const { calloutType, title } = element;
  const defaultTitle = DEFAULT_TITLE[calloutType];
  const editor = useSlateStatic();
  const readOnly = useReadOnly();
  const [realTitle, setRealTitle] = useState<string>(title || defaultTitle);
  const titleRef = useRef<HTMLParagraphElement>(null);
  const isLast = useIsLastElement(element);
  useEffect(() => setRealTitle(title || defaultTitle), [title, defaultTitle]);

  const handleTitleBlur = useMemoizedFn(() => {
    const path = getCommandElementPath(editor, { element });
    if (!path) return;
    Transforms.setNodes(editor, { title: titleRef.current?.innerText }, { at: path });
    setRealTitle(titleRef.current?.innerText || defaultTitle);
  });

  return (
    <div className="relative">
      <div {...attributes}>
        <div
          className={cn(
            "callout relative rounded-[0.5em] border-l-[0.25em] p-[0.5em] pb-[1.25em] pl-[1em]",
            `callout-${calloutType}`
          )}
          style={{
            borderLeftColor: "var(--ed-callout-border)",
            backgroundColor: "var(--ed-callout-bg)",
            color: "var(--ed-callout-text)",
          }}
        >
          <div
            contentEditable={false}
            style={{ userSelect: "none" }}
            className="relative mt-[0.625em] mb-[1em] leading-tight font-semibold"
          >
            {/* 真实节点在图片导出时能保留 SVG 遮罩。 */}
            <span
              aria-hidden="true"
              className={cn(
                "bg-(--ed-callout-border) absolute left-0 h-[1.25em] w-[1.25em]",
                "[mask-image:var(--ed-callout-icon)] [mask-position:left_center] [mask-repeat:no-repeat] [mask-size:contain]"
              )}
            />
            <p
              data-slate-editor
              ref={titleRef}
              onBlur={handleTitleBlur}
              className="relative pl-[1.5em] text-(--ed-callout-text)"
              // @ts-ignore
              contentEditable={!readOnly ? "plaintext-only" : false}
              suppressContentEditableWarning
            >
              {realTitle}
            </p>
          </div>
          <div>{children}</div>
        </div>
        {!(readOnly && isLast) && <AddParagraph element={element} />}
      </div>
    </div>
  );
};

export default Callout;
