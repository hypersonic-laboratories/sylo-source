// Sends this device's own log to the person's own Sylo (client protocol, rules 809 to 814), so any full device of theirs can read it: the entries
// above the number last sent, oldest first, 25 to a frame, each held to the protocol's own entry rule first. One uploader lives with the chat
// that created it and goes with it; the only thing it keeps is the number of the last entry that went out.
import {
  CLIENT_LOG_DAYS,
  type ClientLogApp,
  type ClientLogEntry,
  clientLogAppSchema,
  clientLogEntrySchema,
  MAX_CLIENT_LOG_BATCH,
  MAX_CLIENT_LOG_FIELDS,
} from "@sylo/protocol/client/client-log";
import type { AppLog, LogEntry } from "./app-log.ts";
import type { MarkStore, NumberStore } from "./local-store.ts";

/** A minute between looks for anything new while connected. */
export const UPLOAD_EVERY_MS = 60_000;
/** After an error: soon, but a burst of them goes together. */
export const UPLOAD_AFTER_ERROR_MS = 2000;
/** Frames in one go; a backlog beyond them follows a moment later, so a first upload never floods the person's connection. */
const MOST_BATCHES = 8;
const DAY_MS = 86_400_000;

/** What the uploader needs of the chat: the ChatStore, or anything shaped like it. */
export interface UploadChat {
  readonly takesClientLog: boolean;
  sendClientLog(app: ClientLogApp, entries: readonly ClientLogEntry[]): boolean;
  subscribe(listener: () => void): () => void;
  getSnapshot(): { readonly isSynced: boolean };
}

export interface UploadPorts {
  readonly log: Pick<AppLog, "since" | "subscribe" | "last">;
  /** Where the number of the last entry sent to this account's Sylo is kept; none, and it is kept for this launch alone. */
  readonly sent: MarkStore | undefined;
  /** Which app on which device is sending. */
  app(): ClientLogApp;
  /** Whether "Include error text" is on: with it off, no entry goes with words, whatever the log holds. */
  isDetailOn(): boolean;
  now(): number;
  /** Hears the app leave the foreground, where it may not get another chance; returns the way to stop. */
  onBackground(listener: () => void): () => void;
}

export class LogUploader {
  readonly #chat: UploadChat;
  readonly #ports: UploadPorts;
  readonly #stops: (() => void)[] = [];
  #mark = 0;
  /** The highest number whose arrival has been looked at, to see an error come in. */
  #seen = 0;
  #wasSynced: boolean = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(chat: UploadChat, ports: UploadPorts) {
    this.#chat = chat;
    this.#ports = ports;
  }

  start(): void {
    const { log, sent } = this.#ports;
    // a log that began again (cleared storage) has lower numbers than the mark remembers: everything in it is new
    // An account with no mark yet has sent nothing and owns nothing already in the log, and one that another account has sent from since owns
    // none of what was written then: either starts at the newest entry, so what an earlier or later account wrote never goes to this one's Sylo.
    // A mark above the log's numbers is a log that began again, all of it this account's to send.
    const mark = isActive(sent) ? readMark(sent) : undefined;
    this.#mark = startMark(mark, log.last);
    if (mark === undefined) {
      this.#remember(this.#mark);
    }
    try {
      sent?.claim();
    } catch {
      // Not kept: the next launch starts this account at the newest entry, which loses a little and never sends another account's.
    }
    this.#seen = log.last;
    this.#wasSynced = this.#chat.getSnapshot().isSynced;
    this.#stops.push(
      this.#chat.subscribe(() => {
        const isSynced = this.#chat.getSnapshot().isSynced;
        if (isSynced && !this.#wasSynced) {
          this.flush();
        }
        this.#wasSynced = isSynced;
      }),
      log.subscribe(() => this.#heard()),
      this.#ports.onBackground(() => this.flush()),
    );
    const every = setInterval(() => {
      if (this.#ports.log.last > this.#mark) {
        this.flush();
      }
    }, UPLOAD_EVERY_MS);
    this.#stops.push(() => clearInterval(every));
    if (this.#wasSynced) {
      this.flush();
    }
  }

  /**
   * Stops sending. What this account had not sent is sent now if the connection still takes it, and what is left is let go: the log goes on
   * with whoever signs in next, and none of their entries may go to this account's Sylo if it comes back.
   */
  stop(): void {
    this.flush();
    this.#advance(this.#ports.log.last);
    clearTimeout(this.#timer);
    this.#timer = undefined;
    for (const stop of this.#stops.splice(0)) {
      stop();
    }
  }

  /** Sends what is new, if the connection takes it. Whatever can't go stays, and goes at the next try. */
  flush(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    // only once the session is set up (its `hello` answered, the sync done), or the server could not say which device wrote them
    if (!this.#chat.takesClientLog || !this.#chat.getSnapshot().isSynced) {
      return;
    }
    const app = this.#appNow();
    if (app === undefined) {
      return;
    }
    const { frames, reached } = planFrames(this.#ports.log.since(this.#mark), this.#ports.now() - CLIENT_LOG_DAYS * DAY_MS, this.#ports.isDetailOn());
    for (const frame of frames.slice(0, MOST_BATCHES)) {
      if (!this.#send(app, frame.entries, frame.upTo)) {
        return;
      }
    }
    if (frames.length > MOST_BATCHES) {
      // the rest follows: nothing past the last frame sent is marked
      this.#timer = setTimeout(() => this.flush(), UPLOAD_AFTER_ERROR_MS);
      return;
    }
    // what was too old or broke the rule is let go
    this.#advance(reached);
  }

  /** A change of the log: an error among the new entries sends them in a moment. */
  #heard(): void {
    const { log } = this.#ports;
    const arrived = log.since(this.#seen);
    this.#seen = log.last;
    if (arrived.some((entry) => entry.level === "error") && this.#timer === undefined) {
      this.#timer = setTimeout(() => this.flush(), UPLOAD_AFTER_ERROR_MS);
    }
  }

  #send(app: ClientLogApp, entries: readonly ClientLogEntry[], upTo: number): boolean {
    if (!this.#chat.sendClientLog(app, entries)) {
      return false;
    }
    this.#advance(upTo);
    return true;
  }

  #advance(n: number): void {
    if (n <= this.#mark) {
      return;
    }
    this.#mark = n;
    this.#remember(n);
  }

  #remember(n: number): void {
    try {
      this.#ports.sent?.write(n);
    } catch {
      // Not kept: the next launch sends from the number it last kept, and the server takes what it has not heard.
    }
  }

  /** The app's facts as the protocol holds them; a model or OS it refuses is left out rather than the log held back. */
  #appNow(): ClientLogApp | undefined {
    const app = this.#ports.app();
    const whole = clientLogAppSchema.safeParse(app);
    if (whole.success) {
      return whole.data;
    }
    const { os: _os, model: _model, build: _build, ...core } = app;
    const bare = clientLogAppSchema.safeParse(core);
    return bare.success ? bare.data : undefined;
  }
}

interface Frame {
  readonly entries: ClientLogEntry[];
  /** The number the mark moves to once it is sent: its last entry's, or for the last frame, the last entry looked at, dropped ones included. */
  upTo: number;
}

/** `pending`, oldest first, as the frames to send: at most 25 entries each, without the ones too old or breaking the entry rule. */
export function planFrames(pending: readonly LogEntry[], cutoff: number, isDetailOn: boolean): { frames: Frame[]; reached: number } {
  const frames: Frame[] = [];
  let reached = 0;
  for (const entry of pending) {
    reached = entry.n;
    const wire = toWire(entry, cutoff, isDetailOn);
    if (wire === undefined) {
      continue;
    }
    let frame = frames.at(-1);
    if (frame === undefined || frame.entries.length === MAX_CLIENT_LOG_BATCH) {
      frame = { entries: [], upTo: entry.n };
      frames.push(frame);
    }
    frame.entries.push(wire);
    frame.upTo = entry.n;
  }
  const last = frames.at(-1);
  if (last !== undefined) {
    last.upTo = reached;
  }
  return { frames, reached };
}

/** An entry as the protocol sends it, or undefined when it is too old to keep or breaks the entry rule. */
export function toWire(entry: LogEntry, cutoff: number, isDetailOn: boolean): ClientLogEntry | undefined {
  if (entry.at < cutoff) {
    return undefined;
  }
  const fields = Object.fromEntries(Object.entries(entry.fields).slice(0, MAX_CLIENT_LOG_FIELDS));
  const wire = {
    at: Math.floor(entry.at),
    level: entry.level,
    event: entry.event,
    ...(Object.keys(fields).length === 0 ? {} : { fields }),
    ...(isDetailOn && entry.detail !== undefined ? { detail: entry.detail } : {}),
  };
  const checked = clientLogEntrySchema.safeParse(wire);
  return checked.success ? checked.data : undefined;
}

/** Where an account starts: at the newest entry with no mark, at 0 when the log began again below the mark, else at the mark. */
function startMark(mark: number | undefined, last: number): number {
  if (mark === undefined) {
    return last;
  }
  return mark > last ? 0 : mark;
}

function isActive(sent: MarkStore | undefined): boolean {
  try {
    return sent?.isActive() === true;
  } catch {
    return false;
  }
}

/** The number kept for this account, or undefined when it has none yet. */
function readMark(sent: NumberStore | undefined): number | undefined {
  try {
    const mark = sent?.read();
    return mark !== undefined && Number.isSafeInteger(mark) && mark >= 0 ? mark : undefined;
  } catch {
    return undefined;
  }
}
