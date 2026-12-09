import { Fragment } from "react";
import { splitHighlightSegments } from "@/utils/highlight";

export function HighlightedText({ text, query }: { text: string; query?: string }) {
  if (!query?.trim()) return <>{text}</>;
  const segments = splitHighlightSegments(text, query);
  if (segments.length === 1 && !segments[0].matched) return <>{text}</>;
  return (
    <>
      {segments.map((segment, index) =>
        segment.matched ? (
          <mark
            key={index}
            className="bg-accent-soft text-accent-text rounded-[3px] px-0.5 font-medium"
          >
            {segment.text}
          </mark>
        ) : (
          <Fragment key={index}>{segment.text}</Fragment>
        )
      )}
    </>
  );
}
