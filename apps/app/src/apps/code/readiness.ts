/**
 * How ready one computer is for Remote, as one state the screens show, and the words for it. Several things can be true of a computer at once (asleep and
 * signed out, Remote off and no Claude Code); the one shown is the first in `ORDER`, the order a person has to fix them in: nothing else can be known of a
 * computer that cannot be heard, a computer with Remote off says nothing more, and Claude Code's own account comes after the program and Sylo's setup.
 *
 * `readinessOf` is the one function that reads what the wire says of a computer (its `remote` word, `away`, `since`), how Sylo's setup stands there and whether Remote
 * is off, so no screen decides for itself that a computer is ready.
 */
import { plural, t } from "@lingui/core/macro";
import { type RemoteElsewhereProgram, type RemoteReadinessWord, remoteElsewherePrograms, remoteReadinessWords } from "@sylo/protocol/client/frames";
import type { SymbolViewProps } from "expo-symbols";
import type { Host, Session } from "./model";
import type { Standing } from "./setup";

/** The words a computer's own Sylo sends of how it stands (the hosts frame's `remote.state`), `ready` last: the protocol's list. */
export const HOST_REMOTE_STATES = remoteReadinessWords;
export type HostRemoteState = RemoteReadinessWord;

/** A computer's own word of how it stands, with when a usage limit ends (an ISO time) for `limit`. */
export interface HostRemote {
  readonly state: HostRemoteState;
  readonly until?: string;
}

/** What a wire member says, or none: read defensively, as a newer word this build does not know is no state at all. */
export function hostRemoteOf(value: unknown): HostRemote | undefined {
  const { state, until } = (value ?? {}) as { readonly state?: unknown; readonly until?: unknown };
  const known = HOST_REMOTE_STATES.find((s) => s === state);
  if (known === undefined) return undefined;
  return known === "limit" && typeof until === "string" ? { state: known, until } : { state: known };
}

/** The programs that can be running a session on the person's computer (the sessions frame's `elsewhere.program`): the protocol's list. */
export const ELSEWHERE_PROGRAMS = remoteElsewherePrograms;
export type ElsewhereProgram = RemoteElsewhereProgram;

/** A session another program on that computer is writing now. `program` is absent when the computer could not tell which. */
export interface Elsewhere {
  readonly program?: ElsewhereProgram | undefined;
}

export function elsewhereOf(value: unknown): Elsewhere | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const program = ELSEWHERE_PROGRAMS.find((p) => p === (value as { readonly program?: unknown }).program);
  return program === undefined ? {} : { program };
}

/** The program as a place: "Terminal", "the Claude app"; "another app" when the computer could not tell. */
export function programWords(program: ElsewhereProgram | undefined): string {
  switch (program) {
    case "terminal":
      return t`Terminal`;
    case "claude_app":
      return t`the Claude app`;
    case "ide":
      return t`your editor`;
    case "rs":
      return t`Sylo RS`;
    default:
      return t`another program`;
  }
}

export type Readiness =
  | { readonly kind: "asleep"; readonly since: number | undefined }
  | { readonly kind: "offline"; readonly since: number | undefined }
  | { readonly kind: "no_answer" }
  | { readonly kind: "remote_off" }
  | { readonly kind: "update_sylo" }
  | { readonly kind: "no_claude" }
  | { readonly kind: "needs_setup" }
  | { readonly kind: "signed_out" }
  | { readonly kind: "no_login" }
  | { readonly kind: "out_of_credits" }
  | { readonly kind: "account" }
  | { readonly kind: "limit"; readonly until: number | undefined }
  | { readonly kind: "needs_access" }
  | { readonly kind: "ready" };

export type ReadinessKind = Readiness["kind"];

/** The order a computer's states are shown in when several hold: the first one wins. */
export const ORDER: readonly ReadinessKind[] = [
  "asleep",
  "offline",
  "no_answer",
  "remote_off",
  "update_sylo",
  "no_claude",
  "needs_setup",
  "signed_out",
  "no_login",
  "out_of_credits",
  "account",
  "limit",
  "needs_access",
  "ready",
];

/** The one state shown of all that hold. */
export function shownOf(all: readonly Readiness[]): Readiness {
  let best: Readiness = { kind: "ready" };
  for (const r of all) if (ORDER.indexOf(r.kind) < ORDER.indexOf(best.kind)) best = r;
  return best;
}

/** Away: nothing can be heard. Attention: only the person can fix it, on that computer or their account. Wait: it ends by itself. */
export type Tone = "away" | "attention" | "wait" | "none";

export interface ReadinessWords {
  /** One or two words under the computer's name in the picker. */
  readonly status: string | undefined;
  readonly tone: Tone;
  /** The card in the empty thread area. */
  readonly title: string;
  readonly line: string;
  readonly action?: { readonly label: string; readonly does: "look_again" | "copy" | "install" };
  /** A computer that can still start and read sessions shows the card as a note, not in place of the composer. */
  readonly blocks: boolean;
  readonly icon: SymbolViewProps["name"];
}

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

const clock = (at: number) => new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/** "9:40 AM", "yesterday", "Monday": when a computer was last heard from. */
export function sinceWords(at: number, now: number): string {
  const day = 24 * 60 * 60 * 1000;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (at >= start.getTime()) return clock(at);
  if (at >= start.getTime() - day) return t`yesterday`;
  return new Date(at).toLocaleDateString("en-US", { weekday: "long" });
}

export function readinessWords(r: Readiness, computer: string, now: number): ReadinessWords {
  switch (r.kind) {
    case "asleep": {
      const since = r.since === undefined ? undefined : sinceWords(r.since, now);
      return {
        status: since === undefined ? t`Asleep` : t`Asleep since ${since}`,
        tone: "away",
        title: t`${computer} is asleep`,
        line: t`Its sessions are kept here. Wake it and they carry on where they were.`,
        blocks: true,
        icon: sym("moon.zzz", "bedtime"),
      };
    }
    case "offline": {
      const since = r.since === undefined ? undefined : sinceWords(r.since, now);
      return {
        status: since === undefined ? t`Offline` : t`Offline since ${since}`,
        tone: "away",
        title: t`${computer} is offline`,
        line:
          since === undefined
            ? t`When it’s on and connected again, its sessions come back here.`
            : t`Last heard from ${since}. When it’s on and connected again, its sessions come back here.`,
        blocks: true,
        icon: sym("wifi.slash", "wifi_off"),
      };
    }
    case "no_answer":
      return {
        status: t`Not answering`,
        tone: "away",
        title: t`${computer} isn’t answering`,
        line: t`It’s connected but didn’t reply just now. Your Sylo keeps trying.`,
        blocks: true,
        icon: sym("hourglass", "hourglass_empty"),
      };
    case "remote_off":
      return {
        status: t`Turned off there`,
        tone: "attention",
        title: t`You turned Code off on ${computer}`,
        line: t`Its sessions stay closed until you turn Code back on in Sylo on ${computer}.`,
        blocks: true,
        icon: sym("desktopcomputer", "desktop_windows"),
      };
    case "update_sylo":
      return {
        status: t`Update Sylo`,
        tone: "attention",
        title: t`Sylo on ${computer} needs an update`,
        line: t`This version can’t work with Claude Code yet. Update Sylo on that computer, then check again.`,
        action: { label: t`Check again`, does: "look_again" },
        blocks: true,
        icon: sym("arrow.down.circle", "system_update"),
      };
    case "no_claude":
      return {
        status: t`No Claude Code`,
        tone: "attention",
        title: t`Claude Code isn’t on ${computer}`,
        line: t`Install Claude Code there. Its sessions show up here once it’s in.`,
        action: { label: t`How to install`, does: "install" },
        blocks: true,
        icon: sym("shippingbox", "package_2"),
      };
    case "needs_setup":
      return {
        status: t`Needs setup`,
        tone: "attention",
        title: t`Code needs one step on ${computer}`,
        line: t`Sylo couldn’t finish joining Claude Code there. Setting up again usually fixes it.`,
        action: { label: t`Set up again`, does: "look_again" },
        blocks: true,
        icon: sym("wrench", "build"),
      };
    case "signed_out":
      return {
        status: t`Signed out`,
        tone: "attention",
        title: t`Claude Code is signed out on ${computer}`,
        line: t`Sign in again there: open Terminal and run claude. Sylo never sees your login.`,
        action: { label: t`Copy command`, does: "copy" },
        blocks: true,
        icon: sym("person.crop.circle.badge.xmark", "no_accounts"),
      };
    case "no_login":
      return {
        status: t`Not signed in`,
        tone: "attention",
        title: t`Claude Code isn’t signed in on ${computer}`,
        line: t`Open Terminal there and run claude to sign in, or set up an API key. Sylo never sees your login or your key.`,
        action: { label: t`Copy command`, does: "copy" },
        blocks: true,
        icon: sym("person.crop.circle.badge.questionmark", "account_circle"),
      };
    case "out_of_credits":
      return {
        status: t`Out of credits`,
        tone: "attention",
        title: t`Claude Code is out of credits on ${computer}`,
        line: t`The API key there has no credit left. Add credit in the Claude Console, and sessions there carry on.`,
        blocks: true,
        icon: sym("creditcard", "credit_card"),
      };
    case "account":
      return {
        status: t`Account problem`,
        tone: "attention",
        title: t`Claude can’t use the account on ${computer}`,
        line: t`Claude Code says the account there needs a look: its plan or billing. Sessions wait until it’s sorted.`,
        blocks: true,
        icon: sym("exclamationmark.triangle", "warning"),
      };
    case "limit": {
      const until = r.until === undefined ? undefined : clock(r.until);
      return {
        status: until === undefined ? t`Usage limit` : t`Limit until ${until}`,
        tone: "wait",
        title: t`Claude Code hit its usage limit on ${computer}`,
        line:
          until === undefined
            ? t`You can still read its sessions. New work there waits until the limit resets.`
            : t`It resets at ${until}. You can still read its sessions; new work there waits until then.`,
        blocks: false,
        icon: sym("clock", "schedule"),
      };
    }
    case "needs_access":
      return {
        status: t`Needs access`,
        tone: "attention",
        title: t`Sylo needs Full Disk Access on ${computer}`,
        line: t`Sessions in Desktop, Documents and Downloads stay closed until you allow it. On ${computer}: System Settings > Privacy & Security > Full Disk Access, then turn on Sylo.`,
        blocks: false,
        icon: sym("lock", "lock"),
      };
    case "ready":
      return { status: undefined, tone: "none", title: "", line: "", blocks: false, icon: sym("desktopcomputer", "desktop_windows") };
  }
}

const HOST_KIND: Readonly<Record<Exclude<HostRemoteState, "limit" | "ready">, ReadinessKind>> = {
  remote_off: "remote_off",
  update_sylo: "update_sylo",
  no_claude: "no_claude",
  needs_setup: "needs_setup",
  signed_out: "signed_out",
  no_login: "no_login",
  out_of_credits: "out_of_credits",
  account: "account",
  needs_access: "needs_access",
};

/** What the computer said of itself, as a state, or none when it said it is ready. */
function fromHost(remote: HostRemote): Readiness | undefined {
  if (remote.state === "ready") return undefined;
  if (remote.state === "limit") {
    const at = remote.until === undefined ? Number.NaN : Date.parse(remote.until);
    return { kind: "limit", until: Number.isNaN(at) ? undefined : at };
  }
  return { kind: HOST_KIND[remote.state] } as Readiness;
}

/** How Sylo's setup on the computer stands, as a state: a look or a setup that has not answered says nothing. */
function fromSetup(standing: Standing | undefined): Readiness | undefined {
  switch (standing) {
    case "not_found":
      return { kind: "no_claude" };
    case "signed_out":
    case "unclear":
      return { kind: "signed_out" };
    case "no_server":
    case "stale":
    case "not_connecting":
      return { kind: "update_sylo" };
    case "not_set_up":
    case "failed":
    case "temporary":
      return { kind: "needs_setup" };
    default:
      return undefined;
  }
}

/**
 * The one state shown of a computer, from everything the app knows of it: the wire's words (`host.remote`, `away`, `since`), how Sylo's setup stands there, a session
 * that sits in a place macOS guards and `remoteOff` (the computer's own Off, read from its folder list by an older Sylo that sends no `remote`). The only reader of those.
 */
export function readinessOf(
  host: Pick<Host, "id" | "online" | "away" | "asleep" | "since" | "remote">,
  setup: Standing | undefined,
  sessions: readonly Pick<Session, "hostId" | "readable" | "access">[],
  remoteOff = false,
): Readiness {
  if (!host.online) return { kind: host.asleep === true ? "asleep" : "offline", since: host.since };
  if (host.away === "no_answer") return { kind: "no_answer" };
  const all: Readiness[] = [];
  const said = host.remote === undefined ? undefined : fromHost(host.remote);
  if (said) all.push(said);
  if (remoteOff) all.push({ kind: "remote_off" });
  const standing = fromSetup(setup);
  if (standing) all.push(standing);
  if (sessions.some((s) => s.hostId === host.id && s.readable === false && s.access !== undefined)) all.push({ kind: "needs_access" });
  return shownOf(all);
}

/** The computer's attention: something only the person can fix. */
export const needsPerson = (r: Readiness): boolean => readinessWords(r, "", 0).tone === "attention";

/** A session that another program on that computer is running now (the person's Terminal, the Claude app): read-only here, one writer at a time. */
export interface LiveElsewhere {
  /** The program the computer named, or none when it could not tell. */
  readonly program: ElsewhereProgram | undefined;
  /** The other run ended: the session can carry on here. */
  readonly ended: boolean;
}

/**
 * What a session's thread says of another program: it is running there now, or it was (`was`, the store's record of what the list showed of it) and has stopped.
 * Pure: the record is the Remote store's `elsewhere`, per session. `answered` is whether the host's own list names this session now (not a kept list, not a
 * list that could not be had, not a computer that is away): a session with no mark in a list that is not the host's answer is not "stopped", it is not known, and
 * says nothing (never "Continue here" for a moment before the computer's word comes).
 */
export function liveOf(session: Pick<Session, "elsewhere" | "deliver" | "release">, was: Elsewhere | undefined, answered: boolean): LiveElsewhere | undefined {
  // a session the computer reaches through its owner keeps its composer, running or ended: nothing to wait for and no copy to make; one its owner can release still
  // gets the card that moves it here
  if (session.deliver && session.release !== true) return undefined;
  if (session.elsewhere) return { program: session.elsewhere.program, ended: false };
  return answered && was ? { program: was.program, ended: true } : undefined;
}

export interface LiveWords {
  readonly title: string;
  readonly line: string;
  /** The one act the card offers on a session that still runs: "Move here" for one Sylo runs, "Copy to a new session" for any other, where the connection can. None once it stopped. */
  readonly action?: string;
  /** The act is a move (a session of another program of Sylo, which ends there), not a copy: its press asks how, with the tasks still running there. */
  readonly moves?: true;
  /** Under the act: the other way on, which needs nothing. */
  readonly or?: string;
}

/** The card over the composer of a session another program writes: a move where the owner can hand it over, else that it carries on here once it stops there. */
export function liveElsewhereWords(live: LiveElsewhere, computer: string, moves = false): LiveWords {
  const program = programWords(live.program);
  if (live.ended) return { title: t`It stopped in ${program} on ${computer}`, line: t`It carries on here, where it left off.` };
  const title = t`Running in ${program} on ${computer}`;
  // a program of Sylo's own can hand the session over: it ends there and goes on here as the same session, not a second one
  if (moves && live.program === "rs") return { title, line: t`Move it here to carry on in this app. It stops there.`, action: t`Move here`, moves: true };
  return { title, line: t`Stop it there to carry on here. You can read along meanwhile.` };
}

/** The sheet a move asks with: how many tasks still run there, and what each choice does. */
export interface MoveWords {
  readonly title: string;
  readonly line: string;
  readonly now: string;
  readonly later: string;
  readonly cancel: string;
}

/** What the move's sheet says, with `tasks` running there (the turn it is in the middle of counts as none): the primary move ends them and restarts them here. */
export function moveWords(tasks: number, queued: boolean): MoveWords {
  const count = plural(tasks, { one: "# task still running there", other: "# tasks still running there" });
  return {
    title: tasks === 0 ? t`It’s working there now` : count,
    line: t`Move now, and they restart here. Or move when they finish.`,
    now: t`Move now`,
    later: queued ? t`Waiting for them to finish` : t`Move when they finish`,
    cancel: t`Cancel the move`,
  };
}

/** The strip of what needs the person: only with every computer shown and more than one linked, so one chosen computer never says it twice. */
export function showsStrip(picked: string, all: string, linked: number): boolean {
  return picked === all && linked > 1;
}
