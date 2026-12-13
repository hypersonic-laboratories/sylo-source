/**
 * Remote over your Sylo: the client protocol's `remote_*` frames (rules 843 to 849), asked one at a time and answered by `requestId`. This file is the
 * whole of Remote's wire; the screens never see a frame. It asks the app for a `RemoteLink` (a way to send a frame and hear the server's, the hosts
 * list, and the questions before a tool as approval cards) and builds the `CodeSource` the screens read.
 *
 * What the wire does not say, this does not invent: a session has no harness on it yet (Claude Code until a frame says otherwise), a host's sign-in is
 * learned from a start that was refused (`needs_permission`, detail `claude_login`), and what a session said stays on its host, read when asked.
 */

import { t } from "@lingui/core/macro";
import { REMOTE_BEFORE_EIGHT } from "@sylo/protocol/client/attachments";
import { type ClientFrame, HOME_FOLDER, type RemoteSetupFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import { REMOTE_ASK_WAIT_MS } from "@sylo/protocol/client/remote-budget";
import { type RemoteSetupState, remoteSetupActs } from "@sylo/protocol/client/remote-setup";
import { GUEST_FOLDER, isGuest } from "@/core/guest";
import { newId } from "@/core/platform/random";
import { REMOTE_ATTACH_MAX } from "./attach";
import { freshList, useListKept } from "./listKept";
import type { Host, Session } from "./model";
import { sessionOf } from "./model";
import { fresh, MODELS_STALE_MS, useModels } from "./models";
import { type AwayWhy, awayHostsOf, mergeSessions } from "./presence";
import { hostRemoteOf } from "./readiness";
import { type Misses, noteMiss, READ_NOT_SENT, saysMiss } from "./readMiss";
import type { CameBack } from "./send-row";
import type {
  Ask,
  CodeSource,
  FilePart,
  Found,
  Listing,
  ModelChoice,
  Moved,
  Outcome,
  ReadAnswer,
  ReadPlace,
  ReadRefused,
  ReadResult,
  SetupPort,
  SetupState,
  Snapshot,
  StartArgs,
} from "./source";
import { EMPTY } from "./source";
import { staleHostResolver } from "./staleHost";

/** What the app gives Remote to reach your Sylo with. */
export interface RemoteLink {
  /** Sends a frame; false when the connection is not open. */
  send(frame: ClientFrame): boolean;
  /** The server's frames, as they come. */
  onFrame(listener: (frame: ServerFrame) => void): () => void;
  /** A session can be read from its end and upwards on this connection (client protocol, rule 844). Absent: it cannot. */
  takesTail?(): boolean;
  /** A session's or a run's background tasks can be seen and read on this connection (client protocol, rule 844). Absent: they cannot. */
  takesTasks?(): boolean;
  /** Words to a run may carry attachments on this connection (capability `remote_attach`). Absent: they cannot. */
  takesAttach?(): boolean;
  /** Words to a session of the person's own, and a new session's first words, may carry attachments on this connection (capability `remote_session_attach`). Absent: they cannot. */
  takesSessionAttach?(): boolean;
  /** A send may carry attachments with no words on this connection (capability `remote_attach_alone`). Absent: it cannot. */
  takesAttachAlone?(): boolean;
  /** A read of a session may ask to follow it on this connection (capability `remote_follow`): the app said it in its hello and your Sylo in its welcome. Absent: it cannot. */
  takesFollow?(): boolean;
  /** A model picked on a live session of the person's own carries it on as a new session on this connection (capability `remote_fork_live`). Absent: it cannot. */
  takesFork?(): boolean;
  takesPeerAllow?(): boolean;
  /** A running session of another program of Sylo can be moved here on this connection (capability `remote_move`). Absent: it cannot. */
  takesMove?(): boolean;
  /** The most pictures and files one send holds on this connection (8 where it spoke `attach_eight`, else 4). Absent: the build's own ceiling. */
  attachMax?(): number | undefined;
  /** The pictures of a session's transcript can be asked for on this connection (capability `remote_transcript_pictures`): the app said it in its hello and your Sylo in its welcome. Absent: they cannot. */
  takesPictures?(): boolean;
  /** The entries of a folder can be asked for on this connection (capability `remote_folder_list`). Absent: they cannot. */
  takesFolderList?(): boolean;
  /** The files a bare name is in a session's folders can be asked for on this connection (capability `remote_file_find`). Absent: they cannot. */
  takesFileFind?(): boolean;
  /** A send may be asked again under its key, or only checked, on this connection (capability `remote_send_once`). Absent: it cannot. */
  takesSendOnce?(): boolean;
  /** A picked file may be handed to the computer at once for a session on this connection (capability `remote_attach_stage`). Absent: it cannot. */
  takesAttachStage?(): boolean;
  /** The connection to your Sylo closed (or the phone lost its way to it) while it had been open: asks that went on it will not be answered. Absent: it is not told. */
  onClose?(listener: () => void): () => void;
  /** Remote's requests travel on this connection now: it is open and your Sylo's welcome has come. False: what it takes is not known yet. Absent: taken as known. */
  welcomed?(): boolean;
  /** The linked Macs, with their state and label. */
  hosts(): readonly {
    readonly id: string;
    readonly label: string | undefined;
    readonly online: boolean;
    readonly machine?: string | undefined;
    /** Capability `code_session_first`: the computer takes a session started by its id. */
    readonly first?: true | undefined;
    /** The computer's own word of how it stands (capability `remote_readiness`): absent from an older Sylo. */
    readonly remote?: unknown;
    /** An offline computer's word that it went to sleep, and when it was last heard from (ms). */
    readonly away?: unknown;
    readonly since?: number | undefined;
  }[];
  /** The hosts list changed. */
  onHosts(listener: () => void): () => void;
  /** Open questions before a tool, as approval cards, and the way to decide one. */
  asks(): readonly Ask[];
  onAsks(listener: () => void): () => void;
  decide(cardId: string, answer: "allow" | "deny"): Promise<boolean>;
  /**
   * A request that was not sent (the connection could not carry it): its answer will never come, so whoever waits on it stops waiting. `code` is the reason
   * when the connection refused that request outright (`device_required`: a browser's companion may list and read, never send): the refusal is definite.
   */
  onNotSent?(listener: (requestId: string, code?: string) => void): () => void;
  /** The connection to your Sylo came back after it had been open before (its `welcome` came again): not the first. Absent: it is not told. */
  onReconnect?(listener: () => void): () => void;
}

/** How long one ask waits for its answer: above what your Sylo waits for the computer, so its `busy` or `budget` is the answer (the chain is in `remote-budget.ts`). */
export const WAIT_MS = REMOTE_ASK_WAIT_MS;
/** How long a computer that could not tell its models is left alone: ten minutes when it said it never will (no `code_models`), a moment when it just failed. */
const MODELS_RETRY_MS = 30_000;
/** How long Remote waits for the first hosts frame before an unanswered list may say Remote can't be reached: the connection's own timeout. */
export const COLD_HOSTS_MS = 30_000;
/** How long a computer whose link just dropped is still drawn with no off line: the staging Macs redial in 1 to 13 seconds (about every ten minutes, at each edge deploy), so 20 seconds covers a gap and a slow redial, and a computer that is really off says so within a quarter of a minute more. */
export const LINK_GRACE_MS = 20_000;

/** How long a setup waits: the host has 180 seconds for the program's own commands (device-host spec, rule 114), and your Sylo waits that long for it. */
export const SETUP_WAIT_MS = 190_000;

// The four acts, taken from the protocol's own list rather than written out: one of them is also the name of an icon, and a quoted icon name in src
// is read as an icon the web font must keep (scripts/subset-fonts.test.ts).
const [LOOK, ENABLE, DISABLE, SIGN_IN] = remoteSetupActs;

/**
 * How a computer's own words (client protocol, rule 1053) read as its setup standing: every state is kept, so no screen says "ready", or "update Sylo", of a
 * computer that is neither; `readinessOf` (./readiness.ts) is what words them. An answer the program would not give (`unclear`, which no host from 1.50
 * sends) is the state of a computer where Claude Code can't run yet, as the host's own words give it (rule 107): `signed_out`.
 */
export function standingOf(state: RemoteSetupState): SetupState {
  return state === "unclear" ? "signed_out" : state;
}

type Pending = {
  readonly promise: Promise<ServerFrame | undefined>;
  readonly resolve: (frame: ServerFrame | undefined) => void;
  readonly timer: ReturnType<typeof setTimeout>;
};

/** The source for a build with no way to reach your Sylo yet: the screens say Remote can't be reached. */
export function unavailableSource(): CodeSource {
  const snapshot: Snapshot = { ...EMPTY, loaded: true, unavailable: true };
  const none = (): Promise<Outcome> => Promise.resolve({ ok: false, code: "unavailable" });
  return {
    kind: "live",
    snapshot: () => snapshot,
    subscribe: () => () => {},
    refresh: () => Promise.resolve(),
    read: () => Promise.resolve({ ok: false, code: "unavailable" }),
    send: none,
    start: none,
    models: () => Promise.resolve(undefined),
    interrupt: none,
    answer: none,
    file: () => Promise.resolve({ ok: false, code: "unavailable" }),
    dispose: () => {},
  };
}

/** Two records whose members are all single values (a session, a host, a question) hold the same thing. */
function sameFields(a: object, b: object): boolean {
  const x = Object.entries(a);
  return x.length === Object.keys(b).length && x.every(([key, value]) => (b as Record<string, unknown>)[key] === value);
}

/** The host lists a session's age in whole minutes, so its `at` moves with the clock between lists: a move of less than a minute is no news. */
const AT_SLACK_MS = 60_000;

/**
 * The list as it now stands, with every session that did not change kept as the very object it was, so a screen reading one session (the thread open, a row)
 * is not woken by a list that says nothing new about it.
 */
export function shareSessions(was: readonly Session[], now: readonly Session[]): readonly Session[] {
  const before = new Map(was.map((s) => [s.key, s]));
  const kept = now.map((s) => {
    const old = before.get(s.key);
    return old !== undefined && sameFields({ ...old, at: 0 }, { ...s, at: 0 }) && Math.abs(old.at - s.at) < AT_SLACK_MS ? old : s;
  });
  return kept.length === was.length && kept.every((s, i) => s === was[i]) ? was : kept;
}

/** The same for any list of single-valued records (hosts, questions): the ones that did not change are kept, and a list that is all unchanged is the one it was. */
function shareList<T extends object>(was: readonly T[], now: readonly T[], key: (item: T) => string, same: (a: T, b: T) => boolean = sameFields): readonly T[] {
  const before = new Map(was.map((item) => [key(item), item]));
  const kept = now.map((item) => {
    const old = before.get(key(item));
    return old !== undefined && same(old, item) ? old : item;
  });
  return kept.length === was.length && kept.every((item, i) => item === was[i]) ? was : kept;
}

const sameHost = (a: Host, b: Host): boolean =>
  a.id === b.id &&
  a.label === b.label &&
  a.online === b.online &&
  a.unheard === b.unheard &&
  a.machine === b.machine &&
  a.first === b.first &&
  a.away === b.away &&
  a.asleep === b.asleep &&
  a.since === b.since &&
  a.remote?.state === b.remote?.state &&
  a.remote?.until === b.remote?.until &&
  a.harnesses.length === b.harnesses.length &&
  a.harnesses.every((h, i) => h.id === b.harnesses[i]?.id);

/**
 * What a send answers when nothing left this device (the link is down, or not yet welcomed): the same `offline` the store's own queue says. `refused` here means "no call went
 * out" for the store's rows; a thread reads the code first and takes it as unreachable (./link.ts `answerOf`), never as a verdict on the words.
 */
const NOT_LEFT: Outcome = { ok: false, code: "offline", refused: true };

/** What a read that was refused or not answered is, as the caller keeps it: the wire's own code and detail, or `no_answer`. */
function refusalOf(frame: ServerFrame | undefined, unsent = false): ReadRefused {
  // a read that never left this device is the device's own `not_sent`, not a miss of the computer; the wire's own word of that name (a send's) is never taken for it
  if (frame === undefined) return { ok: false, code: unsent ? READ_NOT_SENT : "no_answer" };
  if (frame.type !== "remote_result" || frame.code === READ_NOT_SENT) return { ok: false, code: "unexpected" };
  return { ok: false, code: frame.code ?? frame.outcome, ...(frame.detail === undefined ? {} : { detail: frame.detail }) };
}

export function createLive(link: RemoteLink): CodeSource {
  const listeners = new Set<() => void>();
  const movedListeners = new Set<(moved: Moved) => void>();
  const pending = new Map<string, Pending>();
  const starts = new Map<string, Promise<Outcome>>();
  let sessions: readonly Session[] = [];
  /** Whether the first list has answered: until it has, the sessions of the list kept from the last launch are the earlier ones, so a computer that is off when the app opens keeps them (./presence.ts). */
  let answeredOnce = false;
  let loaded = false;
  /** The first list didn't come (nothing could be sent, or no answer): the screens say Remote can't be reached, until one does. */
  let missed = false;
  /** An unknown presence is not "off": until the first hosts frame (a computer listed) or this long without one, a miss is not said (the screens draw the kept rows with no off line). */
  let waited = false;
  let heard = false;
  /** Whether any hosts frame has listed a computer (up or not): the first one asks for the list. */
  let framed = false;
  const hostsHeard = (): boolean => {
    // a computer listed but not up is only a first word (the edge lists one it has not yet heard a link from as offline): only one up, or the wait running out, ends the not-knowing
    heard ||= link.hosts().some((h) => h.online);
    return heard;
  };
  const coldTimer = setTimeout(() => {
    waited = true;
    emit();
  }, COLD_HOSTS_MS);
  /** A list that is on its way: another ask for one joins it, so a slow answer is never met by a second ask. */
  let listing: Promise<void> | undefined;
  let snap: Snapshot = EMPTY;
  /** The models each computer's program offers, asked of one computer at a time; a computer that told none is not asked again at once (rule 1044). */
  const modelsAsking = new Map<string, Promise<readonly ModelChoice[] | undefined>>();
  const modelsMissed = new Map<string, { readonly at: number; readonly for: number }>();

  /** The computers the last list could not hear from while they were linked and up: their sessions stayed (./presence.ts). */
  let silent: ReadonlyMap<string, AwayWhy> = new Map();
  /** Lists in a row that could not hear from a computer that is up (./readMiss.ts): one slow list is not "isn't answering", and any word from the computer wipes the count. */
  const missedLists = new Map<string, Misses>();
  /** Proof that a computer answers (a push from it, a read or a call that came back): its misses are gone and the line with them. */
  const heardFrom = (hostId: string): void => {
    if (missedLists.delete(hostId)) emit();
  };
  /** Computers that were up and whose link has just dropped, by when: the link to a Mac drops for a few seconds now and then, and a gap that short is not "off" (see `LINK_GRACE_MS`). */
  const upBefore = new Set<string>();
  const droppedAt = new Map<string, number>();
  const heldNow = (h: { readonly id: string; readonly online: boolean }): boolean => {
    if (h.online) {
      upBefore.add(h.id);
      droppedAt.delete(h.id);
      return false;
    }
    // never seen up here: offline is unconfirmed until the first list answers or the wait for one ends
    if (!upBefore.has(h.id)) return !loaded && !waited;
    const at = droppedAt.get(h.id) ?? Date.now();
    if (!droppedAt.has(h.id)) {
      droppedAt.set(h.id, at);
      setTimeout(() => emit(), LINK_GRACE_MS + 1);
    }
    return Date.now() - at < LINK_GRACE_MS;
  };
  const saysSilent = (id: string): boolean => {
    const misses = missedLists.get(id);
    return misses !== undefined && saysMiss(misses, Date.now());
  };
  const hostsOf = (): Host[] => {
    // a computer that delists keeps its name from the list kept on this device, so "Your Mac" never names one of several
    const kept = useListKept.getState().list.hosts;
    return link.hosts().map((h) => {
      const remote = h.online ? hostRemoteOf(h.remote) : undefined;
      // a kept computer with no name of its own is kept with an empty label (./listKept.ts)
      const named = h.label ?? (kept.find((k) => k.id === h.id)?.label || undefined);
      return {
        id: h.id,
        label: named ?? t`Your Mac`,
        ...(named === undefined ? { unnamed: true as const } : {}),
        online: h.online,
        // the wire names no programs yet: every linked computer runs Claude Code, and whether it can is `readinessOf`'s to say
        harnesses: [{ id: "claude" }],
        ...(h.machine === undefined ? {} : { machine: h.machine }),
        ...(h.first === true ? { first: true as const } : {}),
        ...(remote === undefined ? {} : { remote }),
        ...(!h.online && h.away === "asleep" ? { asleep: true as const } : {}),
        ...(!h.online && h.since !== undefined ? { since: h.since } : {}),
        ...(h.online && silent.get(h.id) === "no_answer" && saysSilent(h.id) ? { away: "no_answer" as const } : {}),
        // held: its link dropped a moment ago and is not told off yet (sends still see it as not online)
        ...(heldNow(h) ? { unheard: true as const } : {}),
      };
    });
  };
  const resolveHosts = staleHostResolver();
  const build = (): Snapshot => {
    const hosts = hostsOf();
    return {
      hosts,
      sessions: resolveHosts(hosts, sessions),
      asks: link.asks(),
      loaded,
      unavailable: missed && (waited || hostsHeard()),
    };
  };
  /** Tells the screens the snapshot changed, when it did: hosts, questions and sessions that did not change stay the objects they were, and a list that changed nothing is not news. */
  const emit = () => {
    const next = build();
    const hosts = shareList(snap.hosts, next.hosts, (h) => h.id, sameHost);
    const asks = shareList(snap.asks, next.asks, (a) => a.cardId);
    if (hosts === snap.hosts && asks === snap.asks && next.sessions === snap.sessions && next.loaded === snap.loaded && next.unavailable === snap.unavailable)
      return;
    snap = { ...next, hosts, asks };
    for (const l of listeners) l();
  };
  snap = build();

  /** Reads on their way, by request id: whether the connection refused the frame outright, with no reason. */
  const reads = new Map<string, boolean>();

  /**
   * A read's answer, and whether its frame never left this device: the link did not take it, refused it outright, or was not open and welcomed when no answer came
   * (a read changes nothing, so it is asked again when the connection is back).
   */
  async function askRead(build: (requestId: string) => ClientFrame): Promise<{ readonly frame: ServerFrame | undefined; readonly unsent: boolean }> {
    const requestId = newId();
    let unsent = false;
    reads.set(requestId, false);
    const frame = await ask(build, requestId, WAIT_MS, () => {
      unsent = true;
    });
    const told = reads.get(requestId) === true;
    reads.delete(requestId);
    return { frame, unsent: frame === undefined && (unsent || told || link.welcomed?.() === false) };
  }

  /** The answer to a request, or none (it was not sent), to whoever waits for it. */
  function settle(requestId: string, frame: ServerFrame | undefined): void {
    const waiting = pending.get(requestId);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    pending.delete(requestId);
    waiting.resolve(frame);
  }

  const offFrames = link.onFrame((frame) => {
    // a session the computer told has grown (capability `remote_follow`): nothing is waiting on it, whoever reads that session hears it
    if (frame.type === "remote_moved") {
      heardFrom(frame.hostId);
      for (const l of [...movedListeners]) l({ hostId: frame.hostId, session: frame.session });
      return;
    }
    if (
      frame.type !== "remote_sessions" &&
      frame.type !== "remote_lines" &&
      frame.type !== "remote_result" &&
      frame.type !== "remote_setup_result" &&
      frame.type !== "remote_file_part" &&
      frame.type !== "remote_folder" &&
      frame.type !== "remote_file_found" &&
      frame.type !== "remote_model_list" &&
      frame.type !== "remote_folder_list"
    ) {
      return;
    }
    settle(frame.requestId, frame);
  });
  // a request the connection refused outright is answered as the edge would have refused it, at once: a definite no, never a wait that ends unsure
  const offNotSent = link.onNotSent?.((requestId, code) => {
    // refused with no reason: the frame did not leave the device (a read that asks says so: `READ_NOT_SENT`)
    if (code === undefined && reads.has(requestId)) reads.set(requestId, true);
    settle(requestId, code === undefined ? undefined : ({ type: "remote_result", requestId, outcome: "refused", code } as ServerFrame));
  });
  // The one event that says something came back (./send-row.ts `CameBack`): a computer that went online, or the link to your Sylo. It is told from here and nowhere else.
  const cameBackListeners = new Set<(came: CameBack) => void>();
  const came = (event: CameBack) => {
    for (const l of [...cameBackListeners]) l(event);
  };
  // a computer that comes online is asked for its models again: its program may have changed while it was away
  cameBackListeners.add((event) => {
    if ("host" in event) void askModels(event.host);
  });
  const wasOnline = new Set(
    link
      .hosts()
      .filter((h) => h.online)
      .map((h) => h.id),
  );
  const offHosts = link.onHosts(() => {
    const was = framed;
    framed ||= link.hosts().length > 0;
    emit();
    const now = new Set(
      link
        .hosts()
        .filter((h) => h.online)
        .map((h) => h.id),
    );
    const back = [...now].filter((id) => !wasOnline.has(id));
    wasOnline.clear();
    for (const id of now) wasOnline.add(id);
    // the first hosts frame, or a computer's link back: one list now (a list on its way is joined), so the kept rows are told the truth at once and not at the next poll
    if ((!was && framed && !loaded) || (loaded && back.length > 0)) void source.refresh();
    for (const id of back) came({ host: id });
  });
  const offReconnect = link.onReconnect?.(() => {
    // an answer comes only on the connection its ask went on: what was asked of the one that closed will never be answered, so it ends now as "no answer" (the words
    // may have run) and the row is checked, instead of waiting out the whole budget
    for (const [requestId, waiting] of [...pending]) {
      clearTimeout(waiting.timer);
      pending.delete(requestId);
      waiting.resolve(undefined);
    }
    // those asks are handled first: each send given up here puts its row in doubt and its check on the way before the return is told, so the check is the first call
    // the edge's line to the Mac gets (it serves one at a time), ahead of the list and the read that the return asks for
    setTimeout(() => came({ link: true }), 0);
  });
  // a send whose link closed has no answer coming: it is a doubt now, checked as the link returns, not after the wait that bounds an ask
  const offClose = link.onClose?.(() => {
    for (const requestId of [...sendsOut]) settle(requestId, undefined);
  });
  const offAsks = link.onAsks(emit);

  /** The request ids of the sends whose answer is awaited. */
  const sendsOut = new Set<string>();

  /** One frame out and its answer back, or undefined when it can't be sent or is not answered in time. */
  function ask(
    build: (requestId: string) => ClientFrame,
    requestId: string = newId(),
    waitMs: number = WAIT_MS,
    /** Called when the connection could not carry the frame: nothing reached your Sylo, so whatever was asked did not happen. */
    unsent?: () => void,
  ): Promise<ServerFrame | undefined> {
    // The same request again, its answer not in yet (a retry of words whose delivery is unknown, under the id they went with): it joins the wait that is out and
    // sends nothing. A second frame would restart a hand-over on the computer (its parts carry no key) and deliver the files twice; the one asked stays the one answer.
    const held = pending.get(requestId);
    if (held !== undefined) return held.promise;
    let resolveIt: (frame: ServerFrame | undefined) => void = () => {};
    const promise = new Promise<ServerFrame | undefined>((resolve) => {
      resolveIt = resolve;
    });
    const timer = setTimeout(() => {
      pending.delete(requestId);
      resolveIt(undefined);
    }, waitMs);
    pending.set(requestId, { promise, resolve: resolveIt, timer });
    if (!link.send(build(requestId))) {
      clearTimeout(timer);
      pending.delete(requestId);
      unsent?.();
      resolveIt(undefined);
    }
    return promise;
  }

  /** The computers that answered a send of more than 4 pictures and files `unsupported`, detail `attach_count`: their Sylo predates `code_attach_eight`, so 4 is what they take. */
  const fewer = new Set<string>();
  const learnCount = (hostId: string, outcome: Outcome): Outcome => {
    if (!outcome.ok && outcome.code === "unsupported" && outcome.detail === "attach_count") fewer.add(hostId);
    return outcome;
  };
  const outcomeOf = (frame: ServerFrame | undefined): Outcome => {
    if (frame === undefined) return { ok: false, code: "no_answer" };
    if (frame.type !== "remote_result") return { ok: false, code: "unexpected" };
    if (frame.outcome === "ok")
      return { ok: true, ...(frame.runId === undefined ? {} : { runId: frame.runId }), ...(frame.delivery === undefined ? {} : { delivery: frame.delivery }) };
    return {
      ok: false,
      code: frame.code ?? frame.outcome,
      ...(frame.detail === undefined ? {} : { detail: frame.detail }),
      ...(frame.outcome === "refused" ? { refused: true as const } : {}),
    };
  };

  /** One setup ask, and how the computer answered it (rule 1053), or none when it could not be asked, or did not answer in time. */
  const setupAsk = async (hostId: string, act: RemoteSetupFrame["do"]) => {
    const frame = await ask((requestId) => ({ type: "remote_setup", requestId, hostId, do: act }), newId(), SETUP_WAIT_MS);
    return frame?.type === "remote_setup_result" ? frame : undefined;
  };
  /** How the computer stands after a look or a setup, in the screens' words. A Mac whose Sylo does not know the op is an older Sylo (`no_server`). */
  const standing = async (hostId: string, act: typeof LOOK | typeof ENABLE): Promise<SetupState | undefined> => {
    const frame = await setupAsk(hostId, act);
    if (frame === undefined) return undefined;
    if (frame.outcome === "ok") return frame.state === undefined ? undefined : standingOf(frame.state);
    // Your Sylo or the Mac not listing the op is an older Sylo; the Mac saying it has no place for the app (`detail`) is not one, so nothing is said of it.
    return frame.code === "unsupported" && frame.detail === undefined ? "no_server" : undefined;
  };
  const setup: SetupPort = {
    status: (hostId) => standing(hostId, LOOK),
    enable: (hostId) => standing(hostId, ENABLE),
    disable: async (hostId) => (await setupAsk(hostId, DISABLE))?.outcome === "ok",
    signIn: async (hostId) => (await setupAsk(hostId, SIGN_IN))?.outcome === "ok",
  };
  /** One `remote_models` and its answer, kept per computer: what came replaces the list, and a computer that cannot say leaves the one kept (or none). */
  function askModels(hostId: string): Promise<readonly ModelChoice[] | undefined> {
    const going = modelsAsking.get(hostId);
    if (going !== undefined) return going;
    const asked = (async () => {
      const frame = await ask((requestId) => ({ type: "remote_models", requestId, hostId }));
      const kept = useModels.getState().hosts[hostId]?.models;
      if (frame?.type === "remote_model_list" && frame.hostId === hostId) {
        modelsMissed.delete(hostId);
        useModels.getState().keep(hostId, frame.models, Date.now());
        return frame.models;
      }
      // a computer that doesn't list the op will not soon: its old list (from a Mac that did) goes; any other miss keeps what was kept
      const never = frame?.type === "remote_result" && frame.code === "unsupported";
      modelsMissed.set(hostId, { at: Date.now(), for: never ? MODELS_STALE_MS : MODELS_RETRY_MS });
      if (never) {
        useModels.getState().drop(hostId);
        return undefined;
      }
      return kept;
    })().finally(() => {
      modelsAsking.delete(hostId);
    });
    modelsAsking.set(hostId, asked);
    return asked;
  }

  /** A read asks to follow its session only when the caller asked, the session is the person's own (not a run), and the connection speaks `remote_follow`. */
  const follows = (s: Session, asked: true | undefined): boolean =>
    asked === true && s.session !== undefined && s.run === undefined && link.takesFollow?.() === true;

  /** A frame that names a run or a session, as the wire wants exactly one of them. */
  const target = (s: Session) => (s.run !== undefined ? { run: s.run } : { session: s.session as string });

  const source: CodeSource = {
    kind: "live",
    setup,
    snapshot: () => snap,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh: () => {
      listing ??= (async () => {
        const frame = await ask((requestId) => ({ type: "remote_list", requestId }));
        if (frame?.type === "remote_sessions") {
          // a session of a computer that did not answer stays (./presence.ts): it leaves only when its own computer answered a list that does not name it, or it is unlinked
          silent = awayHostsOf(frame);
          const now = Date.now();
          const linkedNow = new Set(link.hosts().map((h) => h.id));
          for (const id of [...missedLists.keys()]) if (!linkedNow.has(id)) missedLists.delete(id);
          for (const h of link.hosts()) {
            if (silent.get(h.id) === "no_answer") missedLists.set(h.id, noteMiss(missedLists.get(h.id), now));
            else missedLists.delete(h.id);
          }
          const hosts = link.hosts();
          const up = new Set(hosts.filter((h) => h.online && !silent.has(h.id)).map((h) => h.id));
          const linked = new Set(hosts.map((h) => h.id));
          sessions = shareSessions(
            sessions,
            mergeSessions(
              answeredOnce || sessions.length > 0 ? sessions : freshList(useListKept.getState().list, Date.now()).sessions,
              frame.sessions.map((wire) => sessionOf(wire)),
              (host) => up.has(host),
              (host) => linked.has(host),
            ),
          );
          answeredOnce = true;
          loaded = true;
          missed = false;
          emit();
        } else if ((frame === undefined && !loaded) || (frame?.type === "remote_result" && frame.code === "no_keys")) {
          // no list came, or your Sylo holds no keys just now (it asks the devices for them): the screens say so, and the next ask tries again
          missed = true;
          emit();
        }
      })().finally(() => {
        listing = undefined;
      });
      return listing;
    },
    read: async (session: Session, after: number, follow?: true): Promise<ReadAnswer> => {
      const following = follows(session, follow);
      const { frame, unsent } = await askRead((requestId) => ({
        type: "remote_read",
        requestId,
        hostId: session.hostId,
        ...target(session),
        after,
        ...(following ? { follow: true as const } : {}),
      }));
      if (frame?.type !== "remote_lines") return refusalOf(frame, unsent);
      heardFrom(session.hostId);
      return {
        lines: frame.lines,
        cursor: frame.cursor,
        state: frame.state,
        more: frame.more,
        ...(frame.bySylo === undefined ? {} : { bySylo: frame.bySylo }),
        ...(frame.times === undefined ? {} : { times: frame.times }),
        ...(frame.tasks === undefined ? {} : { tasks: frame.tasks }),
        ...(frame.follows === true ? { follows: true as const } : {}),
        ...(frame.model === undefined ? {} : { model: frame.model }),
      };
    },
    takesFollow: () => link.takesFollow?.() === true,
    moved: (listener) => {
      movedListeners.add(listener);
      return () => movedListeners.delete(listener);
    },
    cameBack: (listener) => {
      cameBackListeners.add(listener);
      return () => cameBackListeners.delete(listener);
    },
    readTail: async (session: Session, place: ReadPlace, follow?: true): Promise<ReadAnswer | undefined> => {
      // only a session the person started, and only where the connection says it can (an older Sylo would refuse the frame)
      if (session.session === undefined || session.run !== undefined || link.takesTail?.() !== true) return undefined;
      const { frame, unsent } = await askRead((requestId) => ({
        type: "remote_read",
        requestId,
        hostId: session.hostId,
        session: session.session as string,
        ...place,
        ...(follows(session, follow) ? { follow: true as const } : {}),
      }));
      if (frame?.type !== "remote_lines") return refusalOf(frame, unsent);
      heardFrom(session.hostId);
      return {
        lines: frame.lines,
        cursor: frame.cursor,
        state: frame.state,
        more: frame.more,
        ...(frame.first === undefined ? {} : { first: frame.first, earlier: frame.earlier === true }),
        ...(frame.bySylo === undefined ? {} : { bySylo: frame.bySylo }),
        ...(frame.times === undefined ? {} : { times: frame.times }),
        ...(frame.tasks === undefined ? {} : { tasks: frame.tasks }),
        ...(frame.follows === true ? { follows: true as const } : {}),
        ...(frame.model === undefined ? {} : { model: frame.model }),
      };
    },
    readTask: async (session: Session, task: string, place): Promise<ReadResult | undefined> => {
      // only where the connection says it takes `task` (an older Sylo would refuse the frame)
      if (link.takesTasks?.() !== true) return undefined;
      const frame = await ask((requestId) => ({ type: "remote_read", requestId, hostId: session.hostId, ...target(session), task, ...place }));
      if (frame?.type !== "remote_lines") return undefined;
      return {
        lines: frame.lines,
        cursor: frame.cursor,
        state: frame.state,
        more: frame.more,
        ...(frame.first === undefined ? {} : { first: frame.first, earlier: frame.earlier === true }),
      };
    },
    takesAttachments: () => link.takesAttach?.() === true,
    takesSessionAttachments: () => link.takesSessionAttach?.() === true,
    takesAttachmentsAlone: () => link.takesAttachAlone?.() === true,
    takesFork: () => link.takesFork?.() === true,
    allowPeers: async (hostId) => {
      if (link.takesPeerAllow?.() !== true) return { ok: false, code: "unsupported", refused: true };
      return outcomeOf(await ask((requestId) => ({ type: "remote_peer_allow", requestId, hostId, confirm: "passkey" })));
    },
    takesMove: () => link.takesMove?.() === true,
    move: async (session, mode) => {
      if (session.session === undefined || link.takesMove?.() !== true) return { ok: false, code: "unsupported", refused: true };
      const id = session.session;
      return outcomeOf(await ask((requestId) => ({ type: "remote_move", requestId, hostId: session.hostId, session: id, mode })));
    },
    welcomed: () => link.welcomed?.() !== false,
    attachMax: (hostId) => {
      const base = link.attachMax?.() ?? REMOTE_ATTACH_MAX;
      return hostId !== undefined && fewer.has(hostId) ? Math.min(base, REMOTE_BEFORE_EIGHT) : base;
    },
    send: async (session, text, change, attachments, key, again) => {
      const carried = attachments !== undefined && attachments.length > 0;
      // what the connection takes is known only from its welcome: before it (a first connect, or across a reconnect) a gate below would refuse words the link has not yet
      // said it takes, so the words wait as unreachable and go when it is back
      if (link.welcomed?.() === false) return NOT_LEFT;
      // pictures and files go to a run where the connection speaks `remote_attach`, and to a session of the person's own where it speaks `remote_session_attach`:
      // words never go on without the pictures they were sent with
      if (carried && (session.run === undefined ? link.takesSessionAttach?.() !== true : link.takesAttach?.() !== true))
        return { ok: false, code: "unsupported", refused: true };
      // no words go only with pictures, and only where the connection says so (`remote_attach_alone`): never an empty send that the wire would refuse
      if (text === "" && (!carried || link.takesAttachAlone?.() !== true)) return { ok: false, code: "unsupported", refused: true };
      // asking again, or checking, is for a connection that took the word for it: an older one would refuse the frame whole. A connection that is down says nothing of
      // what it speaks (it is not "older"): the ask goes to the link, which cannot carry it and refuses it, and the words keep the id they went with for the next try
      if (again !== undefined && link.takesSendOnce?.() !== true) return { ok: false, code: "unsupported", refused: true };
      let carriedOut = true;
      const requestId = key ?? newId();
      sendsOut.add(requestId);
      const outcome = outcomeOf(
        await ask(
          (requestId) => ({
            type: "remote_send",
            requestId,
            hostId: session.hostId,
            ...target(session),
            text,
            // the model the words go with, from the minor that took it (a connection below it is never sent one); the mode is never sent: a run is always full auto
            ...(change?.model === undefined ? {} : { model: change.model }),
            ...(carried ? { attachments: [...attachments] } : {}),
            ...(again === undefined ? {} : { again }),
            // the thread's own folder spares the computer's list when the files are handed over at the send
            ...(carried && link.takesAttachStage?.() === true && HOME_FOLDER.test(session.folder) ? { folder: session.folder } : {}),
          }),
          // the id the person's earlier try of these words went with, when it may have been taken: the computer answers it once
          requestId,
          WAIT_MS,
          () => {
            carriedOut = false;
          },
        ),
      );
      sendsOut.delete(requestId);
      // a frame the connection could not carry never reached anyone: the words did not go, but that is the link being down and no verdict on them, so they are unreachable
      // and wait for it (never a refusal, which says Not sent). Any other failure may have come after the words were given, and is not claimed either way.
      learnCount(session.hostId, outcome);
      return !outcome.ok && !carriedOut ? NOT_LEFT : outcome;
    },
    takesAttachStage: () => link.takesAttachStage?.() === true,
    stageAttachment: async (session, attach, drop) => {
      if (session.session === undefined || link.takesAttachStage?.() !== true || !HOME_FOLDER.test(session.folder))
        return { ok: false, code: "unsupported", refused: true };
      const id = session.session;
      return outcomeOf(
        await ask((requestId) => ({
          type: "remote_attach_stage",
          requestId,
          hostId: session.hostId,
          session: id,
          folder: session.folder,
          attach,
          ...(drop === true ? { drop: true as const } : {}),
        })),
      );
    },
    folders: async (hostId) => {
      const frame = await ask((requestId) => ({ type: "remote_folders", requestId, hostId }));
      // a computer that cannot say (an older Sylo there, or this connection is below the minor) is left to the folders of its recent sessions
      if (frame?.type !== "remote_folder_list") {
        // no answer at all, or a call that ended without one: the computer did not say (unlike an older Sylo, which `unsupported` says cannot)
        return frame === undefined || frame.type !== "remote_result" || frame.code !== "unsupported" ? { folders: [], unanswered: true as const } : undefined;
      }
      const folders = frame.folders.map((f) => ({ path: f.path, name: f.name, kind: f.kind, ...(f.at === undefined ? {} : { at: f.at }) }));
      // `off` is the computer saying Remote is off there (remote_machine); read from the decoded frame as it stands until the protocol types carry it
      return (frame as { readonly off?: unknown }).off === true ? { folders, off: true as const } : { folders };
    },
    start: (args: StartArgs) => {
      // a tap that is tried again while its first try waits is that try, not a second one
      const held = args.key === undefined ? undefined : starts.get(args.key);
      if (held !== undefined) return held;
      const carried = args.attachments !== undefined && args.attachments.length > 0;
      // the first words never start a session without the pictures they were sent with, once the welcome has said what the connection takes
      if (carried && link.welcomed?.() === false) return Promise.resolve(NOT_LEFT);
      if (carried && link.takesSessionAttach?.() !== true) return Promise.resolve({ ok: false, code: "unsupported", refused: true });
      const trying = ask(
        (requestId) => ({
          type: "remote_start",
          requestId,
          hostId: args.hostId,
          folder: isGuest() ? GUEST_FOLDER : args.folder,
          text: args.text,
          // no mode: a Remote session is the person's own run, which the computer always starts in full auto
          ...(args.model === undefined ? {} : { model: args.model }),
          ...(carried ? { attachments: [...(args.attachments as readonly string[])] } : {}),
          ...(args.session === undefined ? {} : { session: args.session }),
        }),
        args.key,
      ).then((frame) => learnCount(args.hostId, outcomeOf(frame)));
      if (args.key !== undefined) {
        const key = args.key;
        starts.set(key, trying);
        void trying.finally(() => starts.delete(key));
      }
      return trying;
    },
    models: (hostId) => {
      const now = Date.now();
      const held = useModels.getState().hosts[hostId];
      if (held !== undefined && fresh(held, now)) return Promise.resolve(held.models);
      const missed = modelsMissed.get(hostId);
      if (missed !== undefined && now - missed.at < missed.for) return Promise.resolve(held?.models);
      return askModels(hostId);
    },
    interrupt: async (session) => {
      if (session.run === undefined) return { ok: false, code: "not_allowed", detail: "session" };
      const run = session.run;
      return outcomeOf(await ask((requestId) => ({ type: "remote_interrupt", requestId, hostId: session.hostId, run })));
    },
    picture: async (hostId, session, line, n, part): Promise<FilePart> => {
      if (link.takesPictures?.() !== true) {
        // before the welcome the capability is not known (a thread drawn from a kept copy asks first): the tile says it did not load, and a tap asks again
        if (link.welcomed?.() === false) return { ok: false, code: "offline" };
        // an older Sylo would refuse the frame: nothing is sent and nothing waits, so a tile says so at once
        return { ok: false, code: "unsupported" };
      }
      const frame = await ask((requestId) => ({ type: "remote_picture", requestId, hostId, session, line, n, part }));
      if (frame?.type === "remote_file_part") {
        return { ok: true, name: frame.name, size: frame.size, part: frame.part, parts: frame.parts, data: frame.data };
      }
      const failed = outcomeOf(frame);
      return failed.ok ? { ok: false, code: "unexpected" } : failed;
    },
    listing: async (session, path): Promise<Listing> => {
      if (link.takesFolderList?.() !== true) {
        // before the welcome the capability is not known: the screen says it did not load, and a tap asks again; an older Sylo would refuse the frame, so nothing is sent
        if (link.welcomed?.() === false) return { ok: false, code: "offline" };
        return { ok: false, code: "unsupported" };
      }
      const frame = await ask((requestId) => ({ type: "remote_folder_open", requestId, hostId: session.hostId, ...target(session), path }));
      if (frame?.type === "remote_folder") {
        return { ok: true, name: frame.name, entries: frame.entries, more: frame.more, truncated: frame.truncated };
      }
      const failed = outcomeOf(frame);
      return failed.ok ? { ok: false, code: "unexpected" } : failed;
    },
    find: async (session, name): Promise<Found> => {
      if (link.takesFileFind?.() !== true) {
        // before the welcome the capability is not known; an older Sylo would refuse the frame, so nothing is sent
        if (link.welcomed?.() === false) return { ok: false, code: "offline" };
        return { ok: false, code: "unsupported" };
      }
      const frame = await ask((requestId) => ({ type: "remote_file_find", requestId, hostId: session.hostId, ...target(session), name }));
      if (frame?.type === "remote_file_found") return { ok: true, paths: frame.paths, more: frame.more };
      const failed = outcomeOf(frame);
      return failed.ok ? { ok: false, code: "unexpected" } : failed;
    },
    file: async (session, path, part): Promise<FilePart> => {
      const frame = await ask((requestId) => ({ type: "remote_file", requestId, hostId: session.hostId, ...target(session), path, part }));
      if (frame?.type === "remote_file_part") {
        return { ok: true, name: frame.name, size: frame.size, part: frame.part, parts: frame.parts, data: frame.data };
      }
      const failed = outcomeOf(frame);
      return failed.ok ? { ok: false, code: "unexpected" } : failed;
    },
    answer: async (a, answer) => ((await link.decide(a.cardId, answer)) ? { ok: true } : { ok: false, code: "no_answer" }),
    dispose: () => {
      clearTimeout(coldTimer);
      offFrames();
      offNotSent?.();
      offHosts();
      offReconnect?.();
      offClose?.();
      offAsks();
      for (const p of pending.values()) {
        clearTimeout(p.timer);
        p.resolve(undefined);
      }
      pending.clear();
      modelsAsking.clear();
      listeners.clear();
      movedListeners.clear();
      cameBackListeners.clear();
    },
  };
  return source;
}
