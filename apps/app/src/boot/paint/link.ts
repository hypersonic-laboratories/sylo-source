/**
 * The rendezvous between the paint stage (the entry's few kilobytes, ./index.ts) and the app that loads after it. The two may be different chunks, so the state lies
 * on the global object, under a symbol of the registry: either side finds the other's however the bundler cut them, and neither imports the other.
 *
 *   app  → stage   `leave(reason)`     the real chat is drawn at its newest message (`drawn`), or the app will not show this chat (`away`, `none`), or nothing said (`stuck`)
 *   stage → app    `carry(words)`      what was typed in the painted composer, and whether a send was pressed there; delivered once
 *   app  → keeper  `chatAtEnd(bool)`   the chat is on screen and laid out at its newest message (the snapshot is only taken then)
 *   composer       `onSend(fn)`        the real composer performs a send pressed while painted
 *
 * No imports, no React: it is read on the stage's path.
 */

/** Why the painted chat leaves. */
export type LeaveReason = "drawn" | "away" | "none" | "stuck";

/** What the painted composer held at the handoff. */
export interface Carry {
  /** The words typed in it. */
  readonly text: string;
  /** Whether the field had focus (the real one then takes it, the caret at the end). */
  readonly focus: boolean;
  /** Whether a send was pressed (Enter, or the send button) while painted. */
  readonly send: boolean;
}

interface State {
  leftBy: LeaveReason | undefined;
  onLeave: ((reason: LeaveReason) => void) | undefined;
  /** Words handed over before the app listened, and when they lapse. */
  carry: { readonly words: Carry; readonly due: number } | undefined;
  onCarry: ((carry: Carry) => void) | undefined;
  atEnd: boolean;
  onAtEnd: Set<() => void>;
  onSend: (() => void) | undefined;
  /** A send asked before the composer was there to perform it, and when it lapses. */
  sendDue: number | undefined;
}

const KEY = Symbol.for("sylo.paint.link");
/** A send the composer has not taken up within this long is let go: it never fires late. Words handed over with no one listening lapse as soon. */
export const SEND_LAPSE_MS = 3000;

function state(): State {
  const host = globalThis as Record<symbol, State | undefined>;
  host[KEY] ??= {
    leftBy: undefined,
    onLeave: undefined,
    carry: undefined,
    onCarry: undefined,
    atEnd: false,
    onAtEnd: new Set(),
    onSend: undefined,
    sendDue: undefined,
  };
  return host[KEY];
}

/** For a test: a link with nothing in it. */
export function resetLink(): void {
  (globalThis as Record<symbol, State | undefined>)[KEY] = undefined;
}

// ---- app → stage

/** The app says the painted chat may leave. The first reason stands; a stage that listens later hears it at once. */
export function leave(reason: LeaveReason): void {
  const link = state();
  if (link.leftBy !== undefined) {
    return;
  }
  link.leftBy = reason;
  link.onLeave?.(reason);
}

/** Whether the app has said the painted chat may leave already (the stage then draws nothing). */
export function hasLeft(): boolean {
  return state().leftBy !== undefined;
}

/** The stage listens for the leave (one listener); it hears one that already came. Returns the way to stop. */
export function onLeave(listener: (reason: LeaveReason) => void): () => void {
  const link = state();
  link.onLeave = listener;
  if (link.leftBy !== undefined) {
    listener(link.leftBy);
  }
  return () => {
    if (link.onLeave === listener) {
      link.onLeave = undefined;
    }
  };
}

// ---- stage → app

/** The stage hands the words over, once. The app's listener gets them now, or when it listens. */
export function carry(words: Carry): void {
  const link = state();
  if (link.onCarry !== undefined) {
    link.onCarry(words);
    return;
  }
  // kept for a listener that comes soon (the app's handoff starting again for the same login); never for one that comes much later, which can be another login's
  link.carry = { words, due: Date.now() + SEND_LAPSE_MS };
}

/** The app takes the words a stage handed over (one listener); those that came first are delivered at once, and only once. */
export function onCarry(listener: (words: Carry) => void): () => void {
  const link = state();
  link.onCarry = listener;
  const waiting = link.carry;
  link.carry = undefined;
  if (waiting !== undefined && Date.now() <= waiting.due) {
    listener(waiting.words);
  }
  return () => {
    if (link.onCarry === listener) {
      link.onCarry = undefined;
    }
  };
}

// ---- the real composer performs a send pressed while painted

/** Asks the real composer to send what is in its field now. It does so once: at once if it is there, else the moment it is, within `SEND_LAPSE_MS`. */
export function requestSend(now: number): void {
  const link = state();
  if (link.onSend !== undefined) {
    link.onSend();
    return;
  }
  link.sendDue = now + SEND_LAPSE_MS;
}

/** The composer registers how it sends a request (one at a time); a request waiting is performed now unless it lapsed. Returns the way to stop. */
export function onSend(perform: () => void, now: number): () => void {
  const link = state();
  link.onSend = perform;
  const due = link.sendDue;
  link.sendDue = undefined;
  if (due !== undefined && now <= due) {
    perform();
  }
  return () => {
    if (link.onSend === perform) {
      link.onSend = undefined;
    }
  };
}

// ---- the chat at its end (for the keeper)

/** The chat says whether it is on screen and laid out at its newest message. */
export function setChatAtEnd(atEnd: boolean): void {
  const link = state();
  if (link.atEnd === atEnd) {
    return;
  }
  link.atEnd = atEnd;
  for (const listener of [...link.onAtEnd]) {
    listener();
  }
}

export function isChatAtEnd(): boolean {
  return state().atEnd;
}

/** Hears the chat's end change. Returns the way to stop. */
export function onChatAtEnd(listener: () => void): () => void {
  const link = state();
  link.onAtEnd.add(listener);
  return () => link.onAtEnd.delete(listener);
}
