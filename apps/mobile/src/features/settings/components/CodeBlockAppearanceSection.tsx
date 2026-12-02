// 代码块默认显示（v2 模板）：字号 / 自动换行 / 行号三组单选，点选即时写入并落盘。
// 作为 BottomSheet 内容使用（与图片渲染一致的即时生效交互）。
// 设置写入 setting.json 的 appearance.codeBlock（与桌面同构），编辑器经设置桥读取生效，
// 单个代码块自己的设置仍优先于该全局默认。

import {
  resolveCodeBlockDisplayDefaults,
  type CodeBlockDisplayDefaults,
  type CodeBlockFontSize,
} from "@tau/editor/extensions/code-block/types";
import { useAppContext } from "../../../app/AppContext";
import { PresetGroup } from "./ui";
import { useSettingsShellI18n } from "../shell.i18n";
import { useAppearanceI18n } from "../appearance/i18n";

const CHOICES = ["on", "off"] as const;
const FONT_SIZES: readonly CodeBlockFontSize[] = ["sm", "md", "lg"];

export function CodeBlockAppearanceSection() {
  const { t } = useAppearanceI18n();
  const { t: shellT } = useSettingsShellI18n();
  const app = useAppContext();
  const display = resolveCodeBlockDisplayDefaults(
    app.syncSettings.safeSetting?.appearance?.codeBlock
  );

  const update = (patch: Partial<CodeBlockDisplayDefaults>) => {
    app.syncSettings.updateSetting(
      prev => ({
        ...prev,
        appearance: {
          ...prev.appearance,
          codeBlock: { ...prev.appearance?.codeBlock, ...patch },
        },
      }),
      { persist: true }
    );
  };

  const choiceOf = (enabled: boolean) => (enabled ? "on" : "off");
  const choiceOptions = (group: "wrap" | "lineNumbers") =>
    CHOICES.map(value => ({ value, label: shellT(`codeBlock.${group}.${value}`) }));

  return (
    <div className="space-y-4">
      <PresetGroup
        title={t("codeBlock.fontSize")}
        options={FONT_SIZES.map(value => ({
          value,
          label: shellT(`codeBlock.fontSize.${value}`),
        }))}
        active={display.fontSize}
        onSelect={value => update({ fontSize: value as CodeBlockFontSize })}
      />
      <PresetGroup
        title={t("codeBlock.wrap")}
        options={choiceOptions("wrap")}
        active={choiceOf(display.wrap)}
        onSelect={value => update({ wrap: value === "on" })}
      />
      <PresetGroup
        title={t("codeBlock.lineNumbers")}
        options={choiceOptions("lineNumbers")}
        active={choiceOf(display.lineNumbers)}
        onSelect={value => update({ lineNumbers: value === "on" })}
      />
      <p className="text-ink-3 px-1 text-[12px] leading-relaxed">{t("codeBlock.hint")}</p>
    </div>
  );
}
