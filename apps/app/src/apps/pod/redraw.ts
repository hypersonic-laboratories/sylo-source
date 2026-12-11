/**
 * When an open app is drawn again from outside (a new day, its tables changed elsewhere). Drawing it again makes a new document, so whatever the person was typing went with
 * the old one. The frame says whether they are typing (`view.editing`, sent by the frame itself: a field they typed into still holds their words, focused or not), and a
 * redraw that comes while they are waits for them to stop, then happens once. The person's own Reload is drawn at once. A new document says where it stands once it has loaded,
 * so one the app reloaded itself clears what the last one said.
 *
 *   const redraws = heldRedraw(() => setReloadKey((n) => n + 1));
 *   redraws.want();        // a new day: now, or once the person stops typing
 *   redraws.editing(on);   // what the frame said
 *   redraws.now();         // the person's Reload
 */

export interface HeldRedraw {
  /** Something outside the app changed: the app is drawn again now, or once the person stops typing. */
  want(): void;
  /** What the frame said about the person typing; a redraw waiting on them happens when it says they stopped. */
  editing(on: boolean): void;
  /** The person asked: drawn at once. */
  now(): void;
  /**
   * The code the frame is drawn from, given on every change of the bundle: only other code is a new document (the view is keyed on it), which has nothing typed, and nothing
   * waits. The same code in a new bundle (a grant changed, a sync minted it again) leaves the document, and what the person is typing in it, as it was.
   */
  showing(code: string | undefined): void;
}

export function heldRedraw(draw: () => void): HeldRedraw {
  let typing = false;
  let waiting = false;
  let shown: string | undefined;
  const redraw = (): void => {
    typing = false;
    waiting = false;
    draw();
  };
  return {
    want: () => {
      if (typing) waiting = true;
      else redraw();
    },
    editing: (on) => {
      typing = on;
      if (!on && waiting) redraw();
    },
    now: redraw,
    showing: (code) => {
      if (code === shown) return;
      shown = code;
      typing = false;
      waiting = false;
    },
  };
}

/** The frame's `view.editing` message: whether the person is typing, or undefined for anything else. */
export function readEditing(args: unknown): boolean | undefined {
  const given = args !== null && typeof args === "object" ? (args as { editing?: unknown }).editing : undefined;
  return typeof given === "boolean" ? given : undefined;
}
