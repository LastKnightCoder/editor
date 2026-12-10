import { splitTxtText, type TxtParseOptions } from "@tau/epub-engine/txt";

self.onmessage = (
  event: MessageEvent<{ text: string; options: TxtParseOptions; encoding: string }>
) => {
  try {
    self.postMessage({
      result: splitTxtText(event.data.text, event.data.options, event.data.encoding),
    });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
