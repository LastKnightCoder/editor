export function requireValue<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("测试前置元素或能力不存在");
  return value;
}

export function findElement<T extends Element = HTMLElement>(
  selector: string,
  area: ParentNode = document
): T {
  return requireValue(area.querySelector<T>(selector));
}

export class ResizeObserverStub {
  observe = () => undefined;
  unobserve = () => undefined;
  disconnect = () => undefined;
}
