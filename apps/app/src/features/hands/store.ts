/**
 * This Mac's hands, as the page sees them: the bridge to the desktop app's native host (src/core/desktop), the status it last gave, and the
 * one request the page has out. The page shows what the host says and nothing it assumed: every request is followed by a fresh read.
 *
 *   const state = useHands((s) => s.state);           // undefined: not read yet · null: no hands in this window
 *   const answer = await ask("folders", () => hands.choose("folder"));
 *
 * `HANDS_HERE` is the build's and the window's part of the gate (release.ts `computerUse`, the desktop app's window); the Mac's own part
 * is `state`: a phone, a browser tab, Windows, Linux and a Mac whose host couldn't start have none.
 *
 * Beside the status, this Mac keeps three small things of its own (MMKV; localStorage in the window), never anything a person wrote: the answer
 * to setup's first page (asked by itself once, after sign-in), the page setup is on (so a quit and reopen, which macOS asks for after Screen
 * Recording or Full Disk Access, comes back to it), and what it last read of macOS's permissions, so one turned off is told once (notices.ts),
 * across a relaunch too.
 */
import { create } from "zustand";

import type { Credential } from "@/core/auth/credentials";
import { relaunchApp, setAppStandIn } from "@/core/desktop/app";
import { windowHands } from "@/core/desktop/hands";
import type { Answer, Hands, HandsState, Invoke, TokenWhy } from "@/core/desktop/hands-commands";
import { type HandsLink, startHandsLink } from "@/core/desktop/hands-link";
import { noteMachine } from "@/core/desktop/this-machine";
import { watchHostFollowed } from "@/core/device/host-followed";
import { DESKTOP } from "@/nav/desktop";
import { RELEASE } from "@/release";
import { useSession } from "@/session/session";
import { kv } from "@/state/storage";
import { followMove } from "./follow-move";
import { HERE_PLATFORM } from "./here";
import { setSessionForgetter } from "./host-session";
import { type FirstRunAnswer, isFirstRunAnswer } from "./macState";
import type { Draft } from "./model";
import { LOOK_AT, missingKey, NO_MEMO, type Notice, type NoticeMemo, notice, stillShown, WATCHED } from "./notices";
import { parseProgress, type SetupProgress } from "./setup-progress";

/** Whether this build, in this window, may have Computer use at all. */
export const HANDS_HERE: boolean = RELEASE.computerUse && DESKTOP;

// Dev: a page served without the desktop app (a headless look at the window) talks to a made-up Mac. Never in a release build, and never
// where the window has a host of its own.
const dev = __DEV__ && DESKTOP ? (require("./devBridge") as typeof import("./devBridge")) : undefined;
const standIn: Invoke | undefined = dev?.devInvoke;

const windowed = windowHands(HANDS_HERE, standIn);

/**
 * Every unlink this page makes (the person's own in Settings, the sign-out's `leave()`, and `followMove` letting go of a link your Sylo no
 * longer lists) first writes when it happened. `followMove`'s recovery of a link a device change forgot never runs for a Mac the person
 * unlinked since the move began, however it was unlinked.
 */
export const hands: Hands = {
  ...windowed,
  unlink: () => {
    noteLeft(Date.now());
    return windowed.unlink();
  },
};
/** The app's own commands, which every build's desktop window has, Computer use or not: Open at login is one (Settings turns it off in any build). */
const appHands = windowHands(DESKTOP, standIn);
setAppStandIn(standIn);

type HandsStore = {
  /** What the Mac last said. undefined: not asked yet. null: this window has no hands. */
  state: HandsState | null | undefined;
  /** The control whose request is out. The Mac holds one confirmation at a time, so the page sends one request at a time. */
  busy: string | null;
  /** The person's choice on a control while the Mac decides; gone as soon as it answers. */
  draft: Draft | null;
  /** What to say beside a control after the Mac's answer. */
  note: { at: string; text: string } | null;
  /** The folder whose page is open (never in the address: a folder's name is the person's). */
  open: { kind: "folder"; id: string } | null;
  /** The macOS permissions this page asked for since it loaded: macOS shows its prompt once, so their rows then point at System Settings. */
  asked: readonly string[];
  /** Whether the app opens at login. undefined: not asked yet. null: it can't here (outside Sylo.app). */
  login: boolean | null | undefined;
  /** The value the person turned it to, while the Mac decides. */
  loginDraft: boolean | null;
  /** The value the person turned keeping the Mac awake to, while the Mac decides. */
  awakeDraft: boolean | null;
  /** The value the person turned Remote on this Mac to, while the Mac decides. */
  remoteDraft: boolean | null;
  /** Permissions found missing and not yet put away, newest first: Computer use shows the first as a banner. */
  notices: readonly Notice[];
  /** Where setup stands on this Mac: a page it was left on, or finished; undefined before it began. */
  setup: SetupProgress | undefined;
  /** Why the Mac turned the session's token away at the last Set up, until it links or the app closes. */
  linkWhy: TokenWhy | null;
};

export const useHands = create<HandsStore>()(() => ({
  state: undefined,
  busy: null,
  draft: null,
  note: null,
  open: null,
  asked: dev?.devAsked ?? [],
  login: undefined,
  loginDraft: null,
  awakeDraft: null,
  remoteDraft: null,
  notices: [],
  setup: undefined,
  linkWhy: null,
}));

// This Mac's own memory. Storage that throws (a full or blocked localStorage) costs only the memory, never the page.
function readKept(key: string): unknown {
  try {
    const text = kv.getString(key);
    return text === undefined ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

function keep(key: string, value: unknown): void {
  try {
    kv.set(key, JSON.stringify(value));
  } catch {
    // kept for this run only
  }
}

const LEFT_AT_KEY = "sylo.hands.leftAt";

function noteLeft(at: number): void {
  keep(LEFT_AT_KEY, at);
}

/** When the person last unlinked this Mac here, or undefined: never, or a time that isn't one. */
export function leftAt(): number | undefined {
  const kept = readKept(LEFT_AT_KEY);
  return typeof kept === "number" && Number.isSafeInteger(kept) && kept >= 0 ? kept : undefined;
}

const FIRST_RUN_KEY = "sylo.hands.first-run";
const NOTICES_KEY = "sylo.hands.notices";
const SETUP_KEY = "sylo.hands.setup";

/** The answer to setup's first page on this Mac, or undefined: never answered here. */
export function firstRunAnswer(): FirstRunAnswer | undefined {
  const kept = readKept(FIRST_RUN_KEY);
  return isFirstRunAnswer(kept) ? kept : undefined;
}

/** Setup's first page was answered: it isn't offered by itself again on this Mac. */
export function answerFirstRun(answer: FirstRunAnswer): void {
  keep(FIRST_RUN_KEY, answer);
}

/** Where setup stands on this Mac, as last kept. */
export function setupProgress(): SetupProgress | undefined {
  return parseProgress(readKept(SETUP_KEY));
}

/** Keeps the page setup is on (or that it finished), or forgets it for a start over; the sidebar's row follows. */
export function keepSetupProgress(progress: SetupProgress | undefined): void {
  if (progress === undefined) {
    try {
      kv.remove(SETUP_KEY);
    } catch {
      // kept for this run only
    }
  } else keep(SETUP_KEY, progress);
  useHands.setState({ setup: progress });
}

function readMemo(): NoticeMemo {
  const kept = readKept(NOTICES_KEY);
  if (typeof kept !== "object" || kept === null) return NO_MEMO;
  const { seen, lastSeq, told } = kept as Record<string, unknown>;
  const seenOk = typeof seen === "object" && seen !== null ? (seen as Record<string, unknown>) : {};
  return {
    seen: Object.fromEntries(WATCHED.filter((kind) => typeof seenOk[kind] === "boolean").map((kind) => [kind, seenOk[kind]])),
    lastSeq: typeof lastSeq === "number" && Number.isSafeInteger(lastSeq) ? lastSeq : undefined,
    told: Array.isArray(told) ? told.filter((key): key is string => typeof key === "string").slice(0, 32) : [],
  };
}

// dev: a seeded Mac starts from nothing remembered, so its state is what the address says
if (dev?.devSeed !== undefined) {
  try {
    kv.remove(NOTICES_KEY);
    // `&keep=1` is a reopened app: the page it was left on is kept, as it is on a real Mac
    if (typeof location === "undefined" || new URLSearchParams(location.search).get("keep") !== "1") kv.remove(SETUP_KEY);
    if (dev.devSeed === "welcome") kv.remove(FIRST_RUN_KEY);
  } catch {
    // nothing to forget
  }
}

let memo: NoticeMemo = HANDS_HERE ? readMemo() : NO_MEMO;
let watching: Promise<void> = Promise.resolve();
let watchedVersion: number | undefined;

/**
 * After each status read: what went missing since the last, from the status and the log's newest entries (read only when the status moved,
 * since a step your Sylo started or ended moves it). One at a time, in order, so a slow log read never tells anything twice.
 */
function watch(state: HandsState): void {
  watching = watching.then(async () => {
    const moved = state.version !== watchedVersion;
    watchedVersion = state.version;
    const log = moved ? await hands.activity(LOOK_AT) : undefined;
    const step = notice(memo, state, log?.ok ? log.entries : undefined);
    memo = step.memo;
    keep(NOTICES_KEY, memo);
    const now = useHands.getState().state ?? state;
    const fresh = new Set(step.tell.map((one) => missingKey(one.missing)));
    const older = useHands.getState().notices.filter((one) => !fresh.has(missingKey(one.missing)));
    useHands.setState({ notices: stillShown([...step.tell, ...older], now) });
  });
  watching = watching.catch(() => undefined);
}

/** Puts the banner away. What it named stays quiet until it's back on (the row still says so meanwhile). */
export function dismissNotice(): void {
  useHands.setState((s) => ({ notices: s.notices.slice(1) }));
}

/**
 * Reopens Sylo, so macOS applies a grant it reads only at launch. When it works the page goes with the app, so this settles only when it
 * couldn't (outside Sylo.app, or a host that refused): false, and the page says to quit and open Sylo again.
 */
export async function reopenSylo(): Promise<boolean> {
  return (await relaunchApp()).ok;
}

let link: HandsLink | undefined;

/** Whose session a credential is: the account's, one name for every dev token (which names nobody), or nobody's. */
function whose(credential: Credential | undefined): string | undefined {
  return credential?.kind === "session" ? credential.user : credential?.kind;
}

// A Mac stays linked to the Sylo it was linked to, and its own connection outlives the page's session. So when that person signs out here,
// or someone else signs in, the page unlinks it: that only takes away, and linking again is asked on the Mac. `hands.unlink` writes
// `leftAt` first (above), so a Mac the person left is never linked again by `followMove`'s recovery.
async function leave(): Promise<void> {
  if (useHands.getState().state === null) return;
  await hands.unlink();
  await refreshHands();
}

/**
 * A rotation on another device signed this computer out (client protocol, rule 258): its host's link was made under the identity the
 * rotation replaced, and is let go at once, before the keys are, as a sign-out lets it go. Your Sylo ended that link already when it
 * pinned the head; this is the computer's own side of it, so nothing here waits to be refused. Asked more than once, it changes nothing more.
 * The erase waits a few seconds for it and no longer (core/devices/devices-core.ts), so a host that doesn't answer holds nothing up.
 */
export async function leaveSignedOut(): Promise<void> {
  // A launch that meets the rotation before the host's state was first read reads it now: without it there is no link known to let go.
  if (useHands.getState().state === null) {
    await refreshHands().catch(() => undefined);
  }
  await leave();
}

// The hosts your Sylo listed this session, or undefined until it did: the chat has synced, so the list is its own and not the empty one a
// chat that never connected holds. `followMove` takes the absence of a host from a list like this one alone.
function receivedHosts() {
  const snapshot = useSession.getState().chat?.getSnapshot();
  return snapshot?.isSynced === true ? snapshot.hosts : undefined;
}

// What takes this Mac's link through a device's move (follow-move.ts) looks again whenever the host's state, the chat's hosts list or the
// device changes. An unlinked Mac is handed a token only by the person's own act in setup (hands-link.web.ts); its one exception is here:
// when a device's move has already cost the Mac its link, the host links again for its own computer and account on `followMove`'s word
// (`hands_relink` with the computer's id), never asking, never another account, and never after the person unlinked since the move began.
function startFollowing(): void {
  const follow = followMove({
    hands,
    token: () => useSession.getState().edgeToken,
    device: () => useSession.getState().hostDevice,
    hosts: receivedHosts,
    forgetHost: (hostId) => useSession.getState().chat?.forgetHost(hostId),
    leftAt,
    refresh: refreshHands,
    platform: HERE_PLATFORM,
  });
  watchHostFollowed(follow.followed);
  const look = (): void => {
    const state = useHands.getState().state;
    if (state !== undefined) void follow.check(state ?? undefined);
  };
  let unwatchChat: (() => void) | undefined;
  let hostsWere: unknown;
  let syncedWas = false;
  const watchChat = (chat: ReturnType<typeof useSession.getState>["chat"]): void => {
    unwatchChat?.();
    unwatchChat = chat?.subscribe(() => {
      const snapshot = chat.getSnapshot();
      if (snapshot.hosts !== hostsWere || snapshot.isSynced !== syncedWas) {
        hostsWere = snapshot.hosts;
        syncedWas = snapshot.isSynced;
        look();
      }
    });
  };
  watchChat(useSession.getState().chat);
  useSession.subscribe((now, before) => {
    if (now.chat !== before.chat) {
      hostsWere = undefined;
      syncedWas = false;
      watchChat(now.chat);
      look();
    } else if (now.hostDevice !== before.hostDevice) {
      look();
    }
  });
  useHands.subscribe((now, before) => {
    if (now.state !== before.state) look();
  });
}

// The computer's id the device's own record already says (client protocol rule 825), so the record is written once, not on every status.
let machineTold: string | undefined;

/**
 * Tells this device's own record which computer it is, once the Mac says (after it is linked): the devices list then shows this device and the
 * Mac's Chrome extensions as one entry. Tried again on the next status while the record could not be written yet.
 */
function tellMachine(state: HandsState): void {
  const machine = state.linked ? state.machine : undefined;
  // The chat says which computer this is in its `hello` too (client protocol rule 824), so a turn knows which Mac "this computer" is.
  noteMachine(machine);
  const devices = useSession.getState().devices;
  if (machine === undefined || machine === machineTold || devices === undefined) return;
  devices
    .reportMachine(machine)
    .then((done) => {
      if (done) machineTold = machine;
    })
    .catch(() => undefined);
}

/** Whether two statuses of the Mac say the same: the host repeats its status on every read, and a repeat is not a change. */
export function sameHandsState(a: HandsState | null | undefined, b: HandsState | null | undefined): boolean {
  return a === b || (a != null && b != null && JSON.stringify(a) === JSON.stringify(b));
}

/** Shows the Mac's status, unless the store already holds it: every reader of the store would draw again for a status it has. */
export function setHandsState(state: HandsState | null): void {
  useHands.setState((held) => (sameHandsState(held.state, state) ? held : { state }));
}

/**
 * Starts reading this Mac's status, once: from then on the store follows the host, and it is read again whenever the window comes back to the
 * front (a grant made in System Settings shows the moment the person returns, not a second later). Does nothing where there can be no hands.
 */
export function startHands(): void {
  if (!HANDS_HERE || link) return;
  useHands.setState({ setup: setupProgress() });
  if (typeof window !== "undefined" && typeof document !== "undefined") {
    const again = () => {
      if (document.visibilityState !== "hidden") void refreshHands();
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
  }
  setSessionForgetter(() => hands.forgetSession());
  link = startHandsLink({
    hands,
    token: () => useSession.getState().edgeToken,
    device: () => useSession.getState().hostDevice,
    session: () => {
      const credential = useSession.getState().credential;
      return credential?.kind === "session" ? credential.session : undefined;
    },
    onToken: (ready) =>
      useSession.subscribe((now, before) => {
        if (now.edgeToken !== undefined && now.edgeToken !== before.edgeToken) ready();
      }),
    onState: (state) => {
      setHandsState(state ?? null);
      if (state) {
        watch(state);
        tellMachine(state);
      }
    },
  });
  useSession.subscribe((now, before) => {
    const was = whose(before.credential);
    if (was !== undefined && was !== whose(now.credential)) void leave();
  });
  startFollowing();
}

/** Reads the Mac's status again now. */
export async function refreshHands(): Promise<void> {
  if (link) await link.refresh();
}

/**
 * One request to the Mac from the control `at`, then a fresh read: what shows afterwards is what the Mac says, whatever it answered. While a
 * request is out no other is sent (null comes back for a second one).
 */
export async function ask<T>(at: string, send: () => Promise<Answer<T>>, draft: Draft | null = null): Promise<Answer<T> | null> {
  if (useHands.getState().busy !== null) return null;
  useHands.setState({ busy: at, draft, note: null });
  try {
    const answer = await send();
    await refreshHands();
    return answer;
  } finally {
    useHands.setState({ busy: null, draft: null });
  }
}

/** Pause, whatever else is out: it only takes away and the Mac applies it at once, so no other request of the page's holds it back. */
export async function pauseNow(): Promise<Answer<{ readonly saved: boolean }>> {
  const answer = await hands.pause(true);
  await refreshHands();
  return answer;
}

/** Setup's own act: hands the Mac the session's token once, so the Mac links to the account it is signed in to (and to no other), asking nothing. */
export async function linkThisMac(): Promise<Answer | null> {
  const mine = link;
  if (!mine) return null;
  const answer = await ask("link", () =>
    dev?.devRefusal ? Promise.resolve<Answer>({ ok: false, code: "invalid", why: dev.devRefusal as TokenWhy }) : mine.link(),
  );
  if (answer) useHands.setState({ linkWhy: answer.ok ? null : (answer.why ?? null) });
  return answer;
}

/** Reads again whether the app opens at login. */
export async function readLoginItem(): Promise<void> {
  if (!DESKTOP) return;
  useHands.setState({ login: (await appHands.loginItem()) ?? null });
}

/** Opens the app at login, or stops: both apply at once. What shows after is what the Mac says. */
export async function setLoginItem(enabled: boolean): Promise<Answer<{ readonly enabled: boolean }> | null> {
  useHands.setState({ loginDraft: enabled });
  try {
    return await ask("login", () => appHands.setLoginItem(enabled));
  } finally {
    await readLoginItem();
    useHands.setState({ loginDraft: null });
  }
}

/** Keeps the Mac awake while it's plugged in, or stops: both apply at once, as the person's own press. */
export async function setKeepAwake(enabled: boolean): Promise<Answer<{ readonly enabled: boolean }> | null> {
  useHands.setState({ awakeDraft: enabled });
  try {
    return await ask("awake", () => hands.setKeepAwake(enabled));
  } finally {
    useHands.setState({ awakeDraft: null });
  }
}

/**
 * Turns Remote on this Mac on or off. Off applies at once; on is answered only after the Mac's own confirmation, and may come back declined. `null`
 * when another request is out. What shows afterwards is what the Mac says.
 */
export async function setRemote(on: boolean): Promise<Answer<{ readonly saved: boolean }> | null> {
  useHands.setState({ remoteDraft: on });
  try {
    return await ask("remote", () => hands.setRemote(on));
  } finally {
    useHands.setState({ remoteDraft: null });
  }
}

/** Turns "Start Code sessions from Slack" on this Mac on or off: off at once, on only after the Mac's own confirmation. `null` when another request is out. */
export async function setSlackCode(on: boolean): Promise<Answer<{ readonly saved: boolean }> | null> {
  return await ask("slackCode", () => hands.setSlackCode(on));
}

export function say(at: string, text: string | undefined): void {
  useHands.setState({ note: text ? { at, text } : null });
}
