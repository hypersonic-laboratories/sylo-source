// What holds the focus when a sign-in fill's field could not be made ready (the browser-box spec, rule 80, step 4): the box reads where the focus
// is once, after its last try, and this table turns what it read into one word of the closed set (`FOCUS_HOLDERS`). Pure: it sends nothing, and
// nothing but the word leaves it. The origins it compares are the ones the box reads from its own frame tree, never a page's words.
import type { FocusHolder } from "@sylo/protocol/box/fill-steps";

/** Where a closed or open shadow root stands on the way to the element that holds the focus, in the field's own document. */
export type RootKind = "none" | "open" | "closed" | "unreadable";

/**
 * Where the walk from the top-level page stopped: at the first place the focus is not on the way to the field's frame.
 * - `nothing`: no element has it, or the body does.
 * - `field`: the field itself has it (the page gave it back since the try that failed).
 * - `element`: an element has it, in the field's own document (`own`, with the kind of shadow root it sits in) or in a frame above it.
 * - `frame`: a frame element has it that does not lead to the field; `reachable` is whether the box holds a session for its frame or can read it.
 */
export type Stop =
  | { readonly at: "nothing" }
  | { readonly at: "field" }
  | { readonly at: "element"; readonly own: boolean; readonly root: RootKind; readonly origin: string | undefined }
  | { readonly at: "frame"; readonly reachable: boolean; readonly origin: string | undefined };

export interface HolderRead {
  /** The origin of the field's frame, as the box's frame tree says it. */
  readonly fieldOrigin: string;
  readonly stop: Stop;
}

// An origin that is not a web origin names no site two frames could share.
const OPAQUE = new Set(["", "null", "://"]);

const sameOrigin = (a: string, b: string): boolean => !OPAQUE.has(a) && a === b;

/**
 * The word for what holds the focus. `page` is relative to the field's own document: an element of a document above the field's frame (the
 * top-level page, with the field in a frame) is `frame_same` or `frame_cross` by that document's origin against the field's. An element in a
 * closed shadow root, or under a host whose root can't be read, is `closed_shadow`; one in an open root is `page`. A frame the box can't enter
 * is `frame_unreachable`; one it can enter but can't read the origin of is `unreadable`. The field itself holding the focus is `unreadable` too:
 * the try that failed is over, and no cause can be told.
 */
export function holderOf(read: HolderRead): FocusHolder {
  const { stop, fieldOrigin } = read;
  switch (stop.at) {
    case "nothing":
      return "none";
    case "field":
      return "unreadable";
    case "frame":
      return stop.reachable ? byOrigin(stop.origin, fieldOrigin) : "frame_unreachable";
    case "element":
      return stop.own ? inOwnDocument(stop.root) : byOrigin(stop.origin, fieldOrigin);
  }
}

function byOrigin(origin: string | undefined, fieldOrigin: string): FocusHolder {
  if (origin === undefined) {
    return "unreadable";
  }
  return sameOrigin(origin, fieldOrigin) ? "frame_same" : "frame_cross";
}

function inOwnDocument(root: RootKind): FocusHolder {
  return root === "closed" || root === "unreadable" ? "closed_shadow" : "page";
}
