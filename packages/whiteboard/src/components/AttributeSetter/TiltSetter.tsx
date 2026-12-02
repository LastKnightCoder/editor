import { RotateCw, Shuffle } from "lucide-react";
import type { BoardElement } from "../../types";
import { useAttributeI18n } from "../../attributes-i18n";
import { AttrPopover, OptionGrid } from "../../chrome";
import { randomTilt, tiltOf, tiltPresets } from "../../utils/tilt";

/** 声明了 interaction.tilt 的元素在属性栏末尾共用的倾斜项。 */
export function TiltSetter({
  element,
  max,
  onChange,
}: {
  element: BoardElement;
  max: number;
  onChange: (element: BoardElement) => void;
}) {
  const { t } = useAttributeI18n();
  const current = tiltOf(element, max);
  const set = (rotation: number) => onChange({ ...element, rotation });
  return (
    <AttrPopover label={t("attributes.tilt")} icon={<RotateCw strokeWidth={1.75} />} width={268}>
      <OptionGrid
        tall
        value={String(Math.round(current))}
        onChange={value => set(Number(value))}
        options={tiltPresets(max).map(degrees => ({
          value: String(degrees),
          label: `${degrees}°`,
          glyph: (
            <svg className="g" viewBox="0 0 24 14" aria-hidden>
              <rect
                x={3}
                y={4}
                width={18}
                height={6}
                rx={3}
                transform={`rotate(${degrees} 12 7)`}
              />
            </svg>
          ),
        }))}
      />
      <button
        type="button"
        onClick={() => set(randomTilt(max))}
        className="text-ink-2 ring-line-1 hover:bg-hover hover:text-ink-1 mt-2 inline-flex h-8 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[8px] text-[12px] ring-1 ring-inset"
      >
        <Shuffle size={14} strokeWidth={1.75} />
        {t("attributes.tilt.random")}
      </button>
    </AttrPopover>
  );
}
