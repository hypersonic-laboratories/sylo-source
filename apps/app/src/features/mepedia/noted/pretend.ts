/**
 * A pretend Sylo for the person's notes and their setting for what it keeps: the far end of a socket that never touches the network,
 * answering the notes frames and the keeping frames the way your Sylo's edge does (client protocol, rules 137 to 153 and 155 to
 * 165). The tests put src/core's real chat store on it and drive the live source
 * (./live) through that; the sample-data build's dev states do the same on a clock (./dev-notes). Nothing here is reachable from a build
 * with a backend, and nothing here is the wire's own code: it is a stand-in, kept as close to the edge's desk as the screens can tell.
 *
 *   const sylo = new PretendSylo({ now, notes: [{ text: "Allergic to penicillin", by: "you", ago: 5 * MINUTE }] });
 *   new ChatStore({ socket: () => sylo.socket(), … });
 *   sylo.syloNotes("Prefers the aisle seat");     // your Sylo notes something in a turn: every connection is told
 *   sylo.refuse = (frame) => "busy";              // or it turns down what it is asked
 *   sylo.hold = true; … sylo.release();           // or answers later
 *
 * What it keeps to, because the screens depend on it: notes are numbered from 1 and listed newest first, fifty to a page; every frame
 * that names a note names the store's marker, and another marker is refused `stale`; a correction and a removal by id are from a
 * version, and one from an older version changes nothing, shows the asker the note as it is and is refused `changed`; a removed note can
 * be put back for ten minutes with the words the device sends; every change is told to every connection before its answer, with a
 * `notes` that follows the one before; an op done once is answered the same again; an import keeps a chunk's lines all or none, skips
 * and counts a line it already keeps or was sent earlier, and its lines go with their batch when that is removed.
 *
 * Of who or what a note is about (rules 179 to 185): an add, a correction or a put-back that names a subject the store would keep no note
 * about is refused with the store's code (a name that is nothing once compared, the person, one subject twice), after `stale` and before
 * anything else; and a subject the kept notes already name is kept with their spelling and kind, whatever was sent, the `note` that tells
 * the change carrying what was kept.
 *
 * Of the setting (`keeping`): it is sent in the sync of a connection that speaks its minor, and to every connection when it changes;
 * a change names the version it was made from, and one from another version changes nothing, shows the asker the setting as it is
 * and is refused `changed`; a change to the setting already kept is done without a word; a setting it can't read is sent as that,
 * with its version, and a change naming that version writes it anew; while it can't be read an import is refused whole; an imported
 * line that holds a left-out topic is held back and counted. What the pretend Sylo itself notes in a turn is the test's to script.
 */
import { plural } from "@lingui/core/macro";
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { DetailReceipt, DetailsFrame } from "@sylo/protocol/client/details";
import {
  type ClientFrame,
  DIAGNOSTICS_MINOR,
  DREAM_MINOR,
  forMinor,
  KEEPING_MINOR,
  NOTES_MINOR,
  type NoteSubject,
  PROTOCOL_MINOR,
  REBUILD_MINOR,
  REBUILD_PROGRESS_MINOR,
  type ServerFrame,
  TURN_NAMES_MINOR,
} from "@sylo/protocol/client/frames";
import { DEFAULT_KEEPING, type KeepingSetting, leftOutBy, sameKeeping, subjectKey } from "@sylo/protocol/client/keeping";

import type { SocketLike } from "@/core/chat/connection";

type Kept = {
  note: number;
  version: number;
  at: number;
  by: "sylo" | "you" | "import";
  text: string;
  changed?: number;
  topic?: string;
  from?: string;
  batch?: string;
  about?: NoteSubject[];
  sensitive?: true;
  importance?: number;
  importanceBy?: "you";
  faded?: true;
  sources?: { source: string; quote?: string }[];
};

/**
 * A note the pretend Sylo starts with: `ago` is how long before now it was noted. Its subjects (`about`) are kept as given, as a store
 * that came from elsewhere may hold them; what is added, corrected or put back after is held to one spelling and kind a subject.
 */
export type PretendNote = {
  text: string;
  by?: Kept["by"];
  ago?: number;
  topic?: string;
  from?: string;
  batch?: string;
  about?: NoteSubject[];
  sensitive?: true;
  importance?: number;
  faded?: true;
  /** Where it was learned (rule 361): a source's id and the words it rests on. */
  sources?: { source: string; quote?: string }[];
};

/** A card the pretend Sylo proposes: `facts` is how many facts it rests on. */
export type PretendDream = { id: string; kind: "page" | "link" | "habit"; title: string; facts: number; subject?: { name: string; kind: string } };

type HeldDream = { dream: PretendDream; change: "proposed" | "kept" | "dropped"; at: number };

/** The setting the pretend Sylo keeps to begin with: one that was set (at `version`, 1 unless said), or one it can't read. */
export type PretendKeeping = (Partial<KeepingSetting> & { version?: number }) | { unavailable: true; version?: number };

export type PretendOptions = {
  now: () => number;
  /**
   * The minor it speaks: the one that brought the setting for what it keeps unless said; one below that for a Sylo from before the
   * setting, and one below the notes' for one that takes no notes either.
   */
  minor?: number;
  /** The setting it keeps to begin with; without it, none was ever set. */
  keeping?: PretendKeeping;
  /** It never sends its setting: a Sylo whose store can't be asked just now. */
  withholdsKeeping?: boolean;
  /**
   * What it answers to a rebuild of the pages (client protocol, rule 970), at a minor from REBUILD_MINOR: it starts the first, with `pages`
   * pages (42 unless said), and answers `running` to each after, as the real one does while one is being written. A reason says no, always.
   */
  rebuild?: {
    readonly why?: "running" | "recent" | "nothing" | "spent" | "off" | "unavailable";
    readonly pages?: number;
    /** What it answers to a check (from REBUILD_PROGRESS_MINOR): the pages written of those elected; `running` until `done` reaches `total`, then `idle`. */
    readonly progress?: { readonly done: number; readonly total: number };
  };
  /**
   * The cards of the nightly tidy it holds open (client protocol, rule 1019), told in the sync of a connection at DREAM_MINOR or more. It answers a
   * `dream_answer` as the real one does (rules 1020 and 1021): the result to that connection, and the card told again as kept or dropped to all.
   */
  dreams?: readonly PretendDream[];
  /** What it keeps to begin with, newest first. */
  notes?: readonly PretendNote[];
  /** Sealed, with no keys: it reads nothing, and every notes frame is answered `no_keys`. */
  sealed?: boolean;
  /** How many notes it keeps at most. */
  cap?: number;
  /** Notes to a page (the edge's is 50). */
  page?: number;
  /** A count to say in place of how many it keeps: a Sylo whose count is behind its notes. */
  miscount?: number;
  /** Answers each frame this long after it arrives; without it, at once. */
  after?: number;
  /** An imported line it holds back, as one about a topic it was told to leave out: counted, never kept. */
  leavesOut?: (line: string) => boolean;
  /**
   * Who or what a filing of an import says a line is about (`notes_label`): the subjects, or none. Without it, a filing files nothing.
   * The edge's own checks are the edge's: this files what it is given, held to one spelling and kind a subject.
   */
  files?: (line: string) => NoteSubject[] | undefined;
};

/**
 * Where a turn's change to a note was made: the side thread, the person's message the turn was answering, and the turn's name, which a
 * Sylo that names its turns puts on the change as on that turn's messages (client protocol, rule 172).
 */
export type PretendWhere = { thread?: string; seq?: number; turn?: string };

type NoteOp = Extract<ClientFrame, { type: "note_add" | "note_edit" | "notes_remove" | "note_restore" | "notes_import" | "notes_label" }>;
type Result = Extract<ServerFrame, { type: "note_result" }>;
type KeepingSet = Extract<ClientFrame, { type: "keeping_set" }>;
type KeepingFrame = Extract<ServerFrame, { type: "keeping" }>;
/** The setting as kept: never set (version 0), set, or kept and not readable. */
type KeptKeeping = { version: number; setting: KeepingSetting; at?: number; unavailable?: true };

const PUT_BACK_MS = 10 * 60_000;

export class PretendSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  /** What the app sent on this connection. */
  readonly sent: ClientFrame[] = [];
  /** The minor this connection was welcomed at: a frame is said as that minor reads it, as your Sylo's edge writes it (rule 177). */
  minor = Number.POSITIVE_INFINITY;
  readonly #sylo: PretendSylo;

  constructor(sylo: PretendSylo) {
    this.#sylo = sylo;
  }

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) throw new Error(`the app wrote a frame your Sylo would refuse: ${decoded.code}`);
    this.sent.push(decoded.frame);
    this.#sylo.took(this, decoded.frame);
  }

  close(): void {
    this.readyState = 3;
  }

  /** The connection opens: the app says hello next. */
  open(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }

  say(...frames: ServerFrame[]): void {
    if (this.readyState !== 1) return;
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(forMinor(frame, this.minor), Math.max(PROTOCOL_MINOR, this.minor)) });
  }

  /** The connection is lost. */
  drop(code = 1006): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

export class PretendSylo {
  readonly #options: PretendOptions;
  readonly #sockets: PretendSocket[] = [];
  #kept: Kept[] = [];
  /** Removed by id, and when: what can still be put back. */
  readonly #gone = new Map<number, { version: number; at: number; was: Kept }>();
  readonly #done = new Map<string, Result>();
  #next = 1;
  #marker = "pretend-store-1";
  #markers = 1;
  #changed: number;
  #waiting: (() => void)[] = [];
  #keeping: KeptKeeping;
  sealed: boolean;
  /** A code to turn a frame down with: an op's, or a list's. Asked before anything is done. */
  refuse: ((frame: ClientFrame) => string | undefined) | undefined;
  /** Frames it never answers. */
  mute: ((frame: ClientFrame) => boolean) | undefined;
  /** While true, answers wait for `release()`. */
  hold = false;
  /** Lines a filing of an import couldn't read, as when a call to its model failed: counted as missed; all of them, and it is refused. */
  labelMisses: ((line: string) => boolean) | undefined;
  /** The newest message's number in the conversation it holds, as its welcome says it: none unless a stand-in also writes the chat. */
  latestSeq = 0;
  /**
   * What its sync says after the welcome, beside the notes: the messages a connection that held the conversation up to `afterSeq`
   * missed, and how your Sylo is. A stand-in that also writes the chat gives them.
   */
  replay: ((afterSeq: number) => ServerFrame[]) | undefined;
  /** Told of each frame from the app that isn't about notes (a message, a stop): a stand-in that also answers the chat hangs on here. */
  heard: ((socket: PretendSocket, frame: ClientFrame) => void) | undefined;
  /** The minor its next welcome speaks, in place of the one it was made with: an edge rolled back, or brought forward. */
  minor: number | undefined;
  /** While a sync is being said: what the app sends meanwhile is taken once the sync is out, as a server takes frames in order. */
  #syncing = false;
  readonly #arrived: (() => void)[] = [];

  constructor(options: PretendOptions) {
    this.#options = options;
    options.dreams?.forEach((dream, index) => this.#dreams.push({ dream, change: "proposed", at: options.now() + index }));
    this.sealed = options.sealed ?? false;
    this.#changed = options.now();
    this.#seed(options.notes ?? []);
    const keeping = options.keeping;
    if (keeping === undefined) this.#keeping = { version: 0, setting: DEFAULT_KEEPING };
    else if ("unavailable" in keeping) this.#keeping = { version: keeping.version ?? 1, setting: DEFAULT_KEEPING, unavailable: true };
    else {
      const { version = 1, ...setting } = keeping;
      this.#keeping = { version, setting: { ...DEFAULT_KEEPING, ...setting }, at: options.now() };
    }
  }

  get #minor(): number {
    return this.minor ?? this.#options.minor ?? KEEPING_MINOR;
  }

  /** The minor its next welcome speaks: a stand-in that also writes the chat names its turns from the minor that brought the names. */
  get speaks(): number {
    return this.#minor;
  }

  /** The marker of the store it keeps now (rule 138): a stand-in that also keeps pages counts their versions under it too (rule 187). */
  get marker(): string {
    return this.#marker;
  }

  #seed(notes: readonly PretendNote[]): void {
    const now = this.#options.now();
    // given newest first; numbered oldest first, as they were noted
    this.#kept = [...notes].reverse().map((note) => ({
      note: this.#next++,
      version: 1,
      at: now - (note.ago ?? 0),
      by: note.by ?? "sylo",
      text: note.text,
      ...(note.topic === undefined ? {} : { topic: note.topic }),
      ...(note.from === undefined ? {} : { from: note.from }),
      ...(note.batch === undefined ? {} : { batch: note.batch }),
      ...(note.about === undefined ? {} : { about: note.about }),
      ...(note.sensitive === undefined ? {} : { sensitive: note.sensitive }),
      ...(note.importance === undefined ? {} : { importance: note.importance }),
      ...(note.faded === undefined ? {} : { faded: note.faded }),
      ...(note.sources === undefined ? {} : { sources: note.sources }),
    }));
  }

  /** A new connection's far end. It opens when the caller says (`open()`), as a real one opens a moment later. */
  socket(): PretendSocket {
    const socket = new PretendSocket(this);
    this.#sockets.push(socket);
    return socket;
  }

  /** The connection made last. */
  get latest(): PretendSocket | undefined {
    return this.#sockets.at(-1);
  }

  /** Every notes frame the app has sent, on any connection, in order. */
  get asked(): ClientFrame[] {
    return this.#sockets.flatMap((socket) => socket.sent).filter((frame) => frame.type.startsWith("note"));
  }

  /** Every change of the setting the app has sent, on any connection, in order. */
  get askedKeeping(): KeepingSet[] {
    return this.#sockets.flatMap((socket) => socket.sent).filter((frame): frame is KeepingSet => frame.type === "keeping_set");
  }

  /** Every rebuild of the pages the app has sent, on any connection, in order. */
  get askedRebuild(): ClientFrame[] {
    return this.#sockets.flatMap((socket) => socket.sent).filter((frame) => frame.type === "pages_rebuild");
  }

  /** Every answer to a card of the nightly tidy the app has sent, on any connection, in order. */
  get askedDreams(): ClientFrame[] {
    return this.#sockets.flatMap((socket) => socket.sent).filter((frame) => frame.type === "dream_answer");
  }

  /** Another device keeps the card `id`: it is settled here without a word to the connections, so the next answer to it is `gone`. */
  refuseDreams(id: string): void {
    const card = this.#dreams.find((each) => each.dream.id === id);
    if (card !== undefined) card.change = "kept";
  }

  /** The setting it keeps now: its version, and the setting itself unless it can't be read. */
  get keeping(): { readonly version: number; readonly setting?: KeepingSetting } {
    const { version, setting, unavailable } = this.#keeping;
    return unavailable ? { version } : { version, setting };
  }

  /** The setting as it is sent: whole, or as one that can't be read. */
  #keepingFrame(): KeepingFrame {
    const { version, setting, at, unavailable } = this.#keeping;
    // under the notes' own marker (rule 176): a connection of an older minor is said the frame without it
    const store = this.#marker;
    if (unavailable) return { type: "keeping", version, unavailable: true, store };
    const timed = at === undefined ? {} : { at };
    return { type: "keeping", version, remember: setting.remember, say: setting.say, leaveOut: [...setting.leaveOut], ...timed, store };
  }

  /** Another device changes the setting: every connection is told. */
  elsewhereSets(change: Partial<KeepingSetting>): void {
    this.#keeping = { version: this.#keeping.version + 1, setting: { ...this.#keeping.setting, ...change }, at: this.#options.now() };
    this.say(this.#keepingFrame());
  }

  /**
   * The setting it keeps can no longer be read: every connection is told so, with the version it stands at (`version`, when the
   * record that can't be read is a later one than any device was told of).
   */
  damagesKeeping(version: number = this.#keeping.version): void {
    this.#keeping = { ...this.#keeping, version, unavailable: true };
    this.say(this.#keepingFrame());
  }

  /** What it keeps now, newest first. */
  get notes(): readonly Kept[] {
    return [...this.#kept].sort((a, b) => b.note - a.note);
  }

  /** The answers held back go, in the order they were made. */
  release(): void {
    const waiting = this.#waiting;
    this.#waiting = [];
    for (const answer of waiting) answer();
  }

  /**
   * Your Sylo notes something in a turn; `where`, when the turn is one of a conversation the stand-in also writes; `about`, the subjects
   * it says the note is about, kept as given; `sensitive`, the note is marked so.
   */
  syloNotes(text: string, topic?: string, where: PretendWhere = {}, about?: NoteSubject[], sensitive?: true): number {
    const note: Kept = {
      note: this.#next++,
      version: 1,
      at: this.#options.now(),
      by: "sylo",
      text,
      ...(topic === undefined ? {} : { topic }),
      ...(about === undefined ? {} : { about }),
      ...(sensitive === undefined ? {} : { sensitive }),
    };
    this.#kept.push(note);
    this.#tell([{ type: "note", ...note, cause: "turn", ...where }]);
    return note.note;
  }

  /**
   * Your Sylo keeps a detail in a turn (the sample build's "Personal Info" chat): told to every connection as the list after it with the receipt of the change,
   * naming the turn, its thread and the message it answers (client protocol, rule 835).
   */
  syloDetails(details: DetailsFrame["details"], receipt: Omit<DetailReceipt, "turn" | "thread" | "seq">, where: PretendWhere = {}): void {
    this.say({ type: "details", details, receipt: { ...receipt, ...where } });
  }

  /** Your Sylo notes something in a background errand: told to every device, with the errand's id and no thread. */
  errandNotes(text: string, runId: string): number {
    const note: Kept = { note: this.#next++, version: 1, at: this.#options.now(), by: "sylo", text };
    this.#kept.push(note);
    this.#tell([{ type: "note", ...note, cause: "run", runId }]);
    return note.note;
  }

  /** Says `frames` to every connection: what a stand-in that also writes the chat sends (a message, a step, your Sylo's presence). */
  say(...frames: ServerFrame[]): void {
    for (const socket of this.#sockets) socket.say(...frames);
  }

  /** Your Sylo notes something and the telling is lost on the way: no device hears of it until the next change, which then follows nothing a device holds. */
  syloNotesUntold(text: string): number {
    const note: Kept = { note: this.#next++, version: 1, at: this.#options.now(), by: "sylo", text };
    this.#kept.push(note);
    this.#changed = Math.max(this.#changed + 1, this.#options.now());
    return note.note;
  }

  /** A note is corrected and the telling is lost on the way: this device goes on showing it as it read. */
  correctsUntold(id: number, text: string): void {
    const note = this.#kept.find((each) => each.note === id);
    if (note === undefined) return;
    Object.assign(note, { text, version: note.version + 1, changed: this.#options.now() });
    this.#changed = Math.max(this.#changed + 1, this.#options.now());
  }

  /** A note is forgotten and the telling is lost on the way. */
  forgetsUntold(id: number): void {
    const note = this.#kept.find((each) => each.note === id);
    if (note === undefined) return;
    this.#remove(note);
    this.#changed = Math.max(this.#changed + 1, this.#options.now());
  }

  /** Your Sylo corrects a note in a turn: every device is sent the words before, once. `about`: its subjects too, kept as the store keeps them. */
  syloCorrects(id: number, text: string, where: PretendWhere = {}, about?: readonly NoteSubject[]): void {
    const note = this.#kept.find((each) => each.note === id);
    if (note === undefined) return;
    const was = { text: note.text, ...(note.topic === undefined ? {} : { topic: note.topic }), ...(note.about === undefined ? {} : { about: note.about }) };
    Object.assign(note, { text, version: note.version + 1, changed: this.#options.now(), ...(about === undefined ? {} : { about: this.#asKept(about) }) });
    this.#tell([{ type: "note", ...note, cause: "turn", was, ...where }]);
  }

  /**
   * Your Sylo files a note in a turn: a correction of who or what it is about alone (`[]` takes them all away), kept under the spellings
   * and kinds the store already keeps (rule 179). As the store does, it leaves `by` and `changed` as they were (rule 182), and sends the
   * words before with the subjects they had, once.
   */
  syloFiles(id: number, about: readonly NoteSubject[], where: PretendWhere = {}): void {
    const note = this.#kept.find((each) => each.note === id);
    if (note === undefined) return;
    const was = { text: note.text, ...(note.topic === undefined ? {} : { topic: note.topic }), ...(note.about === undefined ? {} : { about: note.about }) };
    const kept = about.length === 0 ? undefined : this.#asKept(about);
    const { about: _, ...rest } = note;
    const filed: Kept = { ...rest, version: note.version + 1, ...(kept === undefined ? {} : { about: kept }) };
    this.#kept = this.#kept.map((each) => (each === note ? filed : each));
    this.#tell([{ type: "note", ...filed, cause: "turn", was, ...where }]);
  }

  /** Your Sylo forgets a note in a turn. */
  syloForgets(id: number, where: PretendWhere = {}): void {
    const note = this.#kept.find((each) => each.note === id);
    if (note === undefined) return;
    const was = { text: note.text, ...(note.topic === undefined ? {} : { topic: note.topic }), ...(note.about === undefined ? {} : { about: note.about }) };
    const frame = this.#remove(note);
    // a removed note's frame holds nothing of it but that it went: where the turn was, and which turn, is all that is added
    const made = { ...(where.thread === undefined ? {} : { thread: where.thread }), ...(where.turn === undefined ? {} : { turn: where.turn }) };
    this.#tell([{ ...frame, cause: "turn", was, ...made }]);
  }

  /** Another device takes an import out, for good: every device is told its batch, and no note of it by itself (rule 145). */
  elsewhereRemovesImport(batch: string): void {
    this.#kept = this.#kept.filter((note) => note.batch !== batch);
    this.#tell([], { batch });
  }

  /**
   * Its storage was lost and its history read back: the marker is made anew, for the notes and for the setting alike (rule 176), and
   * every connection is told both. `keeping` is the setting the history held, at the version it held it at; without it the setting
   * is as it was.
   */
  readsBack(keeping?: (Partial<KeepingSetting> & { version?: number }) | { unavailable: true; version?: number }): void {
    this.#markers += 1;
    this.#marker = `pretend-store-${this.#markers}`;
    this.#gone.clear();
    this.#done.clear();
    if (keeping !== undefined && "unavailable" in keeping) {
      // what the history held of the setting can't be read
      this.#keeping = { ...this.#keeping, version: keeping.version ?? this.#keeping.version, unavailable: true };
    } else if (keeping !== undefined) {
      const { version = this.#keeping.version, ...setting } = keeping;
      this.#keeping = { version, setting: { ...this.#keeping.setting, ...setting }, at: this.#options.now() };
    }
    this.#changed = Math.max(this.#changed + 1, this.#options.now());
    this.say({ type: "notes", store: this.#marker, count: this.#options.miscount ?? this.#kept.length, changed: this.#changed });
    if (this.#minor >= KEEPING_MINOR && !this.#options.withholdsKeeping) this.say(this.#keepingFrame());
  }

  /** Another device corrects a note. */
  elsewhereCorrects(id: number, text: string): void {
    const note = this.#kept.find((each) => each.note === id);
    if (note === undefined) return;
    Object.assign(note, { text, by: "you", version: note.version + 1, changed: this.#options.now() });
    this.#tell([{ type: "note", ...note, cause: "device" }]);
  }

  /** Another device forgets a note: every device is told it went, and nothing of it. */
  elsewhereForgets(id: number): void {
    const note = this.#kept.find((each) => each.note === id);
    if (note === undefined) return;
    this.#tell([{ ...this.#remove(note), cause: "device" }]);
  }

  /** Another device forgets every note, for good. */
  elsewhereForgetsAll(): void {
    const through = Math.max(0, ...this.#kept.map((note) => note.note));
    this.#kept = [];
    this.#tell([], { through });
  }

  /**
   * The store starts again under another marker, as after a lost storage is read back: `notes` are what it holds then (numbered from 1
   * again), and every connection is told at once.
   */
  startAgain(notes: readonly PretendNote[]): void {
    this.#markers += 1;
    this.#marker = `pretend-store-${this.#markers}`;
    this.#next = 1;
    this.#gone.clear();
    this.#done.clear();
    this.#seed(notes);
    this.#changed = Math.max(this.#changed + 1, this.#options.now());
    for (const socket of this.#sockets)
      socket.say({ type: "notes", store: this.#marker, count: this.#options.miscount ?? this.#kept.length, changed: this.#changed });
  }

  /** Keys come: what it holds is read again, and every connection is told. */
  unseal(): void {
    this.sealed = false;
    for (const socket of this.#sockets)
      socket.say(
        { type: "notes", store: this.#marker, count: this.#options.miscount ?? this.#kept.length, changed: this.#changed },
        ...(this.#minor >= KEEPING_MINOR && !this.#options.withholdsKeeping ? [this.#keepingFrame()] : []),
        { type: "hosts", hosts: [] },
      );
  }

  /** A frame from the app. */
  took(socket: PretendSocket, frame: ClientFrame): void {
    if (frame.type === "hello") {
      const minor = this.#minor;
      socket.minor = minor;
      const sync: ServerFrame[] = [
        // a sealed Sylo's welcome names what a session is signed for, and its sync is its presence alone; from the minor that says
        // so on, it also says the highest minor this pretend Sylo speaks, which is the connection's own (client protocol, rule 10)
        {
          type: "welcome",
          minor,
          latestSeq: this.latestSeq,
          ...(this.sealed ? { activationKey: "A".repeat(43) } : {}),
          ...(minor >= DIAGNOSTICS_MINOR ? { serverMinor: minor } : {}),
        },
        { type: "presence", state: "idle", since: this.#options.now() },
        ...(this.replay?.(frame.afterSeq) ?? []),
      ];
      if (minor >= NOTES_MINOR && !this.sealed)
        sync.push({ type: "notes", store: this.#marker, count: this.#options.miscount ?? this.#kept.length, changed: this.#changed });
      // the setting comes with the rest of the sync: never from a sealed Sylo without keys, nor from one that speaks an older minor
      if (minor >= KEEPING_MINOR && !this.sealed && !this.#options.withholdsKeeping) sync.push(this.#keepingFrame());
      if (minor >= DREAM_MINOR && !this.sealed) for (const dream of this.#dreams) sync.push(this.#dreamFrame(dream));
      // the whole sync goes out before anything the app sends on hearing its welcome is answered: an op it sends again then is taken
      // after the sync, so the sync never says less than the answers that follow it
      this.#syncing = true;
      socket.say(...sync);
      this.#syncing = false;
      for (const arrived of this.#arrived.splice(0)) arrived();
      return;
    }
    if (this.#syncing) {
      this.#arrived.push(() => this.took(socket, frame));
      return;
    }
    if (frame.type === "ping") {
      socket.say({ type: "pong" });
      return;
    }
    if (frame.type === "pages_rebuild") {
      if (this.#minor < (frame.check === true ? REBUILD_PROGRESS_MINOR : REBUILD_MINOR)) return;
      const answer = () => (frame.check === true ? this.#checked(socket, frame.opId) : this.#rebuild(socket, frame.opId));
      if (this.hold) this.#waiting.push(answer);
      else if (this.#options.after !== undefined) setTimeout(answer, this.#options.after);
      else answer();
      return;
    }
    if (frame.type === "dream_answer") {
      if (this.#minor < DREAM_MINOR) return;
      const answer = () => this.#dreamAnswer(socket, frame);
      if (this.hold) this.#waiting.push(answer);
      else if (this.#options.after !== undefined) setTimeout(answer, this.#options.after);
      else answer();
      return;
    }
    if (!frame.type.startsWith("note") && frame.type !== "keeping_set") {
      this.heard?.(socket, frame);
      return;
    }
    if (this.#minor < (frame.type === "keeping_set" ? KEEPING_MINOR : NOTES_MINOR)) return;
    if (this.mute?.(frame)) return;
    const answer = () => this.#answer(socket, frame);
    if (this.hold) this.#waiting.push(answer);
    else if (this.#options.after !== undefined) setTimeout(answer, this.#options.after);
    else answer();
  }

  #rebuilt = false;

  #checked(socket: PretendSocket, opId: string): void {
    const progress = this.#options.rebuild?.progress;
    if (progress === undefined) socket.say({ type: "pages_rebuild_result", opId, started: false, why: "idle" });
    else socket.say({ type: "pages_rebuild_result", opId, started: false, why: progress.done >= progress.total ? "idle" : "running", ...progress });
  }

  readonly #dreams: HeldDream[] = [];

  #dreamFrame({ dream, change, at }: HeldDream): ServerFrame {
    return {
      type: "receipt",
      kind: "dream",
      target: dream.id,
      change,
      at,
      turn: "dream",
      standing: "current",
      shown: {
        kind: dream.kind,
        title: dream.title,
        detail: plural(dream.facts, { one: "From # thing noted", other: "From # things noted" }),
        refs: Array.from({ length: dream.facts }, (_, index) => index + 1),
        ...(dream.subject === undefined ? {} : { subject: dream.subject }),
      },
    };
  }

  #dreamAnswer(socket: PretendSocket, frame: Extract<ClientFrame, { type: "dream_answer" }>): void {
    const card = this.#dreams.find((each) => each.dream.id === frame.proposal);
    if (card === undefined || card.change !== "proposed") {
      socket.say({ type: "dream_answer_result", opId: frame.opId, outcome: "gone" });
      return;
    }
    card.change = frame.keep ? "kept" : "dropped";
    card.at = Math.max(card.at + 1, this.#options.now());
    socket.say({ type: "dream_answer_result", opId: frame.opId, outcome: card.change });
    this.say(this.#dreamFrame(card));
  }

  #rebuild(socket: PretendSocket, opId: string): void {
    const said = this.#options.rebuild;
    if (said?.why !== undefined) socket.say({ type: "pages_rebuild_result", opId, started: false, why: said.why, ...(said.progress ?? {}) });
    else if (this.#rebuilt) socket.say({ type: "pages_rebuild_result", opId, started: false, why: "running" });
    else socket.say({ type: "pages_rebuild_result", opId, started: true, pages: said?.pages ?? 42 });
    this.#rebuilt = true;
  }

  #answer(socket: PretendSocket, frame: ClientFrame): void {
    if (frame.type === "keeping_set") {
      this.#setKeeping(socket, frame);
      return;
    }
    if (frame.type === "notes_list") {
      const code = this.sealed ? "no_keys" : (this.refuse?.(frame) ?? (frame.store !== undefined && frame.store !== this.#marker ? "stale" : undefined));
      if (code !== undefined) {
        socket.say({ type: "notes_page", requestId: frame.requestId, notes: [], more: false, code });
        return;
      }
      const size = this.#options.page ?? 50;
      const below = this.notes.filter((note) => frame.before === undefined || note.note < frame.before);
      socket.say({ type: "notes_page", requestId: frame.requestId, store: this.#marker, notes: below.slice(0, size), more: below.length > size });
      return;
    }
    if (
      frame.type === "note_add" ||
      frame.type === "note_edit" ||
      frame.type === "notes_remove" ||
      frame.type === "note_restore" ||
      frame.type === "notes_import" ||
      frame.type === "notes_label"
    ) {
      socket.say(this.#op(socket, frame));
    }
  }

  /** A device's change of the setting (rule 158): made from the version kept, or refused with the setting as it is. */
  #setKeeping(socket: PretendSocket, frame: KeepingSet): void {
    const refused = (code: string): ServerFrame => ({ type: "keeping_result", opId: frame.opId, outcome: "refused", code });
    if (this.sealed) {
      socket.say(refused("no_keys"));
      return;
    }
    const turned = this.refuse?.(frame);
    if (turned !== undefined) {
      socket.say(refused(turned));
      return;
    }
    // a change drawn under another store's marker names a version of a setting it no longer holds: refused before the setting is
    // looked at (rule 176). A connection of the minor before names none, and goes by its version alone
    if (this.#minor >= TURN_NAMES_MINOR && frame.store !== this.#marker) {
      socket.say(refused("stale"));
      return;
    }
    const kept = this.#keeping;
    // the setting already kept: done, with nothing written and nobody told, whatever version was named
    if (!kept.unavailable && sameKeeping(kept.setting, frame.keeping)) {
      socket.say({ type: "keeping_result", opId: frame.opId, outcome: "done" });
      return;
    }
    if (frame.version !== kept.version) {
      // the setting as it is, to the asker alone
      socket.say(this.#keepingFrame(), refused("changed"));
      return;
    }
    this.#keeping = { version: kept.version + 1, setting: { ...frame.keeping }, at: this.#options.now() };
    // every connection hears the change, and then the asker its answer
    this.say(this.#keepingFrame());
    socket.say({ type: "keeping_result", opId: frame.opId, outcome: "done" });
  }

  /** Whether an imported line is held back: it holds a topic the setting leaves out, as your Sylo's own matching finds it. */
  #leavesOut(line: string): boolean {
    if (this.#options.leavesOut?.(line)) return true;
    const topics = this.#keeping.setting.leaveOut;
    if (topics.length === 0) return false;
    try {
      return leftOutBy(topics, [line]);
    } catch {
      // the matching is your Sylo's own, written for its runtime: where a device's can't run it (it is never asked to, but in this
      // stand-in), nothing is held back
      return false;
    }
  }

  #op(socket: PretendSocket, frame: NoteOp): Result {
    const refused = (code: string): Result => ({ type: "note_result", opId: frame.opId, outcome: "refused", code });
    if (this.sealed) return refused("no_keys");
    const remembered = this.#done.get(frame.opId);
    if (remembered !== undefined) return remembered;
    const turned = this.refuse?.(frame);
    if (turned !== undefined) return refused(turned);
    if ("store" in frame && frame.store !== this.#marker) return refused("stale");
    const result = this.#carryOut(socket, frame, refused);
    if (result.outcome === "done") this.#done.set(frame.opId, result);
    return result;
  }

  /** The code the store refuses `about` with, if it keeps no note about one of its subjects: the first such subject's, in order (rule 183). */
  #aboutRefusal(about: readonly NoteSubject[] | undefined): string | undefined {
    const keys = new Set<string>();
    for (const subject of about ?? []) {
      const key = subjectKey(subject.name);
      if (key === "") return "about_name_empty";
      if (key === "you" || key === "me") return "about_you";
      if (keys.has(key)) return "about_twice";
      keys.add(key);
    }
    return undefined;
  }

  /** `about` as the store keeps it: each subject a kept note names takes that note's spelling and kind, the lowest id's (rule 179). */
  #asKept(about: readonly NoteSubject[]): NoteSubject[] {
    const held = new Map<string, NoteSubject>();
    for (const note of [...this.#kept].sort((a, b) => a.note - b.note)) {
      for (const subject of note.about ?? []) {
        const key = subjectKey(subject.name);
        if (!held.has(key)) held.set(key, { name: subject.name, kind: subject.kind });
      }
    }
    return about.map((subject) => held.get(subjectKey(subject.name)) ?? { name: subject.name, kind: subject.kind });
  }

  #carryOut(socket: PretendSocket, frame: NoteOp, refused: (code: string) => Result): Result {
    const now = this.#options.now();
    const done = (notes: number[]): Result => ({ type: "note_result", opId: frame.opId, outcome: "done", notes });
    if (frame.type === "note_add" || frame.type === "note_edit" || frame.type === "note_restore") {
      const code = this.#aboutRefusal(frame.about);
      if (code !== undefined) return refused(code);
    }
    switch (frame.type) {
      case "note_add": {
        if (this.#kept.length >= (this.#options.cap ?? 2000)) return refused("full");
        const note: Kept = {
          note: this.#next++,
          version: 1,
          at: now,
          by: "you",
          text: frame.text,
          ...(frame.topic === undefined ? {} : { topic: frame.topic }),
          ...(frame.about === undefined ? {} : { about: this.#asKept(frame.about) }),
        };
        this.#kept.push(note);
        this.#tell([{ type: "note", ...note, cause: "device" }]);
        return done([note.note]);
      }
      case "note_edit": {
        const note = this.#kept.find((each) => each.note === frame.note);
        if (note === undefined) return refused("gone");
        if (note.version !== frame.version) {
          // the note as it is, to the asker alone: no change, so no cause
          socket.say({ type: "note", ...note });
          return refused("changed");
        }
        const text = frame.text ?? note.text;
        const topic = frame.topic === undefined ? note.topic : frame.topic === "" ? undefined : frame.topic;
        // subjects left out stay; an empty list takes them away (client protocol, rule 182)
        const about = frame.about === undefined ? note.about : frame.about.length === 0 ? undefined : this.#asKept(frame.about);
        // the mark, an importance (the person's from then on) and a fade are a change of the weight alone: who wrote it and when stay (rule 382)
        const sensitive = frame.sensitive === undefined ? note.sensitive : frame.sensitive ? (true as const) : undefined;
        const faded = frame.faded === undefined ? note.faded : frame.faded ? (true as const) : undefined;
        const importance = frame.importance ?? note.importance;
        const weighed =
          sensitive !== note.sensitive ||
          faded !== note.faded ||
          (frame.importance !== undefined && (frame.importance !== note.importance || note.importanceBy === undefined));
        if (text === note.text && topic === note.topic && JSON.stringify(about) === JSON.stringify(note.about) && !weighed) return done([note.note]);
        const { topic: _, about: __, sensitive: ___, faded: ____, ...rest } = note;
        // new words are the person's, changed now; a topic or subjects alone leave who wrote it and when as they were (rule 182)
        const next: Kept = {
          ...rest,
          text,
          ...(text === note.text ? {} : { by: "you" as const, changed: now }),
          version: note.version + 1,
          ...(topic === undefined ? {} : { topic }),
          ...(about === undefined ? {} : { about }),
          ...(sensitive === undefined ? {} : { sensitive }),
          ...(faded === undefined ? {} : { faded }),
          ...(importance === undefined ? {} : { importance }),
          ...(frame.importance === undefined ? {} : { importanceBy: "you" as const }),
        };
        this.#kept[this.#kept.indexOf(note)] = next;
        this.#tell([{ type: "note", ...next, cause: "device" }]);
        return done([next.note]);
      }
      case "notes_label": {
        if (this.#keeping.unavailable) return refused("unavailable");
        const waiting = this.#kept.filter((note) => note.batch === frame.batch && note.about === undefined).sort((a, b) => a.note - b.note);
        const missed = waiting.filter((note) => this.labelMisses?.(note.text) === true);
        if (waiting.length > 0 && missed.length === waiting.length) return refused("label_failed");
        const told: ServerFrame[] = [];
        const filed: Kept[] = [];
        for (const note of waiting) {
          const about = missed.includes(note) ? undefined : this.#options.files?.(note.text);
          if (about === undefined || about.length === 0) continue;
          const next: Kept = { ...note, about: this.#asKept(about), version: note.version + 1 };
          this.#kept = this.#kept.map((each) => (each === note ? next : each));
          filed.push(next);
          told.push({ type: "note", ...next, cause: "device" });
        }
        if (told.length > 0) this.#tell(told);
        const keys = new Set(filed.flatMap((note) => (note.about ?? []).map((subject) => subjectKey(subject.name))));
        const inUse = new Set(this.#kept.flatMap((note) => (note.about ?? []).map((subject) => subjectKey(subject.name))));
        return { type: "note_result", opId: frame.opId, outcome: "done", count: filed.length, subjects: keys.size, inUse: inUse.size, missed: missed.length };
      }
      case "notes_remove": {
        if (frame.notes !== undefined) {
          const named = frame.notes.map((seen) => ({ seen, note: this.#kept.find((each) => each.note === seen.note) }));
          const differs = named.filter(({ seen, note }) => note !== undefined && note.version !== seen.version);
          if (differs.length > 0) {
            for (const { note } of differs) if (note !== undefined) socket.say({ type: "note", ...note });
            return refused("changed");
          }
          const going = named.flatMap(({ note }) => (note === undefined ? [] : [note]));
          const frames = going.map((note) => ({ ...this.#remove(note), cause: "device" as const }));
          if (frames.length > 0) this.#tell(frames);
          return done(going.map((note) => note.note).sort((a, b) => a - b));
        }
        const before = this.#kept.length;
        const removed = frame.batch === undefined ? { through: frame.through ?? 0 } : { batch: frame.batch };
        this.#kept = this.#kept.filter((note) => ("batch" in removed ? note.batch !== removed.batch : note.note > removed.through));
        const count = before - this.#kept.length;
        if (count > 0) this.#tell([], removed);
        return { type: "note_result", opId: frame.opId, outcome: "done", count };
      }
      case "note_restore": {
        const gone = this.#gone.get(frame.note);
        if (gone === undefined || now - gone.at >= PUT_BACK_MS) return refused("gone");
        if (this.#kept.length >= (this.#options.cap ?? 2000)) return refused("full");
        this.#gone.delete(frame.note);
        const { topic: _, text: __, about: ___, ...origin } = gone.was;
        const note: Kept = {
          ...origin,
          text: frame.text,
          version: gone.version + 1,
          ...(frame.topic === undefined ? {} : { topic: frame.topic }),
          ...(frame.about === undefined ? {} : { about: this.#asKept(frame.about) }),
        };
        this.#kept.push(note);
        this.#tell([{ type: "note", ...note, cause: "device" }]);
        return done([note.note]);
      }
      case "notes_import": {
        // lines can't be held to a setting nobody can read: the whole import is refused
        if (this.#keeping.unavailable) return refused("unavailable");
        // as the store does it: a line already kept, or the same as an earlier line, is skipped and counted; all of the rest or none
        const compared = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
        const seen = new Set(this.#kept.map((note) => compared(note.text)));
        let same = 0;
        let leftOut = 0;
        const fresh: string[] = [];
        for (const line of frame.lines) {
          if (this.#leavesOut(line)) leftOut += 1;
          else if (seen.has(compared(line))) same += 1;
          else {
            seen.add(compared(line));
            fresh.push(line.trim());
          }
        }
        if (fresh.length > 0 && this.#kept.length + fresh.length > (this.#options.cap ?? 2000)) return refused("full");
        const notes = fresh.map((text): Kept => ({ note: this.#next++, version: 1, at: now, by: "import", text, from: frame.from, batch: frame.batch }));
        this.#kept.push(...notes);
        if (notes.length > 0) this.#tell(notes.map((note) => ({ type: "note", ...note, cause: "device" })));
        return { ...done(notes.map((note) => note.note)), same, leftOut };
      }
    }
  }

  /** Takes `note` out, keeping what a put-back needs for ten minutes; the frame that says it went. */
  #remove(note: Kept): Extract<ServerFrame, { type: "note" }> {
    const at = this.#options.now();
    this.#kept = this.#kept.filter((each) => each !== note);
    this.#gone.set(note.note, { version: note.version + 1, at, was: note });
    return { type: "note", note: note.note, version: note.version + 1, gone: at };
  }

  /** Every connection hears each change, then a `notes` that follows the one before. */
  #tell(frames: readonly ServerFrame[], removed?: { batch: string } | { through: number }): void {
    const after = this.#changed;
    this.#changed = Math.max(after + 1, this.#options.now());
    const notes: ServerFrame = {
      type: "notes",
      store: this.#marker,
      count: this.#options.miscount ?? this.#kept.length,
      changed: this.#changed,
      after,
      ...(removed === undefined ? {} : { removed }),
    };
    for (const socket of this.#sockets) socket.say(...frames, notes);
  }
}
