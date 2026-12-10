export interface ChapterMatcher {
  test(text: string): boolean;
}

type Assertion = "start" | "end" | "word" | "nonword";
type Expression =
  | { kind: "character"; regex: RegExp }
  | { kind: "assertion"; assertion: Assertion }
  | { kind: "sequence"; children: Expression[] }
  | { kind: "alternative"; children: Expression[] }
  | { kind: "repeat"; child: Expression; min: number; max: number };
type State =
  | { kind: "character"; regex: RegExp; next: number }
  | { kind: "assertion"; assertion: Assertion; next: number }
  | { kind: "split"; next: number[] }
  | { kind: "accept" };

const MAX_HEADING_LENGTH = 120;
const MAX_STATES = 4096;

/** Thompson NFA：每个位置只访问一次状态，不把不可信的整条规则交给回溯引擎。 */
export function createChapterMatcher(pattern: string): ChapterMatcher {
  let cursor = 0;
  let depth = 0;
  const fail = (): never => {
    throw new Error("分章正则仅支持字符、字符类、普通分组、交替与量词，不支持环视或反向引用");
  };
  const sequence = (): Expression => {
    const children: Expression[] = [];
    while (cursor < pattern.length && !"|)".includes(pattern[cursor])) {
      let atom: Expression | undefined;
      const start = cursor;
      const char = pattern[cursor++];
      if (char === "(") {
        if (++depth > 32) throw new Error("正则分组嵌套过深");
        if (pattern[cursor] === "?") {
          if (pattern.slice(cursor, cursor + 2) !== "?:") fail();
          cursor += 2;
        }
        atom = alternative();
        if (pattern[cursor++] !== ")") throw new Error("正则分组未闭合");
        depth -= 1;
      } else if (char === "^") atom = { kind: "assertion", assertion: "start" };
      else if (char === "$") atom = { kind: "assertion", assertion: "end" };
      else {
        if (char === "[") {
          while (cursor < pattern.length && pattern[cursor] !== "]") {
            if (pattern[cursor++] === "\\") cursor += 1;
          }
          if (pattern[cursor++] !== "]") throw new Error("正则字符类未闭合");
        } else if (char === "\\") {
          const escaped = pattern[cursor++];
          if (!escaped || /[1-9k]/.test(escaped)) fail();
          if (escaped === "b" || escaped === "B") {
            atom = { kind: "assertion", assertion: escaped === "b" ? "word" : "nonword" };
          } else if (escaped === "x") cursor += 2;
          else if (escaped === "u") cursor += 4;
          else if (escaped === "c") cursor += 1;
          else if (/[pP]/.test(escaped) || (escaped === "0" && /\d/.test(pattern[cursor] ?? "")))
            fail();
        } else if ("*+?{}]".includes(char)) throw new Error("正则量词或字符类位置错误");
        atom ??= {
          kind: "character",
          regex: new RegExp(`^(?:${pattern.slice(start, cursor)})$`, "i"),
        };
      }

      let min: number | undefined;
      let max = 0;
      const quantifier = pattern[cursor];
      if (quantifier === "*" || quantifier === "+" || quantifier === "?") {
        cursor += 1;
        min = quantifier === "+" ? 1 : 0;
        max = quantifier === "?" ? 1 : Infinity;
      } else if (quantifier === "{") {
        const match = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(cursor));
        if (!match) throw new Error("正则重复次数无效");
        cursor += match[0].length;
        min = Number(match[1]);
        max = match[2] === undefined ? min : match[2] === "" ? Infinity : Number(match[2]);
        if (min > MAX_HEADING_LENGTH || (max !== Infinity && max > MAX_HEADING_LENGTH) || max < min)
          throw new Error("正则重复次数超过标题长度上限或范围无效");
      }
      if (min !== undefined) {
        if (atom.kind === "assertion") throw new Error("正则断言不能重复");
        atom = { kind: "repeat", child: atom, min, max };
        if (pattern[cursor] === "?") cursor += 1;
      }
      children.push(atom);
    }
    return { kind: "sequence", children };
  };
  const alternative = (): Expression => {
    const children = [sequence()];
    while (pattern[cursor] === "|") {
      cursor += 1;
      children.push(sequence());
    }
    return children.length === 1 ? children[0] : { kind: "alternative", children };
  };
  const expression = alternative();
  if (cursor !== pattern.length) throw new Error("正则括号不匹配");

  const states: State[] = [{ kind: "accept" }];
  const add = (state: State): number => {
    if (states.length >= MAX_STATES) throw new Error("分章正则过于复杂，请减少重复次数或分支");
    states.push(state);
    return states.length - 1;
  };
  const compile = (node: Expression, next: number): number => {
    if (node.kind === "character" || node.kind === "assertion") return add({ ...node, next });
    if (node.kind === "sequence") {
      for (let i = node.children.length - 1; i >= 0; i -= 1) next = compile(node.children[i], next);
      return next;
    }
    if (node.kind === "alternative")
      return add({ kind: "split", next: node.children.map(child => compile(child, next)) });
    if (node.max === Infinity) {
      const loop: State = { kind: "split", next: [next] };
      const index = add(loop);
      loop.next.push(compile(node.child, index));
      next = index;
    } else {
      for (let i = node.min; i < node.max; i += 1)
        next = add({ kind: "split", next: [next, compile(node.child, next)] });
    }
    for (let i = 0; i < node.min; i += 1) next = compile(node.child, next);
    return next;
  };
  const start = compile(expression, 0);
  const first = expression.kind === "sequence" ? expression.children[0] : undefined;
  const anchored = first?.kind === "assertion" && first.assertion === "start";
  const word = (char: string) => /\w/.test(char);
  return {
    test(text) {
      if (text.length > MAX_HEADING_LENGTH) return false;
      let pending: number[] = [];
      for (let position = 0; position <= text.length; position += 1) {
        if (position === 0 || !anchored) pending.push(start);
        const visited = new Set<number>();
        const next: number[] = [];
        while (pending.length) {
          const index = pending.pop();
          if (index === undefined) break;
          if (visited.has(index)) continue;
          visited.add(index);
          const state = states[index];
          if (state.kind === "accept") return true;
          if (state.kind === "split") pending.push(...state.next);
          else if (state.kind === "assertion") {
            const boundary = word(text[position - 1] ?? "") !== word(text[position] ?? "");
            const matches =
              state.assertion === "start"
                ? position === 0
                : state.assertion === "end"
                  ? position === text.length
                  : state.assertion === "word"
                    ? boundary
                    : !boundary;
            if (matches) pending.push(state.next);
          } else if (position < text.length && state.regex.test(text[position]))
            next.push(state.next);
        }
        if (!next.length && anchored) return false;
        pending = next;
      }
      return false;
    },
  };
}
