/** 桌面的工具调用块：通用实现来自 @tau/chat-ui，等待确认时在工具行下方接确认条 */

import { flashcardToolTitle, useFlashcardsI18n } from "@/features/flashcards/i18n";
import { memo, type ComponentProps } from "react";
import type { ToolCallExecutionState } from "@tau/shared";
import { ToolApprovalBar, ToolCallRow, ToolCallBlock as BaseToolCallBlock } from "@tau/chat-ui";

const renderApproval = (execution: ToolCallExecutionState) => (
  <ToolApprovalBar execution={execution} />
);

export const ToolCallBlock = memo(function ToolCallBlock(
  props: Omit<ComponentProps<typeof BaseToolCallBlock>, "renderApproval">
) {
  useFlashcardsI18n();
  return (
    <BaseToolCallBlock
      {...props}
      renderApproval={renderApproval}
      toolTitle={props.toolTitle ?? (execution => flashcardToolTitle(execution.toolName))}
      renderDefaultItem={
        props.renderDefaultItem ??
        (({ execution }) => (
          <ToolCallRow execution={execution} title={flashcardToolTitle(execution.toolName)} />
        ))
      }
    />
  );
});
