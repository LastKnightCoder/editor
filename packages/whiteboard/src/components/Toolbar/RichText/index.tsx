import { useWhiteboardI18n } from "../../../i18n";
import type { WhiteboardToolProps } from "../../../extensions/api";
import { memo } from "react";
import { SquareMenu } from "lucide-react";
import { useActiveTool } from "../../../hooks";
import { ChromeButton } from "../../../chrome";
import { RICHTEXT_TOOL_ID } from "../../../constants/tools";

const RichTextTool = memo(({ run }: WhiteboardToolProps) => {
  const { t } = useWhiteboardI18n();
  const active = useActiveTool() === RICHTEXT_TOOL_ID;

  return (
    <ChromeButton
      label={t("toolbar.text")}
      active={active}
      onClick={() => {
        run();
      }}
    >
      <SquareMenu strokeWidth={1.75} />
    </ChromeButton>
  );
});

RichTextTool.displayName = "RichTextTool";

export default RichTextTool;
