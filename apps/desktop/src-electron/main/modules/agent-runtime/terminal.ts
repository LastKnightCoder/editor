import type { InteractiveModeOptions } from "@earendil-works/pi-coding-agent";
import type { JsonValue } from "@tau/plugins";
import { AgentProtocolError, agentJson } from "@tau/plugins/agent-protocol";

type PiTerminal = NonNullable<InteractiveModeOptions["terminal"]>;
import type {
  ProgramStatus,
  AgentTerminalOutput,
  AgentTerminalFrame,
} from "../../../../shared/agent-terminal";
export type { AgentTerminalOutput, AgentTerminalFrame } from "../../../../shared/agent-terminal";

/** Pi 的组件保持在原生运行环境；宿主只传终端数据、输入与尺寸。 */
export class AgentRuntimeTerminal implements PiTerminal {
  private inputHandler: ((data: string) => void) | undefined;
  private resizeHandler: (() => void) | undefined;
  private redrawHandler: (() => void) | undefined;
  private readonly queue: AgentTerminalOutput[] = [];
  private pumping: Promise<void> | undefined;
  private failure: Error | undefined;
  private closed = false;
  private sequence = 0;
  private width: number;
  private height: number;
  private kitty = false;

  constructor(
    private readonly options: {
      columns: number;
      rows: number;
      send(frame: AgentTerminalFrame): void | Promise<void>;
      onError?(error: Error): void;
    }
  ) {
    this.width = this.dimension(options.columns);
    this.height = this.dimension(options.rows);
  }

  get columns(): number {
    return this.width;
  }

  get rows(): number {
    return this.height;
  }

  get kittyProtocolActive(): boolean {
    return this.kitty;
  }

  start(onInput: (data: string) => void, onResize: () => void): void {
    this.assertOpen();
    this.inputHandler = onInput;
    this.resizeHandler = onResize;
    this.write("\x1b[?2004h");
  }

  stop(): void {
    if (this.closed) return;
    this.inputHandler = undefined;
    this.resizeHandler = undefined;
    if (this.failure) {
      this.kitty = false;
      return;
    }
    this.write("\x1b[?2004l");
    if (this.kitty) this.write("\x1b[<u");
    this.kitty = false;
  }

  restoreOnExit(before: string, after: string): void {
    if (this.closed) return;
    this.write(before);
    this.stop();
    this.write(after);
  }

  async drainInput(): Promise<void> {
    // 输入已由宿主按序分派，没有独立的进程 stdin 缓冲。
  }

  acceptInput(data: string): boolean {
    this.assertOpen();
    if (!this.inputHandler) return false;
    this.inputHandler(data);
    return true;
  }

  resize(columns: number, rows: number): void {
    this.assertOpen();
    const width = this.dimension(columns);
    const height = this.dimension(rows);
    if (this.width === width && this.height === height) return;
    this.width = width;
    this.height = height;
    this.resizeHandler?.();
  }

  setRedrawHandler(handler: () => void): void {
    this.assertOpen();
    this.redrawHandler = handler;
  }

  redraw(): void {
    this.assertOpen();
    if (!this.redrawHandler) throw new AgentProtocolError("SESSION_STARTING", "原生界面尚未就绪");
    this.redrawHandler();
  }

  setKeyboardProtocol(active: boolean): void {
    this.assertOpen();
    this.kitty = active;
  }

  write(data: string): void {
    this.assertOpen();
    if (!data) return;
    const previous = this.queue.at(-1);
    if (previous?.type === "data") previous.data += data;
    else this.queue.push({ type: "data", data });
    this.pump();
  }

  moveBy(lines: number): void {
    if (!Number.isSafeInteger(lines)) throw new Error("终端移动行数无效");
    if (lines !== 0) this.write(`\x1b[${Math.abs(lines)}${lines < 0 ? "A" : "B"}`);
  }

  hideCursor(): void {
    this.write("\x1b[?25l");
  }

  showCursor(): void {
    this.write("\x1b[?25h");
  }

  clearLine(): void {
    this.write("\x1b[2K\r");
  }

  clearFromCursor(): void {
    this.write("\x1b[J");
  }

  clearScreen(): void {
    this.write("\x1b[2J\x1b[H");
  }

  setTitle(title: string): void {
    this.enqueue({ type: "title", title });
  }

  setProgress(active: boolean): void {
    this.enqueue({ type: "progress", active });
  }

  setProgramStatus(status: ProgramStatus): void {
    this.enqueue({ type: "status", status: structuredClone(status) });
  }

  async flush(): Promise<void> {
    while (this.pumping) await this.pumping;
    if (this.failure) throw this.failure;
  }

  async dispose(): Promise<void> {
    if (this.closed) return;
    this.stop();
    this.closed = true;
    await this.flush();
  }

  private enqueue(output: AgentTerminalOutput): void {
    this.assertOpen();
    this.queue.push(output);
    this.pump();
  }

  private pump(): void {
    if (this.pumping || this.failure) return;
    const work = async () => {
      while (this.queue.length) {
        const output = this.queue.shift();
        if (!output) break;
        await this.options.send({ sequence: this.sequence++, output });
      }
    };
    this.pumping = work().then(
      () => {
        this.pumping = undefined;
        if (this.queue.length) this.pump();
      },
      error => {
        this.pumping = undefined;
        this.failure = error instanceof Error ? error : new Error("终端输出失败");
        this.queue.length = 0;
        this.options.onError?.(this.failure);
      }
    );
  }

  private dimension(value: number): number {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error("终端尺寸无效");
    return value;
  }

  private assertOpen(): void {
    if (this.closed) throw new AgentProtocolError("SESSION_CLOSED", "终端已关闭", "unknown");
    if (this.failure) throw this.failure;
  }
}

export function agentTerminalFrameJson(frame: AgentTerminalFrame): JsonValue {
  return agentJson(frame);
}
