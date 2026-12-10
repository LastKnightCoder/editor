// Electron/Chromium natively supports Constructable Stylesheets (CSSStyleSheet).

const parseViewport = (str) =>
  str
    ?.split(/[,;\s]/) // NOTE: technically, only the comma is valid
    ?.filter((x) => x)
    ?.map((x) => x.split("=").map((x) => x.trim()));

const getViewport = (doc, viewport) => {
  // use `viewBox` for SVG
  if (doc.documentElement.localName === "svg") {
    const [, , width, height] =
      doc.documentElement.getAttribute("viewBox")?.split(/\s/) ?? [];
    return { width, height };
  }

  // get `viewport` `meta` element
  const meta = parseViewport(
    doc.querySelector('meta[name="viewport"]')?.getAttribute("content"),
  );
  if (meta) return Object.fromEntries(meta);

  // fallback to book's viewport
  if (typeof viewport === "string") return parseViewport(viewport);
  if (viewport?.width && viewport.height) return viewport;

  // if no viewport (possibly with image directly in spine), get image size
  const img = doc.querySelector("img");
  if (img) return { width: img.naturalWidth, height: img.naturalHeight };

  // just show *something*, i guess...
  console.warn(new Error("Missing viewport properties"));
  return { width: 1000, height: 2000 };
};

export class FixedLayout extends HTMLElement {
  static observedAttributes = ["zoom", "scale-factor", "spread"];
  #root = this.attachShadow({ mode: "open" });
  #observer = new ResizeObserver(() => this.#render());
  #spreads;
  #index = -1;
  defaultViewport;
  spread;
  #portrait = false;
  #left;
  #right;
  #center;
  #side;
  #zoom;
  #scaleFactor = 1.0;
  #frames = new Map();
  #generation = 0;
  #destroyed = false;
  #pendingFrames = new Set();
  constructor() {
    super();

    const sheet = new CSSStyleSheet();
    this.#root.adoptedStyleSheets = [sheet];
    sheet.replaceSync(`:host {
            width: 100%;
            height: 100%;
            display: flex;
            justify-content: center;
            align-items: center;
            overflow: auto;
        }`);

    this.#observer.observe(this);
  }
  attributeChangedCallback(name, _, value) {
    switch (name) {
      case "zoom":
        this.#zoom =
          value !== "fit-width" && value !== "fit-page"
            ? parseFloat(value)
            : value;
        this.#render();
        break;
      case "scale-factor":
        this.#scaleFactor = parseFloat(value) / 100;
        this.#render();
        break;
      case "spread":
        this.#respread(value);
        break;
    }
  }
  async #createFrame({ index, src: srcOption }, generation) {
    if (this.#destroyed || generation !== this.#generation) return null;
    const srcOptionIsString = typeof srcOption === "string";
    const src = srcOptionIsString ? srcOption : srcOption?.src;
    const data = srcOptionIsString ? null : srcOption?.data;
    const onZoom = srcOptionIsString ? null : srcOption?.onZoom;
    const element = document.createElement("div");
    element.setAttribute("dir", "ltr");
    const iframe = document.createElement("iframe");
    element.append(iframe);
    Object.assign(iframe.style, {
      border: "0",
      display: "none",
      overflow: "hidden",
    });
    iframe.setAttribute("sandbox", "allow-same-origin");
    iframe.setAttribute("scrolling", "no");
    iframe.setAttribute("part", "filter");
    this.#root.append(element);
    if (!src) return { blank: true, element, iframe };
    return new Promise((resolve) => {
      const cancel = () => {
        iframe.removeEventListener("load", onLoad);
        this.#pendingFrames.delete(cancel);
        element.remove();
        resolve(null);
      };
      const onLoad = () => {
          this.#pendingFrames.delete(cancel);
          if (this.#destroyed || generation !== this.#generation) return cancel();
          const doc = iframe.contentDocument;
          if (!doc) return cancel();
          const frame = { index, doc, element, iframe, onZoom };
          this.#frames.set(doc, frame);
          this.dispatchEvent(
            new CustomEvent("load", { detail: { doc, index } }),
          );
          this.dispatchEvent(new CustomEvent("create-overlayer", {
            detail: { doc, index, attach: overlayer => {
              frame.overlayer = overlayer;
              element.append(overlayer.element);
            } },
          }));
          const { width, height } = getViewport(doc, this.defaultViewport);
          resolve({
            ...frame,
            width: parseFloat(width),
            height: parseFloat(height),
            onZoom,
          });
      };
      this.#pendingFrames.add(cancel);
      iframe.addEventListener("load", onLoad, { once: true });
      if (data) {
        iframe.srcdoc = data;
      } else {
        iframe.src = src;
      }
    });
  }
  #render(side = this.#side) {
    if (this.#destroyed || !side) return;
    const left = this.#left ?? {};
    const right = this.#center ?? this.#right ?? {};
    const target = side === "left" ? left : right;
    const { width, height } = this.getBoundingClientRect();
    const portrait =
      this.spread !== "both" && this.spread !== "portrait" && height > width;
    this.#portrait = portrait;
    const blankWidth = left.width ?? right.width ?? 0;
    const blankHeight = left.height ?? right.height ?? 0;

    let scale =
      typeof this.#zoom === "number" && !isNaN(this.#zoom)
        ? this.#zoom
        : (this.#zoom === "fit-width"
            ? portrait || this.#center
              ? width / (target.width ?? blankWidth)
              : width /
                ((left.width ?? blankWidth) + (right.width ?? blankWidth))
            : portrait || this.#center
              ? Math.min(
                  width / (target.width ?? blankWidth),
                  height / (target.height ?? blankHeight),
                )
              : Math.min(
                  width /
                    ((left.width ?? blankWidth) + (right.width ?? blankWidth)),
                  height /
                    Math.max(
                      left.height ?? blankHeight,
                      right.height ?? blankHeight,
                    ),
                )) || 1;
    scale *= this.#scaleFactor;

    const transform = (frame) => {
      let { element, iframe, width, height, blank, onZoom } = frame;
      if (!iframe) return;
      if (onZoom) onZoom({ doc: frame.iframe.contentDocument, scale });
      const iframeScale = onZoom ? scale : 1;
      const zoomedOut = this.#scaleFactor < 1.0;
      Object.assign(iframe.style, {
        width: `${width * iframeScale}px`,
        height: `${height * iframeScale}px`,
        transform: onZoom ? "none" : `scale(${scale})`,
        transformOrigin: "top left",
        display: blank ? "none" : "block",
      });
      const overlayer = this.#frames.get(iframe.contentDocument)?.overlayer;
      if (overlayer) {
        Object.assign(overlayer.element.style, {
          width: `${width}px`, height: `${height}px`,
          transform: `scale(${scale})`, transformOrigin: "top left",
        });
        overlayer.redraw();
      }
      Object.assign(element.style, {
        position: "relative",
        width: `${((width ?? blankWidth) * scale) / this.#scaleFactor}px`,
        height: `${((height ?? blankHeight) * scale) / this.#scaleFactor}px`,
        flexShrink: "0",
        display: zoomedOut ? "flex" : "block",
        marginBlock: zoomedOut ? undefined : "auto",
        alignItems: zoomedOut ? "center" : undefined,
        justifyContent: zoomedOut ? "center" : undefined,
      });
      if (portrait && frame !== target) {
        element.style.display = "none";
      }
    };
    if (this.#center) {
      transform(this.#center);
    } else {
      transform(left);
      transform(right);
    }
  }
  async #showSpread({ left, right, center, side }, generation) {
    if (this.#destroyed || generation !== this.#generation) return;
    for (const frame of this.#frames.values()) this.book.sections[frame.index]?.unload?.();
    this.#frames.clear();
    this.#root.replaceChildren();
    this.#left = null;
    this.#right = null;
    this.#center = null;
    if (center) {
      const frame = await this.#createFrame(center, generation);
      if (!frame || generation !== this.#generation) return;
      this.#center = frame;
      this.#side = "center";
      this.#render();
    } else {
      const leftFrame = await this.#createFrame(left, generation);
      if (!leftFrame || generation !== this.#generation) return;
      const rightFrame = await this.#createFrame(right, generation);
      if (!rightFrame || generation !== this.#generation) return;
      this.#left = leftFrame;
      this.#right = rightFrame;
      this.#side = this.#left.blank
        ? "right"
        : this.#right.blank
          ? "left"
          : side;
      this.#render();
    }
  }
  #goLeft() {
    if (this.#center || this.#left?.blank) return;
    if (this.#portrait && this.#left?.element?.style?.display === "none") {
      this.#side = "left";
      this.#render();
      this.#reportLocation("page");
      return true;
    }
  }
  #goRight() {
    if (this.#center || this.#right?.blank) return;
    if (this.#portrait && this.#right?.element?.style?.display === "none") {
      this.#side = "right";
      this.#render();
      this.#reportLocation("page");
      return true;
    }
  }
  open(book) {
    this.book = book;
    this.defaultViewport = book.rendition?.viewport;
    this.rtl = book.dir === "rtl";

    this.#spread();
  }
  #spread(mode) {
    const book = this.book;
    const { rendition } = book;
    const rtl = this.rtl;
    const ltr = !rtl;
    this.spread = mode || rendition?.spread;

    if (this.spread === "none")
      this.#spreads = book.sections.map((section) => ({ center: section }));
    else
      this.#spreads = book.sections.reduce(
        (arr, section, i) => {
          const last = arr[arr.length - 1];
          const { pageSpread } = section;
          const newSpread = () => {
            const spread = {};
            arr.push(spread);
            return spread;
          };
          if (pageSpread === "center") {
            const spread = last.left || last.right ? newSpread() : last;
            spread.center = section;
          } else if (pageSpread === "left") {
            const spread =
              last.center || last.left || (ltr && i) ? newSpread() : last;
            spread.left = section;
          } else if (pageSpread === "right") {
            const spread =
              last.center || last.right || (rtl && i) ? newSpread() : last;
            spread.right = section;
          } else if (ltr) {
            if (last.center || last.right) newSpread().left = section;
            else if (last.left || !i) last.right = section;
            else last.left = section;
          } else {
            if (last.center || last.left) newSpread().right = section;
            else if (last.right || !i) last.left = section;
            else last.right = section;
          }
          return arr;
        },
        [{}],
      );
  }
  #respread(spreadMode) {
    if (this.#index === -1) return;
    const section = this.book.sections[this.index];
    this.#spread(spreadMode);
    const { index } = this.getSpreadOf(section);
    this.#index = -1;
    this.goToSpread(index, this.rtl ? "right" : "left", "page");
  }
  get index() {
    const spread = this.#spreads[this.#index];
    const section =
      spread?.center ??
      (this.#side === "left"
        ? (spread.left ?? spread.right)
        : (spread.right ?? spread.left));
    return this.book.sections.indexOf(section);
  }
  #reportLocation(reason) {
    this.dispatchEvent(
      new CustomEvent("relocate", {
        detail: {
          reason,
          range: null,
          index: this.index,
          fraction: 0,
          size: 1,
        },
      }),
    );
  }
  getSpreadOf(section) {
    const spreads = this.#spreads;
    for (let index = 0; index < spreads.length; index++) {
      const { left, right, center } = spreads[index];
      if (left === section) return { index, side: "left" };
      if (right === section) return { index, side: "right" };
      if (center === section) return { index, side: "center" };
    }
  }
  async goToSpread(index, side, reason) {
    if (this.#destroyed || index < 0 || index > this.#spreads.length - 1) return;
    if (index === this.#index) {
      this.#render(side);
      return;
    }
    const generation = ++this.#generation;
    for (const cancel of this.#pendingFrames) cancel();
    this.#index = index;
    const spread = this.#spreads[index];
    if (spread.center) {
      const index = this.book.sections.indexOf(spread.center);
      const src = await spread.center?.load?.();
      if (this.#destroyed || generation !== this.#generation) {
        spread.center?.unload?.();
        return;
      }
      await this.#showSpread({ center: { index, src } }, generation);
    } else {
      const indexL = this.book.sections.indexOf(spread.left);
      const indexR = this.book.sections.indexOf(spread.right);
      const srcL = await spread.left?.load?.();
      if (this.#destroyed || generation !== this.#generation) {
        spread.left?.unload?.();
        return;
      }
      const srcR = await spread.right?.load?.();
      if (this.#destroyed || generation !== this.#generation) {
        spread.left?.unload?.();
        spread.right?.unload?.();
        return;
      }
      const left = { index: indexL, src: srcL };
      const right = { index: indexR, src: srcR };
      await this.#showSpread({ left, right, side }, generation);
    }
    if (this.#destroyed || generation !== this.#generation) return;
    this.#reportLocation(reason);
  }
  async select(target) {
    await this.goTo(target);
    // TODO
  }
  async goTo(target) {
    const { book } = this;
    const resolved = await target;
    if (this.#destroyed) return;
    const section = book.sections[resolved.index];
    if (!section) return;
    const { index, side } = this.getSpreadOf(section);
    await this.goToSpread(index, side);
  }
  async next() {
    const s = this.rtl ? this.#goLeft() : this.#goRight();
    if (!s)
      return this.goToSpread(
        this.#index + 1,
        this.rtl ? "right" : "left",
        "page",
      );
  }
  async prev() {
    const s = this.rtl ? this.#goRight() : this.#goLeft();
    if (!s)
      return this.goToSpread(
        this.#index - 1,
        this.rtl ? "left" : "right",
        "page",
      );
  }
  getContents() {
    return Array.from(this.#frames.values(), ({ doc, index, overlayer }) => ({ doc, index, overlayer }));
  }
  destroy() {
    this.#destroyed = true;
    this.#generation++;
    for (const cancel of this.#pendingFrames) cancel();
    this.#observer.disconnect();
    for (const frame of this.#frames.values()) this.book.sections[frame.index]?.unload?.();
    this.#frames.clear();
    this.#root.replaceChildren();
  }
}

customElements.define("foliate-fxl", FixedLayout);
