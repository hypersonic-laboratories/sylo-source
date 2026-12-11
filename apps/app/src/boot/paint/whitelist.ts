/**
 * The one door each way between the page and the paint slot (core/cache/paint-slot.ts): `captureNode` takes a live element into a node tree, `buildNode` makes
 * elements from one. Both go through the same lists, so what the slot can hold is exactly what the stage can draw, and a slot that was tampered with (it is
 * AES-GCM authenticated, so only this origin's own code could) still draws no script, frame, handler, link or request of its own.
 *
 * Nothing here parses markup or assigns `innerHTML`: elements are made with `createElement` and `setAttribute`, text with `createTextNode`.
 * Never captured: a form control's value (`input`, `select`, a `textarea`'s words), a password field, an element marked `data-no-paint` (a secret on screen),
 * a picture whose source is neither a `data:` image nor one of the build's own static files (kept as an empty box of its size), anything editable, anything hidden.
 *
 * The only requests a drawing can make are for the build's own static files: an `img` source, a stylesheet `url()` (an icon font, Inter) or an inline style's,
 * and only a path under `ASSET_PREFIXES` on this origin (`assetPath`): never absolute, protocol-relative, `blob:`, `javascript:`, or with a query or fragment.
 * A `url(#id)` that names an element of the drawing itself (a gradient, mask or clip path of an icon) is no request at all.
 *
 * Pure and import-free beyond the slot's types: the paint stage loads it before the app does.
 */
import type { PaintElement, PaintNode } from "../../core/cache/paint-slot.ts";

export type { PaintElement, PaintNode };

const SVG_NS = "http://www.w3.org/2000/svg";

/** The HTML elements a snapshot may hold. No form, frame, media, script, style, link, meta, object, embed, `input` or `select`; an `a` without its `href`. */
export const HTML_TAGS: ReadonlySet<string> = new Set([
  "div",
  "span",
  "p",
  "b",
  "i",
  "em",
  "strong",
  "small",
  "sub",
  "sup",
  "s",
  "u",
  "del",
  "ins",
  "mark",
  "code",
  "pre",
  "kbd",
  "blockquote",
  "q",
  "br",
  "hr",
  "ul",
  "ol",
  "li",
  "dl",
  "dt",
  "dd",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "nav",
  "header",
  "footer",
  "main",
  "section",
  "article",
  "aside",
  "figure",
  "figcaption",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "button",
  "label",
  "textarea",
  "img",
  // a link is kept as the element only: `href` and `target` are never kept, so it goes nowhere (the tab bar's items are links)
  "a",
]);

/**
 * The SVG elements: shapes, and the gradients, masks and clip paths an icon is cut or inked by (spelled as one string: scripts/subset-fonts.test.ts reads quoted
 * lower-case words in src as icon names). No `use`, `image`, `foreignObject`, `filter`, `script`, `style`, `animate`, `set`, `text`: none of them is needed to
 * draw an icon, and each can reach a file or run.
 */
export const SVG_TAGS: ReadonlySet<string> = new Set(
  "svg g path circle ellipse rect line polyline polygon defs lineargradient radialgradient stop mask clippath".split(" "),
);

/** The SVG elements whose `id` is kept (what a `url(#id)` names), and the ones SVG spells with a capital: the slot keeps every name in lower case. */
const SVG_DEFS: ReadonlySet<string> = new Set("lineargradient radialgradient mask clippath".split(" "));
const SVG_TAG_CASE: Readonly<Record<string, string>> = { lineargradient: "linearGradient", radialgradient: "radialGradient", clippath: "clipPath" };
const SVG_ATTR_CASE: Readonly<Record<string, string>> = {
  viewbox: "viewBox",
  preserveaspectratio: "preserveAspectRatio",
  gradientunits: "gradientUnits",
  gradienttransform: "gradientTransform",
  spreadmethod: "spreadMethod",
  maskunits: "maskUnits",
  maskcontentunits: "maskContentUnits",
  clippathunits: "clipPathUnits",
};

/** The attributes a snapshot may hold on any element (others below by tag). */
const GLOBAL_ATTRS: ReadonlySet<string> = new Set("class style role dir lang placeholder".split(" "));

/** SVG's geometry and paint attributes, on SVG elements only. */
const SVG_ATTRS: ReadonlySet<string> = new Set([
  "viewbox",
  "d",
  "fill",
  "stroke",
  "stroke-width",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-miterlimit",
  "stroke-dasharray",
  "stroke-dashoffset",
  "stroke-opacity",
  "fill-opacity",
  "fill-rule",
  "clip-rule",
  "opacity",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "width",
  "height",
  "points",
  "transform",
  "preserveaspectratio",
  "offset",
  "stop-color",
  "stop-opacity",
  "gradientunits",
  "gradienttransform",
  "spreadmethod",
  "fx",
  "fy",
  "maskunits",
  "maskcontentunits",
  "clippathunits",
  "mask",
  "clip-path",
]);

/** `rows` of a textarea, the size of a picture: numbers only. */
const SIZE_ATTRS: ReadonlySet<string> = new Set(["width", "height", "rows"]);

/** The most a snapshot holds: elements, depth, and one text or attribute. A larger tree is not kept and not drawn. */
export const LIMITS = { nodes: 12000, depth: 96, text: 20000, attr: 4000, style: 8000 } as const;

/** A snapshot over the limits, or a slot that is: nothing is kept, nothing drawn. */
export class TooBig extends Error {
  override readonly name = "TooBig";
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this strips.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const EVIL_VALUE = /javascript:|vbscript:|blob:|livescript:|expression\s*\(|-moz-binding/i;
const DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif|svg\+xml)[;,]/i;
const COLOUR_LIKE = /^(?:none|currentcolor|transparent|inherit|#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([0-9a-z%.,\s/+-]*\)|[a-z]{3,24})$/i;
const NUMBER_LIKE = /^-?[0-9.]+(?:px|%|em|rem|pt)?$/;
const ROLE = /^[a-z-]{1,40}$/;
const PAINT_ROLE = /^[a-z-]{1,24}$/;

/** What a value can be without shouting: control characters gone, the length held. */
function tidy(value: string, max: number): string | undefined {
  const text = value.replace(CONTROL, "");
  return text.length > max ? undefined : text;
}

/** The value of a `url(...)` argument, whether `data:` image or not. */
const URL_CALL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi;

/** The directories of this build's own static files (Expo's export: the asset files, the chunks): the only paths a drawing may ask for. */
export const ASSET_PREFIXES: readonly string[] = ["/assets/", "/_expo/static/"];
const ASSET_PATH = /^\/(?:assets|_expo\/static)\/[A-Za-z0-9_.~@+/-]{1,300}$/;
const FRAGMENT = /^#[A-Za-z0-9_-]{1,80}$/;
const FRAGMENT_URL = /^url\(\s*["']?#[A-Za-z0-9_-]{1,80}["']?\s*\)$/i;
const DATA_FONT = /^data:(?:font\/|application\/(?:x-)?font)/i;

/**
 * `target` as a path of this build's own static files, or undefined: a path under `ASSET_PREFIXES` on this origin (`origin`, given where a live page is read, is
 * taken off an absolute address that starts with it: an asset's address is origin-prefixed on the web, and the page's own origin is the one it may be). Never
 * another origin, a protocol-relative address, a `..`, a query or a fragment, a scheme, or a relative path.
 */
export function assetPath(target: string, origin?: string): string | undefined {
  let path = target.trim();
  if (origin !== undefined && origin !== "" && path.startsWith(`${origin}/`)) {
    path = path.slice(origin.length);
  }
  // in normal form only: a path the browser would read as another (a `..` or `.` segment, however spelled) is not this build's file
  return ASSET_PATH.test(path) && !path.includes("//") && !path.split("/").some((part) => part === ".." || part === ".") && normalPath(path) === path
    ? path
    : undefined;
}

/** `path` as a browser resolves it on this origin, or undefined when it does not parse. */
function normalPath(path: string): string | undefined {
  try {
    return new URL(path, "https://paint.invalid").pathname;
  } catch {
    return undefined;
  }
}

/** Text outside quoted strings has a backslash: a CSS escape, which could spell `url(` or `@import` past the checks here. An icon font's `content: "\f101"` is in a string. */
const QUOTED = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g;
function escapedOutsideStrings(text: string): boolean {
  return text.replace(QUOTED, "").includes("\\");
}

/** CSS text with its line breaks as the browser reads them before anything else (`\r\n`, `\r` and `\f` are `\n`, which ends a string), so the checks here see the same strings. */
function cssNewlines(text: string): string {
  return text.replace(/\r\n?|\f/g, "\n");
}

type UrlWhere = "style" | "sheet";

/** What a `url()` may point at, as it is to be written, or undefined: an element of the drawing (`#id`), a file of the build, or a `data:` image (a sheet's: or font). */
function safeTarget(target: string, where: UrlWhere, origin: string | undefined): string | undefined {
  const text = target.trim();
  if (FRAGMENT.test(text) || DATA_IMAGE.test(text) || (where === "sheet" && DATA_FONT.test(text))) {
    return text;
  }
  return assetPath(text, origin);
}

/** `text` with each `url()` rewritten to what `safeTarget` allows (unchanged where it was already as written), or undefined when any one is not allowed. */
function urlsKept(text: string, where: UrlWhere, origin: string | undefined): string | undefined {
  let isBad = false;
  const rewritten = text.replace(URL_CALL, (whole, double?: string, single?: string, bare?: string) => {
    const target = (double ?? single ?? bare ?? "").trim();
    const kept = safeTarget(target, where, origin);
    if (kept === undefined) {
      isBad = true;
      return whole;
    }
    return kept === target ? whole : `url("${kept}")`;
  });
  return isBad ? undefined : rewritten;
}

/** Splits a style attribute into its declarations, keeping `;` inside parentheses and quotes (a `data:` url has one). */
function declarations(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let at = 0; at < text.length; at += 1) {
    const ch = text[at];
    if (quote !== "") {
      if (ch === quote && text[at - 1] !== "\\") {
        quote = "";
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (ch === ";" && depth === 0) {
      out.push(text.slice(start, at));
      start = at + 1;
    }
  }
  out.push(text.slice(start));
  return out.map((each) => each.trim()).filter((each) => each !== "");
}

/**
 * A style attribute without a request, a script hook or an `@import`: a `url()` only to a `data:` image, a file of the build (`assetPath`) or an element of the
 * drawing (`#id`), none of `expression(`, `javascript:`, `blob:`.
 */
export function cleanStyle(value: string, origin?: string): string | undefined {
  const text = tidy(cssNewlines(value), LIMITS.style);
  if (text === undefined) {
    return undefined;
  }
  const kept: string[] = [];
  for (const declaration of declarations(text)) {
    const colon = declaration.indexOf(":");
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const body = declaration.slice(colon + 1);
    if (colon < 1 || !/^-{0,2}[a-z][a-z0-9-]*$/.test(property) || /^(?:behavior|-ms-behavior|binding)$/.test(property)) {
      continue;
    }
    if (EVIL_VALUE.test(body) || /@import|image-set\(|src\(|attr\(/i.test(body) || escapedOutsideStrings(declaration)) {
      continue;
    }
    const allowed = urlsKept(body, "style", origin);
    if (allowed !== undefined) {
      kept.push(`${property}:${allowed.trim()}`);
    }
  }
  return kept.join(";");
}

/**
 * A style sheet's text as the stage may draw it: no `@import`, no comment, a `url()` only to a file of the build (`assetPath`: an icon font, Inter, a picture),
 * an element of the drawing or a `data:` image or font (anything else becomes `about:blank`), and no declaration with `expression(`, `javascript:`, `blob:` or a
 * binding. `origin`: the page's own, taken off an address that starts with it (the capture; the stage, which draws a slot, passes none).
 */
export function cleanSheet(text: string, origin?: string): string {
  const withoutComments = cssNewlines(text)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/@import\b[^;{]*;?/gi, "");
  const noRequests = withoutComments.replace(URL_CALL, (_whole, double?: string, single?: string, bare?: string) => {
    const kept = safeTarget((double ?? single ?? bare ?? "").trim(), "sheet", origin);
    return kept === undefined ? 'url("about:blank")' : `url("${kept.replace(/["\\\n]/g, "")}")`;
  });
  const cleaned = noRequests.replace(/[^;{}]*(?:expression\s*\(|javascript:|vbscript:|blob:|-moz-binding|behavior\s*:)[^;}]*;?/gi, "").replace(CONTROL, "");
  return isPlainSheet(cleaned) ? cleaned : "";
}

/**
 * The tokens a finished sheet may hold that a scan cannot read past: a `url("...")` this cleaner wrote (nothing escaped in it), and a quoted string whose only
 * escapes are hex (an icon's character). Taken left to right, as the browser's tokenizer does, so each string is the one the browser sees.
 */
const SHEET_TOKENS = /url\("[^"\\\n]*"\)|"(?:[^"\\\n]|\\[0-9a-fA-F]{1,6} ?)*"|'(?:[^'\\\n]|\\[0-9a-fA-F]{1,6} ?)*'/gi;

/**
 * Whether the finished sheet (`cleanSheet`'s output, checked as the browser will read it) is plain: outside those tokens no quote, no backslash (a CSS escape
 * could spell `url(` or `@import`), no comment, and nothing that asks for a file (`url(`, `image-set(`, `src(`, `@import`). A sheet that is not is not drawn at all.
 */
export function isPlainSheet(sheet: string): boolean {
  const rest = sheet.replace(SHEET_TOKENS, "");
  return !/["'\\]|\/\*|url\(|image-set\(|\bsrc\(|@import/i.test(rest);
}

/** Whether an element named `tag` may be in a snapshot. */
export function isAllowedTag(tag: string): boolean {
  return HTML_TAGS.has(tag) || SVG_TAGS.has(tag);
}

/**
 * The value an attribute may hold on `tag`, or undefined when it is dropped. The names are an allow-list: no `on*` handler, `href`, `src` (but a picture's of a `data:` image or a file of the build),
 * `srcset`, `id` (but a gradient's, mask's or clip path's), `for`, `name`, `value`, `tabindex`, `contenteditable`, `form*`, `target` or `autofocus`; a value with `javascript:` or `blob:` in it goes whatever its name.
 */
export function keepAttr(tag: string, rawName: string, rawValue: string, origin?: string): string | undefined {
  const name = rawName.toLowerCase();
  if (name.startsWith("on") || EVIL_VALUE.test(rawValue)) {
    return undefined;
  }
  if (name === "style") {
    return cleanStyle(rawValue, origin);
  }
  if (name === "src") {
    if (tag !== "img") {
      return undefined;
    }
    return DATA_IMAGE.test(rawValue.trim()) ? tidy(rawValue.trim(), 400000) : assetPath(rawValue, origin);
  }
  const value = tidy(rawValue, LIMITS.attr);
  if (value === undefined) {
    return undefined;
  }
  if (GLOBAL_ATTRS.has(name)) {
    return name === "dir" ? (/^(?:ltr|rtl|auto)$/.test(value) ? value : undefined) : name === "role" ? (ROLE.test(value) ? value : undefined) : value;
  }
  if (/^aria-[a-z]{1,30}$/.test(name)) {
    return name === "aria-labelledby" || name === "aria-describedby" || name === "aria-controls" || name === "aria-owns" ? undefined : value;
  }
  if (name === "data-paint") {
    return PAINT_ROLE.test(value) ? value : undefined;
  }
  if (name === "data-paint-scroll") {
    return value === "end" ? value : undefined;
  }
  // the app's own state flags, which its style sheets select on (`[data-visible="false"]` hides the accessory pill, `[data-tier]` picks the bar's look): a short plain
  // word each, nothing that can name a file or run. `data-paint*` are this stage's own (above) and `data-no-paint` is never kept.
  if (/^data-[a-z][a-z0-9-]{0,30}$/.test(name) && !name.startsWith("data-paint") && name !== "data-no-paint") {
    return /^[A-Za-z0-9_. :-]{0,64}$/.test(value) ? value : undefined;
  }
  if (name === "alt" && tag === "img") {
    return value;
  }
  if (SIZE_ATTRS.has(name) && (tag === "img" || tag === "textarea" || SVG_TAGS.has(tag))) {
    return NUMBER_LIKE.test(value) ? value : undefined;
  }
  if (name === "id") {
    return SVG_DEFS.has(tag) && /^[A-Za-z0-9_-]{1,80}$/.test(value) ? value : undefined;
  }
  if (SVG_TAGS.has(tag) && SVG_ATTRS.has(name)) {
    if (name === "mask" || name === "clip-path") {
      return value === "none" || FRAGMENT_URL.test(value) ? value : undefined;
    }
    if (name === "fill" || name === "stroke") {
      return COLOUR_LIKE.test(value) || FRAGMENT_URL.test(value) ? value : undefined;
    }
    if (name === "stop-color") {
      return COLOUR_LIKE.test(value) ? value : undefined;
    }
    return value;
  }
  return undefined;
}

// ---- capture: a live element into a tree

/** The part of a DOM node the capture reads (so a test needs no browser). */
export interface LiveNode {
  readonly nodeType: number;
  readonly nodeValue: string | null;
  readonly tagName?: string;
  readonly childNodes: ArrayLike<LiveNode>;
  readonly attributes?: ArrayLike<{ readonly name: string; readonly value: string }>;
  getAttribute?(name: string): string | null;
  hasAttribute?(name: string): boolean;
  getBoundingClientRect?(): { readonly width: number; readonly height: number };
  /** The browser's own answer to "is this drawn" (false under a `display:none` ancestor): the app keeps its other tabs mounted and hidden. */
  checkVisibility?(): boolean;
  /** The element's scroll position, for the ones that scroll. */
  readonly scrollTop?: number;
  readonly clientHeight?: number;
  readonly scrollHeight?: number;
}

const ELEMENT = 1;
const TEXT = 3;

interface Budget {
  nodes: number;
}

/** Whether `node` is an element the person can edit in place (its words are theirs, as a control's value is). */
function isEditable(node: LiveNode): boolean {
  const editable = node.getAttribute?.("contenteditable");
  return editable !== null && editable !== undefined && editable !== "false";
}

/**
 * Whether `node` is not drawn at all (a tab the shell keeps mounted and hidden): the browser's `checkVisibility`, or, where there is none, an element with
 * children and no size. What is not on screen is not kept, whatever it holds.
 */
function isUnseen(node: LiveNode, tag: string): boolean {
  // a gradient's stop, a mask or a clip path has no box of its own, and is what an icon is inked and cut by
  if (SVG_DEFS.has(tag) || tag === "defs" || tag === "stop") {
    return false;
  }
  if (typeof node.checkVisibility === "function") {
    return !node.checkVisibility();
  }
  const rect = node.getBoundingClientRect?.();
  return rect !== undefined && rect.width === 0 && rect.height === 0 && node.childNodes.length > 0;
}

/** An empty box of the size `node` has now: what stands in for a picture, or a secret, that is not kept. */
function boxOf(node: LiveNode): PaintElement {
  const rect = node.getBoundingClientRect?.();
  const width = Math.max(0, Math.min(4000, Math.round(rect?.width ?? 0)));
  const height = Math.max(0, Math.min(4000, Math.round(rect?.height ?? 0)));
  return { t: "div", a: { style: `width:${width}px;height:${height}px;flex-shrink:0` } };
}

/** A scroller that stands at its end (the chat's list at its newest message): the stage scrolls its copy to the end. */
function isScrolledToEnd(node: LiveNode): boolean {
  const { scrollTop, clientHeight, scrollHeight } = node;
  return (
    typeof scrollTop === "number" &&
    typeof clientHeight === "number" &&
    typeof scrollHeight === "number" &&
    scrollHeight > clientHeight + 1 &&
    // a scroller that stands at its end has scrolled: an element that does not scroll at all (an icon's box a pixel short of its text) has not
    scrollTop > 0 &&
    scrollTop + clientHeight >= scrollHeight - 2
  );
}

function captured(node: LiveNode, depth: number, budget: Budget, origin: string | undefined): PaintNode | undefined {
  if (node.nodeType === TEXT) {
    const text = (node.nodeValue ?? "").replace(CONTROL, "");
    if (text === "") {
      return undefined;
    }
    if (text.length > LIMITS.text) {
      throw new TooBig("a text over the limit");
    }
    return text;
  }
  if (node.nodeType !== ELEMENT || node.tagName === undefined) {
    return undefined;
  }
  const tag = node.tagName.toLowerCase();
  if (!isAllowedTag(tag) || node.hasAttribute?.("hidden") === true || isUnseen(node, tag)) {
    return undefined;
  }
  budget.nodes += 1;
  if (budget.nodes > LIMITS.nodes || depth > LIMITS.depth) {
    throw new TooBig("a snapshot over the limits");
  }
  // a secret on screen, anything editable, a password wherever it hides: an empty box of its size
  if (node.hasAttribute?.("data-no-paint") === true || isEditable(node) || node.getAttribute?.("type")?.toLowerCase() === "password") {
    return boxOf(node);
  }
  const attributes: Record<string, string> = {};
  for (const { name, value } of Array.from(node.attributes ?? [])) {
    const kept = keepAttr(tag, name, value, origin);
    if (kept !== undefined) {
      attributes[name.toLowerCase()] = kept;
    }
  }
  if (tag === "img" && attributes.src === undefined) {
    return boxOf(node);
  }
  if (isScrolledToEnd(node)) {
    attributes["data-paint-scroll"] = "end";
  }
  const element: { t: string; a?: Record<string, string>; c?: PaintNode[] } = { t: tag };
  if (Object.keys(attributes).length > 0) {
    element.a = attributes;
  }
  // a textarea's words are its value, never kept; a picture or a shape has no children worth keeping
  if (tag !== "textarea" && tag !== "img") {
    const children: PaintNode[] = [];
    for (const child of Array.from(node.childNodes)) {
      const kept = captured(child, depth + 1, budget, origin);
      if (kept !== undefined) {
        children.push(kept);
      }
    }
    if (children.length > 0) {
      element.c = children;
    }
  }
  return element;
}

/**
 * The tree of `root`'s children as the whitelist takes them; throws `TooBig` for a page over the limits (then nothing is kept). `origin`: the page's own, so a
 * picture's address that starts with it is kept as the path it is (`assetPath`).
 */
export function captureChildren(root: LiveNode, origin?: string): PaintNode[] {
  const budget: Budget = { nodes: 0 };
  const out: PaintNode[] = [];
  for (const child of Array.from(root.childNodes)) {
    const kept = captured(child, 0, budget, origin);
    if (kept !== undefined) {
      out.push(kept);
    }
  }
  return out;
}

// ---- build: a tree into elements

/** The part of a document the stage builds with. */
export interface BuildDoc {
  createElement(tag: string): BuiltElement;
  createElementNS(namespace: string, tag: string): BuiltElement;
  createTextNode(text: string): BuiltNode;
}

export interface BuiltNode {
  readonly nodeType?: number;
}

/** The parts of a keyboard or click event the stage reads. */
export interface BuiltEvent {
  readonly key?: string;
  readonly shiftKey?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  preventDefault(): void;
}

export interface BuiltElement extends BuiltNode {
  setAttribute(name: string, value: string): void;
  appendChild(child: BuiltNode): unknown;
  /** A textarea's words, and what the stage listens to and focuses on the two live elements. */
  value?: string;
  addEventListener?(type: string, listener: (event: BuiltEvent) => void): void;
  focus?(options?: { preventScroll?: boolean }): void;
  /** The ones that scroll: the stage sets `scrollTop` to `scrollHeight` once the element is in the page. */
  scrollTop?: number;
  readonly scrollHeight?: number;
}

/** What building found worth the stage's knowing. */
export interface Built {
  /** The elements a person may use while painted: the composer's field and the send button. */
  readonly live: { composer?: BuiltElement; send?: BuiltElement };
  /** The composer's hint (`data-paint="hint"`), which the stage takes away while there are words in the field, and the style it has when it shows. */
  hint?: { readonly element: BuiltElement; readonly style: string };
  /** The elements to scroll to their end once they are in the page. */
  readonly scrollEnds: BuiltElement[];
}

/** The attributes `name` of a built node's `data-paint` that the person may use. */
const LIVE_PAINT = new Set(["composer", "send"]);

function isElementNode(node: PaintNode): node is PaintElement {
  return typeof node === "object" && node !== null && typeof node.t === "string";
}

/**
 * Elements for `node`, and whether anything under it is live. Everything that is not live is `inert`: the stage's copy of the chat takes no click, focus or
 * keystroke except in the composer and on the send button. Throws `TooBig` for a slot over the limits, and for a tree of a shape that is not one.
 */
function built(doc: BuildDoc, node: PaintNode, depth: number, budget: Budget, into: Built): { node: BuiltNode; isLive: boolean } | undefined {
  if (!isElementNode(node)) {
    if (typeof node !== "string") {
      return undefined;
    }
    if (node.length > LIMITS.text) {
      throw new TooBig("a text over the limit");
    }
    return { node: doc.createTextNode(node.replace(CONTROL, "")), isLive: false };
  }
  const tag = node.t.toLowerCase();
  if (!isAllowedTag(tag)) {
    return undefined;
  }
  budget.nodes += 1;
  if (budget.nodes > LIMITS.nodes || depth > LIMITS.depth) {
    throw new TooBig("a slot over the limits");
  }
  const isSvg = SVG_TAGS.has(tag);
  const element = isSvg ? doc.createElementNS(SVG_NS, SVG_TAG_CASE[tag] ?? tag) : doc.createElement(tag);
  let paint: string | undefined;
  const attributes = typeof node.a === "object" && node.a !== null ? node.a : {};
  for (const [name, raw] of Object.entries(attributes)) {
    const value = typeof raw === "string" ? keepAttr(tag, name, raw) : undefined;
    if (value !== undefined) {
      element.setAttribute(isSvg ? (SVG_ATTR_CASE[name.toLowerCase()] ?? name.toLowerCase()) : name.toLowerCase(), value);
      if (name.toLowerCase() === "data-paint") {
        paint = value;
      }
      if (name.toLowerCase() === "data-paint-scroll") {
        into.scrollEnds.push(element);
      }
    }
  }
  if (paint === "hint" && into.hint === undefined) {
    into.hint = { element, style: keepAttr(tag, "style", typeof attributes.style === "string" ? attributes.style : "") ?? "" };
  }
  let isLive = false;
  if (paint !== undefined && LIVE_PAINT.has(paint)) {
    if (paint === "composer" && tag === "textarea" && into.live.composer === undefined) {
      into.live.composer = element;
      isLive = true;
    } else if (paint === "send" && into.live.send === undefined) {
      into.live.send = element;
      isLive = true;
    }
  }
  if (Array.isArray(node.c) && tag !== "textarea" && tag !== "img") {
    for (const child of node.c) {
      const made = built(doc, child, depth + 1, budget, into);
      if (made !== undefined) {
        element.appendChild(made.node);
        isLive = isLive || made.isLive;
      }
    }
  }
  if (!isLive) {
    element.setAttribute("inert", "");
  }
  return { node: element, isLive };
}

/** Elements for a snapshot's tree, appended to `parent`; what the stage needs of them is in the result. */
export function buildChildren(doc: BuildDoc, tree: readonly PaintNode[], parent: BuiltElement): Built {
  const into: Built = { live: {}, scrollEnds: [] };
  const budget: Budget = { nodes: 0 };
  for (const node of tree) {
    const made = built(doc, node, 0, budget, into);
    if (made !== undefined) {
      parent.appendChild(made.node);
    }
  }
  return into;
}
