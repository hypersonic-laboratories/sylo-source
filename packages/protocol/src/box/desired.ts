// What the edge says a paired Chrome should have, in one message the extension applies as written (the viewer's lease): every view that is a lease of the
// edge's session record and every window a live task works in. The extension closes every view and every window of Sylo's it has that is not listed, and writes each
// listed view's holder and shape, so a close or a hold that was missed once is corrected by the next message, and no connection's loss decides anything.
//
// It rides in `box_admitted.desired` at every admission of an extension that said `desired`, and as a `box_desired` frame (the same member) whenever a task or a
// lease changes while the link is up. It carries ids, a holder word and a size: never a page, a title or a URL.
//
// It can keep or remove a hold of the person's, never grant one: a hold comes only from the person's own take, which the extension itself saw. Each state carries a
// `seq` the edge counts up in its record, so an extension that is told two never lets an older one close what a newer one kept.

/** The `type` of the frame that carries a desired state outside an admission. */
export const DESIRED_TYPE = "box_desired";

/** The most views and windows one message lists (the record keeps at most 64 views). */
export const MAX_DESIRED = 64;

export interface DesiredView {
  readonly id: string;
  readonly holder: "person" | "sylo";
  /** The phone's viewport as `WxH` in points, when the lease knows it. */
  readonly shape?: string;
  /**
   * `false` while no phone is attached to the view (the edge's record says so): the browser sends no pictures of it, which nobody could see, and sends them
   * again the moment it is told otherwise. Absent says a phone is attached, or that this edge does not say: pictures go as they always did.
   */
  readonly attached?: false;
}

export interface Desired {
  /** The edge's count of the states it has told this Chrome, rising with each (kept in its record, so it rises through a restart of the edge); none from an older edge. */
  readonly seq?: number;
  readonly views: readonly DesiredView[];
  /** The names of the windows a live task works in (`w1` is the first window). Every other window Sylo made is closed. */
  readonly windows: readonly string[];
  /**
   * The names of the windows (each also in `windows`) whose live task waits on the person now: a question, a sign-in, a payment, a hand-over of the browser. The extension holds
   * the tabs of those windows: a tab the person takes in Chrome is kept for the task, drawn to fit the real window, and never closed, and it is written afresh when the
   * ask ends. Present, even empty, is the edge's whole word and replaces what the extension had; absent says the edge cannot say (an older edge, or one not ready), and
   * the extension keeps what it had. It grants nothing the person did not do: it only turns a take of a tab into a keep.
   */
  readonly asking?: readonly string[];
}

const ID = /^[A-Za-z0-9_-]{1,96}$/;
const SHAPE = /^[1-9][0-9]{0,4}x[1-9][0-9]{0,4}$/;

/** The frame that carries `desired` to an extension on its own. */
export function desiredFrame(desired: Desired): string {
  return JSON.stringify({ v: 1, type: DESIRED_TYPE, desired });
}

function readView(each: unknown): DesiredView | undefined {
  if (typeof each !== "object" || each === null) {
    return undefined;
  }
  const { id, holder, shape, attached } = each as { id?: unknown; holder?: unknown; shape?: unknown; attached?: unknown };
  if (typeof id !== "string" || !ID.test(id)) {
    return undefined;
  }
  // (a shape that is no shape is left out: the view is still listed, and the extension waits for its device's own; a holder word it does not know, from an edge
  // that has more of them, is Sylo's: the view is kept and no hold is granted by it)
  const sized = typeof shape === "string" && SHAPE.test(shape);
  return { id, holder: holder === "person" ? "person" : "sylo", ...(sized ? { shape } : {}), ...(attached === false ? { attached: false as const } : {}) };
}

function readSeq(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : undefined;
}

/** The asking windows of a state: absent unless an array that is no longer than a state may list; otherwise the names that are also listed windows, once each. */
function readAsking(value: unknown, windows: readonly string[]): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_DESIRED) {
    return undefined;
  }
  return [...new Set(value.filter((name): name is string => typeof name === "string" && windows.includes(name)))];
}

/**
 * A desired state from what arrived (the `desired` member of an admission or of a `box_desired` frame): undefined unless it is well formed in its shape. One entry
 * that is no entry (a view with no id, a window name that is no name) is left out and the rest is read, so one bad name never blocks the whole state: what is not
 * listed is closed, the safe side.
 */
export function readDesired(value: unknown): Desired | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const { views, windows, seq, asking } = value as { views?: unknown; windows?: unknown; seq?: unknown; asking?: unknown };
  if (!Array.isArray(views) || !Array.isArray(windows) || views.length > MAX_DESIRED || windows.length > MAX_DESIRED) {
    return undefined;
  }
  const order = readSeq(seq);
  const named = windows.filter((name): name is string => typeof name === "string" && ID.test(name));
  const asked = readAsking(asking, named);
  return {
    ...(order === undefined ? {} : { seq: order }),
    views: views.map(readView).filter((view): view is DesiredView => view !== undefined),
    windows: named,
    ...(asked === undefined ? {} : { asking: asked }),
  };
}

/** The `desired` of a `box_desired` frame's text, or of any JSON object that carries one. */
export function readDesiredFrame(text: string): Desired | undefined {
  try {
    const json = JSON.parse(text) as { type?: unknown; desired?: unknown };
    return json.type === DESIRED_TYPE ? readDesired(json.desired) : undefined;
  } catch {
    return undefined;
  }
}
