// The signed-in onboarding walked from first launch to Chat, through the app's own route decisions: the onboarding store (persisted, and
// read back on each launch), the session's phases, the walk (path.ts) and the moves the session's pages make. What src/core and the screens
// do is stood in for the way the other tests do: the backend and your Sylo are an account, the Keychain and the app's storage are a device,
// and each screen does what its route file does. Sign-in, Keys, the Emergency Kit and Join run their real flows (signin/flow.ts,
// keys/flow.ts, kit/flow.ts, join/flow.ts) on those stand-ins, as their routes run them. src/core's report of the device being made
// (core/device/making.ts) is told by the stand-in core where the real one tells it (a device starting the account, joining it, or failing
// to enrol) and heard as SessionBridge hears it. Autonomy, the last step, runs its real flow (autonomy/flow.ts) on the real level's holder
// (features/autonomy/live.ts) over a pretend chat that keeps the level on the account, as your Sylo does. A later step joins the walk by
// joining `screen` below and the expectations.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Credential } from "../../core/auth/credentials.ts";
import type { SignedIn, SignInResult } from "../../core/auth/sign-in-client.ts";
import type { Custody } from "../../core/device/app-device.ts";
import type { DeviceMaking } from "../../core/device/making.ts";
import { chosen, heard, type KnownProfile, loadProfile, type Profile, saveProfile } from "../../core/onboarding/profile.ts";
import { memoryStore } from "../../core/platform/device-store.ts";
import type { Recovery } from "../../core/recovery/recovery.ts";
import { lookOf } from "../../presence/looks.ts";
import { SHAPES } from "../../presence/plush/shapes.ts";
import { SPECIES } from "../../presence/rig/species.ts";
import type { SessionState } from "../../session/session.ts";
import { LiveAutonomy } from "../autonomy/live.ts";
import { PretendAutonomyChat } from "../autonomy/pretend.ts";
import type { NotedImport } from "../mepedia/noted/source.ts";
import type { EarnedSticker, StickersBook, StickersSource } from "../stickers/source.ts";
import { AutonomyStep } from "./autonomy/flow.ts";
import type { ConnectorsState } from "./connect/source.ts";
import type { GuideRecord } from "./guide/tasks.ts";
import { JoinFlow } from "./join/flow.ts";
import { PROMOTE_MS, WordsOffer } from "./join/new-device.ts";
import { KeysFlow } from "./keys/flow.ts";
import { KitFlow } from "./kit/flow.ts";
import { asksYourName } from "./name/names.ts";
import type { OnboardingStep } from "./path.ts";
import { goOnAsRoot, type StackRouter } from "./root-step.ts";
import { SignInFlow } from "./signin/flow.ts";

const storage = vi.hoisted(() => ({ values: new Map<string, string>() }));

/** The app's aliases, to the modules this launch loads (registered again on each launch, so no launch reads another's stores). */
function aliases() {
  vi.doMock("@/api/config", () => ({ MOCK: false }));
  // the shipped path is lean (sign-in, egg, Make it yours, Chat: release.ts); this walk drives the steps behind the flags too, so it turns them on
  vi.doMock("@/release", async () => {
    const real = await import("../../release");
    return { ...real, RELEASE: { ...real.RELEASE, onboarding: { ...real.RELEASE.onboarding, keys: true, kit: true, autonomy: true, recoveryWords: true } } };
  });
  vi.doMock("@/session/session", () => import("../../session/session"));
  vi.doMock("@/state/onboarding", () => import("../../state/onboarding"));
  vi.doMock("@/features/onboarding/path", () => import("./path"));
  vi.doMock("../../state/storage", async () => {
    const { createJSONStorage } = await import("zustand/middleware");
    return {
      zustandStorage: createJSONStorage(() => ({
        getItem: (name: string) => storage.values.get(name) ?? null,
        setItem: (name: string, value: string) => void storage.values.set(name, value),
        removeItem: (name: string) => void storage.values.delete(name),
      })),
    };
  });
}

const WORDS = Array.from({ length: 24 }, (_, i) => `word${i + 1}`);
/** The person makes their Sylo Juno the fox, and asks it to call them Hamed. */
const PERSON: Profile = { name: "Juno", character: "fox", personName: "Hamed" };
const EMAIL = "juno@example.com";
/** The code the account's email carries. */
const CODE = "424242";
/** Where an iPhone's device keys are, as src/core reads them off a device it made. */
const ENCLAVE: Custody = { keys: { kind: "platform", level: "secure-enclave" }, approvals: "biometric", movable: false };

/** The backend and your Sylo: the account's devices, whether it has recovery words, the profile your Sylo holds, the autonomy level. */
interface Account {
  devices: Set<string>;
  words: boolean;
  profile: Profile | undefined;
  /** Genesis posts: the device that starts the account. */
  started: number;
  /** The level your Sylo keeps for the person (client protocol, rule 222), and when it was set; absent, or no time: never set. */
  autonomy?: { level: "conservative" | "proactive" | "transcendence"; at?: number };
}

/** One phone: what its Keychain keeps (it outlives the app's own storage on an iPhone), and how many devices it ever made. */
interface Phone {
  id: string | undefined;
  credential: Credential | undefined;
  profile: KnownProfile | undefined;
  /** The standing src/core keeps once the device is on an account. */
  standing: string | undefined;
  made: number;
  /** The device it keeps for each account it was on (src/core/device/this-device.ts: one per account, the others set aside). */
  kept?: Map<Account, string>;
}

const newAccount = (): Account => ({ devices: new Set(), words: false, profile: undefined, started: 0, autonomy: { level: "proactive" } });
const newPhone = (): Phone => ({ id: undefined, credential: undefined, profile: undefined, standing: undefined, made: 0 });
let phones = 0;

/**
 * What the person does on the guide, one thing each time the screen is visited: skip a task, connect their email (it works, or it
 * doesn't), import (`import 9`: nine notes came in; `import 0`: nothing new did; `import 9 named`: and your Sylo's filing named people, so
 * the globe is owed), the globe being born (`globe born`: the moment began, and ended with its Continue), or Done for now.
 */
type GuideAct = "skip connect" | "connect" | "connect fails" | "skip import" | `import ${number}` | `import ${number} named` | "globe born" | "done";
/** The brief's walk: connecting skipped, an import that brought nine notes in, then Done for now. */
const GUIDE_WALK: readonly GuideAct[] = ["skip connect", "import 9", "done"];

/** The app's modules a launch loads: the onboarding store and its walk, the session, and what the guide takes into its record. */
type Modules = typeof import("../../state/onboarding") &
  Pick<typeof import("../../session/session"), "useSession" | "sessionPhase"> & {
    record: typeof import("./guide/record");
    news: typeof import("./guide/news");
  };

const GMAIL = { id: "gmail", name: "Gmail", levels: ["read", "draft", "act"] as const, revokes: true, mail: true };

/** What the connect core's source shows (features/onboarding/connect/live.ts), as the guide reads it. */
function connectors(more: Partial<ConnectorsState> = {}): ConnectorsState {
  return { status: "ready", providers: [GMAIL], accounts: [], attempt: undefined, ended: undefined, removals: {}, ...more };
}

/** An import that ended (features/mepedia/noted/live.ts), as Mepedia's Import and the guide read it. */
function importDone(batch: string, came: number): NotedImport {
  return {
    kind: "done",
    batch,
    from: "chatgpt",
    lines: came + 2,
    answered: came + 2,
    came,
    same: 2,
    leftOut: 0,
    read: { skipped: 0, split: 0, over: 0 },
    rest: 0,
  };
}

/** One launch of the app on a phone: its modules new, its store read back from what the phone kept. */
class App {
  route = "";
  /** What happened to the session from here: a change to it is the one thing an untouched tester must never see. */
  readonly calls: string[] = [];
  /** Make it yours' halves as shown on this launch, each time it opened: your name and then the page, or the page alone. */
  readonly madeItYoursShown: ("you, page" | "page")[] = [];
  /** Your Sylo slow to answer: the sign-in page's moment passes before it says what it holds. */
  slow = false;
  /** No connection: your Sylo hears nothing from this launch (a profile given here waits on the phone). */
  offline = false;
  /**
   * Who the person makes their Sylo on Make it yours: its name, its look (a creature's id or a bot's), and what it should call them (none
   * here: the store says nothing of it, as an app from before the ask did).
   */
  person: Profile = PERSON;
  /** This device can't make recovery words: no Recovery at all, or a core that makes none. */
  noWords: "no recovery" | "makes none" | undefined;
  /** The enrolment of the device that starts the account fails: the network, or a phone with no screen lock (no device made at all). */
  enrolFails: "network" | "no_check" | undefined;
  /** src/core's report of the device being made, in this run of the app (core/device/making.ts): none at each launch. */
  making: DeviceMaking = { kind: "none" };
  private readonly makingListeners = new Set<() => void>();
  /** What the sign-in, Keys, Kit and Join pages hold while they're up (gone with the launch, as a page's state is). */
  keysFlow: KeysFlow | undefined;
  signInFlow: SignInFlow | undefined;
  kitFlow: KitFlow | undefined;
  joinFlow: JoinFlow | undefined;
  /** What the person does on the guide, in order (see `GuideAct`). */
  guideActs: GuideAct[] = [...GUIDE_WALK];
  /** Imports made on the guide in this launch, for their batch ids. */
  private imports = 0;
  /** The guide's record as it was when the person pressed Done for now. */
  guideLeft: GuideRecord | null | undefined;
  /** The stop the person picks on Autonomy before Continue. */
  autonomyPick: "conservative" | "proactive" | "transcendence" = "conservative";
  /** The Autonomy step as its route sets it up, while it is up. */
  autonomyFlow: AutonomyStep | undefined;
  private wasOn = false;
  readonly m: Modules;
  readonly phone: Phone;
  account: Account;

  private constructor(m: Modules, phone: Phone, account: Account) {
    this.m = m;
    this.phone = phone;
    this.account = account;
  }

  static async launch(phone: Phone, account: Account): Promise<App> {
    vi.resetModules();
    aliases();
    const { useSession, sessionPhase } = await import("../../session/session");
    const onboarding = await import("../../state/onboarding");
    const record = await import("./guide/record");
    const news = await import("./guide/news");
    const app = new App({ ...onboarding, useSession, sessionPhase, record, news }, phone, account);
    // the profile as SessionBridge's load reads it back: what src/core's loadProfile makes of what saveProfile kept
    phone.profile = await readBack(phone.profile);
    // SessionBridge's load: the profile the phone kept is shown before any route draws (on a reinstall, the store starts at the defaults)
    if (phone.profile) onboarding.showKeptProfile(phone.profile);
    app.publish();
    app.effects();
    app.route = onboarding.entryRoute(onboarding.useOnboarding.getState());
    return app;
  }

  private get standing() {
    if (this.phone.credential === undefined || this.phone.id === undefined) return "unknown" as const;
    // an account no device started yet (its enrolment failed): the edge token names none, so it can't be told (core/recovery/standing.ts)
    if (this.account.devices.size === 0) return "unknown" as const;
    return this.account.devices.has(this.phone.id) ? ("on" as const) : ("off" as const);
  }

  /** The device as the app last saw it (core/device/custody-state.ts): this phone's, once it is the account's. */
  get custody(): Custody | undefined {
    return this.phone.id !== undefined && this.account.devices.has(this.phone.id) ? ENCLAVE : undefined;
  }

  /** src/core's report told (this-device.ts), and heard as SessionBridge hears it (state/onboarding.ts `heardDeviceMaking`). */
  private tell(making: DeviceMaking) {
    this.making = making;
    this.m.heardDeviceMaking(making);
    for (const listener of this.makingListeners) listener();
  }

  /** The device that starts the account enrols: its genesis posted, the device registered, as the report says it. */
  private startAccount(id: string) {
    this.tell({ kind: "making", how: "start", since: 1 });
    this.account.devices.add(id);
    this.account.started += 1;
    this.tell({ kind: "made", how: "start", custody: ENCLAVE, at: 1_700_000_000_000, tookMs: 600, keysMs: 300 });
  }

  /** The chat's retry of a failed enrolment (what Try again asks of the core): the device kept from sign-in enrols now. */
  private retryEnrol() {
    this.calls.push("chat.retryNow");
    if (this.enrolFails !== undefined || this.phone.id === undefined || this.account.devices.size > 0) return;
    this.startAccount(this.phone.id);
    (this.phone.kept ??= new Map()).set(this.account, this.phone.id);
    this.phone.standing = "kept";
    this.publish();
  }

  /** The chat connects again later on (after a failed enrolment, the network back): the enrolment goes through wherever the person is. */
  networkBack() {
    this.enrolFails = undefined;
    this.retryEnrol();
    this.effects();
  }

  /** SessionBridge's publish: what the phone holds, as the session. */
  publish() {
    if (this.standing === "on") this.wasOn = true;
    const recovery: Recovery = {
      status: async () => {
        this.calls.push("recovery.status");
        return this.account.words ? { kind: "made", at: 1 } : { kind: "none" };
      },
      show: async () => {
        this.calls.push("recovery.show");
        if (this.noWords === "makes none") return undefined;
        return {
          words: WORDS,
          save: async () => {
            this.calls.push("recovery.save");
            this.account.words = true;
            return { ok: true };
          },
        };
      },
      join: async (text) => {
        this.calls.push("recovery.join");
        if (!this.account.words || text !== WORDS.join(" ")) return { ok: false, problem: { kind: "mismatch" } };
        this.account.devices.add(this.phone.id as string);
        // the joined device kept as this device: the report hears it (this-device.ts `joined`)
        this.tell({ kind: "made", how: "join", custody: ENCLAVE, at: 1_700_000_000_000, tookMs: 1200 });
        (this.phone.kept ??= new Map()).set(this.account, this.phone.id as string);
        this.phone.standing = "kept";
        this.publish();
        return { ok: true };
      },
    };
    const session: Partial<SessionState> = {
      loaded: true,
      problem: null,
      gate: "none",
      credential: this.phone.credential,
      profile: this.phone.profile,
      standing: this.standing,
      signInAgain: false,
      returning: this.phone.standing !== undefined || this.wasOn,
      recovery: this.noWords === "no recovery" ? undefined : recovery,
      identity: async () => this.phone.id ?? "identity-new",
      signIn: (credential) => this.signIn(credential),
      signOut: () => this.calls.push("signOut"),
      meet: (profile) => this.meet(profile),
    };
    this.m.useSession.setState(session);
  }

  /** SessionBridge's effects after a publish: the device's record of the end follows the walk. */
  effects() {
    this.m.settleOver();
  }

  /** src/core's sign-in: the phone makes its device the first time, and starts the account when it has none (the genesis). */
  private signIn(credential: Credential) {
    this.calls.push("signIn");
    if (this.enrolFails === "no_check" && this.account.devices.size === 0) {
      // a phone with no screen lock makes no device: it signs in naming none, and its enrolment says why
      this.phone.credential = credential;
      this.tell({ kind: "failed", how: "start", failure: { ok: false, problem: "no_device", code: "no_check" }, at: 1 });
      this.publish();
      return;
    }
    const kept = (this.phone.kept ??= new Map());
    let id = kept.get(this.account);
    if (id === undefined) {
      // the phone's device, unless another account it was on has it: then a spare one, the device before set aside under its account
      const inUse = this.phone.id !== undefined && [...kept.values()].includes(this.phone.id);
      if (this.phone.id === undefined || inUse) {
        phones += 1;
        this.phone.made += 1;
        id = `device-${phones}`;
      } else id = this.phone.id;
    }
    this.phone.id = id;
    if (this.account.devices.size === 0) {
      if (this.enrolFails === "network") this.tell({ kind: "failed", how: "start", failure: { ok: false, problem: "network" }, at: 1 });
      else this.startAccount(id);
    }
    if (this.account.devices.has(id)) {
      kept.set(this.account, id);
      this.phone.standing = "kept";
    }
    this.phone.credential = credential;
    this.publish();
  }

  /** A name and look given here: kept on the phone until your Sylo takes them. */
  private meet(profile: Profile) {
    this.calls.push("meet");
    this.phone.profile = chosen(profile);
    this.publish();
  }

  /** Your Sylo, once the chat connects: takes a profile given here, then says what it holds; the bridge then hears it. */
  syloSpeaks() {
    if (this.standing !== "on" || this.offline) return;
    if (this.phone.profile && !this.phone.profile.isHeld) {
      // what the person would like to be called: set, taken away (null), or, unsaid, as your Sylo held it (client protocol, rule 234)
      const { name, character, personName } = this.phone.profile;
      const person = personName === undefined ? this.account.profile?.personName : (personName ?? undefined);
      this.account.profile = { name, character, ...(person === undefined ? {} : { personName: person }) };
    }
    if (this.account.profile === undefined) return;
    const next = heard(this.phone.profile, this.account.profile);
    if (next === this.phone.profile) return;
    this.phone.profile = next;
    this.publish();
    // SessionBridge's useHeldProfile, where the person is
    const route = this.m.heardHeldProfile({ name: next.name, character: next.character, personName: next.personName ?? null }, this.route);
    if (route) this.route = route;
    this.effects();
  }

  /** A page the session decides goes on once the session moved past it (session/onward.ts). */
  onward(here: readonly string[]) {
    const phase = this.m.sessionPhase(this.m.useSession.getState());
    if (here.includes(phase) || phase === "loading" || phase === "broken") return;
    const route = this.m.onwardRoute();
    if (route) this.route = route;
  }

  /** The account's backend, as src/core's SignInClient reaches it: any address gets a code, and only the emailed one signs in. */
  readonly backend = {
    codes: "digits" as const,
    startEmail: async (email: string): Promise<SignInResult<string>> => {
      this.calls.push(`startEmail:${email.trim()}`);
      return { ok: true, value: "challenge" };
    },
    verifyEmail: async (challenge: string, code: string): Promise<SignInResult<SignedIn>> => {
      this.calls.push("verifyEmail");
      if (challenge !== "challenge" || code !== CODE) return { ok: false, problem: "wrong_code" };
      return { ok: true, value: { session: "s", user: "user-1", backendToken: "b", edgeToken: "e", expires: 1 } };
    },
  };

  /** The sign-in page as its route sets it up, at the code step: the address typed and a code on its way. */
  async toCode(): Promise<SignInFlow> {
    expect(this.route).toBe("/sign-in");
    const session = () => this.m.useSession.getState();
    const flow = new SignInFlow(() => ({ client: this.backend, identity: session().identity, onSignedIn: (c) => session().signIn(c) }));
    this.signInFlow = flow;
    flow.typeEmail(EMAIL);
    expect(await flow.sendCode()).toBe("sent");
    return flow;
  }

  /** The Keys page as its route sets it up: it hears the report and the custody seen, and going on moves on by the walk, once. */
  toKeys(): KeysFlow {
    expect(this.route).toBe("/keys");
    let left = false;
    const flow = new KeysFlow(
      {
        making: () => this.making,
        custody: () => this.custody,
        watch: (listener) => {
          this.makingListeners.add(listener);
          return () => this.makingListeners.delete(listener);
        },
        kept: () => this.m.useOnboarding.getState().keys,
        onAccount: () => this.standing === "on",
        canRetry: () => true,
        retry: () => {
          this.retryEnrol();
          return true;
        },
      },
      () => {
        if (left) return;
        left = true;
        this.route = this.m.STEP_ROUTE[this.m.leftKeys()];
      },
    );
    this.keysFlow = flow;
    flow.start();
    return flow;
  }

  /** The Kit page as its route sets it up: read the device and the account, and answering moves on by the walk, once. */
  async toKit(): Promise<KitFlow> {
    expect(this.route).toBe("/recovery-words");
    let left = false;
    const flow = new KitFlow(
      () => this.m.useSession.getState().recovery,
      () => {
        if (left) return;
        left = true;
        this.route = this.m.STEP_ROUTE[this.m.answerRecovery()];
      },
    );
    this.kitFlow = flow;
    await flow.start();
    return flow;
  }

  /**
   * The new-device page as its route sets it up: its code shows (the pairing's own tests walk that side), and the offer of the words on a
   * clock this test moves, which only ever takes the person to Join when they pick it.
   */
  toNewDevice(): { readonly offer: WordsOffer; readonly minute: () => void } {
    expect(this.route).toBe("/new-device");
    let run: (() => void) | undefined;
    const offer = new WordsOffer(
      () => {
        this.route = "/join";
      },
      {
        setTimeout: (go, ms) => {
          expect(ms).toBe(PROMOTE_MS);
          run = go;
          return 1;
        },
        clearTimeout: () => {
          run = undefined;
        },
      },
    );
    offer.start();
    return { offer, minute: () => run?.() };
  }

  /** The Join page as its route sets it up, on the session's Recovery wrapped to answer the offer. */
  async toJoin(): Promise<JoinFlow> {
    expect(this.route).toBe("/join");
    const held = this.m.useSession.getState().recovery;
    const flow = new JoinFlow(() => (held === undefined ? undefined : this.m.joinAnswers(held)));
    this.joinFlow = flow;
    await flow.start();
    return flow;
  }

  /**
   * The Autonomy page as its route sets it up: the level read through the real holder from a pretend chat that keeps it on the account
   * (offline when this launch is), and going on by the walk, once. A level held already moves on by itself.
   */
  toAutonomy(): AutonomyStep {
    expect(this.route).toBe("/autonomy");
    const account = this.account;
    const held = account.autonomy ?? { level: "proactive" };
    const chat = new PretendAutonomyChat(this.offline ? { state: "offline" } : { level: held.level, ...(held.at === undefined ? {} : { at: held.at }) });
    // your Sylo keeps what it set on the account, for every device
    chat.onAutonomy((event) => {
      const view = chat.autonomy;
      if (event.kind === "autonomy_result" && event.outcome === "done" && view.level !== undefined) account.autonomy = { level: view.level, at: view.at ?? 1 };
    });
    const live = new LiveAutonomy({ newId: () => "op-1" });
    live.link(chat);
    let left = false;
    const flow = new AutonomyStep(
      live,
      () => {
        if (left) return;
        left = true;
        this.route = this.m.STEP_ROUTE[this.m.leftAutonomy()];
      },
      this.person.name,
    );
    this.autonomyFlow = flow;
    flow.start();
    return flow;
  }

  /** What the screen at `route` does, as its route file does it. Returns once the person has done it. */
  async screen() {
    const s = () => this.m.useOnboarding.getState();
    const go = (step: OnboardingStep) => {
      this.route = this.m.STEP_ROUTE[step];
    };
    switch (this.route) {
      case "/arrival":
        // the intro after sign-in: Next keeps it seen, then the walk goes on
        go(this.m.leftIntro());
        break;
      case "/sign-in": {
        const flow = await this.toCode();
        await flow.typeCode(CODE);
        expect(flow.view.status).toBe("right");
        // signing in is the agreement (the line under Continue): the sign-in screen records it as the code is verified, before the seal closes
        this.m.recordConsent();
        // the seal closes, then the session goes on
        flow.finish();
        // the chat connects as the page waits a moment for a Sylo that has a name already
        if (!this.slow) this.syloSpeaks();
        this.onward(["signed-out", "sign-in-again"]);
        break;
      }
      case "/keys": {
        this.onward(["meet", "ready"]);
        if (this.route !== "/keys") break;
        // the screen only watches: nothing it does makes a device, posts a genesis or calls the session
        const before = { made: this.phone.made, started: this.account.started, calls: [...this.calls] };
        const flow = this.toKeys();
        if (flow.view.phase === "explain") flow.go();
        if (flow.view.phase === "forge" && flow.view.truth.kind === "made") flow.fused();
        // the receipt, or a failure with its Continue: on either way
        flow.goOn();
        expect({ made: this.phone.made, started: this.account.started, calls: this.calls }).toEqual(before);
        break;
      }
      case "/new-device": {
        this.onward(["join"]);
        if (this.route !== "/new-device") break;
        // nobody approves from another device: a minute on the page promotes the words, and the person picks them
        const { offer, minute } = this.toNewDevice();
        minute();
        expect(offer.shows("showing")).toBe("promoted");
        expect(this.route).toBe("/new-device");
        offer.choose();
        offer.stop();
        break;
      }
      case "/join": {
        const flow = await this.toJoin();
        expect(flow.view.phase).toBe("entry");
        flow.type(WORDS.join(" "));
        expect(await flow.join()).toBe(true);
        this.syloSpeaks();
        this.onward(["join"]);
        break;
      }
      case "/recovery-words": {
        this.onward(["meet", "ready"]);
        if (this.route !== "/recovery-words") break;
        const flow = await this.toKit();
        // the account's words found: it answered itself and moved on
        if (flow.view.phase === "answered") break;
        if (flow.view.phase === "kit") await flow.peel();
        // a device that can't make words is told so (before the envelope, or at the peel) and Continue goes on
        if (flow.view.phase === "cannot") {
          flow.goOn();
          break;
        }
        expect(flow.view.words).toEqual(WORDS);
        flow.seen();
        await flow.save();
        expect(flow.view.phase).toBe("answered");
        break;
      }
      case "/name": {
        // Make it yours: what your Sylo should call them first, only while no name for them is known here (Nice to meet you, …), then
        // one page: the look (the picker sets the store at once) and its name (Call me … sets it and goes on)
        const asked = asksYourName(s().personName);
        this.madeItYoursShown.push(asked ? "you, page" : "page");
        if (asked && this.person.personName) s().set({ personName: this.person.personName });
        s().set({ ...lookOf(this.person.character) });
        s().set({ agentName: this.person.name });
        go(this.m.madeItYours());
        // the step change sends the name and look (auth/profile.ts, loaded when first needed), and your Sylo takes them
        await vi.dynamicImportSettled();
        this.syloSpeaks();
        break;
      }
      case "/where":
        // where your Sylo lives, with the computer Coming soon: the cloud is picked, and Continue goes on to the egg (where/go.ts toCloud)
        this.m.setWhere({ where: "cloud" });
        go(this.m.leftWhere());
        break;
      case "/egg":
        // it falls, the person taps or holds, it hatches; then Continue
        this.hatch();
        go(this.m.leftEgg());
        break;
      case "/guide":
        this.guide(this.guideActs.shift() ?? "done");
        break;
      case "/autonomy": {
        const flow = this.toAutonomy();
        // a level held already went on by itself
        if (this.route !== "/autonomy") break;
        flow.pick(this.autonomyPick);
        flow.go();
        // not set (not connected, turned down): Not now, never a dead end
        if (flow.view.phase === "failed") flow.notNow();
        break;
      }
      default:
        throw new Error(`no screen does anything at ${this.route}`);
    }
    await vi.dynamicImportSettled();
    this.effects();
  }

  /** Walks on until Chat, saving the words when the Kit asks; the routes it passed, in order (a screen that stays, as the guide does between its tasks, once). */
  async walk(): Promise<string[]> {
    const seen = [this.route];
    for (let visits = 0; this.route !== "/chat"; visits += 1) {
      await this.screen();
      if (this.route !== seen[seen.length - 1]) seen.push(this.route);
      if (visits > 30) throw new Error(`no end: ${seen.join(" ")}`);
    }
    return seen;
  }

  /**
   * One thing done on the guide, as its screens do it: the connect sheet's connection ends in the connect core's state, which the guide
   * takes in (features/onboarding/guide/record.ts); Mepedia's Import ends an import, which the guide takes in; Skip; Done for now.
   */
  guide(act: GuideAct) {
    expect(this.route).toBe("/guide");
    const r = this.m.record;
    const under = connectors({ attempt: { provider: "gmail", phase: "consent" } });
    if (act === "connect") {
      const made = connectors({ ended: { provider: "gmail", end: { kind: "connected", connection: "conn-1", level: "draft", asked: "draft" } } });
      // the source shows the attempt go a moment before its end
      const gone = connectors();
      let following = r.followConnect(r.followConnect(false, under), gone);
      following = r.followConnect(following, made);
      expect(following).toBe(false);
      r.takeConnectors(made);
      // the list read again: the account itself, with its address
      const listed = connectors({
        ...made,
        accounts: [{ id: "conn-1", provider: "gmail", providerName: "Gmail", label: "juno@example.com", level: "draft", lapsed: false, connectedAt: 1 }],
      });
      r.takeConnectors(listed);
    } else if (act === "connect fails") {
      const failed = connectors({ ended: { provider: "gmail", end: { kind: "failed", code: "unavailable" } } });
      const following = r.followConnect(r.followConnect(r.followConnect(false, under), connectors()), failed);
      expect(following).toBe(false);
      r.takeConnectors(failed);
    } else if (act === "skip connect") r.skip("connect");
    else if (act === "skip import") r.skip("import");
    else if (act === "globe born") {
      // the moment began (born for good) and its Continue brought the person back to the guide
      expect(this.m.guideBorn()).toBe(true);
    } else if (act.startsWith("import ")) {
      this.imports += 1;
      const came = Number.parseInt(act.slice("import ".length), 10);
      const done = importDone(`batch-${this.phone.id}-${this.imports}`, came);
      // your Sylo's filing of what came in, ended: naming three people, places or things where `named`
      const run: NotedImport = act.endsWith(" named") ? { ...done, labels: { kind: "done", count: came, subjects: 3, inUse: 3, missed: 0 } } : done;
      // Mepedia's Import opened from the guide takes it in, and the guide under it sees the same run again: counted once
      r.takeImport(run);
      r.takeImport(run);
    } else {
      // Done for now: the seam for the globe being born reads what came in first, then the guide goes
      this.guideLeft = this.m.useOnboarding.getState().guide;
      this.route = this.m.STEP_ROUTE[this.m.leftGuide()];
    }
  }

  /** The egg cracks open and the creature comes out (Egg.tsx, on the sim's moment it emerges): the person is still on it. */
  hatch() {
    expect(this.route).toBe("/egg");
    this.m.eggHatched();
  }

  /** What the notifications prompt waits on, and what a tapped notification checks. */
  get over(): boolean {
    return this.m.onboardingOver();
  }

  /** Log out: src/core forgets the credential and profile (the standing stays), and the app's store starts clean (auth/endSession.ts). */
  signOut() {
    this.phone.credential = undefined;
    this.phone.profile = undefined;
    this.m.useOnboarding.getState().reset();
    this.publish();
    this.route = "/sign-in";
  }
}

/** What src/core's loadProfile reads back of a profile saveProfile kept on the phone (what a launch's session starts from). */
async function readBack(kept: KnownProfile | undefined): Promise<KnownProfile | undefined> {
  if (kept === undefined) return undefined;
  const store = memoryStore();
  await saveProfile(store, kept);
  return loadProfile(store);
}

/** auth/profile.ts sends a change to a profile your Sylo already has once typing stops (600 ms). */
const typingStops = () => new Promise((resolve) => setTimeout(resolve, 700));

/** The profile's send after typing stops (auth/profile.ts), made now, of the launch the test is on. */
async function sendsNow() {
  const profile = await import("../../auth/profile");
  profile.forgetServerProfile();
  profile.pushNow();
}

/** Quits the app and opens it again. */
const quit = (app: App) => App.launch(app.phone, app.account);

/** Lands in Chat with onboarding over: the record kept, the notifications prompt free to ask, a tapped notification opening Chat. */
function inChat(app: App) {
  expect(app.route).toBe("/chat");
  expect(app.over).toBe(true);
  expect(app.m.useOnboarding.getState()).toMatchObject({ onboarded: true, step: "done" });
}

beforeEach(() => {
  storage.values.clear();
});

// A launch's lazy imports (the profile's send, state/profile-sync.ts) can outlive its test: one still loading when the next test resets the modules
// binds to that test's graph, or writes the old store into the phone after the clear above. Let them land first.
afterEach(async () => {
  await vi.dynamicImportSettled();
  await new Promise((resolve) => setTimeout(resolve, 0));
});

describe("a first device", () => {
  it("walks sign-in, the intro (Arrival), Keys, the recovery words, where your Sylo lives, the egg, Make it yours, then Chat, and starts the account once", async () => {
    const app = await App.launch(newPhone(), newAccount());
    expect(app.route).toBe("/sign-in");
    expect(await app.walk()).toEqual(["/sign-in", "/arrival", "/keys", "/recovery-words", "/where", "/egg", "/name", "/autonomy", "/chat"]);
    inChat(app);
    expect(app.phone.made).toBe(1);
    expect(app.account.started).toBe(1);
    expect(app.account.words).toBe(true);
    expect(app.account.profile).toEqual(PERSON);
    expect(app.phone.profile).toEqual({ ...PERSON, isHeld: true });
  });

  it("goes sign-in, the code, the intro, Keys, the Kit, Make it yours, the egg, the guide, then Chat, each on its real flow, with nothing done twice", async () => {
    const app = await App.launch(newPhone(), newAccount());
    // sign-in: the address, then the code on the same page; the session goes on only once the seal has closed
    expect(app.route).toBe("/sign-in");
    const signIn = await app.toCode();
    expect(signIn.view).toMatchObject({ step: "code", sentTo: EMAIL, status: "idle" });
    await signIn.typeCode(CODE);
    expect(signIn.view.status).toBe("right");
    expect(app.m.sessionPhase(app.m.useSession.getState())).toBe("signed-out");
    // the code is right: signing in is the agreement, recorded on the device with the terms version
    app.m.recordConsent();
    expect(app.m.useOnboarding.getState()).toMatchObject({ termsVersion: expect.any(String) });
    signIn.finish();
    app.syloSpeaks();
    app.onward(["signed-out", "sign-in-again"]);
    await vi.dynamicImportSettled();
    app.effects();
    // the intro: a new person, the egg made due as the page moved on; its Next keeps it seen
    expect(app.route).toBe("/arrival");
    expect(app.m.useOnboarding.getState()).toMatchObject({ egg: "due", introSeen: false });
    await app.screen();
    expect(app.m.useOnboarding.getState().introSeen).toBe(true);
    // Keys: the device made as the person signed in, explained, forged as a receipt (the report says made already), then its receipt
    expect(app.route).toBe("/keys");
    const keys = app.toKeys();
    expect(keys.view).toMatchObject({ phase: "explain", truth: { kind: "made", how: "start", fresh: true, custody: { approvals: "biometric" } } });
    keys.go();
    keys.fused();
    expect(keys.view.phase).toBe("done");
    keys.goOn();
    expect(app.m.useOnboarding.getState().keys).toBeNull();
    // the Kit: sealed, words made at the peel, fogged until looked at, saved once
    expect(app.route).toBe("/recovery-words");
    const kit = await app.toKit();
    expect(kit.view).toMatchObject({ phase: "kit", opened: false, words: null });
    await kit.peel();
    expect(kit.view.words).toEqual(WORDS);
    kit.seen();
    await kit.save();
    expect(kit.view).toMatchObject({ phase: "answered", words: null });
    await vi.dynamicImportSettled();
    app.effects();
    // where your Sylo lives (the cloud, the computer Coming soon), the egg it hatches from, then Make it yours, then Autonomy: no guide
    // between, as your Sylo's opening in Chat does what it did
    expect(app.route).toBe("/where");
    await app.screen();
    expect(app.route).toBe("/egg");
    await app.screen();
    expect(app.route).toBe("/name");
    await app.screen();
    // Autonomy, last: the stop picked is set on the account, for every device
    expect(app.route).toBe("/autonomy");
    await app.screen();
    expect(app.account.autonomy).toEqual({ level: "conservative", at: expect.any(Number) });
    inChat(app);
    expect(app.calls.filter((c) => c === "signIn")).toHaveLength(1);
    expect(app.calls.filter((c) => c === "recovery.show")).toHaveLength(1);
    expect(app.calls.filter((c) => c === "recovery.save")).toHaveLength(1);
    expect(app.calls.filter((c) => c === "meet")).toHaveLength(1);
    expect(app.account).toMatchObject({ started: 1, words: true, profile: PERSON });
    expect((await quit(app)).route).toBe("/chat");
  });

  it("signs in with the emailed code on the designed screen: a wrong code is refused and costs nothing, the right one goes on", async () => {
    const app = await App.launch(newPhone(), newAccount());
    const flow = await app.toCode();
    expect(app.calls).toEqual([`startEmail:${EMAIL}`]);
    await flow.typeCode("111111");
    expect(flow.view.status).toBe("wrong");
    flow.settleWrong();
    expect(app.m.sessionPhase(app.m.useSession.getState())).toBe("signed-out");
    await flow.typeCode(CODE);
    // sealed, not yet on: the session goes on once the seal has closed
    expect(app.calls).not.toContain("signIn");
    flow.finish();
    expect(app.calls).toEqual([`startEmail:${EMAIL}`, "verifyEmail", "verifyEmail", "signIn"]);
    expect(app.phone.made).toBe(1);
  });

  it("has no Not now at the Kit: nothing goes on until the words are saved, and they are made only at the peel", async () => {
    const app = await App.launch(newPhone(), newAccount());
    while (app.route !== "/recovery-words") await app.screen();
    const kit = await app.toKit();
    expect(kit.view.phase).toBe("kit");
    expect(app.calls).not.toContain("recovery.show");
    kit.goOn();
    expect(app.route).toBe("/recovery-words");
    await kit.peel();
    kit.goOn();
    await kit.save();
    // not looked at yet: I've saved it waits
    expect(app.calls).not.toContain("recovery.save");
    expect(app.route).toBe("/recovery-words");
    kit.seen();
    await kit.save();
    expect(app.route).toBe("/where");
    expect(app.account.words).toBe(true);
    expect(app.m.useOnboarding.getState().recoveryAnswered).toBe(true);
    await app.walk();
    inChat(app);
    expect((await quit(app)).route).toBe("/chat");
  });

  it("quitting at the code (a code on its way, not yet typed) reopens at the start, signed out, and signs in once from there", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.toCode();
    const again = await quit(app);
    expect(again.route).toBe("/sign-in");
    expect(again.m.sessionPhase(again.m.useSession.getState())).toBe("signed-out");
    expect(await again.walk()).toEqual(["/sign-in", "/arrival", "/keys", "/recovery-words", "/where", "/egg", "/name", "/autonomy", "/chat"]);
    inChat(again);
    expect(again.phone.made).toBe(1);
    expect(again.account.started).toBe(1);
  });

  it("quitting at the Kit with its words on screen, unsaved, reopens at the sealed Kit: new words, and only those are saved", async () => {
    const app = await App.launch(newPhone(), newAccount());
    while (app.route !== "/recovery-words") await app.screen();
    const kit = await app.toKit();
    await kit.peel();
    kit.seen();
    expect(kit.view.words).toEqual(WORDS);
    kit.leave();
    expect(kit.view.words).toBeNull();
    const again = await quit(app);
    expect(again.route).toBe("/recovery-words");
    const reopened = await again.toKit();
    expect(reopened.view).toMatchObject({ phase: "kit", opened: false, words: null });
    expect(app.account.words).toBe(false);
    await again.walk();
    inChat(again);
    expect(again.account.words).toBe(true);
    expect(again.calls.filter((c) => c === "recovery.save")).toHaveLength(1);
  });

  it("quitting after the words were saved but before the move on reopens at the Kit, which finds them and goes on showing nothing", async () => {
    const app = await App.launch(newPhone(), newAccount());
    while (app.route !== "/recovery-words") await app.screen();
    // the account took the wrap; the app was gone before the answer was kept
    app.account.words = true;
    const again = await quit(app);
    expect(again.route).toBe("/recovery-words");
    expect(await again.walk()).toEqual(["/recovery-words", "/where", "/egg", "/name", "/autonomy", "/chat"]);
    expect(again.calls).not.toContain("recovery.show");
  });

  it.each(["no recovery", "makes none"] as const)(
    "on a device that can't make words (%s) says so, goes on by Continue, and never asks again",
    async (noWords) => {
      const app = await App.launch(newPhone(), newAccount());
      app.noWords = noWords;
      while (app.route !== "/recovery-words") await app.screen();
      const kit = await app.toKit();
      if (noWords === "makes none") await kit.peel();
      expect(kit.view.phase).toBe("cannot");
      // a quit here comes back here: nothing was answered yet
      const again = await quit(app);
      again.noWords = noWords;
      again.publish();
      expect(again.route).toBe("/recovery-words");
      expect(await again.walk()).toEqual(["/recovery-words", "/where", "/egg", "/name", "/autonomy", "/chat"]);
      inChat(again);
      expect(again.account.words).toBe(false);
      expect((await quit(again)).route).toBe("/chat");
    },
  );

  // where a person lands after quitting at each step, and that they walk on to Chat from there with nothing done twice
  const QUITS: readonly [string, string][] = [
    // not signed in yet: the start again
    ["/sign-in", "/sign-in"],
    // signed in, the intro not gone on from: the intro again (the session kept, no second sign-in)
    ["/arrival", "/arrival"],
    // the device made: Keys again, on its receipt
    ["/keys", "/keys"],
    ["/recovery-words", "/recovery-words"],
    // agreed with no Sylo yet, the egg not hatched yet: the egg again
    ["/egg", "/egg"],
    // gone on from the egg: Make it yours again, never the egg
    ["/name", "/name"],
    // made theirs: Autonomy, never Make it yours
    ["/autonomy", "/autonomy"],
    ["/chat", "/chat"],
  ];

  it.each(QUITS)("quitting at %s reopens at %s, and goes on to Chat", async (at, lands) => {
    const app = await App.launch(newPhone(), newAccount());
    while (app.route !== at) await app.screen();
    const again = await quit(app);
    expect(again.route).toBe(lands);
    await again.walk();
    inChat(again);
    expect(again.phone.made).toBe(1);
    expect(again.account.started).toBe(1);
    // the name typed before the quit is the one your Sylo got
    expect(again.account.profile).toEqual(PERSON);
  });

  it("quitting between the egg's Continue and the move to Make it yours reopens on Make it yours, never the egg", async () => {
    const app = await App.launch(newPhone(), newAccount());
    while (app.route !== "/egg") await app.screen();
    app.hatch();
    app.m.leftEgg();
    await vi.dynamicImportSettled();
    expect(app.m.useOnboarding.getState().onboarded).toBe(false);
    const again = await quit(app);
    expect(again.route).toBe("/name");
    // no guide before Make it yours is done, and nothing was sent to your Sylo yet
    expect(again.m.useOnboarding.getState()).toMatchObject({ egg: null, guide: null });
    expect(again.calls).not.toContain("meet");
    expect(await again.walk()).toEqual(["/name", "/autonomy", "/chat"]);
    inChat(again);
  });

  it("quitting between Autonomy's end and the move to Chat reopens in Chat, with the device's record of the end caught up", async () => {
    const app = await App.launch(newPhone(), newAccount());
    while (app.route !== "/autonomy") await app.screen();
    app.m.useOnboarding.getState().set({ autonomyDue: false });
    await vi.dynamicImportSettled();
    expect(app.m.useOnboarding.getState().onboarded).toBe(false);
    const again = await quit(app);
    inChat(again);
  });

  it.each(["fox", "star"])(
    "quitting after Make it yours before your Sylo took the look (%s) reopens on Autonomy with it, never Make it yours again, and sends nothing twice",
    async (character) => {
      const app = await App.launch(newPhone(), newAccount());
      app.person = { name: "Pip", character };
      while (app.route !== "/name") await app.screen();
      // the connection drops as they go on: the profile waits on the phone, given here and not yet taken
      app.offline = true;
      await app.screen();
      expect(app.route).toBe("/autonomy");
      expect(app.phone.profile).toEqual({ name: "Pip", character, isHeld: false });
      const again = await quit(app);
      expect(again.route).toBe("/autonomy");
      expect(again.m.useOnboarding.getState()).toMatchObject({ agentName: "Pip", ...lookOf(character), egg: null });
      expect(await again.walk()).toEqual(["/autonomy", "/chat"]);
      inChat(again);
      await typingStops();
      expect(again.calls).not.toContain("meet");
      // back online, your Sylo takes what waited (src/core sends it on each connection)
      again.syloSpeaks();
      expect(again.account.profile).toEqual({ name: "Pip", character });
    },
  );

  it("takes a new name given on another device into the store, and moves nobody who is past onboarding", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    app.route = "/things";
    app.account.profile = { name: "Maple", character: "owl" };
    app.syloSpeaks();
    expect(app.route).toBe("/things");
    expect(app.m.useOnboarding.getState()).toMatchObject({ agentName: "Maple", species: "owl" });
  });

  it("quitting once it hatched reopens on the hatched Sylo, never the egg again; Continue goes to Chat and it never shows again", async () => {
    const app = await App.launch(newPhone(), newAccount());
    while (app.route !== "/egg") await app.screen();
    app.hatch();
    const again = await quit(app);
    expect(again.route).toBe("/egg");
    // the screen opens hatched (Egg.tsx reads this record once, at mount)
    expect(again.m.useOnboarding.getState().egg).toBe("hatched");
    expect(again.over).toBe(false);
    // a second hatch on the same screen writes nothing new
    again.hatch();
    expect(again.m.useOnboarding.getState().egg).toBe("hatched");
    await again.walk();
    inChat(again);
    expect(again.m.useOnboarding.getState().egg).toBeNull();
    const third = await quit(again);
    inChat(third);
    expect(third.calls).toEqual([]);
  });

  it("an egg opened again after Chat (a typed address) hatching changes nothing: onboarding stays over", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    app.m.eggHatched();
    expect(app.m.useOnboarding.getState().egg).toBeNull();
    expect(app.over).toBe(true);
    expect((await quit(app)).route).toBe("/chat");
  });

  it("is not over while the person is on the egg, so the notifications prompt waits for Chat", async () => {
    const app = await App.launch(newPhone(), newAccount());
    while (app.route !== "/egg") await app.screen();
    expect(app.over).toBe(false);
    app.hatch();
    expect(app.over).toBe(false);
    expect(app.m.useOnboarding.getState().onboarded).toBe(false);
    await app.screen();
    // nor on Make it yours, nor Autonomy
    expect(app.route).toBe("/name");
    expect(app.over).toBe(false);
    await app.screen();
    expect(app.route).toBe("/autonomy");
    expect(app.over).toBe(false);
    await app.walk();
    inChat(app);
  });

  it("sends the look and name chosen on Make it yours to your Sylo once, as the profile: a creature, or a shape bot by its id", async () => {
    for (const person of [PERSON, { name: "Pip", character: "star" }]) {
      storage.values.clear();
      const app = await App.launch(newPhone(), newAccount());
      app.person = person;
      await app.walk();
      inChat(app);
      expect(app.calls.filter((c) => c === "meet")).toHaveLength(1);
      expect(app.account.profile).toEqual(person);
      expect(app.phone.profile).toEqual({ ...person, isHeld: true });
      // the bot shows in the store over the creature kept under it, and stays across a relaunch
      const again = await quit(app);
      expect(again.m.useOnboarding.getState()).toMatchObject(person.character === "star" ? { bot: "star" } : { species: "fox", bot: null });
    }
  });

  it("sends a look changed later (Settings → Appearance) once typing stops, and a creature chosen after a bot clears the bot", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    app.m.useOnboarding.getState().set({ bot: "heart" });
    await vi.dynamicImportSettled();
    await typingStops();
    expect(app.phone.profile).toEqual({ name: PERSON.name, character: "heart", isHeld: false });
    app.syloSpeaks();
    app.m.useOnboarding.getState().set({ species: "owl", bot: null });
    await vi.dynamicImportSettled();
    await typingStops();
    expect(app.phone.profile).toEqual({ name: PERSON.name, character: "owl", isHeld: false });
    expect(app.calls.filter((c) => c === "meet")).toHaveLength(3);
  });

  it("asks what to call the person right after your Sylo is named, and sends it with the profile once, then shows it after a quit", async () => {
    const app = await App.launch(newPhone(), newAccount());
    expect(await app.walk()).toEqual(["/sign-in", "/arrival", "/keys", "/recovery-words", "/where", "/egg", "/name", "/autonomy", "/chat"]);
    inChat(app);
    expect(app.calls.filter((c) => c === "meet")).toHaveLength(1);
    expect(app.account.profile).toEqual(PERSON);
    expect(app.phone.profile).toEqual({ ...PERSON, isHeld: true });
    const again = await quit(app);
    expect(again.m.useOnboarding.getState()).toMatchObject({ agentName: PERSON.name, personName: PERSON.personName });
    await typingStops();
    expect(again.calls).not.toContain("meet");
  });

  it("asks what to call the person only while no name for them is known: answered before a quit, the step reopens on the one page", async () => {
    const app = await App.launch(newPhone(), newAccount());
    while (app.route !== "/name") await app.screen();
    // they said what to call them (the first half keeps it at once), then the app was quit on the page with the name and look
    app.m.useOnboarding.getState().set({ personName: PERSON.personName });
    await vi.dynamicImportSettled();
    expect(app.calls).not.toContain("meet");
    const again = await quit(app);
    expect(again.route).toBe("/name");
    expect(await again.walk()).toEqual(["/name", "/autonomy", "/chat"]);
    expect(again.madeItYoursShown).toEqual(["page"]);
    inChat(again);
    // the name given before the quit went with the profile, once
    expect(again.account.profile).toEqual(PERSON);
    expect(again.calls.filter((c) => c === "meet")).toHaveLength(1);
  });

  it("a person with no name known meets your name first, then the one page with its name and look", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    expect(app.madeItYoursShown).toEqual(["you, page"]);
    expect(app.account.profile).toEqual(PERSON);
  });

  it("sends a name changed later (Settings → Your name) once typing stops, and one taken away as none", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    app.m.useOnboarding.getState().set({ personName: "Ham" });
    await vi.dynamicImportSettled();
    await typingStops();
    expect(app.phone.profile).toEqual({ name: PERSON.name, character: PERSON.character, personName: "Ham", isHeld: false });
    app.syloSpeaks();
    expect(app.account.profile).toEqual({ ...PERSON, personName: "Ham" });
    // emptied: taken away, so your Sylo holds none, and the store says none too
    app.m.useOnboarding.getState().set({ personName: null });
    await vi.dynamicImportSettled();
    await typingStops();
    expect(app.phone.profile).toEqual({ name: PERSON.name, character: PERSON.character, personName: null, isHeld: false });
    app.syloSpeaks();
    expect(app.account.profile).toEqual({ name: PERSON.name, character: PERSON.character });
    expect(app.phone.profile).toEqual({ name: PERSON.name, character: PERSON.character, isHeld: true });
    expect(app.m.useOnboarding.getState().personName).toBeNull();
    expect(app.calls.filter((c) => c === "meet")).toHaveLength(3);
  });

  it("leaves the name your Sylo holds when this device never said one, and takes it into the store", async () => {
    const app = await App.launch(newPhone(), newAccount());
    app.person = { name: "Pip", character: "fox" };
    await app.walk();
    expect(app.account.profile).toEqual({ name: "Pip", character: "fox" });
    // another device said it; this one renames your Sylo before it hears
    app.account.profile = { name: "Pip", character: "fox", personName: "Hamed" };
    app.m.useOnboarding.getState().set({ agentName: "Wren" });
    await vi.dynamicImportSettled();
    await typingStops();
    expect(app.phone.profile).toEqual({ name: "Wren", character: "fox", isHeld: false });
    app.syloSpeaks();
    expect(app.account.profile).toEqual({ name: "Wren", character: "fox", personName: "Hamed" });
    expect(app.phone.profile).toEqual({ name: "Wren", character: "fox", personName: "Hamed", isHeld: true });
    expect(app.m.useOnboarding.getState()).toMatchObject({ agentName: "Wren", personName: "Hamed" });
  });

  it("keeps a name said offline when your Sylo is renamed before it is back, and sends both", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    app.offline = true;
    app.m.useOnboarding.getState().set({ personName: "Ham" });
    await vi.dynamicImportSettled();
    await typingStops();
    app.m.useOnboarding.getState().set({ agentName: "Wren" });
    await vi.dynamicImportSettled();
    await typingStops();
    // the rename waits with the name said before it, never without it
    expect(app.phone.profile).toEqual({ name: "Wren", character: PERSON.character, personName: "Ham", isHeld: false });
    app.offline = false;
    app.syloSpeaks();
    expect(app.account.profile).toEqual({ name: "Wren", character: PERSON.character, personName: "Ham" });
    expect(app.m.useOnboarding.getState().personName).toBe("Ham");
  });

  it("takes a name given on another device into the store, and moves nobody who is past onboarding", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    app.route = "/things";
    app.account.profile = { ...PERSON, personName: "Hami" };
    app.syloSpeaks();
    expect(app.route).toBe("/things");
    expect(app.m.useOnboarding.getState().personName).toBe("Hami");
  });

  it("takes a look changed to a shape bot on another device into the store, the name the same", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    app.route = "/things";
    app.account.profile = { name: PERSON.name, character: "star" };
    app.syloSpeaks();
    expect(app.route).toBe("/things");
    expect(app.m.useOnboarding.getState()).toMatchObject({ agentName: PERSON.name, species: "fox", bot: "star" });
  });

  it("asks nothing again on a relaunch from Chat, and calls nothing in the session", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    const again = await quit(app);
    inChat(again);
    expect(again.calls).toEqual([]);
  });
});

describe("Keys", () => {
  /** Walks a fresh phone to Keys on a new account. */
  async function toKeys(more: (app: App) => void = () => {}) {
    const app = await App.launch(newPhone(), newAccount());
    more(app);
    while (app.route !== "/keys") await app.screen();
    return app;
  }

  it("quitting at Keys reopens on its receipt, nothing replayed, and goes on to the Kit: no device made or genesis posted again", async () => {
    const app = await toKeys();
    const flow = app.toKeys();
    flow.go();
    // the forge playing: a quit here
    const again = await quit(app);
    expect(again.route).toBe("/keys");
    const reopened = again.toKeys();
    // the report says nothing in this run (the device was made before it): the device as the app saw it, as its receipt
    expect(again.making).toEqual({ kind: "none" });
    expect(reopened.view).toMatchObject({ phase: "done", truth: { kind: "made", fresh: false, custody: { keys: { level: "secure-enclave" } } } });
    // the day it was made, kept on the device for the receipt
    expect(again.m.useOnboarding.getState().keys).toEqual({ at: 1_700_000_000_000, how: "start" });
    reopened.goOn();
    expect(again.route).toBe("/recovery-words");
    expect(await again.walk()).toEqual(["/recovery-words", "/where", "/egg", "/name", "/autonomy", "/chat"]);
    inChat(again);
    expect(again.phone.made).toBe(1);
    expect(again.account.started).toBe(1);
    expect(again.calls).not.toContain("signIn");
  });

  it("in the crash window (killed after the enrolment landed, before Keys was kept) opens on the Kit: never stuck, nothing made or posted again", async () => {
    const app = await toKeys();
    expect(app.account.started).toBe(1);
    // the write that marks Keys due never reached the disk
    const kept = JSON.parse(storage.values.get("sylo.onboarding") ?? "{}") as { state: Record<string, unknown> };
    kept.state.keys = null;
    storage.values.set("sylo.onboarding", JSON.stringify(kept));
    const again = await quit(app);
    expect(again.route).toBe("/recovery-words");
    expect(await again.walk()).toEqual(["/recovery-words", "/where", "/egg", "/name", "/autonomy", "/chat"]);
    inChat(again);
    expect(again.phone.made).toBe(1);
    expect(again.account.started).toBe(1);
    expect(again.calls).not.toContain("signIn");
  });

  it("after a failure and a quit, with the core still silent on the relaunch, isn't ready and goes on: never a receipt for an account never started", async () => {
    const app = await toKeys((a) => {
      a.enrolFails = "network";
    });
    const again = await quit(app);
    expect(again.route).toBe("/keys");
    expect(again.making).toEqual({ kind: "none" });
    const flow = again.toKeys();
    expect(flow.view).toMatchObject({ phase: "forge", truth: { kind: "failed", line: null, canRetry: true } });
    flow.goOn();
    expect(again.route).toBe("/recovery-words");
    expect(again.account.started).toBe(0);
  });

  it("is never shown again once gone on from: a quit right after lands on the Kit", async () => {
    const app = await toKeys();
    await app.screen();
    expect(app.route).toBe("/recovery-words");
    const again = await quit(app);
    expect(again.route).toBe("/recovery-words");
    expect(again.m.useOnboarding.getState().keys).toBeNull();
  });

  it("shows an enrolment the network stopped in the core's words; Try again is the chat's retry, and the device made then plays and gives its receipt", async () => {
    const app = await toKeys((a) => {
      a.enrolFails = "network";
    });
    expect(app.account.started).toBe(0);
    const flow = app.toKeys();
    expect(flow.view).toMatchObject({ phase: "forge", truth: { kind: "failed", line: "Can't reach your Sylo right now. Trying again.", canRetry: true } });
    // the network is back; Try again asks the core to try again, as it does on a return to the foreground
    app.enrolFails = undefined;
    expect(flow.retry()).toBe(true);
    expect(app.calls).toContain("chat.retryNow");
    expect(flow.view).toMatchObject({ phase: "forge", truth: { kind: "made", fresh: true } });
    flow.fused();
    flow.goOn();
    expect(app.route).toBe("/recovery-words");
    await app.walk();
    inChat(app);
    expect(app.account.started).toBe(1);
    expect(app.phone.made).toBe(1);
  });

  it("goes on past a failure by Continue, and an enrolment that lands while the Kit is on screen, or after it, sends nobody back", async () => {
    const app = await toKeys((a) => {
      a.enrolFails = "network";
    });
    await app.screen();
    expect(app.route).toBe("/recovery-words");
    expect(app.m.useOnboarding.getState().keys).toBeNull();
    // the chat's own retry gets through while the Kit is up: Keys is due again behind it, and the Kit stays
    app.networkBack();
    expect(app.account.started).toBe(1);
    expect(app.route).toBe("/recovery-words");
    // the Kit answered: Keys is behind it, never shown now
    expect(await app.walk()).toEqual(["/recovery-words", "/where", "/egg", "/name", "/autonomy", "/chat"]);
    inChat(app);
    expect(app.m.useOnboarding.getState().keys).toBeNull();
    expect((await quit(app)).route).toBe("/chat");
  });

  it("an enrolment that lands after the Kit was answered leaves the walk where it is, and onboarding still ends", async () => {
    const app = await toKeys((a) => {
      a.enrolFails = "network";
    });
    while (app.route !== "/egg") await app.screen();
    app.networkBack();
    expect(app.m.useOnboarding.getState().keys).toBeNull();
    expect(app.route).toBe("/egg");
    await app.walk();
    inChat(app);
  });

  it("on a phone with no screen lock says so in the core's words, with no retry it doesn't have, and Continue goes on", async () => {
    const app = await toKeys((a) => {
      a.enrolFails = "no_check";
      a.noWords = "no recovery";
    });
    expect(app.phone.made).toBe(0);
    const flow = app.toKeys();
    expect(flow.view).toMatchObject({
      phase: "forge",
      truth: {
        kind: "failed",
        line: "Set a screen lock on this phone (a passcode, PIN or pattern), then open the app again to finish setting it up.",
        canRetry: false,
      },
    });
    expect(flow.retry()).toBe(false);
    expect(app.calls).not.toContain("chat.retryNow");
    flow.goOn();
    expect(app.route).toBe("/recovery-words");
    // a quit after: Keys isn't asked again
    expect((await quit(app)).route).toBe("/recovery-words");
  });

  it("on a second device comes after Join, as the receipt of the device the join made, and a quit there returns to it", async () => {
    const account = newAccount();
    const first = await App.launch(newPhone(), account);
    await first.walk();
    storage.values.clear();
    const app = await App.launch(newPhone(), account);
    while (app.route !== "/join") await app.screen();
    // joining: Keys isn't due yet; the device it joins with is made by the join
    expect(app.m.useOnboarding.getState().keys).toBeNull();
    await app.screen();
    expect(app.route).toBe("/keys");
    const flow = app.toKeys();
    expect(flow.view.truth).toMatchObject({ kind: "made", how: "join", fresh: true });
    const again = await quit(app);
    expect(again.route).toBe("/keys");
    // the join's receipt again, never a first device's (whose Kit would be next): the Kit's place here was Join, already done
    expect(again.toKeys().view).toMatchObject({ phase: "done", truth: { kind: "made", how: "join", fresh: false, at: 1_700_000_000_000 } });
    expect(await again.walk()).toEqual(["/keys", "/chat"]);
    expect(account.started).toBe(1);
    expect(again.calls.filter((c) => c === "recovery.join")).toHaveLength(0);
  });

  it("is never due where nothing was made for the account here: signing in again, a reinstall that kept the device, an existing tester", async () => {
    const account = newAccount();
    const app = await App.launch(newPhone(), account);
    await app.walk();
    // signing in again in the same run: the report still says what it said of the first sign-in, and nothing new is told
    const told = app.making;
    app.signOut();
    expect(await app.walk()).toEqual(["/sign-in", "/recovery-words", "/chat"]);
    expect(app.making).toBe(told);
    expect(app.m.useOnboarding.getState().keys).toBeNull();
    expect(app.account.started).toBe(1);
    // a relaunch: nothing told at all, the device kept
    const again = await quit(app);
    expect(again.making).toEqual({ kind: "none" });
    expect(again.route).toBe("/chat");
    // an iPhone reinstall that kept the sign-in and the device: no Keys
    storage.values.clear();
    const reinstall = await App.launch(app.phone, account);
    expect(await reinstall.walk()).toEqual(["/recovery-words", "/chat"]);
    expect(reinstall.m.useOnboarding.getState().keys).toBeNull();
  });
});

describe("the guide, off the path and kept until a later release deletes it", () => {
  /** A first device at Autonomy, where the guide used to stand, with the guide opened by its address (the walk never leads there). */
  async function atGuide(): Promise<App> {
    const app = await App.launch(newPhone(), newAccount());
    while (app.route !== "/autonomy") await app.screen();
    app.route = "/guide";
    app.m.useOnboarding.getState().set({ guide: { connect: null, import: null } });
    return app;
  }
  const record = (app: App) => app.m.useOnboarding.getState().guide;

  it("is never on the walk: a first device goes from Make it yours to Autonomy, and nothing starts the guide's record", async () => {
    const app = await App.launch(newPhone(), newAccount());
    const seen = await app.walk();
    expect(seen).not.toContain("/guide");
    expect(seen.slice(-3)).toEqual(["/name", "/autonomy", "/chat"]);
    expect(record(app)).toBeNull();
  });

  it("opened by its address after the egg: connecting skipped, an import that brought nine notes in, then Done for now goes on to Autonomy and Chat", async () => {
    const app = await atGuide();
    expect(record(app)).toEqual({ connect: null, import: null });
    expect(app.over).toBe(false);
    expect(await app.walk()).toEqual(["/guide", "/autonomy", "/chat"]);
    inChat(app);
    // what it held as they went on: the skip, and the nine notes counted once (the import page and the guide both saw the run)
    expect(app.guideLeft).toEqual({ connect: "skipped", import: { notes: 9, batches: [`batch-${app.phone.id}-1`] } });
    // the seam the globe being born will read: an import happened, and how many notes it brought
    const { cameIn } = await import("./guide/tasks");
    expect(cameIn(app.guideLeft ?? null)).toEqual({ notes: 9, batches: [`batch-${app.phone.id}-1`] });
    // never shown again on this device
    expect(record(app)).toBeNull();
    const again = await quit(app);
    inChat(again);
    expect(again.calls).toEqual([]);
  });

  it("takes either task in either order, the creature told each outcome once: connected, an import, a failure that leaves the task open", async () => {
    const app = await atGuide();
    app.guideActs = ["import 4", "connect fails", "connect", "done"];
    await app.screen();
    expect(record(app)).toEqual({ connect: null, import: { notes: 4, batches: [`batch-${app.phone.id}-1`] } });
    expect(app.m.news.guideNews()?.news).toEqual({ kind: "imported", notes: 4 });
    await app.screen();
    // a connection that failed: said, and the task still open
    expect(record(app)?.connect).toBeNull();
    expect(app.m.news.guideNews()?.news).toEqual({ kind: "connect-ended", end: "failed" });
    const seq = app.m.news.guideNews()?.seq ?? 0;
    await app.screen();
    expect(record(app)?.connect).toBe("connected");
    // thanked once, by the connection; the list read again with the address changed nothing more
    expect(app.m.news.guideNews()).toEqual({ seq: seq + 1, news: { kind: "connected", address: undefined } });
    // the address is shown from the connect core's list, never kept on the device
    expect(storage.values.get("sylo.onboarding")).not.toContain("juno@example.com");
    expect(storage.values.get("sylo.onboarding")).not.toContain("conn-1");
    await app.screen();
    await app.screen();
    inChat(app);
  });

  it("counts an import that brought nothing new as nothing: the task stays open", async () => {
    const app = await atGuide();
    app.guideActs = ["import 0"];
    await app.screen();
    expect(record(app)).toEqual({ connect: null, import: null });
    expect(app.m.news.guideNews()).toBeUndefined();
  });

  it("keeps what was done across a quit, whatever was done, and lands on Autonomy, the guide being off the path", async () => {
    const app = await atGuide();
    app.guideActs = ["skip connect"];
    await app.screen();
    let again = await quit(app);
    expect(again.route).toBe("/autonomy");
    again.route = "/guide";
    expect(record(again)).toEqual({ connect: "skipped", import: null });
    // a skipped task can still be done; done wins over skipped
    again.guideActs = ["connect", "skip import"];
    await again.screen();
    expect(record(again)?.connect).toBe("connected");
    await again.screen();
    again = await quit(again);
    expect(again.route).toBe("/autonomy");
    again.route = "/guide";
    expect(record(again)).toEqual({ connect: "connected", import: "skipped" });
    // skipping a task already done changes nothing
    again.m.record.skip("connect");
    expect(record(again)?.connect).toBe("connected");
    again.guideActs = ["import 2", "done"];
    expect(await again.walk()).toEqual(["/guide", "/autonomy", "/chat"]);
    expect(again.guideLeft).toEqual({ connect: "connected", import: { notes: 2, batches: [`batch-${again.phone.id}-1`] } });
    inChat(again);
    inChat(await quit(again));
  });

  it("goes on with nothing done: Done for now at once, and never again", async () => {
    const app = await atGuide();
    app.guideActs = ["done"];
    expect(await app.walk()).toEqual(["/guide", "/autonomy", "/chat"]);
    expect(app.guideLeft).toEqual({ connect: null, import: null });
    inChat(app);
    inChat(await quit(app));
  });

  it("opened again after Chat (a typed address) moves nothing: no task is kept, and onboarding stays over", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    app.route = "/guide";
    app.m.record.skip("connect");
    app.m.record.takeImport(importDone("late", 3));
    app.m.record.takeConnectors(
      connectors({ accounts: [{ id: "c", provider: "gmail", providerName: "Gmail", label: "a@example.com", level: "read", lapsed: false, connectedAt: 1 }] }),
    );
    expect(record(app)).toBeNull();
    expect(app.over).toBe(true);
    // nor does an egg's Continue, there, start one
    app.m.leftEgg();
    expect(record(app)).toBeNull();
    expect(app.over).toBe(true);
    expect((await quit(app)).route).toBe("/chat");
  });

  it("is never shown on a second device, a reinstall, or after signing out and in: they connect and import from Settings and Mepedia", async () => {
    const account = newAccount();
    const first = await App.launch(newPhone(), account);
    // the first phone is still at Autonomy (its own storage) while a second phone signs in
    while (first.route !== "/autonomy") await first.screen();
    const kept = new Map(storage.values);
    storage.values.clear();
    const second = await App.launch(newPhone(), account);
    expect(await second.walk()).toEqual(["/sign-in", "/new-device", "/join", "/keys", "/chat"]);
    inChat(second);
    expect(second.m.useOnboarding.getState().guide).toBeNull();
    // the first phone's walk is its own, and goes on there
    storage.values.clear();
    for (const [k, v] of kept) storage.values.set(k, v);
    const back = await App.launch(first.phone, account);
    expect(await back.walk()).toEqual(["/autonomy", "/chat"]);
    // the first phone, its app's storage gone, its Keychain kept
    storage.values.clear();
    const reinstall = await App.launch(first.phone, account);
    expect(await reinstall.walk()).toEqual(["/recovery-words", "/chat"]);
    inChat(reinstall);
    reinstall.signOut();
    expect(await reinstall.walk()).toEqual(["/sign-in", "/recovery-words", "/chat"]);
    inChat(reinstall);
  });
});

describe("Autonomy, last", () => {
  it("comes after the guide on the device that walked it, sets the stop picked through your Sylo, and ends onboarding", async () => {
    const app = await App.launch(newPhone(), newAccount());
    app.autonomyPick = "transcendence";
    expect(await app.walk()).toEqual(["/sign-in", "/arrival", "/keys", "/recovery-words", "/where", "/egg", "/name", "/autonomy", "/chat"]);
    inChat(app);
    expect(app.account.autonomy).toMatchObject({ level: "transcendence" });
    expect(app.m.useOnboarding.getState().autonomyDue).toBe(false);
    // never asked again on this device
    expect((await quit(app)).route).toBe("/chat");
  });

  it("goes straight on where your Sylo holds a level already (chosen on another device), sending nothing", async () => {
    const account = newAccount();
    account.autonomy = { level: "conservative", at: 5 };
    const app = await App.launch(newPhone(), account);
    while (app.route !== "/autonomy") await app.screen();
    await app.screen();
    inChat(app);
    expect(app.autonomyFlow?.view.phase).toBe("reading");
    expect(account.autonomy).toEqual({ level: "conservative", at: 5 });
  });

  it("a quit after the level was set, before the step moved on, reopens on it and goes straight to Chat", async () => {
    const app = await App.launch(newPhone(), newAccount());
    while (app.route !== "/autonomy") await app.screen();
    // the level set, and the app gone before its move to Chat
    app.account.autonomy = { level: "conservative", at: 9 };
    const again = await quit(app);
    expect(again.route).toBe("/autonomy");
    expect(await again.walk()).toEqual(["/autonomy", "/chat"]);
    inChat(again);
    expect(again.account.autonomy).toEqual({ level: "conservative", at: 9 });
  });

  it("not connected: Continue says so, and Not now goes on to Chat with nothing set; never a dead end", async () => {
    const app = await App.launch(newPhone(), newAccount());
    while (app.route !== "/autonomy") await app.screen();
    app.offline = true;
    await app.screen();
    inChat(app);
    expect(app.account.autonomy).toEqual({ level: "proactive" });
  });

  it("is never due on a second device, a reinstall, after signing out and in, or from a /guide typed after Chat", async () => {
    const account = newAccount();
    const first = await App.launch(newPhone(), account);
    await first.walk();
    first.m.leftGuide();
    expect(first.m.useOnboarding.getState().autonomyDue).toBe(false);
    storage.values.clear();
    const second = await App.launch(newPhone(), account);
    expect(await second.walk()).not.toContain("/autonomy");
    storage.values.clear();
    const reinstall = await App.launch(first.phone, account);
    expect(await reinstall.walk()).not.toContain("/autonomy");
    reinstall.signOut();
    expect(await reinstall.walk()).not.toContain("/autonomy");
  });
});

describe("your Sylo's greeting", () => {
  const due = (app: App) => app.m.greetingDue();

  it("is due on a first device once the egg is left, kept across a quit, and asked for no more once your Sylo settles it", async () => {
    const app = await App.launch(newPhone(), newAccount());
    while (app.route !== "/egg") await app.screen();
    expect(due(app)).toBe(false);
    expect(await app.walk()).toEqual(["/egg", "/name", "/autonomy", "/chat"]);
    inChat(app);
    expect(due(app)).toBe(true);
    // quit before Chat asked: it is still due on the next launch, which opens in Chat
    const again = await quit(app);
    inChat(again);
    expect(due(again)).toBe(true);
    again.m.greetingSettled();
    expect(due(again)).toBe(false);
    expect(due(await quit(again))).toBe(false);
  });

  it("is asked for no more a day after the egg was left, whatever your Sylo answered meanwhile: never asked forever", async () => {
    const app = await App.launch(newPhone(), newAccount());
    const ended = Date.now();
    await app.walk();
    inChat(app);
    expect(due(app)).toBe(true);
    const clock = vi.spyOn(Date, "now");
    clock.mockReturnValue(ended + 23 * 60 * 60 * 1000);
    expect(due(app)).toBe(true);
    clock.mockReturnValue(ended + 25 * 60 * 60 * 1000);
    expect(due(app)).toBe(false);
    clock.mockRestore();
  });

  it("is never due on a second device, a reinstall, after signing out and in, or from a /guide typed after Chat", async () => {
    const account = newAccount();
    const first = await App.launch(newPhone(), account);
    await first.walk();
    first.m.greetingSettled();
    // a typed /guide or /egg after Chat ends nothing that was under way, so it asks for nothing
    first.m.leftGuide();
    first.m.leftEgg();
    expect(due(first)).toBe(false);
    expect(first.m.useOnboarding.getState().autonomyDue).toBe(false);
    storage.values.clear();
    const second = await App.launch(newPhone(), account);
    await second.walk();
    inChat(second);
    expect(due(second)).toBe(false);
    storage.values.clear();
    const reinstall = await App.launch(first.phone, account);
    await reinstall.walk();
    inChat(reinstall);
    expect(due(reinstall)).toBe(false);
    reinstall.signOut();
    await reinstall.walk();
    expect(due(reinstall)).toBe(false);
  });

  it("is never due for an existing tester, whose record from before holds none", async () => {
    const phone: Phone = {
      id: "device-tester",
      credential: { kind: "session", session: "s", user: "user-1" },
      profile: { ...PERSON, isHeld: true },
      standing: "kept",
      made: 1,
    };
    const account: Account = { devices: new Set(["device-tester"]), words: true, profile: PERSON, started: 1 };
    storage.values.set(
      "sylo.onboarding",
      JSON.stringify({ state: { agentName: PERSON.name, step: "done", onboarded: true, consentedAt: 1, recoveryAnswered: true }, version: 3 }),
    );
    const app = await App.launch(phone, account);
    inChat(app);
    expect(due(app)).toBe(false);
  });
});

describe("where your Sylo lives, with the computer's setup open", () => {
  /** A first device walked to the question: signed in, the device made, the words saved. */
  async function atWhere(): Promise<App> {
    const app = await App.launch(newPhone(), newAccount());
    while (app.route !== "/where") await app.screen();
    return app;
  }

  it("is asked on a first device after the words and before the egg, and the cloud goes on to the egg", async () => {
    const app = await atWhere();
    expect(app.m.WHERE_MODE).toBe("on");
    await app.screen();
    expect(app.route).toBe("/egg");
    expect(app.m.useOnboarding.getState()).toMatchObject({ where: { where: "cloud" }, whereLeft: true });
    await app.walk();
    inChat(app);
  });

  it("reopens a computer's setup where it got to, never the choice", async () => {
    const app = await atWhere();
    const { computer } = await import("./where/route");
    app.m.setWhere({ ...computer(), setUpAt: 1 });
    const again = await quit(app);
    expect(again.route).toBe("/where/waiting");
  });

  it("is never asked again once left: a killed app reopens on the egg", async () => {
    const app = await atWhere();
    await app.screen();
    expect((await quit(app)).route).toBe("/egg");
  });

  it("is forgotten with the rest on sign-out", async () => {
    const app = await atWhere();
    app.signOut();
    expect(app.m.useOnboarding.getState()).toMatchObject({ where: null, whereLeft: false });
  });
});

describe("a second device", () => {
  async function account(): Promise<Account> {
    const first = await App.launch(newPhone(), newAccount());
    await first.walk();
    storage.values.clear();
    return first.account;
  }

  it("joins with the words in the Kit's place, sees the keys the join made, and goes past Make it yours and the egg: it has its Sylo already", async () => {
    const app = await App.launch(newPhone(), await account());
    expect(await app.walk()).toEqual(["/sign-in", "/new-device", "/join", "/keys", "/chat"]);
    expect(app.m.useOnboarding.getState().egg).toBeNull();
    inChat(app);
    expect(app.phone.made).toBe(1);
    expect(app.account.started).toBe(1);
    expect(app.account.devices.size).toBe(2);
    expect(app.m.useOnboarding.getState().agentName).toBe(PERSON.name);
    // joining answered the words offer: the account has them, so the Kit never makes any here
    expect(app.calls).not.toContain("recovery.show");
    expect(app.calls).toContain("recovery.join");
  });

  /** The person signs out and in again on their own phone and your Sylo is slow to say it exists: the egg is due until it does. */
  async function late() {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    app.signOut();
    app.slow = true;
    return app;
  }

  it("goes on past Make it yours, and never to the egg, when the held profile arrives late on a device joining the account, while the person is on it", async () => {
    const shared = await account();
    const held = shared.profile;
    shared.profile = undefined;
    const app = await App.launch(newPhone(), shared);
    while (app.route !== "/name") await app.screen();
    // a second device is never asked to hatch anything: the account has its Sylo
    expect(app.m.useOnboarding.getState().egg).toBeNull();
    shared.profile = held;
    app.syloSpeaks();
    expect(app.route).toBe("/chat");
    await app.walk();
    inChat(app);
  });

  it("goes on past an egg that hasn't hatched, and past Make it yours, when the held profile arrives late, while the person is on the egg", async () => {
    const app = await late();
    while (app.route !== "/egg") await app.screen();
    expect(app.m.useOnboarding.getState().egg).toBe("due");
    app.syloSpeaks();
    expect(app.route).toBe("/chat");
    expect(app.m.useOnboarding.getState()).toMatchObject({ egg: null, guide: null });
    inChat(app);
  });

  it("leaves a hatched egg alone when the held profile arrives late: they finish it, then go past Make it yours", async () => {
    const app = await late();
    while (app.route !== "/egg") await app.screen();
    app.hatch();
    app.syloSpeaks();
    expect(app.route).toBe("/egg");
    expect(app.m.useOnboarding.getState().egg).toBe("hatched");
    // the egg's Continue goes on past Make it yours (the Sylo exists), to Autonomy, which leaving the egg makes due
    await app.screen();
    expect(app.route).toBe("/autonomy");
    await app.walk();
    inChat(app);
    expect(app.m.useOnboarding.getState().guide).toBeNull();
  });

  it("asks nobody to hatch an egg on a device whose Sylo is made already: agreeing there starts none", async () => {
    const app = await App.launch(newPhone(), await account());
    await app.walk();
    expect(app.m.useOnboarding.getState().egg).toBeNull();
    inChat(app);
  });

  it("shows a held shape bot as the look, over the creature kept under it", async () => {
    const first = await App.launch(newPhone(), newAccount());
    first.person = { name: "Pip", character: "star" };
    await first.walk();
    storage.values.clear();
    const app = await App.launch(newPhone(), first.account);
    expect(await app.walk()).toEqual(["/sign-in", "/new-device", "/join", "/keys", "/chat"]);
    expect(app.m.useOnboarding.getState()).toMatchObject({ agentName: "Pip", bot: "star" });
    await typingStops();
    expect(app.calls).not.toContain("meet");
  });

  it("never sends this app's look over one it can't draw (a newer app's), on the way through or after", async () => {
    const first = await App.launch(newPhone(), newAccount());
    await first.walk();
    first.account.profile = { name: "Pip", character: "dragon" };
    storage.values.clear();
    const app = await App.launch(newPhone(), first.account);
    expect(await app.walk()).toEqual(["/sign-in", "/new-device", "/join", "/keys", "/chat"]);
    inChat(app);
    await typingStops();
    expect(app.calls).not.toContain("meet");
    expect(app.account.profile).toEqual({ name: "Pip", character: "dragon" });
    // a name changed here still goes, with the look your Sylo holds
    app.m.useOnboarding.getState().set({ agentName: "Wren" });
    await vi.dynamicImportSettled();
    await typingStops();
    app.syloSpeaks();
    expect(app.account.profile).toEqual({ name: "Wren", character: "dragon" });
    // and a look picked here replaces it (a tile sets what lookOf gives: features/settings/AvatarPicker.tsx)
    app.m.useOnboarding.getState().set({ ...lookOf("owl") });
    await vi.dynamicImportSettled();
    await typingStops();
    app.syloSpeaks();
    expect(app.account.profile).toEqual({ name: "Wren", character: "owl" });
  });

  it("sends the creature drawn in a newer app's look's place when the person picks that very tile", async () => {
    const first = await App.launch(newPhone(), newAccount());
    await first.walk();
    first.account.profile = { name: "Pip", character: "dragon" };
    storage.values.clear();
    const app = await App.launch(newPhone(), first.account);
    await app.walk();
    // whatever the walk's last step change had waiting is sent (or not) first
    await typingStops();
    expect(app.calls).not.toContain("meet");
    // the store's creature is the hedgehog under the newer look: picking the hedgehog changes only that the newer look is gone
    expect(app.m.useOnboarding.getState()).toMatchObject({ species: "hedgehog", bot: null, newerLook: "dragon" });
    app.m.useOnboarding.getState().set({ ...lookOf("hedgehog") });
    await vi.dynamicImportSettled();
    await typingStops();
    app.syloSpeaks();
    expect(app.account.profile).toEqual({ name: "Pip", character: "hedgehog" });
  });

  it("opens on its own code: the words are offered after a minute, an hour on it moves nobody, and the words picked still join", async () => {
    const app = await App.launch(newPhone(), await account());
    while (app.route !== "/new-device") await app.screen();
    const { offer, minute } = app.toNewDevice();
    expect(offer.shows("showing")).toBe("quiet");
    minute();
    for (let at = 0; at < 60; at += 1) {
      expect(offer.shows("showing")).toBe("promoted");
      app.effects();
      expect(app.route).toBe("/new-device");
    }
    // the other device taking the code quiets the offer while it lasts
    expect(offer.shows("waiting")).toBe("quiet");
    offer.choose();
    offer.stop();
    expect(app.route).toBe("/join");
    expect(await app.walk()).toEqual(["/join", "/keys", "/chat"]);
    inChat(app);
    expect(app.account.devices.size).toBe(2);
  });

  it.each([
    ["/new-device", "/new-device"],
    // the words typed are gone with the page, and the app opens on the new device's page again, with a fresh code
    ["/join", "/new-device"],
  ])("quitting at %s reopens at %s", async (at, lands) => {
    const app = await App.launch(newPhone(), await account());
    while (app.route !== at) await app.screen();
    const again = await quit(app);
    expect(again.route).toBe(lands);
    await again.walk();
    inChat(again);
    expect(again.account.devices.size).toBe(2);
  });
});

describe("joining on the designed screen", () => {
  async function started(words: boolean): Promise<Account> {
    const first = await App.launch(newPhone(), newAccount());
    await first.walk();
    storage.values.clear();
    first.account.words = words;
    return first.account;
  }

  it("quitting at Join with words typed reopens at Join with nothing typed, and joins once from there", async () => {
    const app = await App.launch(newPhone(), await started(true));
    while (app.route !== "/join") await app.screen();
    const join = await app.toJoin();
    join.type(WORDS.slice(0, 12).join(" "));
    join.leave();
    expect(join.view.text).toBe("");
    const again = await quit(app);
    expect(again.route).toBe("/new-device");
    await again.screen();
    expect((await again.toJoin()).view).toMatchObject({ phase: "entry", text: "" });
    await again.walk();
    inChat(again);
    expect(again.account.devices.size).toBe(2);
    expect(again.calls.filter((c) => c === "recovery.join")).toHaveLength(1);
  });

  it("refuses words that aren't the account's and answers nothing, then joins with the right ones", async () => {
    const app = await App.launch(newPhone(), await started(true));
    while (app.route !== "/join") await app.screen();
    const join = await app.toJoin();
    join.type([...WORDS.slice(1), WORDS[0]].join(" "));
    expect(await join.join()).toBe(false);
    expect(join.view.problem).toBe("These words don't match your account. Check each word and its order.");
    expect(app.m.useOnboarding.getState().recoveryAnswered).toBe(false);
    expect(app.route).toBe("/join");
    expect((await quit(app)).route).toBe("/new-device");
  });

  it("on an account with no words says so before anything is typed, and Use another email goes back to the start", async () => {
    const app = await App.launch(newPhone(), await started(false));
    while (app.route !== "/join") await app.screen();
    const join = await app.toJoin();
    expect(join.view.phase).toBe("no-words");
    expect(app.calls).not.toContain("recovery.join");
    app.signOut();
    expect(app.route).toBe("/sign-in");
    expect(app.over).toBe(false);
  });
});

describe("a reinstall", () => {
  it("on an iPhone, whose Keychain kept the sign-in and the device: the words answered by the account, no device made", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    storage.values.clear();
    const again = await App.launch(app.phone, app.account);
    expect(again.route).toBe("/recovery-words");
    expect(await again.walk()).toEqual(["/recovery-words", "/chat"]);
    inChat(again);
    // its Sylo was made already: neither Make it yours nor the egg
    expect(again.m.useOnboarding.getState().egg).toBeNull();
    expect(again.phone.made).toBe(1);
    expect(again.account.started).toBe(1);
    expect(again.calls).not.toContain("recovery.show");
    // the name and look go to your Sylo after typing stops: wait it out, so nothing sent late goes unseen
    await typingStops();
    expect(again.calls).not.toContain("meet");
  });

  it("whose Keychain kept a name and look your Sylo hadn't taken yet: they go to it as given, never the defaults over them", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    // the profile given here, not yet shown back by your Sylo when the app was deleted
    app.phone.profile = chosen(PERSON);
    app.account.profile = undefined;
    storage.values.clear();
    const again = await App.launch(app.phone, app.account);
    expect(again.m.useOnboarding.getState()).toMatchObject({ agentName: PERSON.name, species: PERSON.character });
    expect(await again.walk()).toEqual(["/recovery-words", "/chat"]);
    await typingStops();
    again.syloSpeaks();
    expect(again.phone.profile).toEqual({ ...PERSON, isHeld: true });
    expect(again.account.profile).toEqual(PERSON);
  });

  it("whose Keychain kept a shape bot your Sylo hadn't taken yet: it goes to it as given, and shows as the look", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    app.phone.profile = chosen({ name: "Pip", character: "heart" });
    app.account.profile = undefined;
    storage.values.clear();
    const again = await App.launch(app.phone, app.account);
    expect(again.m.useOnboarding.getState()).toMatchObject({ agentName: "Pip", bot: "heart" });
    expect(await again.walk()).toEqual(["/recovery-words", "/chat"]);
    await typingStops();
    again.syloSpeaks();
    expect(again.account.profile).toEqual({ name: "Pip", character: "heart" });
  });

  it("where nothing was kept: a new device that joins with the words, as a second device does", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    storage.values.clear();
    const again = await App.launch(newPhone(), app.account);
    expect(again.m.useSession.getState().returning).toBe(false);
    expect(await again.walk()).toEqual(["/sign-in", "/new-device", "/join", "/keys", "/chat"]);
    inChat(again);
  });
});

/** The onboarding stack as the router keeps it: pushed routes on top of each other, Back pops one, and at the root Back leaves the app. */
class Stack implements StackRouter {
  routes: string[];
  constructor(routes: string[]) {
    this.routes = routes;
  }
  canDismiss() {
    return this.routes.length > 1;
  }
  dismissAll() {
    this.routes = this.routes.slice(0, 1);
  }
  replace(href: string) {
    this.routes[this.routes.length - 1] = href;
  }
  /** Back: the route under it, or null where the app goes to the background (Android) and the web's history steps out of the app. */
  back(): string | null {
    if (this.routes.length < 2) return null;
    this.routes.pop();
    return this.routes[this.routes.length - 1] ?? null;
  }
}

describe("a confirmed sign-in", () => {
  it("makes the step after it the walk's root: Back from the intro leaves the app, never back to the code", async () => {
    const app = await App.launch(newPhone(), newAccount());
    const stack = new Stack([app.route]);
    await app.screen();
    // the sign-in page goes on as the root (useOnward's `root`, session/onward.ts)
    goOnAsRoot(app.route, stack);
    expect(stack.routes).toEqual(["/arrival"]);
    expect(stack.back()).toBeNull();
    // on along the walk: where your Sylo lives replaces the intro, and Back from it is still the app's root
    await app.screen();
    goOnAsRoot(app.route, stack);
    expect(stack.back()).toBeNull();
  });

  it("does the same where the number and its code were pushed (the sample-data walk), and for someone returning", async () => {
    const sample = new Stack(["/phone", "/phone-code"]);
    goOnAsRoot("/arrival", sample);
    expect(sample.routes).toEqual(["/arrival"]);
    expect(sample.back()).toBeNull();
    // a returning person signs in again on their own phone: past the intro, wherever the walk lands is the root
    const first = await App.launch(newPhone(), newAccount());
    await first.walk();
    first.signOut();
    // signing out still lands on signing in
    expect(first.route).toBe("/sign-in");
    const stack = new Stack([first.route]);
    await first.screen();
    expect(first.route).not.toBe("/arrival");
    goOnAsRoot(first.route, stack);
    expect(stack.routes).toEqual([first.route]);
    expect(stack.back()).toBeNull();
  });
});

describe("signing out and in again", () => {
  it("moves someone on from the intro the moment their Sylo says it exists: the intro is only for someone new", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    app.signOut();
    app.slow = true;
    await app.screen();
    expect(app.route).toBe("/arrival");
    app.syloSpeaks();
    expect(app.route).toBe("/recovery-words");
    expect(app.m.useOnboarding.getState()).toMatchObject({ egg: null, introSeen: false });
    expect(await app.walk()).toEqual(["/recovery-words", "/chat"]);
    inChat(app);
    // the intro never shows again on this device for this account
    expect((await quit(app)).route).toBe("/chat");
  });

  it("leaves the recovery words on screen when your Sylo's name arrives late, and goes past Name and Look after them", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    app.signOut();
    app.slow = true;
    await app.screen();
    // your Sylo hasn't said it exists yet, so the page moved on as for someone new: the intro, then its Next
    expect(app.route).toBe("/arrival");
    await app.screen();
    expect(app.route).toBe("/recovery-words");
    app.syloSpeaks();
    expect(app.route).toBe("/recovery-words");
    // no egg for a Sylo that turned out to be made: it was dropped as the name arrived
    expect(app.m.useOnboarding.getState().egg).toBeNull();
    expect(await app.walk()).toEqual(["/recovery-words", "/chat"]);
    inChat(app);
  });

  it("says welcome back, goes past the words the account has and the profile your Sylo holds, and records the agreement on this device again", async () => {
    const app = await App.launch(newPhone(), newAccount());
    await app.walk();
    app.signOut();
    expect(app.over).toBe(false);
    expect(app.m.useSession.getState().returning).toBe(true);
    expect(await app.walk()).toEqual(["/sign-in", "/recovery-words", "/chat"]);
    inChat(app);
    expect(app.phone.made).toBe(1);
    expect(app.account.started).toBe(1);
  });
});

describe("joining", () => {
  it("answers the words offer only when the words took", async () => {
    const app = await App.launch(newPhone(), newAccount());
    const refused: Recovery = {
      status: async () => ({ kind: "made", at: 1 }),
      show: async () => undefined,
      join: async () => ({ ok: false, problem: { kind: "mismatch" } }),
    };
    expect(await app.m.joinAnswers(refused).join("wrong words")).toEqual({ ok: false, problem: { kind: "mismatch" } });
    expect(app.m.useOnboarding.getState().recoveryAnswered).toBe(false);
    expect(await app.m.joinAnswers({ ...refused, join: async () => ({ ok: true }) }).join(WORDS.join(" "))).toEqual({ ok: true });
    expect(app.m.useOnboarding.getState().recoveryAnswered).toBe(true);
  });
});

describe("signing out partway", () => {
  it.each(["/recovery-words", "/where", "/egg", "/name", "/autonomy"])(
    "at %s starts again at signing in, and walks to Chat on the same device and account",
    async (at) => {
      const app = await App.launch(newPhone(), newAccount());
      while (app.route !== at) await app.screen();
      app.signOut();
      expect(app.over).toBe(false);
      const seen = await app.walk();
      expect(seen[0]).toBe("/sign-in");
      inChat(app);
      expect(app.phone.made).toBe(1);
      expect(app.account.started).toBe(1);
      expect((await quit(app)).route).toBe("/chat");
    },
  );
});

describe("two people on one phone", () => {
  it("each walks their own account's onboarding: a second person starts their own account, and the first comes back to theirs", async () => {
    const first = newAccount();
    const app = await App.launch(newPhone(), first);
    await app.walk();
    app.signOut();
    // someone new on this phone: their own device and account, their own words, name and consent; the phone says welcome back
    const second = newAccount();
    app.account = second;
    expect(app.m.useSession.getState().returning).toBe(true);
    expect(await app.walk()).toEqual(["/sign-in", "/arrival", "/keys", "/recovery-words", "/where", "/egg", "/name", "/autonomy", "/chat"]);
    inChat(app);
    expect(second).toMatchObject({ started: 1, words: true, profile: PERSON });
    expect(second.devices.size).toBe(1);
    expect(app.phone.made).toBe(2);
    // the first person back: their device again, their words found, their name heard, consent asked on this device again
    app.signOut();
    app.account = first;
    app.calls.length = 0;
    expect(await app.walk()).toEqual(["/sign-in", "/recovery-words", "/chat"]);
    inChat(app);
    expect(app.phone.made).toBe(2);
    expect(first.started).toBe(1);
    expect(first.devices.size).toBe(1);
    expect(app.calls).not.toContain("recovery.show");
  });

  it("joins an account started elsewhere with a device of its own, keeping the one before for its account", async () => {
    const elsewhere = await App.launch(newPhone(), newAccount());
    await elsewhere.walk();
    storage.values.clear();
    const mine = newAccount();
    const app = await App.launch(newPhone(), mine);
    await app.walk();
    app.signOut();
    app.account = elsewhere.account;
    expect(await app.walk()).toEqual(["/sign-in", "/new-device", "/join", "/keys", "/chat"]);
    inChat(app);
    expect(app.phone.made).toBe(2);
    expect(elsewhere.account.devices.size).toBe(2);
    expect(mine.devices.size).toBe(1);
  });
});

describe("an existing tester", () => {
  /** A tester from before this change: signed in, enrolled, words made or skipped, profile set, consent given (the store's version 2). */
  async function tester(store: Record<string, unknown>, words: boolean, version = 2) {
    const phone: Phone = {
      id: "device-tester",
      credential: { kind: "session", session: "s", user: "user-1" },
      profile: { ...PERSON, isHeld: true },
      standing: "kept",
      made: 1,
    };
    const account: Account = { devices: new Set(["device-tester"]), words, profile: PERSON, started: 1 };
    const kept = JSON.stringify({ state: { agentName: PERSON.name, species: PERSON.character, ...store }, version });
    storage.values.set("sylo.onboarding", kept);
    return App.launch(phone, account);
  }

  it.each([
    ["made", true],
    ["skipped", false],
  ])("with words %s lands in Chat untouched: no device made, no genesis, no step asked again, nothing changed", async (_, words) => {
    const app = await tester({ step: "done", onboarded: true, consentedAt: 1 }, words);
    inChat(app);
    expect(app.calls).toEqual([]);
    // no Keys: nothing was made for the account on this launch, and no record says it was
    expect(app.making).toEqual({ kind: "none" });
    expect(app.m.useOnboarding.getState().keys).toBeNull();
    expect(app.m.onboardingFacts().keysDue).toBe(false);
    expect(app.phone.made).toBe(1);
    expect(app.account.started).toBe(1);
    expect(app.account.words).toBe(words);
    const kept = JSON.parse(storage.values.get("sylo.onboarding") ?? "{}");
    expect(kept.version).toBe(5);
    expect(kept.state).toMatchObject({
      step: "done",
      onboarded: true,
      consentedAt: 1,
      recoveryAnswered: true,
      agentName: PERSON.name,
      species: PERSON.character,
    });
  });

  it("caught in the hole (quit at the old last step, the words offer) is offered the words once, then reaches Chat with onboarding over", async () => {
    const app = await tester({ step: "recovery", onboarded: false, consentedAt: 1 }, true);
    expect(app.over).toBe(false);
    expect(app.route).toBe("/recovery-words");
    expect(await app.walk()).toEqual(["/recovery-words", "/chat"]);
    inChat(app);
    expect(app.calls).not.toContain("meet");
    expect(app.calls).not.toContain("recovery.show");
  });

  it("caught in the hole on an account with no words, meets the required Kit once, saves, and is never asked again", async () => {
    const app = await tester({ step: "recovery", onboarded: false, consentedAt: 1 }, false);
    expect(await app.walk()).toEqual(["/recovery-words", "/chat"]);
    inChat(app);
    expect(app.account.words).toBe(true);
    expect(app.calls).not.toContain("signIn");
    expect(app.phone.made).toBe(1);
    const again = await quit(app);
    inChat(again);
    expect(again.calls).toEqual([]);
  });

  /** A tester's phone and account holding a profile for `look`, and the store as an installed build wrote it. */
  async function holding(look: string, state: Record<string, unknown>, version: number, isHeld = true) {
    const held = { name: PERSON.name, character: look };
    const phone: Phone = {
      id: "device-tester",
      credential: { kind: "session", session: "s", user: "user-1" },
      profile: { ...held, isHeld },
      standing: "kept",
      made: 1,
    };
    const account: Account = { devices: new Set(["device-tester"]), words: true, profile: isHeld ? held : undefined, started: 1 };
    storage.values.set("sylo.onboarding", JSON.stringify({ state: { agentName: PERSON.name, species: "hedgehog", ...state }, version }));
    return App.launch(phone, account);
  }

  // every look a held profile can name: the six creatures and all fourteen bodies (six offered, eight drawn if a profile names them)
  const LOOKS = [...SPECIES.map((sp) => sp.id as string), ...Object.keys(SHAPES)];
  it.each(LOOKS)("holding %s, through onboarding on the build before this one, lands in Chat untouched and shows that look", async (look) => {
    const app = await holding(look, { step: "done", onboarded: true, consentedAt: 1, recoveryAnswered: true }, 3);
    inChat(app);
    expect(app.calls).toEqual([]);
    expect(app.m.useOnboarding.getState()).toMatchObject({ ...lookOf(look), egg: null });
    await sendsNow();
    await typingStops();
    expect(app.calls).toEqual([]);
    expect(app.account.profile).toEqual({ name: PERSON.name, character: look });
  });

  // the build before this one (store version 3): every step it could have left, with a profile held (of a creature or a bot) or none yet
  const V3 = ["arrival", "sign-in", "recovery", "name", "look", "consent", "done"]
    .flatMap((step) =>
      [true, false].flatMap((recoveryAnswered) =>
        [null, 1].flatMap((consentedAt) => ["fox", "star", null].map((look) => ({ step, recoveryAnswered, consentedAt, look }))),
      ),
    )
    .filter((r) => !(r.step === "done" && r.look === null)); // the old walk ended only once your Sylo had a profile
  it.each(V3)("with the build-before record %o: Make it yours and the egg only where no profile is held, nothing sent twice", async (r) => {
    const onboarded = r.step === "done";
    const state = { step: r.step, recoveryAnswered: r.recoveryAnswered, consentedAt: r.consentedAt, onboarded, agentName: "Juno" };
    let app: App;
    if (r.look) app = await holding(r.look, state, 3);
    else {
      // signed in and on the account, no profile yet: named on this device at most (the old Look step kept the name here)
      const phone: Phone = {
        id: "device-tester",
        credential: { kind: "session", session: "s", user: "user-1" },
        profile: undefined,
        standing: "kept",
        made: 1,
      };
      const account: Account = { devices: new Set(["device-tester"]), words: true, profile: undefined, started: 1 };
      storage.values.set("sylo.onboarding", JSON.stringify({ state, version: 3 }));
      app = await App.launch(phone, account);
    }
    expect(app.calls).toEqual([]);
    const seen = await app.walk();
    inChat(app);
    const made = seen.includes("/name");
    // a held profile: never Make it yours, never the egg; none: Make it yours once, and the egg (before it) where they agree now
    expect(made).toBe(r.look === null);
    // no egg from an old record: the agreement is the sign-in's line now, so the egg is due only to someone who signs in with no Sylo made
    expect(seen.includes("/egg")).toBe(false);
    expect(seen.includes("/guide")).toBe(false);
    // Autonomy is due from the egg: a record that agreed before this build had one, and walks no egg, is not asked it
    expect(seen.includes("/autonomy")).toBe(seen.includes("/egg"));
    if (seen.includes("/egg")) expect(seen.indexOf("/name")).toBe(seen.indexOf("/egg") + 1);
    if (seen.includes("/autonomy")) expect(seen.indexOf("/autonomy")).toBe(seen.indexOf("/name") + 1);
    // nothing asked twice: each route at most once
    expect(new Set(seen).size).toBe(seen.length);
    await sendsNow();
    await typingStops();
    expect(app.calls.filter((c) => c === "meet")).toHaveLength(made ? 1 : 0);
    expect(app.calls).not.toContain("signIn");
    expect(app.phone.made).toBe(1);
    if (r.look) expect(app.account.profile).toEqual({ name: PERSON.name, character: r.look });
  });

  it.each(["due", "hatched"])("left at the egg (%s) by the build before this one: the egg, then Autonomy, then Chat", async (egg) => {
    const app = await holding("fox", { step: "egg", recoveryAnswered: true, consentedAt: 1, onboarded: false, egg }, 3, false);
    expect(app.route).toBe("/egg");
    // its Sylo was made already: the egg's Continue goes on to Autonomy, which leaving the egg makes due, and the guide is off
    expect(await app.walk()).toEqual(["/egg", "/autonomy", "/chat"]);
    inChat(app);
    expect(app.m.useOnboarding.getState()).toMatchObject({ egg: null, guide: null });
  });

  it("left at the egg by the build that played Arrival before sign-in: the egg, never the intro it met before signing in", async () => {
    const phone: Phone = { id: "device-mid", credential: { kind: "session", session: "s", user: "user-1" }, profile: undefined, standing: "kept", made: 1 };
    const account: Account = { devices: new Set(["device-mid"]), words: true, profile: undefined, started: 1 };
    const state = { step: "egg", consentedAt: 1, recoveryAnswered: true, egg: "due", whereLeft: true };
    storage.values.set("sylo.onboarding", JSON.stringify({ state, version: 4 }));
    const app = await App.launch(phone, account);
    expect(app.m.useOnboarding.getState().introSeen).toBe(true);
    expect(app.route).toBe("/egg");
    expect(await app.walk()).toEqual(["/egg", "/name", "/autonomy", "/chat"]);
    inChat(app);
  });

  it("signed out on the build that played Arrival before sign-in: the intro still comes, after signing in", async () => {
    storage.values.set("sylo.onboarding", JSON.stringify({ state: { step: "arrival", consentedAt: null }, version: 4 }));
    const app = await App.launch(newPhone(), newAccount());
    expect(app.m.useOnboarding.getState().introSeen).toBe(false);
    expect(await app.walk()).toEqual(["/sign-in", "/arrival", "/keys", "/recovery-words", "/where", "/egg", "/name", "/autonomy", "/chat"]);
  });

  it("through onboarding before the guide existed never sees it: the record has none, and nothing is asked", async () => {
    const app = await holding("owl", { step: "done", onboarded: true, consentedAt: 1, recoveryAnswered: true }, 3);
    inChat(app);
    expect(app.m.useOnboarding.getState().guide).toBeNull();
    expect(JSON.parse(storage.values.get("sylo.onboarding") ?? "{}").version).toBe(5);
    expect(app.calls).toEqual([]);
  });

  it("left at the old Look step with a name typed, never having agreed: Make it yours with that name kept (agreeing is the sign-in's line now, so nothing asks)", async () => {
    const phone: Phone = { id: "device-tester", credential: { kind: "session", session: "s", user: "user-1" }, profile: undefined, standing: "kept", made: 1 };
    const account: Account = { devices: new Set(["device-tester"]), words: true, profile: undefined, started: 1 };
    storage.values.set(
      "sylo.onboarding",
      JSON.stringify({ state: { step: "look", recoveryAnswered: true, consentedAt: null, onboarded: false, agentName: "Wren", species: "owl" }, version: 3 }),
    );
    const app = await App.launch(phone, account);
    expect(app.route).toBe("/name");
    expect(app.m.useOnboarding.getState()).toMatchObject({ agentName: "Wren", species: "owl", bot: null });
    // nothing went before Make it yours' Continue: the typed name is still the device's alone
    await typingStops();
    expect(app.calls).not.toContain("meet");
  });

  it("who chose Not now on the build before (the offer answered on this device, no words on the account) never sees the Kit", async () => {
    const app = await tester({ step: "done", onboarded: true, consentedAt: 1, recoveryAnswered: true }, false, 3);
    inChat(app);
    expect(app.calls).toEqual([]);
    expect(app.account.words).toBe(false);
  });

  // every record an installed build could hold, from before consent's version 2 on: whoever was through onboarding lands where they were,
  // and nobody is made a device, posted a genesis, sent a profile or shown words they didn't ask for
  const RECORDS = [0, 1, 2].flatMap((version) =>
    [true, false].flatMap((onboarded) =>
      [null, 1].flatMap((consentedAt) => ["done", "consent", "recovery", "look", "name"].map((step) => ({ version, onboarded, consentedAt, step }))),
    ),
  );
  it.each(RECORDS)("with the record %o walks to Chat with nothing done twice", async ({ version, onboarded, consentedAt, step }) => {
    const phone: Phone = {
      id: "device-tester",
      credential: { kind: "session", session: "s", user: "user-1" },
      profile: { ...PERSON, isHeld: true },
      standing: "kept",
      made: 1,
    };
    const account: Account = { devices: new Set(["device-tester"]), words: true, profile: PERSON, started: 1 };
    storage.values.set(
      "sylo.onboarding",
      JSON.stringify({ state: { agentName: PERSON.name, species: PERSON.character, step, onboarded, consentedAt }, version }),
    );
    const app = await App.launch(phone, account);
    expect(app.calls).toEqual([]);
    // through the old walk: untouched, whatever the record says of agreeing (the sign-in's line is the agreement now, and asks nothing here)
    if (onboarded && consentedAt !== null && version >= 2) inChat(app);
    await app.walk();
    inChat(app);
    // what a send after typing stops would carry, sent now: nothing, as the store holds what your Sylo has
    await sendsNow();
    expect(app.calls).not.toContain("signIn");
    expect(app.calls).not.toContain("meet");
    expect(app.calls).not.toContain("recovery.show");
    expect(app.phone.made).toBe(1);
    expect(app.account.started).toBe(1);
  });
});

describe("the sticker book's introduction", () => {
  /**
   * Your Sylo's sticker book, as the pod keeps it (apps/edge/src/stickers.ts): it awards from what it sees committed, each sticker once and
   * unseen, and hears `stickers_seen`. A device follows it through the celebration's own code (features/stickers/celebrate/follow) over a
   * stand-in for the live source, and the root host's part is played here: the gate asked before each card, the card kept (or left on
   * screen by a quit).
   */
  type Pod = { earned: EarnedSticker[]; introduced: boolean; listeners: Set<() => void> };
  const pods = new WeakMap<Account, Pod>();
  const podOf = (account: Account): Pod => {
    let pod = pods.get(account);
    if (!pod) {
      pod = { earned: [], introduced: false, listeners: new Set() };
      pods.set(account, pod);
    }
    return pod;
  };
  let clock = 1_800_000_000_000;
  /** `quiet`: the sweep's way, for what was already true (once per catalog, the first wake after the book arrives). */
  function award(account: Account, ids: readonly string[], { quiet = false } = {}) {
    const pod = podOf(account);
    const fresh = ids.filter((id) => !pod.earned.some((each) => each.id === id));
    if (fresh.length === 0) return;
    pod.earned = [
      ...pod.earned,
      ...fresh.map((id): EarnedSticker => ({ id, at: (clock += 1000), seen: false, species: "fox", ...(quiet ? { quiet: true } : {}) })),
    ];
    for (const fn of pod.listeners) fn();
  }

  type Card = { title: string; ids: string[]; where: string };
  type Stickers = {
    store: typeof import("../stickers/celebrate/store");
    gate: typeof import("../stickers/celebrate/gate");
    words: typeof import("../stickers/celebrate/sequence");
    queue: typeof import("../stickers/celebrate/queue");
    born: typeof import("./guide/born");
    tasks: typeof import("./guide/tasks");
  };
  /** One launch's part of the sticker book: the celebration's store fresh (a quit loses the queue), following your Sylo's book again. */
  const launches = new WeakMap<App, Stickers>();
  async function follow(app: App): Promise<App> {
    const follow = await import("../stickers/celebrate/follow");
    const s: Stickers = {
      store: await import("../stickers/celebrate/store"),
      gate: await import("../stickers/celebrate/gate"),
      words: await import("../stickers/celebrate/sequence"),
      queue: await import("../stickers/celebrate/queue"),
      born: await import("./guide/born"),
      tasks: await import("./guide/tasks"),
    };
    launches.set(app, s);
    const pod = podOf(app.account);
    pod.listeners.clear();
    let book: StickersBook | undefined;
    const source: StickersSource = {
      read: () => {
        if (book?.earned !== pod.earned || book.introduced !== pod.introduced)
          book = { ready: true, earned: pod.earned, offered: [], introduced: pod.introduced };
        return book;
      },
      subscribe: (fn) => {
        pod.listeners.add(fn);
        return () => pod.listeners.delete(fn);
      },
      markSeen: (ids, introduced) => {
        pod.earned = pod.earned.map((each) => (ids.includes(each.id) ? { ...each, seen: true } : each));
        if (introduced) pod.introduced = true;
        for (const fn of pod.listeners) fn();
      },
    };
    follow.followStickers(source);
    return app;
  }
  const launch = async () => follow(await App.launch(newPhone(), newAccount()));
  const relaunch = async (app: App) => follow(await quit(app));

  /** Your Sylo sees what this step committed: the words saved, the email connected, notes imported (the name and the level set earn nothing now). */
  function sees(app: App) {
    const s = launches.get(app);
    const record = app.m.useOnboarding.getState().guide;
    if (app.account.words) award(app.account, ["hello-kept-words"]);
    if (record?.connect === "connected") award(app.account, ["hello-connected"]);
    if (record && s?.tasks.cameIn(record)) award(app.account, ["hello-imported"]);
  }

  /** The route as expo-router's segments give it to the gate. */
  const segments = (route: string) => (route === "/chat" ? ["(app)", "chat"] : ["(onboarding)", route.slice(1)]);
  /** What holds the celebration here: the guide's own hold while the globe is owed or being born (Guide.tsx `useHoldCelebrations`). */
  function holds(app: App): string[] {
    const s = launches.get(app);
    const record = app.m.useOnboarding.getState().guide;
    return app.route === "/guide" && s?.born.birthAhead(record, undefined) ? ["globe-birth"] : [];
  }

  /** The root host, between the person's steps: while the gate is open, the next card plays and is kept (`leave`: one is left on screen). */
  function host(app: App, cards: Card[], { leave = false } = {}) {
    const s = launches.get(app);
    if (!s) throw new Error("not following");
    // the root host's part: onboarding still going, as the device's record and the walk say (CelebrationHost)
    s.store.setOnboarding(!(app.m.useOnboarding.getState().onboarded || app.m.onboardingOver()));
    const facts = { foreground: true, route: segments(app.route), keyboard: false, call: false, holds: holds(app) };
    while (s.gate.celebrationGate(facts) === "open" && s.store.showNext()) {
      const showing = s.store.useCelebration.getState().showing;
      if (!showing) break;
      const words = s.words.cardWords(showing.show);
      cards.push({ title: words.title, ids: s.queue.showIds(showing.show), where: app.route });
      if (leave) return;
      s.store.keepShowing();
      s.store.finishShowing();
    }
  }
  /** One step of the person's, then what your Sylo sees of it, then what the host plays. */
  async function step(app: App, cards: Card[], o: { leave?: boolean } = {}) {
    await app.screen();
    sees(app);
    host(app, cards, o);
  }
  async function walkOn(app: App, cards: Card[]) {
    for (let visits = 0; app.route !== "/chat"; visits += 1) {
      await step(app, cards);
      if (visits > 30) throw new Error("no end");
    }
  }
  /** To Autonomy, where the guide used to stand, and the guide opened by its address (the walk never leads there). */
  async function toGuide(app: App, cards: Card[]) {
    while ((app.route as string) !== "/autonomy") await step(app, cards);
    app.route = "/guide";
    app.m.useOnboarding.getState().set({ guide: { connect: null, import: null } });
  }
  /** Something the person does in Chat, and your Sylo awards for it (the first routine, the first note): the host plays what it earns. */
  function earnInChat(app: App, cards: Card[], ids: readonly string[]) {
    award(app.account, ids);
    host(app, cards);
  }
  const FIRST = { title: "Your first sticker!" };

  it("connect first: the introduction plays over the guide as the email connects, with the recovery words kept quietly in it", async () => {
    const app = await launch();
    const cards: Card[] = [];
    await toGuide(app, cards);
    // the recovery words are in the book, unseen, and nothing has played on the way or on arriving at the guide
    expect(podOf(app.account).earned.map((each) => [each.id, each.seen])).toEqual([["hello-kept-words", false]]);
    host(app, cards);
    expect(cards).toEqual([]);
    app.guideActs = ["connect", "import 4", "done"];
    await step(app, cards);
    expect(cards).toEqual([{ ...FIRST, ids: ["hello-connected", "hello-kept-words"], where: "/guide" }]);
    expect(podOf(app.account).introduced).toBe(true);
    // the import's after it: a card of its own, never "first" again
    await step(app, cards);
    expect(cards[1]).toEqual({ title: "Moved in", ids: ["hello-imported"], where: "/guide" });
    await walkOn(app, cards);
    // the rest of onboarding (the name, the level) earns nothing, and the first routine in Chat is a card of its own, never "first" again
    expect(cards).toHaveLength(2);
    earnInChat(app, cards, ["day-routine"]);
    expect(cards.slice(2)).toEqual([{ title: "Like clockwork", ids: ["day-routine"], where: "/chat" }]);
    expect(podOf(app.account).earned.every((each) => each.seen)).toBe(true);
  });

  it("import first: the introduction is Moved in, the recovery words kept with it", async () => {
    const app = await launch();
    const cards: Card[] = [];
    await toGuide(app, cards);
    app.guideActs = ["import 9", "skip connect", "done"];
    await step(app, cards);
    expect(cards).toEqual([{ ...FIRST, ids: ["hello-imported", "hello-kept-words"], where: "/guide" }]);
    await walkOn(app, cards);
    expect(cards).toHaveLength(1);
  });

  it("import with the globe being born: the sticker waits for the moment to end, then plays over the guide", async () => {
    const app = await launch();
    const cards: Card[] = [];
    await toGuide(app, cards);
    app.guideActs = ["skip connect", "import 9 named", "globe born", "done"];
    await step(app, cards);
    await step(app, cards);
    // earned, unseen, and held: the globe is owed
    expect(app.m.useOnboarding.getState().guide?.globe).toBe("due");
    expect(podOf(app.account).earned.find((each) => each.id === "hello-imported")?.seen).toBe(false);
    expect(holds(app)).toEqual(["globe-birth"]);
    expect(cards).toEqual([]);
    // the moment begins and ends: born for good, the hold gone, and the introduction plays on the guide
    await step(app, cards);
    expect(app.m.useOnboarding.getState().guide?.globe).toBe("born");
    expect(cards).toEqual([{ ...FIRST, ids: ["hello-imported", "hello-kept-words"], where: "/guide" }]);
    await walkOn(app, cards);
  });

  it("skip both: nothing plays in onboarding, a first note after it is too small to introduce the book, and the first routine in Chat is the introduction", async () => {
    const app = await launch();
    const cards: Card[] = [];
    app.guideActs = ["skip connect", "skip import", "done"];
    for (let visits = 0; app.route !== "/autonomy"; visits += 1) {
      await step(app, cards);
      if (visits > 30) throw new Error("no end");
    }
    expect(cards).toEqual([]);
    // Autonomy can't reach your Sylo: Not now, nothing set (and a level set earns nothing now either)
    app.offline = true;
    await step(app, cards);
    inChat(app);
    expect(cards).toEqual([]);
    expect(podOf(app.account).introduced).toBe(false);
    // the first note is a small sticker: earned and in the book, but it calls no card, and the book stays unintroduced
    earnInChat(app, cards, ["mem-noted"]);
    expect(cards).toEqual([]);
    expect(podOf(app.account).introduced).toBe(false);
    // the first routine is the introduction: the note rides behind it, and the recovery words are kept with it
    earnInChat(app, cards, ["day-routine"]);
    expect(cards).toEqual([{ ...FIRST, ids: ["day-routine", "mem-noted", "hello-kept-words"], where: "/chat" }]);
    expect(podOf(app.account).introduced).toBe(true);
    expect(podOf(app.account).earned.every((each) => each.seen)).toBe(true);
  });

  it("quiet ones during onboarding (the sweep's): held on the guide, no summary there, and kept with the introduction", async () => {
    const app = await launch();
    const cards: Card[] = [];
    while (app.route !== "/name") await step(app, cards);
    // your Sylo's first wake after the book arrived sweeps what was already true, quietly
    award(app.account, ["hello-kept-words", "mem-noted"], { quiet: true });
    await toGuide(app, cards);
    host(app, cards);
    expect(cards).toEqual([]);
    expect(launches.get(app)?.store.useCelebration.getState().onboarding).toBe(true);
    app.guideActs = ["connect", "skip import", "done"];
    await step(app, cards);
    expect(cards[0]).toEqual({ ...FIRST, ids: ["hello-connected", "hello-kept-words", "mem-noted"], where: "/guide" });
    expect(cards.map((card) => card.title)).not.toContain("You've already earned 2 stickers.");
    await walkOn(app, cards);
  });

  it("someone already past onboarding when the book arrives: one summary card in Chat, and keeping it introduces the book", async () => {
    // an existing tester: onboarded before the book, nothing celebrated, the book not introduced
    const app = await App.launch(newPhone(), newAccount());
    app.guideActs = ["connect", "import 4", "done"];
    await app.walk();
    inChat(app);
    // the release: the sweep awards what was already true, quietly, and the app follows the book from the next launch; the book also holds
    // stickers earned before they were retired, still unseen (the name, a Gmail connection): they are in it, but no part of the news
    award(app.account, ["hello-named", "link-gmail"], { quiet: true });
    award(app.account, ["hello-kept-words", "hello-connected", "hello-imported"], { quiet: true });
    const again = await relaunch(app);
    expect(again.route).toBe("/chat");
    const cards: Card[] = [];
    host(again, cards);
    expect(cards).toEqual([
      {
        title: "You've already earned 3 stickers.",
        ids: ["hello-kept-words", "hello-connected", "hello-imported"],
        where: "/chat",
      },
    ]);
    expect(podOf(again.account).introduced).toBe(true);
    expect(
      podOf(again.account)
        .earned.filter((each) => each.seen)
        .map((each) => each.id),
    ).toEqual(["hello-kept-words", "hello-connected", "hello-imported"]);
    expect(
      podOf(again.account)
        .earned.filter((each) => !each.seen)
        .map((each) => each.id),
    ).toEqual(["hello-named", "link-gmail"]);
    // never "first" after it
    earnInChat(again, cards, ["day-routine"]);
    expect(cards[1]).toEqual({ title: "Like clockwork", ids: ["day-routine"], where: "/chat" });
  });

  it("a quit mid-celebration: nothing was said seen, so the introduction plays again on the guide; a quit after Keep it plays nothing", async () => {
    const app = await launch();
    const cards: Card[] = [];
    await toGuide(app, cards);
    app.guideActs = ["connect"];
    await step(app, cards, { leave: true });
    expect(cards).toEqual([{ ...FIRST, ids: ["hello-connected", "hello-kept-words"], where: "/guide" }]);
    expect(podOf(app.account).introduced).toBe(false);
    expect(podOf(app.account).earned.every((each) => !each.seen)).toBe(true);
    // the app quits with the card on screen, and opens at Autonomy (the guide is off the path): its address opens the guide again
    const again = await relaunch(app);
    expect(again.route).toBe("/autonomy");
    again.route = "/guide";
    host(again, cards);
    expect(cards.slice(1)).toEqual([{ ...FIRST, ids: ["hello-connected", "hello-kept-words"], where: "/guide" }]);
    expect(podOf(again.account).introduced).toBe(true);
    // kept, then quit: nothing comes back
    const third = await relaunch(again);
    host(third, cards);
    expect(cards).toHaveLength(2);
  });
});
