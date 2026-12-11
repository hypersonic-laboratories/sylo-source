// What a `look` blacks out before it takes its picture (the browser-box spec, rule 183): every text field that holds anything, and the text a page shows
// that the text read would mask (card numbers, codes and tokens). A picture has no text to mask, so the places where the text was drawn are covered.
import { maskedRanges } from "./mask.ts";

/** A rectangle in CSS pixels: left, top, width, height. */
export type Box = readonly [number, number, number, number];

/** How far past a text's own box the cover reaches, so a glyph's overhang is not left showing. */
export const COVER_PAD = 3;
/** The most boxes a page may need covered: more is a page the box does not try to hide parts of. */
export const MAX_COVER_BOXES = 600;
/** The most characters of a frame's text the box reads for a cover. */
const MAX_COVER_TEXT = 400_000;

/** What the scan finds in one frame, in the frame's own pixels from the top left of its visible area. */
export interface Scanned {
  /** Each text field that holds something. */
  readonly fields: readonly Box[];
  /** Each run of text and the boxes it is drawn in. */
  readonly texts: ReadonlyArray<readonly [string, readonly Box[]]>;
}

const isBox = (value: unknown): value is Box =>
  Array.isArray(value) && value.length === 4 && value.every((each) => typeof each === "number" && Number.isFinite(each));

/** The scan's answer read, or undefined when it is not what the scan writes. */
export function readScanned(value: unknown): Scanned | undefined {
  const { fields, texts } = (value ?? {}) as { fields?: unknown; texts?: unknown };
  if (!Array.isArray(fields) || !Array.isArray(texts) || !fields.every(isBox)) {
    return undefined;
  }
  const read: Array<readonly [string, readonly Box[]]> = [];
  for (const each of texts) {
    if (!Array.isArray(each) || typeof each[0] !== "string" || !Array.isArray(each[1]) || !each[1].every(isBox)) {
      return undefined;
    }
    read.push([each[0], each[1]]);
  }
  return { fields, texts: read };
}

/**
 * The boxes to cover for one frame: its filled fields, and the boxes of each run of text that `mask` would change in any part. The runs are joined by a
 * space and read as one text, as a card number set in several elements is one, so a run beside a code word is found as the text read finds it.
 */
export function coverFor(scanned: Scanned, at: { readonly x: number; readonly y: number }): Box[] {
  const boxes: Box[] = scanned.fields.map((each) => moved(each, at));
  const starts: number[] = [];
  let joined = "";
  for (const [text] of scanned.texts) {
    starts.push(joined.length);
    joined += `${text} `;
    if (joined.length > MAX_COVER_TEXT) {
      break;
    }
  }
  for (const [from, to] of maskedRanges(joined)) {
    scanned.texts.forEach(([text, where], index) => {
      const start = starts[index];
      if (start !== undefined && start < to && start + text.length > from) {
        boxes.push(...where.map((each) => moved(each, at)));
      }
    });
  }
  return boxes;
}

const moved = ([x, y, width, height]: Box, at: { readonly x: number; readonly y: number }): Box => [x + at.x, y + at.y, width, height];

/** Whether `inner` lies inside `outer` (both padded the same, so a box that only shifted by a pixel or two is still inside). */
const inside = (inner: Box, outer: Box): boolean =>
  inner[0] >= outer[0] - COVER_PAD &&
  inner[1] >= outer[1] - COVER_PAD &&
  inner[0] + inner[2] <= outer[0] + outer[2] + COVER_PAD &&
  inner[1] + inner[3] <= outer[1] + outer[3] + COVER_PAD;

/** Whether every box of `later` is inside one of `covered`: nothing that needs covering showed up while the picture was taken. */
export function allCovered(later: readonly Box[], covered: readonly Box[]): boolean {
  return later.every((each) => covered.some((one) => inside(each, one)));
}

// Fixed code of the broker's, run in a script world of its own that the page's scripts cannot reach: the page's text fields that hold something and its
// text, with the boxes they are drawn in, in the frame's pixels. A password, a number or a box the page draws apart is a field like any other.
export const SCAN_EXPRESSION = scanOf(false);

// The same scan over the whole document, wherever and however its text is drawn, with no boxes: a PDF holds a page's words past its visible area and under
// any cover, so a page with anything a look would cover is not printed (rule 137). `over` says the text ran past what the box reads.
export const PRINT_SCAN_EXPRESSION = scanOf(true);

function scanOf(whole: boolean): string {
  const where = whole ? "[]" : "Array.from(range.getClientRects()).filter(shown).map(box)";
  return `(() => {
  const width = innerWidth, height = innerHeight;
  const fields = [], texts = [];
  let chars = 0;
  const box = (r) => [r.left, r.top, r.width, r.height];
  const shown = (r) => ${whole ? "true" : "r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < width && r.top < height"};
  const skipped = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "TITLE", "OPTION", "OPTGROUP"]);
  const notText = new Set(["hidden", "checkbox", "radio", "button", "submit", "reset", "image", "file", "range", "color"]);
  const roots = [document];
  while (roots.length > 0) {
    const root = roots.pop();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => (node.nodeType === 1 && skipped.has(node.nodeName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === 3) {
        const value = node.nodeValue || "";
        if (chars < ${MAX_COVER_TEXT} && /\\S/.test(value)) {
          const range = document.createRange();
          range.selectNodeContents(node);
          const where = ${where};
          if (${whole ? "true" : "where.length > 0"}) { chars += value.length; texts.push([value, where]); }
        }
        continue;
      }
      if (node.shadowRoot) roots.push(node.shadowRoot);
      const name = node.nodeName;
      const field = (name === "INPUT" && !notText.has((node.type || "").toLowerCase())) || name === "TEXTAREA";
      const editable = !field && node.isContentEditable === true && !(node.parentElement && node.parentElement.isContentEditable) && (node.textContent || "") !== "";
      if ((field && node.value !== "") || editable) {
        const r = node.getBoundingClientRect();
        if (shown(r)) fields.push(box(r));
      }
    }
  }
  return { fields, texts${whole ? `, over: chars >= ${MAX_COVER_TEXT}` : ""} };
})()`;
}

/**
 * Whether a frame's whole-document scan finds anything a look would cover (rule 137): a field that holds something, or text the text read masks, read as
 * `coverFor` reads it. A scan that can't be read, or whose text ran past what the box reads, finds something: what the box did not read is not printed.
 */
export function printHolds(value: unknown): boolean {
  const scanned = readScanned(value);
  if (scanned === undefined || (value as { over?: unknown }).over !== false) {
    return true;
  }
  return scanned.fields.length > 0 || maskedRanges(scanned.texts.map(([text]) => `${text} `).join("")).length > 0;
}

/** The expression that puts black boxes over a document's visible area, marked with `token`, and answers once a frame has been drawn (or after a moment, for a hidden tab). */
export function putCover(boxes: readonly Box[], token: string): string {
  return `(() => {
  const boxes = ${JSON.stringify(boxes.map((each) => each.map((value) => Math.round(value))))};
  const pad = ${COVER_PAD};
  const host = document.createElement("div");
  host.setAttribute("data-cover", ${JSON.stringify(token)});
  const set = (element, rules) => { for (const [name, value] of rules) element.style.setProperty(name, value, "important"); };
  set(host, [["all", "initial"], ["display", "block"], ["position", "fixed"], ["left", "0"], ["top", "0"], ["width", "0"], ["height", "0"], ["overflow", "visible"], ["z-index", "2147483647"], ["pointer-events", "none"]]);
  // In the top layer, which paints above every z-index: a modal dialog, a popover or a full-screen element is drawn over a cover that is not in it, and
  // a card typed into one would show through the black box. A popover shown last is the topmost of the layer.
  if (typeof host.showPopover === "function") host.setAttribute("popover", "manual");
  for (const [x, y, w, h] of boxes) {
    const one = document.createElement("div");
    set(one, [["position", "fixed"], ["left", (x - pad) + "px"], ["top", (y - pad) + "px"], ["width", (w + 2 * pad) + "px"], ["height", (h + 2 * pad) + "px"], ["background", "#000"]]);
    host.appendChild(one);
  }
  document.documentElement.appendChild(host);
  if (host.hasAttribute("popover")) host.showPopover();
  return new Promise((resolve) => {
    const done = () => resolve(true);
    requestAnimationFrame(() => requestAnimationFrame(done));
    setTimeout(done, 300);
  });
})()`;
}

/** The expression that takes the cover marked with `token` off the document. */
export function takeCoverOff(token: string): string {
  return `(() => { for (const each of document.querySelectorAll("[data-cover=" + JSON.stringify(${JSON.stringify(token)}) + "]")) each.remove(); return true; })()`;
}
