// `sylo remote` in your Sylo's Durable Object (the commands spec, rules 172 to 178): one turn's or task's reach into Remote's desk. It has no path
// of its own to a host: every list, read, start and word goes through the desk the person's own Remote screens use, with the work's origin.
import type { CommandGate } from "@sylo/cli/autonomy";
import type { CodingMark, CodingRefusal, CodingSession, HostAnswer, RemoteSessions, WordsTarget } from "@sylo/cli/context";
import { THEIR_WORDS_TRAIL } from "@sylo/cli/remote";
import { calledBy, type Nameable, type Reading, readNames } from "@sylo/cli/remote-names";
import { senderTag } from "@sylo/protocol/client/remote-said";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { fold, statedBeside } from "./details-stated.ts";
import { type CommandCall, chatOfSource, type Gathered, type Heard, type RemoteDesk } from "./remote.ts";
import type { RemoteLanes } from "./remote-lanes.ts";
import type { MarkLookup } from "./remote-marks.ts";

/** One message of the person's own, as the work heard it: its place in the conversation when it is known (a task's from before it was kept has none), and its words. */
export interface TheirMessage {
  readonly seq?: number;
  readonly text: string;
}

/**
 * Who types a send into a session of theirs, which the host lets only a turn do (host-core `origin_refused`): `turn` for any task, which goes as the turn it
 * stands for; undefined where nothing changes (a turn, a run of Sylo's).
 */
function typist(work: RemoteWork, target: string): "turn" | undefined {
  return work.origin === "task" && !RUN_ID.test(target) ? "turn" : undefined;
}

/** A send's call as typed words: a task's words go as a turn's, which is the only origin a host lets type, so its `code_session_type` call alone is marked so (`typedAs`). */
function typedCall(calling: CommandCall, typedBy: "turn" | undefined): CommandCall {
  return { ...calling, typesWords: true, ...(typedBy === undefined ? {} : { typedAs: typedBy }) };
}

/** The turn or task the commands run in. */
export interface RemoteWork {
  /** A turn of the person's own, or a task such a turn started (rule 175), as the loop says, never the model. Read at each call. */
  persons(): boolean;
  readonly origin: "turn" | "task";
  /**
   * The person's own messages this work answers, word for word (`messagesOfTheirOwn` over what the work heard), each with its `seq` where it is known: none unless the work is a turn
   * of the person's own, or a task such a turn started. Read at each call, as the loop says and never the model; a tap on a quick reply, a card's answer or an import is not among
   * them. The seq is what the desk keeps a ledger by: a message of theirs reaches a run or a session once. Absent: the work has none (a routine, a reaction).
   */
  theirMessages?(): Promise<readonly TheirMessage[]>;
  /**
   * Where the work came from (client protocol, rule 1029): read at each call, as the loop says and never the model. The words `send`, `start` and `resume` give a session are
   * kept as your Sylo's, with this as the work that asked, so the person's devices show them so (capability `remote_by_sylo`). Absent: the work is not known, and the words are
   * still marked, without a source to open.
   */
  source?(): WorkSource | undefined;
  /**
   * Whether a run this work starts or feeds on the host `hostId` is tainted, because of what that host works in (`steeredOnBox`): read at
   * each call. Absent: no host is.
   */
  steeredOn?(hostId: string): boolean;
  /**
   * Present where the work speaks into the person's coding sessions as the loop does (`RemoteSessions.proactive`) and starts a folder only where their own words do not leave
   * it open (`startAskedWhich`); read by nothing else.
   */
  askedOfSessions?(): Promise<boolean>;
  /**
   * Unread. Whether the person's own messages of this work ask for words to go into a session of theirs that is running (`model/sessions-asked-judge.ts`, the verdict `send`, read from those
   * messages alone). Present only where a loop mode is in effect. It is the only thing, with a turn that read nothing from outside, that lets a send into a session of theirs go with
   * `asked` (device-host change `host-send-asked`); it also keeps a send ask from starting or resuming a session. Absent, false or unreadable: not asked.
   */
  sendAsked?(): Promise<boolean>;
  /** What the person calls their Sylo; the words your Sylo gives a session open with `[From <name>]`, so the session's model reads who sent them. */
  sylo?: string;
  /** The person's marks on their sessions (client protocol, rule 1080), read once for each listing: a session they deleted is not listed, and the name they gave is its title. */
  marks?(): MarkLookup;
  /** Lab: sets the person's mark (name, archive, delete) on one session, as their own device's `remote_mark` does. */
  mark?(hostId: string, key: string, change: CodingMark): "kept" | "held" | "refused";
  /** The coding sessions that are lanes of the work ledger (rule 241): a session this work names, starts or gives words becomes one. Absent: none are kept here. */
  lanes?: RemoteLanes;
}

/**
 * Whether a host is one a session of which loads what work that read from outside wrote: the box's own code host, which works in ~/Sylo or a folder of it, when any workspace
 * there, or the root, was written by work that read something from outside (`Computers.steered`). A session starts there and loads the hooks and instructions
 * it finds, with its tool requests allowed, so one the work starts or speaks into is tainted, its tool requests denied. Nothing a
 * program on the box writes reaches a person's own computer, so no other host is.
 */
export function steeredOnBox(boxHostId: () => string | undefined, steered: () => boolean): (hostId: string) => boolean {
  return (hostId) => boxHostId() === hostId && steered();
}

/** The mark of a turn or task that ran `sylo remote status`, `read` or `search`: what they hold a session read, from anywhere (rule 175). */
export function remoteMarkOf(work: string): string {
  return `remote:${work}`;
}

/**
 * The gate of a turn or task, marking it with `mark` before `sylo remote status` or `read` is dispatched, so the mark holds even if the command
 * fails: no pre-approval covers what such work does next (the commands spec, rule 159).
 */
export function remoteMarking(mark: () => void, inner: CommandGate): CommandGate {
  return (call, signal, asking) => {
    if (call.namespace === "remote" && (call.action === "status" || call.action === "read" || call.action === "search")) {
      mark();
    }
    return inner(call, signal, asking);
  };
}

/** Unread `work`: no send ask holds a read back. Kept for the object's call until the sweep. */
export function sendFirst(_work: RemoteWork | undefined, inner: CommandGate): CommandGate {
  return inner;
}

/** The commands' view of the desk, for one turn or task. */
export function remoteSessions(desk: RemoteDesk, work: RemoteWork): RemoteSessions {
  // Lab only: the words a session is given say who sent them, after `saying` has judged the text as the person's or the work's own.
  const tagged = (text: string): string => (text !== "" ? `${senderTag(work.sylo ?? "")}${text}` : text);
  const messages = async (): Promise<readonly TheirMessage[]> => (await work.theirMessages?.()) ?? [];
  // Their messages, and those among them that have not reached `target` yet (a message of theirs reaches a run or a session once: `RemoteDesk.heardBy`). One without a seq (a task
  // kept it before seqs were kept) is never ledgered, so it is always among them.
  const unreached = async (
    target: WordsTarget | undefined,
  ): Promise<{ readonly all: readonly TheirMessage[]; readonly fresh: readonly TheirMessage[]; readonly gone: (each: TheirMessage) => boolean }> => {
    const all = await messages();
    const reached = target === undefined ? undefined : desk.heardBy(target);
    const gone = (each: TheirMessage): boolean => reached !== undefined && each.seq !== undefined && reached.has(each.seq);
    return { all, fresh: all.filter((each) => !gone(each)), gone };
  };
  const call = (signal: AbortSignal, hostId?: string) => ({
    signal,
    origin: work.origin,
    steered: hostId !== undefined && work.steeredOn?.(hostId) === true,
  });
  // The three calls that give a session words: the desk keeps them as your Sylo's. No device frame goes through here. The words go as the work wrote them, whatever it read
  // (a text that is `theirWordsText` of some of their messages, in order (`weighed`), is given to the target all or nothing: a text of messages that all reached it sends
  // nothing, one of which only some did is refused as stale). `folder` is where a start works, or the folder of the session a resume or a send names, `target` what the
  // words are for (`WordsTarget`), and `session` the session or run a send or a resume gives them to.
  const saying = async (signal: AbortSignal, hostId: string, text: string, folder: string, target?: WordsTarget, session?: string) => {
    const { all, gone } = await unreached(target);
    const { heard } = weighed(text, all, gone);
    const everything = all.map((each) => each.text);
    const named = await besideOwn(everything, hostId, folder, session, (await startAskedWhich(everything, hostId, target, session)) ?? "named");
    return {
      said: everything,
      calling: {
        ...call(signal, hostId),
        bySylo: { source: work.source?.() },
        ...(heard === undefined ? {} : { heard }),
      },
      named,
    };
  };
  // Lab only: a follow-up goes to the session its own chat started. Where the chat holds a session as a lane in the folder the target works in, a different session of that
  // folder is refused unless the person's words name it, so the pick of the model (the newest, or the only one that fits the folder) can never carry one chat's words into
  // another chat's session. The refusal points to the chat's own session (`stillGoing`).
  const besideOwn = async (said: readonly string[], hostId: string, folder: string, session: string | undefined, named: Placed): Promise<Placed> => {
    lastOwn = [];
    const chat = chatOfSource(work.source?.());
    if (named !== "named" || work.lanes === undefined || session === undefined || chat === undefined) {
      return named;
    }
    const own = ownSessions(hostId);
    const target = new Set([session, desk.carriedBy(session)]);
    if (own.length === 0 || own.some((id) => target.has(id) || target.has(desk.carriedBy(id)))) {
      return named;
    }
    const found = await Promise.all(own.map(async (id) => ({ id, at: await desk.findSession(id, work.origin).catch(() => undefined) })));
    const mine = found.filter((each) => each.at !== undefined && bareFolder(each.at.folder) === bareFolder(folder));
    if (mine.length === 0) {
      return named;
    }
    const choices = await choicesOf(said, await listed(), { hostId, folder });
    if (choices.places.some((place) => place.session === session)) {
      return named;
    }
    lastOwn = mine.map((each) => each.id);
    return "no";
  };
  // The ids (runs and sessions) of the coding sessions this work's chat holds as lanes on a computer.
  const ownSessions = (hostId: string): readonly string[] => {
    const chat = chatOfSource(work.source?.());
    if (chat === undefined) {
      return [];
    }
    return (work.lanes?.ownedBy(hostId, chat === "" ? undefined : chat) ?? []).flatMap((each) => [each.run, each.session].filter((id) => id !== undefined));
  };
  // Lab only: a start in clean work asks about a folder the person gave by a bare name that fits two of their folders, never choosing one silently
  // (`sameNameFolders`). Their words decide it, not the model's pick, so a pick of a third thing still asks.
  const startAskedWhich = async (
    said: readonly string[],
    hostId: string,
    target: WordsTarget | undefined,
    session: string | undefined,
  ): Promise<Placed | undefined> => {
    if (work.askedOfSessions === undefined || session !== undefined || target === undefined || !("hostId" in target)) {
      return undefined;
    }
    const same = await sameNameFolders(said, computers(hostId, work.origin), target.folder);
    return same === undefined ? undefined : { same };
  };
  // The places their messages name (`placesOf`), how the target's own folder stands, and whether a computer's folders could not be listed whole.
  const choicesOf = async (
    said: readonly string[],
    listing: { readonly sessions: readonly CodingSession[] },
    at: { readonly hostId: string; readonly folder: string },
  ): Promise<Choices> => {
    const read = readNames(said, listing.sessions);
    const asked = new Map<string, Computers>();
    const on = (hostId: string): Computers => {
      const each = asked.get(hostId) ?? computers(hostId, work.origin);
      asked.set(hostId, each);
      return each;
    };
    const folders = new Map([at, ...listing.sessions].map((each) => [keyOf(each), each] as const));
    const stated = await Promise.all(
      [...folders].map(async ([key, each]) => ({ key, folder: each.folder, how: await folderNamed(each.folder, said, on(each.hostId)) })),
    );
    return { places: placesOf(read, listing.sessions, stated) };
  };
  // Every session of theirs the model could read, as `list` shows them (the name they gave a session in place of its title), asked when something needs it.
  const listed = async (): Promise<{ readonly sessions: readonly CodingSession[]; readonly unlisted: readonly string[] }> => {
    const found = await desk.codingSessions(undefined, work.origin);
    const marks = work.marks?.();
    return { sessions: found.listed.flatMap((each) => shown(sessionOf(each), marks)), unlisted: found.unlisted };
  };
  const liveRuns = (): readonly string[] => {
    const chat = chatOfSource(work.source?.());
    return chat === undefined ? [] : desk.liveRunsOf(chat);
  };
  // The one run of this chat still going and the folder it works in, for the hint of a refusal: "tell it ..." goes to it. None when this chat has none or several.
  const ownLane = async (): Promise<{ readonly run?: string; readonly folder?: string }> => {
    const own = lastOwn.at(-1);
    const kept = own === undefined ? undefined : await desk.findSession(own, work.origin).catch(() => undefined);
    return kept === undefined || own === undefined ? {} : { run: own, folder: kept.folder };
  };
  const stillGoing = async (): Promise<{ readonly run?: string; readonly folder?: string }> => {
    const live = liveRuns();
    if (live.length !== 1) {
      return ownLane();
    }
    const found = live.length === 1 ? await desk.findSession(live[0] ?? "", work.origin) : undefined;
    return found === undefined || live[0] === undefined ? {} : { run: live[0], folder: found.folder };
  };
  /** The folders the person's sessions and runs work in on a computer, whole or not at all: what a bare folder name in their words can mean. Asked once for each computer. */
  const computers = (chosen: string, origin: typeof work.origin): Computers => {
    const asked = new Map<string, Promise<readonly string[] | undefined>>();
    const listing = (hostId: string): Promise<readonly string[] | undefined> => {
      let each = asked.get(hostId);
      if (each === undefined) {
        each = desk.knownFolders(hostId, origin).catch(() => undefined);
        asked.set(hostId, each);
      }
      return each;
    };
    return { chosen, connected: desk.folderListingHosts(), listing };
  };
  // What a refusal of the folder or the session says besides its code: this chat's own run that is still going (so the hint can point to a send to it), or that the folder is on
  // more than one of their computers.
  let lastOwn: string[] = [];
  const refusedFor = async (named: Exclude<Placed, "named">, detail: "folder" | "session"): Promise<CodingRefusal> => {
    // `same`: a start whose folder the person gave only by a name that fits more than one of their folders; the hint asks which
    if (typeof named === "object") {
      return { outcome: "refused", code: "not_allowed", detail: "same_name", candidates: named.same };
    }
    return { outcome: "refused", code: "not_allowed", detail, ...(await stillGoing()) };
  };
  const started = (result: { readonly runId?: string; readonly tainted?: true; readonly again?: true }) => {
    if (result.runId === undefined) {
      // a repeat of a start whose answer was lost: a session may have started, and none is shown
      return result.again === true ? ({ outcome: "started", run: "", may: true, again: true } as const) : ({ outcome: "refused", code: "failed" } as const);
    }
    return {
      outcome: "started",
      run: result.runId,
      ...(result.tainted === true ? { tainted: true as const } : {}),
      ...(result.again === true ? { again: true as const } : {}),
    } as const;
  };
  // A session becomes a lane of the ledger in one place (`RemoteLanes.adopt`), from the person's own work in a chat: never from a listing, and never from a device's frame.
  const adopting = async (session: CodingSession, awaiting: boolean, carries?: string): Promise<void> => {
    const chat = chatOfSource(work.source?.());
    if (work.lanes === undefined || chat === undefined) {
      return;
    }
    const seqs = (await messages()).flatMap((each) => (each.seq === undefined ? [] : [each.seq]));
    await work.lanes.adopt({
      session,
      thread: chat === "" ? undefined : chat,
      seqs,
      awaiting,
      ...(carries === undefined ? {} : { carries }),
    });
  };
  // The run a start or a carry-on made: a lane of the chat that asked, waiting for the run's first finished turn.
  const adoptRun = async (run: string | undefined, carries?: string): Promise<void> => {
    if (run === undefined || run === "") {
      return;
    }
    try {
      const found = await desk.findSession(run, work.origin);
      const session = found === undefined ? undefined : shown(sessionOf(found), undefined)[0];
      if (session !== undefined) {
        await adopting(session, true, carries);
      }
    } catch {
      // Never a reason for a start to fail: the run is going either way, and the next report or listing finds it.
    }
  };
  const mark = work.mark;
  return {
    ...(mark === undefined ? {} : { mark: (session: CodingSession, change: CodingMark) => mark(session.hostId, session.id, change) }),
    resolved: async (session) => {
      if (work.persons()) {
        await adopting(session, false);
      }
    },
    get persons() {
      return work.persons();
    },
    get proactive() {
      return work.askedOfSessions !== undefined;
    },
    pause: (ms, signal) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      }),
    theirWords: async (target) => (await unreached(target)).fresh.map((each) => each.text),
    hosts: async () => desk.codingHosts(),
    program: async (hostId, signal) => away(await desk.programOf(hostId, call(signal, hostId))),
    sessions: async (hostId) => {
      // Never asks the host to mark the sessions that take only the person's typed words (the host's `words`, device-host change `code-sessions-typed-words`, stays unused here;
      // change `lab-remote-quiet-words`): the send path alone decides at the send (`sendAskedNow`), so no list hands the model a refusal it did not try.
      const found = await desk.codingSessions(hostId, work.origin, false);
      const marks = work.marks?.();
      return { sessions: found.listed.flatMap((each) => shown(sessionOf(each), marks)), unlisted: found.unlisted };
    },
    find: async (id) => {
      const found = await desk.findSession(id, work.origin);
      return found === undefined ? undefined : shown(sessionOf(found), work.marks?.())[0];
    },
    read: async (session, after, signal, task) => {
      const page = await desk.readLines(session.hostId, session.id, after, call(signal, session.hostId), task);
      return "state" in page ? page : away(page);
    },
    search: async (query, signal) => {
      const found = await desk.searchSessions(query, call(signal));
      return "hits" in found ? found : away(found);
    },
    readAt: async (hostId, session, at, signal) => {
      const page = await desk.readAround(hostId, session, at, call(signal, hostId));
      return "state" in page ? page : away(page);
    },
    resume: async (resume, key, signal) => {
      const { calling, named } = await saying(signal, resume.hostId, resume.text, resume.folder, { session: resume.session }, resume.session);
      if (named !== "named") {
        return refusedFor(named, "session");
      }
      const result = await desk.resumeSession({ ...resume, text: tagged(resume.text) }, key, calling);
      if (result.outcome === "ok") {
        await adoptRun(result.runId, resume.session);
        return started(result);
      }
      return away(result);
    },
    start: async (start, key, signal) => {
      const { calling, named, said } = await saying(signal, start.hostId, start.text, start.folder, { hostId: start.hostId, folder: start.folder });
      if (named !== "named") {
        return refusedFor(named, "folder");
      }
      // The mode is the desk's to judge (`startRun`): every mode but `default` and `acceptEdits` is refused there, before any host call, for every command.
      const result = await desk.startRun({ ...start, text: tagged(start.text) }, key, calling);
      if (result.outcome === "ok") {
        await adoptRun(result.runId);
        return started(result);
      }
      const refused = away(result);
      // Gated exactly as the question before the call (`startAskedWhich`): the host found no such folder, or one outside the folders they chose, and their own words gave
      // only a name that fits two of their folders, so the reply can ask which.
      if (result.code === "not_found" || result.code === "outside_folders") {
        const same = await startAskedWhich(said, start.hostId, { hostId: start.hostId, folder: start.folder }, undefined);
        if (typeof same === "object" && "same" in same) {
          return { ...refused, detail: "same_name", candidates: same.same };
        }
      }
      return refused;
    },
    send: async (words, key, signal) => {
      const typedBy = typist(work, words.target);
      const { calling, named } = await saying(
        signal,
        words.hostId,
        words.text,
        words.folder,
        RUN_ID.test(words.target) ? { run: words.target } : undefined,
        words.target,
      );
      if (named !== "named") {
        return refusedFor(named, "session");
      }
      // Every send into a session of theirs goes as typed words (`typesWords`), which any host since `host-person-typed-words` takes, whatever the work read.
      const typing = !RUN_ID.test(words.target);
      const gave = await desk.giveWords({ ...words, text: tagged(words.text) }, key, typing ? typedCall(calling, typedBy) : calling);
      if (gave.outcome === "done") {
        work.lanes?.gaveWords(words.hostId, words.target);
      }
      return away(gave);
    },
    interrupt: async (run, key, signal) => away(await desk.interruptRun(run.hostId, run.id, key, call(signal, run.hostId))),
    stop: async (run, key, signal) => {
      return away(await desk.stopRun(run.hostId, run.id, key, call(signal, run.hostId)));
    },
    deny: async (run, request, signal) => away(await desk.denyQuestion(run.hostId, run.id, request, call(signal, run.hostId))),
    allow: async (run, request, signal) => away(await desk.allowQuestion(run.hostId, run.id, request, call(signal, run.hostId))),
  };
}

/**
 * Whether a call's text is the person's own words, and the messages it carries to the ledger: the text is `theirWordsText` of some of their messages, in order (a subsequence of
 * all of them, however many). Several may match when messages repeat the same words: the ones that have not reached the target are preferred, then ones that all have (a repeat),
 * else any (a text that is partly stale). Nothing they said never matches, whatever the text is (an empty text included). Any other text is words the work wrote: it carries
 * nothing and is never kept. Only a call made of messages that all have a seq is held to the ledger.
 */
function weighed(text: string, all: readonly TheirMessage[], gone: (each: TheirMessage) => boolean): { readonly heard: Heard | undefined } {
  const said = all.filter((each) => each.text.trim() !== "");
  const carried =
    subsequenceOf(
      text,
      said.filter((each) => !gone(each)),
    ) ??
    subsequenceOf(text, said.filter(gone)) ??
    subsequenceOf(text, said);
  if (carried === undefined) {
    return { heard: undefined };
  }
  const seqs = carried.flatMap((each) => (each.seq === undefined ? [] : [each.seq]));
  return { heard: seqs.length === carried.length ? { seqs } : undefined };
}

/** `message` at `at` in `body`: it ends the body, or a blank line follows and `rest` finds the messages after it. */
function continued(
  body: string,
  at: number,
  message: TheirMessage | undefined,
  rest: (next: number) => TheirMessage[] | undefined,
): TheirMessage[] | undefined {
  if (message === undefined || !body.startsWith(message.text, at)) {
    return undefined;
  }
  const after = at + message.text.length;
  if (after === body.length) {
    return [message];
  }
  const more = body.startsWith("\n\n", after) ? rest(after + 2) : undefined;
  return more === undefined ? undefined : [message, ...more];
}

/**
 * The messages, in order, whose `theirWordsText` is `text`: it ends with the line that closes it, and the rest is the messages' words joined by blank lines (a message may hold
 * blank lines itself, so the text is walked, not split). A walk over (message, offset in the text) that remembers where it found no way on, so it costs no more than the
 * messages times the places a message can end. None when no run of messages makes it, or it makes no message.
 */
function subsequenceOf(text: string, messages: readonly TheirMessage[]): readonly TheirMessage[] | undefined {
  const end = `\n\n${THEIR_WORDS_TRAIL}`;
  if (!text.endsWith(end) || messages.length === 0) {
    return undefined;
  }
  const body = text.slice(0, text.length - end.length);
  const dead = new Set<string>();
  const walk = (from: number, at: number): TheirMessage[] | undefined => {
    const place = `${from}:${at}`;
    if (at >= body.length || dead.has(place)) {
      return undefined;
    }
    for (let each = from; each < messages.length; each++) {
      const found = continued(body, at, messages[each], (next) => walk(each + 1, next));
      if (found !== undefined) {
        return found;
      }
    }
    dead.add(place);
    return undefined;
  };
  return walk(0, 0);
}

/**
 * The computers a folder named in their words is weighed against (`connected`: connected, run code and list folders, `RemoteDesk.folderListingHosts`), the one the call is for,
 * and each one's folders, asked once.
 */
interface Computers {
  readonly chosen: string;
  readonly connected: readonly string[];
  listing(hostId: string): Promise<readonly string[] | undefined>;
}

const RUN_ID = /^r[0-9a-f]{16}$/u;

/** A folder as it is compared: without the slashes that end it. */
const bareFolder = (folder: string): string => folder.replace(/\/+$/u, "");

/** Where a send or a start goes (`saying`): to the call's own target (`named`), not to a session of the chat's own folder (`no`), or a start whose folder name fits several (`same`). */
type Placed = "named" | "no" | { readonly same: readonly string[] };

/** One place their messages name: a session they call by name (`session`), or a folder of a session of theirs that they state (`folder`, as `keyOf` has it). */
interface Place {
  readonly label: string;
  readonly session?: string;
  readonly folder?: string;
}

/** The places their messages name (`placesOf`). */
interface Choices {
  readonly places: readonly Place[];
}

/** A folder on a computer, as places are compared. */
const keyOf = (each: { readonly hostId: string; readonly folder: string }): string => `${each.hostId}\n${bareFolder(each.folder)}`;

/**
 * The places their messages name: each folder of a session of theirs that they state, and each session they call by name, except one that works in a folder they state, which is that
 * folder's place (the folder decides, as it always has).
 */
function namedBy(read: Reading): readonly Nameable[] {
  if (read.kind === "one") {
    return [read.session];
  }
  return read.kind === "several" ? read.sessions : [];
}

function placesOf(
  read: Reading,
  sessions: readonly CodingSession[],
  stated: readonly { readonly key: string; readonly folder: string; readonly how: string }[],
): Place[] {
  const folders = stated.filter((each) => each.how === "named" || each.how === "elsewhere");
  const keys = new Set(folders.map((each) => each.key));
  const byName = namedBy(read)
    .filter((each) => {
      const found = sessions.find((one) => one.id === each.id);
      return found === undefined || !keys.has(keyOf(found));
    })
    .map((each) => ({ label: calledBy(each), session: each.id }));
  return [...byName, ...folders.map((each) => ({ label: lastSegment(each.folder), folder: each.key }))];
}

/** A folder's last segment: how a folder is called in a question. */
const lastSegment = (folder: string): string =>
  bareFolder(folder)
    .split("/")
    .findLast((part) => part !== "") ?? folder;

/** The most sessions a question names when their message could mean several. */
const MOST_CANDIDATES = 4;

/**
 * A path their words state: it names one computer unless another connected one that lists folders lists it too (`elsewhere`) or might (`unlisted`: such a computer whose folders
 * could not be listed whole). A computer that never lists folders (the box) is not weighed: it can be chosen only by a path they wrote that no listing has.
 */
async function onlyHere(folder: string, computers: Computers): Promise<"named" | "elsewhere" | "unlisted"> {
  const others = computers.connected.filter((each) => each !== computers.chosen);
  const listed = await Promise.all(others.map((each) => computers.listing(each)));
  if (listed.some((each) => each === undefined)) {
    return "unlisted";
  }
  const bare = (path: string) => path.replace(/\/+$/u, "");
  return listed.some((each) => each?.some((path) => bare(path) === bare(folder)) === true) ? "elsewhere" : "named";
}

/** Whether `value` stands in their messages as whole words, in the form a Personal Info write is compared in (`statedBeside`: NFKC, then without case). */
const statedIn =
  (said: readonly string[]) =>
  (value: string): boolean =>
    statedBeside({ words: [{ name: "folder", value }] }, said) === undefined;

/**
 * Whether the person's own words name a folder, in the form a Personal Info write is compared in (`statedBeside`: NFKC, then without case, as whole words), across every
 * computer of theirs that is connected (outside content must not choose the computer by the name it uses):
 * - its path as they wrote it from the home folder (`~/Developer/sylo-app`), or its path below `~/` of two or more parts (`Developer/sylo-app`) that they never wrote after a `/`
 *   (`~/Work/Developer/sylo-app` is another folder), unless the same folder is listed on another connected computer: `elsewhere`, since their words do not say which, or
 *   a connected computer's folders could not be listed whole, which might hold it too: `no`, or
 * - just its last segment (`sylo-app`) when that is the only folder of that name, in that form, among all the folders their sessions and runs work in, readable or not, and
 *   their project folders, on all their connected computers, and it is on the computer the call is for. A listing that is not whole on any of them (a computer that does not
 *   list folders, a listing that failed or was cut), a name two different folders of theirs share, and one that none of them works in are not enough: `no`. The one folder listed
 *   on more than one computer is `elsewhere` too.
 */
async function folderNamed(folder: string, said: readonly string[], computers: Computers): Promise<"named" | "elsewhere" | "no" | "unlisted"> {
  const stated = statedIn(said);
  const bare = (path: string) => path.replace(/\/+$/u, "");
  const below = bare(folder).replace(/^~\//u, "");
  const parts = below.split("/").filter((each) => each !== "");
  if (below === "" || parts.length === 0) {
    return "no";
  }
  if (stated(`~/${below}`) || (parts.length > 1 && stated(below) && !stated(`/${below}`))) {
    return onlyHere(folder, computers);
  }
  const last = parts.at(-1) ?? "";
  if (!stated(last)) {
    return "no";
  }
  const lastOf = (path: string) =>
    fold(
      bare(path)
        .split("/")
        .findLast((part) => part !== "") ?? "",
    );
  const hosts = computers.connected.includes(computers.chosen) ? computers.connected : [...computers.connected, computers.chosen];
  const listings = await Promise.all(hosts.map(async (hostId) => ({ hostId, listed: await computers.listing(hostId) })));
  if (listings.some((each) => each.listed === undefined)) {
    // `unlisted` when a computer that lists folders could not list them whole; the chosen computer that never lists folders is `no`: a bare name cannot be checked there
    return listings.some((each) => each.listed === undefined && computers.connected.includes(each.hostId)) ? "unlisted" : "no";
  }
  const named = new Map(
    listings.flatMap(({ hostId, listed }) =>
      (listed ?? [])
        .filter((each) => lastOf(each) === fold(last))
        .map((each): [string, { hostId: string; path: string }] => [`${hostId}\n${bare(each)}`, { hostId, path: bare(each) }]),
    ),
  );
  const found = [...named.values()];
  if (found.length > 0 && found.every((each) => each.path === bare(folder))) {
    // the one folder, but on more than one computer: their words do not say which
    return found.every((each) => each.hostId === computers.chosen) ? "named" : "elsewhere";
  }
  return "no";
}

/**
 * Lab only, for a start in clean work: the folders whose name the person's messages give as a bare last segment that fits two or more distinct folders of theirs, whatever
 * the model picked; else undefined. Their own words decide it, so a model's pick of a third thing still asks. A path they wrote (`~/Projects/dup`, or `Projects/dup` never
 * written after a `/`) tells that group apart, as does the path they wrote for the folder the start is for (`chosen`), a name that fits one folder is no question, and a listing that is not whole on every computer fails open (the host judges the
 * folder as it always did). It only ever refuses: it widens nothing that goes.
 */
async function sameNameFolders(said: readonly string[], computers: Computers, chosen: string): Promise<readonly string[] | undefined> {
  const stated = statedIn(said);
  const bare = (path: string) => path.replace(/\/+$/u, "");
  const lastOf = (path: string): string =>
    fold(
      bare(path)
        .split("/")
        .findLast((part) => part !== "") ?? "",
    );
  // Whether their words give this folder by its path, which tells it apart from another of the same name.
  const wrotePath = (path: string): boolean => {
    const below = bare(path).replace(/^~\//u, "");
    const parts = below.split("/").filter((each) => each !== "");
    return stated(`~/${below}`) || (parts.length > 1 && stated(below) && !stated(`/${below}`));
  };
  // They gave the folder the start is for by its path: a name that merely appears in their prose asks nothing.
  if (wrotePath(chosen)) {
    return undefined;
  }
  const hosts = computers.connected.includes(computers.chosen) ? computers.connected : [...computers.connected, computers.chosen];
  const listings = await Promise.all(hosts.map((hostId) => computers.listing(hostId)));
  if (listings.some((each) => each === undefined)) {
    return undefined;
  }
  const groups = new Map<string, string[]>();
  for (const path of listings.flatMap((each) => (each ?? []).map(bare))) {
    const last = lastOf(path);
    if (last === "" || !stated(last) || wrotePath(path)) {
      continue;
    }
    const paths = groups.get(last) ?? [];
    if (!paths.includes(path)) {
      paths.push(path);
    }
    groups.set(last, paths);
  }
  const found = [...groups.values()].filter((paths) => paths.length > 1).flatMap((paths) => paths.sort((a, b) => a.localeCompare(b)).slice(0, MOST_CANDIDATES));
  return found.length > 1 ? found.slice(0, MOST_CANDIDATES) : undefined;
}

function sessionOf(found: Gathered): CodingSession {
  return {
    id: found.run ?? found.session ?? "",
    whose: found.run !== undefined ? "run" : "theirs",
    hostId: found.hostId,
    folder: found.folder,
    title: found.title,
    state: found.state,
    online: found.online,
    at: found.at,
    ...(found.cursor === undefined ? {} : { cursor: found.cursor }),
    ...(found.tainted === true ? { tainted: true as const } : {}),
    asking: found.asking,
    // A run started to ask nothing says so always; a session of theirs never does (the list does not ask the host for it: change `lab-remote-quiet-words`).
    ...(found.unasked === true && found.run !== undefined ? { unasked: true as const } : {}),
  };
}

/** A session as the person marked it (client protocol, rule 1080): none for one they deleted, and the name they gave in place of its title. */
function shown(session: CodingSession, marks: MarkLookup | undefined): CodingSession[] {
  if (marks === undefined) {
    return [session];
  }
  if (marks.deleted(session.hostId, session.id)) {
    return [];
  }
  const name = marks.nameOf(session.hostId, session.id);
  const archived = marks.archived?.(session.hostId, session.id) === true && session.whose === "theirs";
  return [{ ...session, ...(name === undefined ? {} : { title: name }), ...(archived ? { archived: true as const } : {}) }];
}

/** The desk's own words for a call that went nowhere, as the commands read them: a host not connected, or no keys to call with. */
function away<T extends HostAnswer>(answer: T): T | CodingRefusal {
  if (answer.outcome === "done") {
    return answer;
  }
  if (answer.code === "offline") {
    return { outcome: "offline" };
  }
  // A turn or task runs with the keys; one that lost them meanwhile is told only that the computer couldn't be reached.
  return answer.code === "no_keys" ? { outcome: "refused", code: "failed" } : answer;
}

/** The sessions of every computer as `sylo remote list` shows them, for the folder match at the end of a turn (rule 241); none when they cannot be listed. */
export async function listedSessions(desk: RemoteDesk, marks: MarkLookup | undefined): Promise<readonly CodingSession[]> {
  const found = await desk.codingSessions(undefined, "turn", false);
  return found.listed.flatMap((each) => shown(sessionOf(each), marks));
}
