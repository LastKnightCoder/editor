import React from "react";
import { ALargeSmall } from "lucide-react";
import { GeometrySetterComponentProps } from "../IGeometrySetter";
import { BaseGeometrySetter } from "../BaseGeometrySetter";
import { FontScalePopover } from "../../FontScalePopover";

const FontScaleSetterComponent: React.FC<GeometrySetterComponentProps> = ({
  element,
  onChange,
}) => {
  if (!element.text) return null;
  return <FontScalePopover element={element} onChange={onChange} />;
};

/** 字号设置器：适用于所有带文本的几何图形 */
export class FontScaleSetter extends BaseGeometrySetter {
  constructor() {
    super("font-scale-setter", "字号设置器", ["*"], 70);
  }

  getIcon(): React.ReactNode {
    return <ALargeSmall size={16} />;
  }

  getComponent(): React.ComponentType<GeometrySetterComponentProps> {
    return FontScaleSetterComponent;
  }
}
