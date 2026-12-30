// The hooks a pairing screen uses: `useJoinPairing` on a new phone joining the account, `useApprovePairing` on a phone signed in adding one.
// Each makes its core once for the screen's life (joiner.ts, approver.ts), reading the session's latest sources at each step, so a sign-in
// or a renewed token mid-pairing never starts it over; it hands the screen what to show and what to call, and the screen decides nothing.
// Both start from a code a link handed over (handoff.ts) when one waits, as the side that types it.
//
//   const pairing = useSession((s) => s.pairing);
//   const join = useJoinPairing(pairing);          // join.show() / join.type(); join.code, join.secondsLeft, join.step …
//   const add = useApprovePairing(pairing);        // add.show() / add.type(); add.asking, add.words, add.approve(), add.decline() …
//
// What each gives:
// - `step`: where it stands (joiner.ts `JoinStep`, approver.ts `ApproveStep`); `role`: "show" or "type" once chosen; `isAvailable`: whether
//   this device can take this side now (the approving side needs this device on the person's account).
// - `code`, `link`, `secondsLeft`: the code shown as `K7MPQ-9WX4J`, the pairing link a QR holds (where this build has a link host), and the
//   whole seconds until a new code replaces it, ticking each second while one is shown.
// - `typed`, `typedProblem`, `setTyped(text)`, `submit()`: the code being typed, the sentence for one that doesn't read (said only once the
//   person is done or 10 characters are in), and the person saying they're done.
// - `ended`: why it ended, `{ code, line }`, the line to show as it is; `retry()` starts a new pairing in the same role.
// - `takeHanded()`: goes on with a code the app's own scanner handed over while the screen is open (link.ts `scanned`), as a linked code.
// - The approving side's `asking` (`{ kind, label, place }`) and `words` (askingWords: the title, what is joining, what it says it is, where
//   our servers saw it, the warning), `problem` (a line while the sheet stays up after a check that didn't sign), `approve()`, `decline()`.
//   For a web login (`asking.kind` "browser", a code the browser shows), `words` are webAskingWords, with `lengths` and `ending`, and
//   `length` is the one picked, "mine" until `choose("shared")`. The Chrome extension (`asking.hands`) gets handsAskingWords, which have no
//   lengths: its grant stays until the person ends it. A browser's own side is use-browser-join.ts's.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Credential } from "../auth/credentials.ts";
import type { FetchFn } from "../device/enroll.ts";
import { devicesRoutes } from "../devices/backend.ts";
import type { LineReader, TakenLine } from "../people/own-line.ts";
import { ApproveCore, type ApproveSnapshot } from "./approver.ts";
import { type Answered, type ApproverBackend, approverBackend, type JoinerBackend, joinerBackend } from "./backend.ts";
import type { PairingDevices, WebLength } from "./devices.ts";
import { guestMarks } from "./guest-mark.ts";
import { typeHandedCode } from "./handoff.ts";
import type { AskAnswer } from "./join-notice.ts";
import { JoinCore, type JoinSnapshot } from "./joiner.ts";
import { deviceLabel } from "./label.ts";
import { trackApprover } from "./open-approvers.ts";
import { type AskingWords, askingWords, type HandsAskingWords, handsAskingWords, type WebAskingWords, webAskingWords, webDeviceAskingWords } from "./words.ts";

/** What pairing needs from the session (session/SessionBridge.tsx publishes it): this device's seams, the build's addresses, the sign-in. */
export interface PairingSources {
  readonly devices: PairingDevices;
  readonly apiOrigin: string;
  readonly edgeOrigin: string;
  /** The build's link host, for a QR's link; none on a local build. */
  readonly linkHost?: string;
  /** The person's backend token, while they are signed in to the account this device is on: approving needs it. */
  readonly backendToken?: () => Promise<string>;
  /** The person's edge token, while they are signed in to the account this device is on: marking a browser's login a guest's needs it (guest-mark.ts). */
  readonly edgeToken?: () => Promise<string>;
  /** Signs in with the session a joining phone claimed, the offer of recovery words counting as answered. */
  readonly signIn: (credential: Credential) => void;
  /** The user this device signed in as, while it is signed in: a joining device refuses a session for anyone else. */
  readonly signedInAs?: string;
  /**
   * Asks the account's listed devices to look (the join notice, join-notice.ts), while this device is signed in to an account it isn't on
   * yet: a joining device calls it once, as its first code shows.
   */
  readonly askDevices?: () => Promise<AskAnswer>;
  readonly fetch?: FetchFn;
  /** Told when an approval changed the account's devices or web logins, with the new one's id: the device list reads at once. */
  readonly changed?: (id: string) => void;
  /** Takes the account's served line before an approval is signed, where the build reads one (`RELEASE.peers`). */
  readonly takeLine?: (device: LineReader) => Promise<TakenLine>;
}

/** Where to start: showing this device's code, typing the other's, or nothing until the screen says. */
export type PairingStart = "show" | "type" | undefined;

interface Common {
  /** Whole seconds until the code shown stops working and a new one replaces it; undefined while none is shown. */
  readonly secondsLeft: number | undefined;
  readonly isAvailable: boolean;
  show(): void;
  type(): void;
  setTyped(text: string): void;
  submit(): void;
  retry(): void;
  /** Goes on with the code the app's own scanner handed over (handoff.ts) while the screen was open, as the side that types it. */
  takeHanded(): void;
}

export type JoinPairingState = JoinSnapshot & Common;

export type ApprovePairingState = ApproveSnapshot &
  Common & {
    /** The sheet's words, written here from what is asking, while it asks: a web login's with its lengths. */
    readonly words?: AskingWords | WebAskingWords | HandsAskingWords;
    approve(): void;
    decline(): void;
    /** How long the web login asking lasts, picked before approving. */
    choose(length: WebLength): void;
    /** Full access or Code only for the browser asking, where the deployment offers guests. */
    chooseAccess?(access: "full" | "guest"): void;
    /** The name typed for the computer a web login is for. */
    nameComputer(text: string): void;
    /** Back to the first page from a code on show or the field, before anything asked (ApproveCore.stop). */
    stop(): void;
    /** Whether the browser asking gets the person's chats too, where the sheet offers it (`talk` in the snapshot). */
    chooseTalk?(on: boolean): void;
  };

const IDLE_JOIN: JoinSnapshot = Object.freeze({ step: "idle", typed: "" });
const IDLE_APPROVE: ApproveSnapshot = Object.freeze({ step: "idle", typed: "" });
/** What a route answers while this build has nothing to pair with: no backend, or no session for the approving side. */
const UNAVAILABLE: Promise<Answered<never>> = Promise.resolve({ ok: false, code: "no_device" });

/** The latest value, read when a core's step needs it rather than when the core was made. */
export function useLatest<T>(value: T): { readonly current: T } {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

/** The whole seconds left until `expires`, ticking each second while there is one. */
export function useSecondsLeft(expires: number | undefined): number | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (expires === undefined) {
      return;
    }
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [expires]);
  return expires === undefined ? undefined : Math.max(0, Math.ceil((expires - now) / 1000));
}

/** Starts a core where the screen said, or as the side that types a code a link handed over; disposes of it when the screen goes. */
function useStarted(core: JoinCore | ApproveCore, start: PairingStart): void {
  useEffect(() => {
    const isHanded = typeHandedCode(core);
    if (!isHanded && start === "show") {
      core.show();
    } else if (!isHanded && start === "type") {
      core.type();
    }
    return () => core.dispose();
  }, [core, start]);
}

/** A joiner's routes at the latest sources' addresses. */
function joinerRoutes(latest: { readonly current: PairingSources | undefined }): JoinerBackend {
  const routes = (): JoinerBackend | undefined => {
    const sources = latest.current;
    return sources === undefined
      ? undefined
      : joinerBackend({ apiOrigin: sources.apiOrigin, edgeOrigin: sources.edgeOrigin, ...(sources.fetch === undefined ? {} : { fetch: sources.fetch }) });
  };
  return {
    post: (made) => routes()?.post(made) ?? UNAVAILABLE,
    find: (lookup) => routes()?.find(lookup) ?? UNAVAILABLE,
    offer: (pairing, body) => routes()?.offer(pairing, body) ?? UNAVAILABLE,
    poll: (pairing, ticket) => routes()?.poll(pairing, ticket) ?? UNAVAILABLE,
    place: () => routes()?.place() ?? UNAVAILABLE,
    chain: (token) => routes()?.chain(token) ?? UNAVAILABLE,
    postHead: (token, head) => routes()?.postHead(token, head) ?? UNAVAILABLE,
    register: (token, device, platform, prove, core) => routes()?.register(token, device, platform, prove, core) ?? UNAVAILABLE,
  };
}

/** An approver's routes with the latest sources' addresses and the person's backend token. */
function approverRoutes(latest: { readonly current: PairingSources | undefined }): ApproverBackend {
  const routes = (): ApproverBackend | undefined => {
    const sources = latest.current;
    const backendToken = sources?.backendToken;
    return sources === undefined || backendToken === undefined
      ? undefined
      : approverBackend({ apiOrigin: sources.apiOrigin, backendToken, ...(sources.fetch === undefined ? {} : { fetch: sources.fetch }) });
  };
  return {
    post: (made, prove) => routes()?.post(made, prove) ?? UNAVAILABLE,
    find: (lookup) => routes()?.find(lookup) ?? UNAVAILABLE,
    answer: (pairing, share, prove) => routes()?.answer(pairing, share, prove) ?? UNAVAILABLE,
    get: (pairing) => routes()?.get(pairing) ?? UNAVAILABLE,
    chain: () => routes()?.chain() ?? UNAVAILABLE,
    postHead: (head) => routes()?.postHead(head) ?? Promise.resolve("failed"),
    postHeadOnLine: (head, line) => routes()?.postHeadOnLine?.(head, line) ?? Promise.resolve("network"),
    changeset: (changes, prove) => routes()?.changeset(changes, prove) ?? Promise.resolve({ ok: false, code: "no_device" }),
    approve: (pairing, body, prove) => routes()?.approve(pairing, body, prove) ?? UNAVAILABLE,
    decline: (pairing, prove) => routes()?.decline(pairing, prove) ?? UNAVAILABLE,
    deposit: (intent, deposit, prove) => routes()?.deposit(intent, deposit, prove) ?? UNAVAILABLE,
  };
}

/** A new phone joining through one signed in: one core for the screen's life. */
export function useJoinPairing(sources: PairingSources | undefined, start?: PairingStart): JoinPairingState {
  const latest = useLatest(sources);
  const [core] = useState(
    () =>
      new JoinCore({
        device: async () => latest.current?.devices.joiner(),
        backend: joinerRoutes(latest),
        label: deviceLabel,
        platform: () => latest.current?.devices.platform ?? "web",
        keep: async (joining) => {
          const devices = latest.current?.devices;
          if (devices === undefined) {
            throw new Error("no device to keep the join with");
          }
          await devices.joined(joining);
        },
        signIn: (session) => latest.current?.signIn({ kind: "session", session: session.session, user: session.user }),
        signedInAs: () => latest.current?.signedInAs,
        linkHost: () => latest.current?.linkHost,
        ask: () => latest.current?.askDevices?.(),
      }),
  );
  useStarted(core, start);
  const snapshot = useSyncExternalStore(core.subscribe, core.getSnapshot, () => IDLE_JOIN);
  const secondsLeft = useSecondsLeft(snapshot.expires);
  return {
    ...snapshot,
    secondsLeft,
    isAvailable: sources !== undefined,
    show: () => core.show(),
    type: () => core.type(),
    setTyped: (text) => core.setTyped(text),
    submit: () => core.submit(),
    retry: () => core.retry(),
    takeHanded: () => void typeHandedCode(core),
  };
}

/** A phone signed in adding a device: one core for the screen's life, available while this device is on the person's account. */
export function useApprovePairing(sources: PairingSources | undefined, start?: PairingStart): ApprovePairingState {
  const latest = useLatest(sources);
  const [core] = useState(
    () =>
      new ApproveCore({
        device: async () => {
          const backendToken = latest.current?.backendToken;
          return backendToken === undefined ? undefined : latest.current?.devices.approver(backendToken);
        },
        backend: approverRoutes(latest),
        linkHost: () => latest.current?.linkHost,
        guests: {
          available: () => {
            const live = latest.current;
            return live?.edgeToken === undefined ? Promise.resolve(false) : guestMarks(live.edgeOrigin, live.edgeToken, live.fetch).available();
          },
          mark: (grant, label) => {
            const live = latest.current;
            return live?.edgeToken === undefined ? Promise.resolve(false) : guestMarks(live.edgeOrigin, live.edgeToken, live.fetch).mark(grant, label);
          },
        },
        changed: (id) => latest.current?.changed?.(id),
        takeLine: (device) => latest.current?.takeLine?.(device),
        talkWraps: () => {
          const live = latest.current;
          return live?.backendToken === undefined ? undefined : live.devices.talkWraps?.(live.backendToken);
        },
        wrapRoutes: () => {
          const live = latest.current;
          const backendToken = live?.backendToken;
          return live === undefined || backendToken === undefined
            ? undefined
            : devicesRoutes({
                origin: live.apiOrigin,
                backendToken,
                edgeOrigin: live.edgeOrigin,
                ...(live.fetch === undefined ? {} : { fetch: live.fetch }),
              });
        },
      }),
  );
  useStarted(core, start);
  const snapshot = useSyncExternalStore(core.subscribe, core.getSnapshot, () => IDLE_APPROVE);
  const secondsLeft = useSecondsLeft(snapshot.expires);
  // while this screen is open, a code the extension hands the app by itself goes to it, or waits if a sheet is up (open-approvers.ts)
  const step = useLatest(snapshot.step);
  const typed = useLatest(snapshot.typed);
  useEffect(
    () =>
      trackApprover({
        step: () => step.current,
        isTyping: () => step.current === "typing" && typed.current.trim() !== "",
        takeHanded: () => void typeHandedCode(core),
      }),
    [core, step, typed],
  );
  const { asking } = snapshot;
  const words = useMemo(() => {
    if (asking === undefined) {
      return undefined;
    }
    if (asking.kind === "browser") {
      return asking.hands === true
        ? handsAskingWords(asking.label, asking.place, asking.onThisComputer === true, asking.lasting === true)
        : webAskingWords(asking.label, asking.place);
    }
    return asking.web === undefined ? askingWords(asking.label, asking.place) : webDeviceAskingWords(asking.label, asking.place, asking.web);
  }, [asking]);
  return {
    ...snapshot,
    secondsLeft,
    isAvailable: sources?.backendToken !== undefined,
    ...(words === undefined ? {} : { words }),
    show: () => core.show(),
    type: () => core.type(),
    setTyped: (text) => core.setTyped(text),
    submit: () => core.submit(),
    retry: () => core.retry(),
    takeHanded: () => void typeHandedCode(core),
    approve: () => core.approve(),
    decline: () => core.decline(),
    stop: () => core.stop(),
    choose: (length) => core.choose(length),
    chooseAccess: (access) => core.chooseAccess(access),
    nameComputer: (text) => core.nameComputer(text),
    chooseTalk: (on) => core.chooseTalk(on),
  };
}
