/**
 * What a screen reader hears on the web, where React Native's announcements do nothing: VoiceOver in the Mac app's window and in Safari,
 * Narrator in the Windows app's window (WebView2), Orca in the Linux app's (WebKitGTK), and any browser's reader. A live region per
 * politeness, visually hidden and kept in the page from its first use; each message is a new line in it, which the readers speak, polite ones
 * after what they are reading, assertive ones at once. Lines leave again after a while, so a region never grows.
 *
 *   announceOnWeb(`${name}: ${words}`);                     // a message of your Sylo's landed
 *   announceOnWeb("That code didn't work.", { assertive: true });
 *
 * - A region is in the page before its first line: a reader hears only what changes in a region it already knows, so the first line of a
 *   new region waits a beat.
 * - The same words twice are said twice: each is a line of its own.
 * - Nothing here outside the web (no document): native apps announce through AccessibilityInfo.
 */

/** How long a line stays in its region after it was said. */
export const LINE_KEEP_MS = 10_000;
/** At most this many lines stay in a region; the oldest goes first. */
export const MOST_LINES = 6;
/** How long a new region is in the page before its first line, so a reader knows it. */
export const FIRST_LINE_AFTER_MS = 100;

/** The parts of an element the announcer touches: enough for the page's own and for a test's stand-in. */
export type LiveNode = {
  textContent: string | null;
  setAttribute(name: string, value: string): void;
  appendChild(child: LiveNode): unknown;
  removeChild(child: LiveNode): unknown;
  readonly childNodes: ArrayLike<unknown>;
  readonly style: Record<string, string> | CSSStyleDeclaration;
};

export type LiveDocument = {
  createElement(tag: string): LiveNode;
  readonly body: { appendChild(child: LiveNode): unknown } | null;
};

export type Schedule = (run: () => void, ms: number) => unknown;

// Seen by a reader, never by eyes: in the page, one pixel, clipped, and out of the way of clicks.
const HIDDEN: Record<string, string> = {
  position: "absolute",
  width: "1px",
  height: "1px",
  margin: "-1px",
  padding: "0",
  border: "0",
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
  pointerEvents: "none",
};

/** An announcer that writes into `doc`. */
export function createAnnouncer(
  doc: LiveDocument,
  schedule: Schedule = setTimeout,
): ((message: string | null | undefined, options?: { assertive?: boolean }) => void) & { mount(): void } {
  const regions = new Map<"polite" | "assertive", LiveNode>();

  function region(kind: "polite" | "assertive"): { node: LiveNode; made: boolean } | null {
    const kept = regions.get(kind);
    if (kept) {
      return { node: kept, made: false };
    }
    if (!doc.body) {
      return null;
    }
    const node = doc.createElement("div");
    node.setAttribute("aria-live", kind);
    node.setAttribute("aria-atomic", "false");
    node.setAttribute("aria-relevant", "additions");
    // a status line for polite news, an alert for what must be heard now: what each reader expects of the two
    node.setAttribute("role", kind === "assertive" ? "alert" : "status");
    node.setAttribute("data-sylo-live", kind);
    Object.assign(node.style, HIDDEN);
    doc.body.appendChild(node);
    regions.set(kind, node);
    return { node, made: true };
  }

  function add(node: LiveNode, message: string) {
    const line = doc.createElement("p");
    line.textContent = message;
    node.appendChild(line);
    while (node.childNodes.length > MOST_LINES) {
      node.removeChild(node.childNodes[0] as LiveNode);
    }
    schedule(() => {
      if (Array.prototype.includes.call(node.childNodes, line)) {
        node.removeChild(line);
      }
    }, LINE_KEEP_MS);
  }

  /** Puts both regions in the page now, so a reader already knows them when the first line comes. */
  function mount() {
    region("polite");
    region("assertive");
  }

  const say = (message: string | null | undefined, { assertive = false }: { assertive?: boolean } = {}) => {
    const words = message?.trim();
    if (!words) {
      return;
    }
    const found = region(assertive ? "assertive" : "polite");
    if (!found) {
      return;
    }
    if (found.made) {
      schedule(() => add(found.node, words), FIRST_LINE_AFTER_MS);
    } else {
      add(found.node, words);
    }
  };
  return Object.assign(say, { mount });
}

let pageAnnouncer: ReturnType<typeof createAnnouncer> | null = null;

function page() {
  pageAnnouncer ??= createAnnouncer(document as unknown as LiveDocument);
  return pageAnnouncer;
}

/** Puts the page's live regions in at app start: a reader hears only what changes in a region it already knows. Does nothing where there is no page. */
export function mountLiveRegions(): void {
  if (typeof document === "undefined") {
    return;
  }
  page().mount();
}

/** Says `message` to whatever screen reader reads this page; does nothing where there is no page. */
export function announceOnWeb(message: string | null | undefined, options?: { assertive?: boolean }): void {
  if (typeof document === "undefined") {
    return;
  }
  page()(message, options);
}
