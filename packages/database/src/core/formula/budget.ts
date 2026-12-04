import type { Scalar } from "./types";

/** 一次派生共享预算，包含根公式、关联依赖及参与求值与显示的文本。 */
export interface FormulaBudget {
  consume(): void;
  checkString(length: number): void;
  consumeText(value: Scalar): void;
}

export function createFormulaBudget(evaluations: number, stringBytes: number): FormulaBudget {
  let remaining = evaluations;
  let textBytes = 0;
  return {
    consume() {
      if (--remaining < 0) throw new Error("字段依赖计算量过大，请缩小查询范围");
    },
    checkString(length) {
      if (length > stringBytes) throw new Error("派生文本体积过大，请缩小查询范围");
    },
    consumeText(value) {
      if (typeof value !== "string") return;
      for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code < 0x80) textBytes++;
        else if (code < 0x800) textBytes += 2;
        else if (
          code >= 0xd800 &&
          code <= 0xdbff &&
          i + 1 < value.length &&
          value.charCodeAt(i + 1) >= 0xdc00 &&
          value.charCodeAt(i + 1) <= 0xdfff
        ) {
          textBytes += 4;
          i++;
        } else textBytes += 3;
        if (textBytes > stringBytes * 4) throw new Error("派生文本体积过大，请缩小查询范围");
      }
    },
  };
}

export function joinText(
  values: readonly string[],
  separator: string,
  budget?: FormulaBudget
): string {
  let length = Math.max(0, values.length - 1) * separator.length;
  for (const value of values) {
    budget?.consume();
    length += value.length;
    budget?.checkString(length);
  }
  return values.join(separator);
}
