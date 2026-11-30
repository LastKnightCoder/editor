// 代码块默认显示 overlay：BottomSheet 形态，点选即时生效（无草稿，无需关闭守卫）。
// layer: "overlay" 使打开动作入 history——返回手势优先关闭本面板而非弹页面栈。

import { useAppearanceI18n } from "../appearance/i18n";
import { BottomSheet } from "../../../components/BottomSheet";
import { definePage, useNavigator } from "../../../router";
import { CodeBlockAppearanceSection } from "../components/CodeBlockAppearanceSection";

function CodeBlockAppearanceSheetScreen() {
  const { t } = useAppearanceI18n();
  const navigator = useNavigator();
  return (
    <BottomSheet open title={t("codeBlock.title")} onClose={() => void navigator.goBack("ui")}>
      <CodeBlockAppearanceSection />
    </BottomSheet>
  );
}

export default definePage({
  key: "settings-code-block-appearance",
  layer: "overlay",
  match: "single",
  params: {},
  component: CodeBlockAppearanceSheetScreen,
});
