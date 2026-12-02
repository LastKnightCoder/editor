import { Buffer as BrowserBuffer } from "buffer";

const host = globalThis as typeof globalThis & { Buffer?: typeof BrowserBuffer };
export const Buffer = host.Buffer ?? BrowserBuffer;
export type Buffer = BrowserBuffer;
