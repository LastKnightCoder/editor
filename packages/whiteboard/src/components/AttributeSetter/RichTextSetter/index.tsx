import { attributeColor } from "../../../attribute-labels";
import { useAttributeI18n, type AttributeTranslate } from "../../../attributes-i18n";
import { useMemo, useEffect } from "react";
import { useTextExtension } from "../../../extensions/text";
import { DOMSizeMeasurer } from "../../../extensions/DOMSizeMeasurer";
import { RichTextElement } from "../../../plugins";
import { produce } from "immer";
import { useMemoizedFn } from "ahooks";
import { FoldHorizontal, FoldVertical } from "lucide-react";

import { RichTextUtil } from "../../../utils";
import {
  TEXT_COLORS,
  TEXT_TONES,
  TextStyle,
  TextTone,
  TextVariant,
  getTextBoxPadding,
  resolveTextStyle,
} from "../../../constants";

import {
  AttrAction,
  AttrPopover,
  Field,
  SwatchRow,
  type SwatchLook,
  type SwatchOption,
} from "../../../chrome";
import { useSketch, useBoard } from "../../../hooks";
import { handTextClass } from "../../../utils/sketch";
import SketchPopover from "../SketchPopover";
import { FontScalePopover } from "../FontScalePopover";

interface RichTextSetterProps {
  element: RichTextElement;
  onChange: (element: RichTextElement) => void;
}

const keyOf = (style: TextStyle) => `${style.variant}|${style.tone ?? ""}`;
const parseKey = (key: string): TextStyle => {
  const [variant, tone] = key.split("|");
  return tone
    ? { variant: variant as TextVariant, tone: tone as TextTone }
    : { variant: variant as TextVariant };
};

/** 样式在色块上的缩略：色带 = 上 30% 标签色 + 下方白卡；柔色 = soft 底 */
function lookOf(style: TextStyle): SwatchLook {
  const tone = TEXT_TONES.find(t => t.value === style.tone);
  if (style.variant === "none") return { fill: "", kind: "none" };
  if (style.variant === "band" && tone)
    return {
      fill: `linear-gradient(${tone.solid} 0 30%, ${TEXT_COLORS.surface} 30%)`,
      stroke: "var(--tau-line-1)",
    };
  if (style.variant === "tinted" && tone)
    return { fill: tone.soft, stroke: `color-mix(in srgb, ${tone.solid} 45%, transparent)` };
  return { fill: TEXT_COLORS.surface, stroke: "var(--tau-line-1)" };
}

const option = (style: TextStyle, label: string): SwatchOption => ({
  key: keyOf(style),
  label,
  ...lookOf(style),
});

const STYLE_GROUPS = (t: AttributeTranslate) => [
  {
    key: "basic",
    label: t("attributes.text.basic"),
    options: [
      option({ variant: "none" }, t("attributes.transparent")),
      option({ variant: "plain" }, t("attributes.text.plain")),
    ],
  },
  {
    key: "band",
    label: t("attributes.text.band"),
    options: TEXT_TONES.map(tone =>
      option(
        { variant: "band", tone: tone.value },
        t("attributes.text.bandColor", { color: attributeColor(tone.value, tone.label, t) })
      )
    ),
  },
  {
    key: "tinted",
    label: t("attributes.text.tinted"),
    options: TEXT_TONES.map(tone =>
      option(
        { variant: "tinted", tone: tone.value },
        t("attributes.text.softColor", { color: attributeColor(tone.value, tone.label, t) })
      )
    ),
  },
];

const RichTextSetter = (props: RichTextSetterProps) => {
  const { t } = useAttributeI18n();
  const board = useBoard();
  const textBinding = useTextExtension();
  const measurer = useMemo(() => new DOMSizeMeasurer(board, textBinding.kit), [board, textBinding]);
  useEffect(() => () => measurer.cleanup(), [measurer]);
  const { element, onChange } = props;
  const current = resolveTextStyle(element);
  const textClassName = handTextClass(useSketch(element));

  const handleStyleChange = useMemoizedFn((key: string) => {
    const next = parseKey(key);
    const newElement = produce(element, draft => {
      draft.variant = next.variant;
      if (next.tone) draft.tone = next.tone;
      else delete draft.tone;
    });
    if (element.type === "richtext") RichTextUtil.save(next);
    onChange(newElement);
  });

  const handleFitHeight = useMemoizedFn(async () => {
    // 离屏按当前宽度测量内容高度：在屏编辑器受 maxHeight 与 overflow 约束，长高时量不出真实高度
    const contentHeight = Math.ceil(
      await measurer.measureRichTextHeight(
        element.id,
        element.content,
        element.width,
        getTextBoxPadding(current),
        element.contentId,
        textClassName,
        element.fontScale
      )
    );
    const newElement = produce(element, draft => {
      draft.height = contentHeight;
      // resized 时编辑器按 maxHeight 定高，需与新高度一致
      draft.maxHeight = contentHeight;
    });
    onChange(newElement);
  });

  const handleFitWidth = useMemoizedFn(async () => {
    const padding = getTextBoxPadding(current);
    // 离屏测量文字真实自然宽度，避免在屏测量被父容器/旧 maxWidth 封顶
    const naturalWidth = await measurer.measureRichTextWidth(
      element.id,
      element.content,
      padding,
      element.contentId,
      textClassName,
      element.fontScale
    );
    // 测量端已 Math.ceil，仅 +2 防亚像素/fit-content 收缩抖动，不设 300 下限以真正收缩
    const targetWidth = naturalWidth + 2;
    // 非编辑态编辑器尺寸变化不回写元素，宽度变了高度需在这里一并重算
    const contentHeight = Math.ceil(
      await measurer.measureRichTextHeight(
        element.id,
        element.content,
        targetWidth,
        padding,
        element.contentId,
        textClassName,
        element.fontScale
      )
    );

    const newElement = produce(element, draft => {
      // width 与 maxWidth 取相同值，使聚焦/非聚焦 foreignObject 宽度一致，
      // 消除非聚焦时 fit-content 被父容器恰好封顶在文字自然宽度而导致的换行
      draft.width = targetWidth;
      draft.height = contentHeight;
      draft.maxHeight = Math.max(draft.maxHeight, contentHeight);
      draft.maxWidth = targetWidth;
      // 回到自适应模式：编辑器用 fit-content + auto 高度自然展开，高度随宽度变化跟随
      draft.resized = false;
    });
    onChange(newElement);
  });

  return (
    <>
      <AttrPopover label={t("attributes.style")} swatch={lookOf(current)} width={220}>
        {STYLE_GROUPS(t).map(g => (
          <Field key={g.key} label={g.label}>
            <SwatchRow options={g.options} value={keyOf(current)} onChange={handleStyleChange} />
          </Field>
        ))}
      </AttrPopover>
      <FontScalePopover element={element} onChange={onChange} />
      <AttrAction
        label={t("attributes.fitHeight")}
        icon={<FoldVertical strokeWidth={1.75} />}
        onClick={handleFitHeight}
      />
      <AttrAction
        label={t("attributes.fitWidth")}
        icon={<FoldHorizontal strokeWidth={1.75} />}
        onClick={handleFitWidth}
      />
      <SketchPopover target={element} onChange={onChange} />
    </>
  );
};

export default RichTextSetter;
