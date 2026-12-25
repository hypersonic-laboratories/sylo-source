import { createInterface } from "node:readline";
import { ADVERTISED_CAPS } from "@sylo/protocol/client/caps";
import type { AutonomyLevel } from "@sylo/protocol/client/frames";
import { type ChatEvent, ChatSession, type Step } from "@sylo/protocol/client/session";
import type { Approver } from "./approver.ts";
import { appsAddStep } from "./apps.ts";
import { autonomyLines, autonomyStep, confirmStep } from "./autonomy.ts";
import { stopOnSignal, thenCancel } from "./cancel-routine.ts";
import { type Input, parseInput } from "./commands.ts";
import { Connection, type ConnectionStatus } from "./connection.ts";
import { type Credentials, credentialsFor, LAB_DEVICE_SETTING } from "./credentials.ts";
import type { FileHistory } from "./history-file.ts";
import { summaryLine } from "./history-import.ts";
import { readHistory } from "./history-read.ts";
import { type KeepingChange, keepingLines, keepingStep } from "./keeping.ts";
import { type AttachFile, readAttachment, readVoice, type VoiceTake } from "./media.ts";
import { RemovedWords } from "./notes.ts";
import { type ChatOptions, type Mode, UsageError } from "./options.ts";
import {
  articleLines,
  articleRefusedLines,
  colour,
  eventLines,
  HELP_LINES,
  messageLines,
  newsOf,
  notesLines,
  type Paint,
  pagesLines,
  plain,
  printable,
  promptText,
  type RenderOptions,
  statusLines,
  streamStyle,
  streamTail,
  type Target,
} from "./render.ts";
import { EndedRunReads } from "./replay-runs.ts";
import { requestReset, resetLines } from "./reset.ts";
import { PlainScreen, type Screen, TerminalScreen } from "./screen.ts";
import { ScriptWork } from "./script-work.ts";
import { SeqStore, seqKey } from "./seq-store.ts";

export interface ChatIo {
  readonly home: string;
  readonly environ: Readonly<Record<string, string | undefined>>;
  /** A terminal when both are TTYs: anything with `isTTY` set, so tests can stand in for one. */
  readonly input: NodeJS.ReadableStream;
  readonly output: NodeJS.WritableStream;
}

/** What the terminal client calls itself in `hello`. */
export const CLIENT_NAME = "sylo-chat/0.1.0";

/** 0 done; 1 not delivered, refused or timed out; 2 bad arguments or no usable token; 3 your Sylo speaks a newer protocol. */
export const exitCodes = { done: 0, failed: 1, setup: 2, outdated: 3 } as const;

interface Context {
  readonly options: ChatOptions;
  readonly io: ChatIo;
  readonly session: ChatSession;
  readonly target: Target;
  readonly paint: Paint;
  readonly connect: (onStep: (step: Step) => void, onStatus: (status: ConnectionStatus) => void) => Connection;
  /** Remembers where the person left off, after every step. */
  readonly save: () => void;
  /** What a script sends besides words, read before anything connects: the files of `--attach`, the take of `--voice`. */
  readonly sending: Sending;
  /** What signs an approval for `--approve`. */
  readonly approver: Approver | undefined;
}

interface Sending {
  readonly files: readonly AttachFile[];
  readonly take: VoiceTake | undefined;
  readonly history: FileHistory | undefined;
  /** The same history with the other side's answers, sent instead where the server says `history_replies`. */
  readonly answered: FileHistory | undefined;
}

/** The files of `--attach`, the take of `--voice` and the history of `--import-history`, read whole: one that can't go is a bad argument, said before anything connects. */
function readSending(mode: Mode): Sending {
  return {
    files: mode.kind === "send" ? (mode.attach ?? []).map(readAttachment) : [],
    take: mode.kind === "voice" ? readVoice(mode.path, mode.ms) : undefined,
    history: mode.kind === "import-history" ? readHistory(mode.path) : undefined,
    answered: mode.kind === "import-history" ? readHistory(mode.path, { answers: true }) : undefined,
  };
}

/**
 * What signs for `--approve`: the dev user's own dev device, which only a sign-in at a backend has. `--decline` signs nothing, and takes it
 * where there is one only to show what the card says.
 */
async function approverFor(mode: Mode, credentials: Credentials): Promise<Approver | undefined> {
  if (mode.kind !== "answer" && mode.kind !== "sign-routine") {
    return undefined;
  }
  const approver = await credentials.approver?.();
  if (approver === undefined && (mode.kind === "sign-routine" || mode.choice === "approve")) {
    throw new UsageError(
      `${mode.kind === "sign-routine" ? "--sign-routine" : "--approve"} needs a dev user signed in at a backend (--api or SYLO_API_URL): its dev device signs it`,
    );
  }
  return approver;
}

/**
 * The dev user's credentials, or the lab device's when the environment asks for it (the bench on a person's own account). That account is
 * never reset from here: a reset clears the person's whole thread and notes.
 */
export async function chatCredentials(options: ChatOptions, io: Pick<ChatIo, "home" | "environ">): Promise<Credentials> {
  if (io.environ[LAB_DEVICE_SETTING] !== "1") {
    return credentialsFor({ home: io.home, env: options.env, user: options.user, api: options.api, environ: io.environ });
  }
  if (options.mode.kind === "reset") {
    throw new UsageError("the lab device's account is a person's own and is never reset from here");
  }
  const { openLab } = await import("./lab-device.ts");
  const url = new URL(options.url);
  const device = await openLab({ home: io.home, env: options.env, edge: `${url.protocol === "wss:" ? "https:" : "http:"}//${url.host}` });
  return device.credentials;
}

/** Runs sylo-chat to its exit code. Rejects with `TokenError` or `SignInError` when there's no usable token, `ModuleMissing` when there's no crypto module. */
export async function runChat(options: ChatOptions, io: ChatIo): Promise<number> {
  const sending = readSending(options.mode);
  const credentials = await chatCredentials(options, io);
  // The first token comes before anything else, so a sign-in that can't work is a setup problem, not a connection that keeps retrying.
  const first = await credentials.token();
  // A token from the environment names no user, so where it left off is kept only when --user says whose it is.
  const user = credentials.userId ?? (options.isUserGiven ? options.user : undefined);
  const store = new SeqStore(io.home);
  const key = user === undefined ? undefined : seqKey(options.url, user);
  const target: Target = { host: new URL(options.url).host, user: user ?? "the SYLO_DEV_TOKEN user", tokenSource: credentials.source };
  const paint = isTerminal(io.output) ? colour : plain;
  if (options.mode.kind === "reset") {
    const forget = (): void => {
      if (key !== undefined) {
        store.set(key, 0);
      }
    };
    return reset({ options, token: first, target, paint, output: io.output, forget });
  }
  if (options.mode.kind === "echo-host") {
    throw new UsageError("--echo-host connects as a host, apart from the chat");
  }
  const signer = await credentials.signer?.();
  const approver = await approverFor(options.mode, credentials);
  const afterSeq = options.afterSeq ?? (key === undefined ? undefined : store.get(key)) ?? 0;
  const session = new ChatSession({
    afterSeq,
    client: CLIENT_NAME,
    // A terminal cannot take back words it printed, so it does not say `delta_replace` and is sent a reply only when it is committed (rule 22).
    caps: ADVERTISED_CAPS.filter((cap) => cap !== "delta_replace"),
    newId: () => crypto.randomUUID(),
    // Like the app, it says where this computer is (its TZ), so times your Sylo sets land there.
    zone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(signer === undefined ? {} : { signer }),
  });
  const context: Context = {
    options,
    io,
    session,
    target,
    paint,
    connect: (onStep, onStatus) => new Connection({ url: options.url, token: () => credentials.token(), session, onStep, onStatus }),
    save: () => {
      if (key !== undefined) {
        store.set(key, session.highestSeq);
      }
    },
    sending,
    approver,
  };
  if (options.mode.kind === "chat") {
    return chat(context);
  }
  const mode = options.mode;
  if (mode.kind !== "sign-routine" || !mode.shouldCancel) {
    return script(context, mode);
  }
  // `--cancel-routine`: what the approver signed is cancelled when the run ends, by whatever way it ends.
  const say = (lines: readonly string[]): void => {
    if (lines.length > 0) {
      io.output.write(`${lines.map((line) => paint("dim", line)).join("\n")}\n`);
    }
  };
  return thenCancel({ approver, edge: edgeOrigin(options.url), say }, () => script(context, mode), exitCodes.failed);
}

/** The edge's http or https origin, from the address the chat connects to (ws or wss). */
function edgeOrigin(url: string): string {
  const parsed = new URL(url);
  return `${parsed.protocol === "wss:" ? "https:" : "http:"}//${parsed.host}`;
}

type ScriptMode = Exclude<Mode, { kind: "chat" | "reset" | "echo-host" }>;

interface ResetRun {
  readonly options: ChatOptions;
  readonly token: string;
  readonly target: Target;
  readonly paint: Paint;
  readonly output: NodeJS.WritableStream;
  /** Forgets where this machine left off in the thread, which no longer exists. */
  readonly forget: () => void;
}

/** Clears the user's Sylo through the edge's dev-only route. */
async function reset(run: ResetRun): Promise<number> {
  const status = await requestReset(run.options.url, run.token, run.options.timeoutMs);
  run.output.write(`${resetLines(status, run.target, run.paint).join("\n")}\n`);
  if (status !== 204) {
    return status === 401 ? exitCodes.setup : exitCodes.failed;
  }
  run.forget();
  return exitCodes.done;
}

/**
 * Tracks the person's own messages until each is acknowledged and its `message` has arrived, so nothing is cut off on the way out; a reply
 * counts only in the thread they went to (undefined: the main thread).
 */
class Delivery {
  readonly #thread: string | undefined;
  #lastSeq = 0;
  #replySeq = 0;
  /** Messages whose seq is still to be learned, from their `ack` or their `message`, whichever comes first: a voice note's. */
  readonly #awaited = new Set<string>();

  constructor(thread: string | undefined) {
    this.#thread = thread;
  }

  expect(clientMessageId: string): void {
    this.#awaited.add(clientMessageId);
  }

  note(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "acked") {
        this.#lastSeq = Math.max(this.#lastSeq, event.seq);
        this.#awaited.delete(event.clientMessageId);
      } else if (event.kind === "message" && event.message.from === "sylo" && event.message.thread === this.#thread) {
        this.#replySeq = event.message.seq;
      } else if (event.kind === "message" && event.message.from === "person" && this.#awaited.delete(event.message.clientMessageId)) {
        this.#lastSeq = Math.max(this.#lastSeq, event.message.seq);
      }
    }
  }

  isSettled(session: ChatSession): boolean {
    // An op on the person's notes is theirs too: leaving waits for its answer as it waits for a message's ack.
    return (
      session.isOpen &&
      !session.isSyncing &&
      session.pending.length === 0 &&
      this.#awaited.size === 0 &&
      session.voicesSending.size === 0 &&
      session.notes.ops.size === 0 &&
      session.keeping.ops.size === 0 &&
      session.autonomy.ops.size === 0 &&
      session.highestSeq >= this.#lastSeq
    );
  }

  /** Your Sylo has written since the person's last message, and is no longer thinking. */
  hasReply(session: ChatSession): boolean {
    return this.#replySeq > this.#lastSeq && session.presence?.state !== "thinking";
  }
}

/** With --cancel-routine, Ctrl-C and SIGTERM end the run by its own exit path, so the cancel after it runs; otherwise they are left to the process. */
function stopOnSignalWhenCancelling(mode: ScriptMode, stop: () => void): () => void {
  return mode.kind === "sign-routine" && mode.shouldCancel ? stopOnSignal(stop) : () => undefined;
}

function script(context: Context, mode: ScriptMode): Promise<number> {
  const { session, paint, target, options } = context;
  const write = (lines: readonly string[]): void => {
    if (lines.length > 0) {
      context.io.output.write(`${lines.join("\n")}\n`);
    }
  };
  const say = (lines: readonly string[]): void => write(lines.map((line) => paint("dim", line)));
  const render = { paint, shouldShowAcks: true, changedConfirm: (cardId: string) => session.changedConfirmCards.has(cardId) };
  const thread = mode.kind === "send" || mode.kind === "voice" ? mode.thread : undefined;
  const delivery = new Delivery(thread);
  let hasRefusal = false;
  return new Promise((resolve) => {
    let isDone = false;
    const work = new ScriptWork({ session, mode, ...context.sending, approver: context.approver, apply: (step) => connection.apply(step), say });
    const finish = (code: number, problem?: string): void => {
      if (!isDone) {
        isDone = true;
        clearTimeout(timer);
        unwatch();
        // An import says how it stood, whatever way the client leaves: one line of counts and days.
        const summary = work.importSummary;
        work.stop();
        connection.stop();
        write(summary === undefined ? [] : [summaryLine(summary)]);
        write(problem === undefined ? [] : [paint("red", `! ${problem}`)]);
        resolve(code);
      }
    };
    const unwatch = stopOnSignalWhenCancelling(mode, () => finish(exitCodes.failed, "interrupted"));
    const runReads = new EndedRunReads();
    const isComplete = (): boolean => {
      if (mode.kind === "replay") {
        return session.isOpen && !session.isSyncing && runReads.settled(session, (step) => connection.apply(step));
      }
      if (mode.kind === "answer" || mode.kind === "sign-routine" || mode.kind === "pick" || mode.kind === "import-history") {
        return work.isDone;
      }
      return work.isDone && delivery.isSettled(session) && (!mode.shouldWaitForReply || delivery.hasReply(session));
    };
    const timer = setTimeout(() => finish(exitCodes.failed, timeoutProblem(session, mode, work.waiting)), options.timeoutMs);
    const connection = context.connect(
      (step) => {
        write(newsOf(step.events, session.isSyncing).flatMap((event) => eventLines(event, render)));
        runReads.heard(step.events);
        context.save();
        delivery.note(step.events);
        work.heard(step);
        hasRefusal ||= step.events.some((event) => event.kind === "refused" && event.pending !== undefined);
        if (session.isOutdated) {
          finish(exitCodes.outdated);
        } else if (work.problem !== undefined) {
          finish(exitCodes.failed, work.problem);
        } else if (isComplete()) {
          finish(hasRefusal ? exitCodes.failed : exitCodes.done);
        }
      },
      (status) => {
        write(statusLines(status, target, paint));
        if (status.kind === "refused" || status.kind === "wrong_protocol") {
          finish(status.kind === "refused" && status.httpStatus === 401 ? exitCodes.setup : exitCodes.failed);
        }
      },
    );
    if (mode.kind === "send" && work.sendsWords) {
      for (const text of mode.texts) {
        connection.apply(session.send(text, thread === undefined ? {} : { thread }));
      }
    }
    const voiceId = work.start();
    if (voiceId !== undefined) {
      delivery.expect(voiceId);
    }
    // What can't go at all (a take your Sylo would refuse unheard) has finished the run before it connects.
    if (!isDone) {
      connection.start();
    }
  });
}

function timeoutProblem(session: ChatSession, mode: ScriptMode, waiting: string | undefined): string {
  if (!session.isOpen) {
    return "timed out before your Sylo answered";
  }
  if (waiting !== undefined) {
    return `timed out waiting for ${waiting}`;
  }
  if (session.pending.length > 0 || session.voicesSending.size > 0) {
    return `timed out: ${messages(session.pending.length + session.voicesSending.size)} not acknowledged`;
  }
  const waitsForReply = mode.kind !== "replay" && mode.kind !== "import-history" && mode.shouldWaitForReply;
  return waitsForReply ? "timed out waiting for your Sylo's reply" : "timed out before the thread came in";
}

function chat(context: Context): Promise<number> {
  const { session, paint, io, target } = context;
  const { input, output } = io;
  const isInteractive = isTerminal(input) && isTerminal(output);
  const terminal = isInteractive ? new TerminalScreen(input, output, streamStyle(paint)) : undefined;
  const readline = terminal?.readline ?? createInterface({ input, terminal: false, historySize: 100 });
  const screen: Screen = terminal ?? new PlainScreen((text) => output.write(text));
  const render = { paint, shouldShowAcks: false, changedConfirm: (cardId: string) => session.changedConfirmCards.has(cardId) };
  const show = (lines: readonly string[], events: readonly ChatEvent[] = []): void => {
    screen.setPrompt(promptText(session, paint));
    screen.print(lines);
    for (const event of events) {
      showEvent(screen, event, render);
    }
  };
  // The interactive chat writes in the main thread.
  const delivery = new Delivery(undefined);
  const removed = new RemovedWords();
  // The person asked for the list: it prints once, when its page has come or your Sylo has said why none does.
  let isListing = false;
  const showNotes = (events: readonly ChatEvent[]): void => {
    const { status, loadingMore } = session.notes;
    if (isListing && events.some((event) => event.kind === "notes") && status !== "loading" && status !== "stale" && !loadingMore) {
      isListing = false;
      show(notesLines(session.notes, paint));
    }
  };
  // The pages likewise, and each page asked for whole when its answer comes.
  let isListingPages = false;
  const reading = new Set<string>();
  const showPages = (events: readonly ChatEvent[]): void => {
    const { status, loadingMore } = session.pages;
    if (isListingPages && events.some((event) => event.kind === "pages") && status !== "loading" && status !== "stale" && !loadingMore) {
      isListingPages = false;
      show(pagesLines(session.pages, paint));
    }
    for (const event of events) {
      if (event.kind === "page_article" && reading.delete(event.requestId)) {
        show(readLines(event, paint));
      }
    }
  };
  return new Promise((resolve) => {
    let isQuitting = false;
    let isDone = false;
    let quitTimer: NodeJS.Timeout | undefined;
    const finish = (code: number): void => {
      if (!isDone) {
        isDone = true;
        clearTimeout(quitTimer);
        connection.stop();
        readline.close();
        if (isInteractive) {
          output.write("\n");
        }
        resolve(code);
      }
    };
    // Leaving waits for the person's messages to be delivered, up to the timeout; asking again leaves at once.
    const quit = (): void => {
      const waiting = session.pending.length;
      const isDelivered = waiting === 0 && (delivery.isSettled(session) || !session.isOpen);
      if (isQuitting || isDelivered) {
        finish(waiting === 0 ? exitCodes.done : exitCodes.failed);
        return;
      }
      isQuitting = true;
      show(waiting === 0 ? [] : [paint("dim", `· waiting for ${messages(waiting)} to be delivered; Ctrl+C again leaves now`)]);
      quitTimer = setTimeout(() => {
        show([paint("yellow", `! ${messages(session.pending.length)} not delivered`)]);
        finish(exitCodes.failed);
      }, context.options.timeoutMs);
    };
    const connection = context.connect(
      (step) => {
        show([], newsOf(step.events, session.isSyncing));
        removed.noticed(step.events);
        showNotes(step.events);
        showPages(step.events);
        context.save();
        delivery.note(step.events);
        if (session.isOutdated) {
          finish(exitCodes.outdated);
        } else if (isQuitting && delivery.isSettled(session)) {
          finish(exitCodes.done);
        }
      },
      (status) => {
        show(statusLines(status, target, paint));
        if (status.kind === "refused" || status.kind === "wrong_protocol") {
          finish(status.kind === "refused" && status.httpStatus === 401 ? exitCodes.setup : exitCodes.failed);
        }
      },
    );
    // `/keeping`: shows the setting as your Sylo last sent it, or sends the whole setting a typed change makes of it.
    const keepingTyped = (change: KeepingChange | undefined): void => {
      if (change === undefined) {
        show(keepingLines(session.keeping).map((shown) => paint("dim", shown)));
        return;
      }
      const step = keepingStep(session, change);
      if (typeof step === "string") {
        show([paint("yellow", `! ${step}`)]);
      } else {
        connection.apply(step);
      }
    };
    // `/pages` lists the pages, printed once the list has come; `/page` asks for one whole, printed when it comes.
    const pagesTyped = (typed: Extract<Input, { readonly kind: "pages" | "page" }>): void => {
      if (typed.kind === "pages") {
        isListingPages = true;
        connection.apply(typed.more ? session.morePages() : session.listPages());
        return;
      }
      const requestId = crypto.randomUUID();
      reading.add(requestId);
      connection.apply(session.getPage(requestId, typed.which));
    };
    // A typed change goes as the step it makes, or the reason it can't is shown.
    const stepped = (step: Step | string): void => {
      if (typeof step === "string") {
        show([paint("yellow", `! ${step}`)]);
      } else {
        connection.apply(step);
      }
    };
    // `/autonomy`: shows the level as your Sylo last sent it, or sets it from the version shown.
    const autonomyTyped = (level: AutonomyLevel | undefined): void => {
      if (level === undefined) {
        show(autonomyLines(session.autonomy).map((shown) => paint("dim", shown)));
      } else {
        stepped(autonomyStep(session, level));
      }
    };
    const take = (line: string): void => {
      const typed = parseInput(line, { isRun: (id) => session.runs.has(id), isCard: (id) => session.cards.has(id) });
      switch (typed.kind) {
        case "nothing":
          break;
        case "send":
          connection.apply(session.send(typed.text));
          break;
        case "steer":
          connection.apply(session.steer(typed.text, typed.runId));
          break;
        case "stop":
          connection.apply(session.stop(typed.runId));
          break;
        case "card":
          connection.apply(session.answerCard(typed.cardId, chosenIds(session, typed.choices, typed.cardId)));
          break;
        case "notes":
          isListing = true;
          connection.apply(typed.more ? session.moreNotes() : session.listNotes());
          break;
        case "note_add":
        case "note_edit":
        case "note_topic":
        case "note_remove":
        case "note_restore":
          stepped(noteStep(session, removed, typed));
          break;
        case "keeping":
          keepingTyped(typed.change);
          break;
        case "pages":
        case "page":
          pagesTyped(typed);
          break;
        case "autonomy":
          autonomyTyped(typed.level);
          break;
        case "apps_add":
          stepped(appsAddStep(session, typed.app));
          break;
        case "name":
          stepped(session.setProfile(typed.name, typed.character));
          break;
        case "confirm":
          stepped(confirmStep(session, typed.cardId, typed.yes));
          break;
        case "help":
          show(HELP_LINES.map((help) => paint("dim", help)));
          break;
        case "quit":
          quit();
          break;
        case "usage":
          show([paint("yellow", `! usage: ${typed.usage}`)]);
          break;
        case "unknown":
          show([paint("yellow", `! there's no ${typed.name}: /help lists the commands`)]);
          break;
      }
    };
    readline.on("line", take);
    readline.on("close", quit);
    readline.on("SIGINT", quit);
    if (isInteractive) {
      input.on("keypress", (_text: unknown, key: { readonly name?: string } | undefined) => {
        if (key?.name !== "return" && key?.name !== "enter") {
          connection.apply(session.typing());
        }
      });
    }
    show([paint("dim", `sylo-chat · ${target.host} · ${target.user} · /help lists the commands`)]);
    connection.start();
  });
}

/**
 * The op a typed `/note` line asks for, under an id of its own, or why this terminal can't make it. A correction names the version it was
 * made from, the one listed here; a put-back carries the words, which only a terminal that saw the note removed still holds.
 */
export function noteStep(session: ChatSession, removed: RemovedWords, typed: Extract<Input, { readonly kind: `note_${string}` }>): Step | string {
  const opId = crypto.randomUUID();
  switch (typed.kind) {
    case "note_add":
      return session.addNote(opId, typed.text);
    case "note_remove": {
      // A removal names the version of each note as it is listed here, as a correction does, and the store the list is of.
      const { store, notes } = session.notes;
      const held = notes.filter((note) => typed.notes.includes(note.note));
      const unlisted = typed.notes.find((id) => !held.some((note) => note.note === id));
      if (unlisted !== undefined || store === undefined) {
        return `note #${unlisted ?? typed.notes[0]} isn't listed here: /notes lists the notes first`;
      }
      removed.holding(store, held, typed.notes);
      return session.removeNotes(opId, store, { notes: held.map(({ note, version }) => ({ note, version })) });
    }
    case "note_restore": {
      // The words go back under the store their note was removed from, which the session refuses once it is no longer your Sylo's.
      const words = removed.of(typed.note);
      if (words === undefined) {
        return `this terminal holds no words for note #${typed.note}: only a note it saw removed in the last ten minutes can be put back from here`;
      }
      const { store, ...kept } = words;
      // Given up when this terminal lets go of the words, so the session holds them no longer than that (rule 174).
      const giveUpAt = removed.until(typed.note);
      return session.restoreNote(opId, store, typed.note, kept, giveUpAt === undefined ? {} : { giveUpAt });
    }
    default: {
      const { store, notes } = session.notes;
      const held = notes.find((note) => note.note === typed.note);
      if (held === undefined || store === undefined) {
        return `note #${typed.note} isn't listed here: /notes lists the notes first`;
      }
      return session.editNote(opId, store, held.note, held.version, typed.kind === "note_edit" ? { text: typed.text } : { topic: typed.topic ?? "" });
    }
  }
}

/** Your Sylo's messages stream onto the screen. The committed text replaces what streamed (rule 22): if they differ, the message prints whole. */
function showEvent(screen: Screen, event: ChatEvent, render: RenderOptions): void {
  switch (event.kind) {
    case "delta":
      screen.stream(event.messageId, printable(event.text));
      return;
    case "message": {
      const { message, streamed } = event;
      if (message.from === "sylo") {
        if (streamed === message.text && screen.endStream(message.messageId, streamTail(message, render.paint))) {
          return;
        }
        screen.dropStream(message.messageId);
      }
      screen.print(messageLines(message, render.paint));
      return;
    }
    case "welcome":
    case "disconnected":
      screen.dropStreams();
      break;
    default:
      break;
  }
  screen.print(eventLines(event, render));
}

function messages(count: number): string {
  return count === 1 ? "1 message" : `${count} messages`;
}

function isTerminal(stream: NodeJS.ReadableStream | NodeJS.WritableStream): boolean {
  return "isTTY" in stream && stream.isTTY === true;
}

/**
 * The terminal lists a card's options from 1: the ids the numbers stand for, on `cardId` or the latest open card. A number past its options
 * stands for no option, so the session refuses the answer as one the card can't take.
 */
export function chosenIds(session: ChatSession, choices: readonly number[], cardId: string | undefined): string[] {
  const card = cardId === undefined ? [...session.cards.values()].at(-1) : session.cards.get(cardId);
  return choices.map((choice) => card?.options[choice - 1]?.id ?? `no-option-${choice}`);
}

/** What a page asked for whole came to: its article, or why there is none. */
function readLines(event: Extract<ChatEvent, { readonly kind: "page_article" }>, paint: Paint): string[] {
  if (event.outcome === "answered") {
    return articleLines(event.read, paint);
  }
  return articleRefusedLines(event.outcome, event.outcome === "refused" ? event.code : undefined, paint);
}
