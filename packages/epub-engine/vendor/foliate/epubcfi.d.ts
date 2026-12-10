export function compare(a: string, b: string): number;
export const isCFI: RegExp;
export function parse(cfi: string): unknown;
export function collapse(cfi: string, toEnd?: boolean): string;
export function fromRange(range: Range): string;
export function joinIndir(...parts: string[]): string;
export const fake: { fromIndex(index: number): string };
