import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import {
  onPiSessionTerminal,
  piSessionTerminalInput,
  piSessionTerminalResize,
} from "@/commands/piSession";
import "@xterm/xterm/css/xterm.css";

/** 终端底色与文字取当前主题 token，ANSI 色板保持 xterm 默认以免扩展配色失真。 */
function themeOf(element: HTMLElement): ITheme {
  const style = getComputedStyle(element);
  const token = (name: string) => style.getPropertyValue(name).trim() || undefined;
  return {
    background: token("--tau-bg-sunken"),
    foreground: token("--tau-ink-1"),
    cursor: token("--tau-accent"),
    cursorAccent: token("--tau-bg-sunken"),
    selectionBackground: token("--tau-accent-soft"),
  };
}

export function connectPiTerminal(
  element: HTMLElement,
  sessionId: string,
  onError: (error: Error) => void
) {
  const terminal = new Terminal({
    cursorBlink: true,
    fontSize: 14,
    scrollback: 5000,
    allowTransparency: false,
    fontFamily: getComputedStyle(element).getPropertyValue("--tau-font-mono").trim() || undefined,
    theme: themeOf(element),
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.open(element);
  let closed = false;
  let sequence: number | undefined;
  let inputs = Promise.resolve();
  const failure = (error: unknown) => {
    if (!closed) onError(error instanceof Error ? error : new Error(String(error)));
  };
  const resize = (redraw = false) => {
    if (closed || element.clientWidth === 0 || element.clientHeight === 0) return;
    fit.fit();
    void piSessionTerminalResize(sessionId, terminal.cols, terminal.rows, redraw)
      .then(result => {
        if (!result.ok) throw new Error(result.error ?? "Pi terminal resize failed");
      })
      .catch(failure);
  };
  const unsubscribe = onPiSessionTerminal(sessionId, frame => {
    if (closed) return;
    if (sequence !== undefined && frame.sequence <= sequence) return;
    sequence = frame.sequence;
    if (frame.output.type === "data") terminal.write(frame.output.data);
  });
  const send = (data: string) => {
    inputs = inputs
      .then(async () => {
        if (closed) return;
        const result = await piSessionTerminalInput(sessionId, data);
        if (!result.ok) throw new Error(result.error ?? "Pi terminal input failed");
      })
      .catch(failure);
  };
  const data = terminal.onData(send);
  const binary = terminal.onBinary(send);
  const observer = new ResizeObserver(() => resize());
  observer.observe(element);
  const themeObserver = new MutationObserver(() => {
    terminal.options.theme = themeOf(element);
  });
  themeObserver.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-mode", "class", "style"],
  });
  resize(true);
  terminal.focus();
  return {
    terminal,
    resize: () => resize(true),
    dispose() {
      closed = true;
      unsubscribe();
      observer.disconnect();
      themeObserver.disconnect();
      data.dispose();
      binary.dispose();
      terminal.dispose();
    },
  };
}
