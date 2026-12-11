import { type ComputerWord, type PresenceFrame, type PresenceState, presenceStates } from "@sylo/protocol/client/frames";

/** A run as presence sees it: what kind of work it does, and whether it waits on the person. */
export interface RunActivity {
  readonly kind: "making" | "working";
  readonly waiting: boolean;
  readonly label?: string;
}

/** What your Sylo is doing, from which its presence is derived. */
export interface Activity {
  /** A turn shows: the label of the one waiting on the person, and the chats whose turn shows (none for the main chat), in the order the turns began. */
  readonly turn?: { readonly label?: string; readonly chats?: readonly { readonly thread?: string }[] };
  readonly runs: readonly RunActivity[];
  /** Commands a turn went on without, still running: work with no turn and no run behind it. */
  readonly jobs?: readonly { readonly label?: string }[];
  /** Approval cards waiting for the person's answer. */
  readonly approvals?: number;
  /** It holds no keys. Never true until sealed data exists. */
  readonly sealed: boolean;
}

export interface Presence {
  readonly state: PresenceState;
  readonly label?: string;
  /** The chats with a turn showing (`PresenceFrame.turns`); absent when none. */
  readonly turns?: readonly { readonly thread?: string }[];
}

export const IDLE_ACTIVITY: Activity = Object.freeze({ runs: Object.freeze([]), sealed: false });

/** A turn runs, and nothing else. */
export const TURN_ACTIVITY: Activity = Object.freeze({ turn: Object.freeze({}), runs: Object.freeze([]), sealed: false });

/** The first state of the client protocol's table that holds, with the label of what made it hold. */
export function presenceOf(activity: Activity): Presence {
  if (activity.turn !== undefined) {
    const turns = activity.turn.chats ?? [];
    return { ...withLabel("thinking", activity.turn.label), ...(turns.length === 0 ? {} : { turns }) };
  }
  const waiting = activity.runs.find((run) => run.waiting);
  if (waiting !== undefined) {
    return withLabel("needs-you", waiting.label);
  }
  if ((activity.approvals ?? 0) > 0) {
    return { state: "needs-you" };
  }
  const making = activity.runs.find((run) => run.kind === "making");
  if (making !== undefined) {
    return withLabel("making", making.label);
  }
  const working = activity.runs[0];
  if (working !== undefined) {
    return withLabel("working", working.label);
  }
  const job = activity.jobs?.[0];
  if (job !== undefined) {
    return withLabel("working", job.label);
  }
  return { state: activity.sealed ? "sleeping" : "idle" };
}

/**
 * What a command running on its own is called in the person's words, from its namespace and action alone and never its arguments; none for a
 * command with no better name than "Working on it", which the app says. `computer` is the word for the person's computers, a Mac's when absent.
 */
export function jobLabel(run: { readonly namespace: string; readonly action: string }, computer: ComputerWord = "Mac"): string | undefined {
  switch (run.namespace) {
    case "computer":
      return run.action === "run" ? "Running code on your computer" : "Working on your computer";
    case "web":
      return run.action === "search" ? "Searching the web" : "Reading a page";
    case "mac":
      return `Working on your ${computer}`;
    case "browser":
      return "Working in the browser";
    case "app":
      return "Working in your apps";
    case "mail":
      return "Working on your email";
    case "calendar":
      return "Working on your calendar";
    case "remote":
      return "Working on your coding session";
    case "image":
      return "Making a picture";
    case "video":
      return "Making a video";
    default:
      return undefined;
  }
}

function withLabel(state: PresenceState, label: string | undefined): Presence {
  return label === undefined ? { state } : { state, label };
}

const PRESENCE_KEY = "presence";

/**
 * The presence last sent to the person's devices. The state and when it began are kept in storage, so `since` holds across hibernation; the label
 * is the person's content and stays in memory, so after a restart an unchanged label may be sent once more.
 */
export class PublishedPresence {
  readonly #kv: SyncKvStorage;
  #label: string | undefined;
  #turns = "[]";

  constructor(kv: SyncKvStorage) {
    this.#kv = kv;
  }

  /** Records `next` and returns its frame, and whether it differs from what was last sent. */
  settle(next: Presence, now: number): { readonly frame: PresenceFrame; readonly changed: boolean } {
    const stored = this.#stored();
    const sameState = stored !== undefined && stored.state === next.state;
    const turns = JSON.stringify(next.turns ?? []);
    const changed = !sameState || this.#label !== next.label || this.#turns !== turns;
    const since = sameState ? stored.since : now;
    if (!sameState) {
      this.#kv.put(PRESENCE_KEY, { state: next.state, since });
    }
    this.#label = next.label;
    this.#turns = turns;
    const frame: PresenceFrame = {
      type: "presence",
      state: next.state,
      since,
      ...(next.label === undefined ? {} : { label: next.label }),
      ...(next.turns === undefined ? {} : { turns: next.turns.map((chat) => (chat.thread === undefined ? {} : { thread: chat.thread })) }),
    };
    return { frame, changed };
  }

  #stored(): { readonly state: PresenceState; readonly since: number } | undefined {
    const stored: unknown = this.#kv.get(PRESENCE_KEY);
    if (typeof stored !== "object" || stored === null) {
      return undefined;
    }
    const state: unknown = Reflect.get(stored, "state");
    const since: unknown = Reflect.get(stored, "since");
    const known = presenceStates.find((candidate) => candidate === state);
    return known !== undefined && typeof since === "number" ? { state: known, since } : undefined;
  }
}
