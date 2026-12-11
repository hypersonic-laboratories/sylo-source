/**
 * The handoff, app side: what was typed in the painted composer reaches the real one, and a send pressed there is performed once by the real composer's own
 * send path (features/chat/Composer.tsx), never by the stage. The stage hands the words over at the moment it leaves (./link.ts `carry`); this puts them in Chat's
 * draft with the field taking focus, the caret at the end, and asks for the send when one was pressed.
 *
 * A send is only asked when there are words to send; the ask lapses (`SEND_LAPSE_MS`) rather than fire late; and the carry is delivered once, so one press is one send.
 */
import * as link from "../paint/link.ts";

export interface HandoffDeps {
  /** Chat's draft (features/chat/draft.ts `setDraft`). */
  readonly setDraft: (text: string, options: { focus: boolean }) => void;
  readonly now: () => number;
}

/** Listens for the stage's carry. Returns the way to stop. */
export function startHandoff(deps: HandoffDeps): () => void {
  return link.onCarry((words) => {
    if (words.text !== "") {
      deps.setDraft(words.text, { focus: words.focus });
    }
    if (words.send && words.text.trim() !== "") {
      link.requestSend(deps.now());
    }
  });
}

/** What the launch hold's ending (core/chat/first-frame.ts) means for the painted chat. The cap and the drawn rows are not on the list: the painted chat leaves for the real chat laid out (a signal of its own), not for a cap. */
export function leaveFor(by: "drawn" | "none" | "away" | "capped" | "stuck"): link.LeaveReason | undefined {
  return by === "away" || by === "none" || by === "stuck" ? by : undefined;
}
