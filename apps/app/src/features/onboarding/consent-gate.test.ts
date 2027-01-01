// The yes to what is sent to the AI services (App Store 5.1.1(i), 5.1.2(i)): asked in the iPhone app alone, of each account whose yes the backend doesn't
// hold for the disclosure shown now, before anything after it on the walk. A sign-out keeps it, another account on the phone is asked, review is always.
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { SHARED_FOR_REPLIES } from "../privacy/disclosure";
import {
  AI_CONSENT_VERSION,
  type AiConsentCache,
  type AiConsentRecord,
  type AiConsentSource,
  acceptAiConsent,
  asksAiConsent,
  consentAccount,
  consentCurrent,
  settleAiConsent,
  withdrawAiConsent,
} from "./ai-consent";
import { CONSENT, CONSENT_SHORT } from "./consent-words";
import { isOver, liveSteps, resumeRoute, screensNotLive, signedInPath } from "./path";

const source = (relative: string) => ts.sys.readFile(filePathOf(new URL(relative, import.meta.url))) ?? "";

const asked = signedInPath({ keys: false, autonomy: false, recoveryWords: false, aiConsent: true });
const notAsked = signedInPath({ keys: false, autonomy: false, recoveryWords: false });
const person = {
  phase: "ready",
  keysDue: false,
  wordsAnswered: true,
  consented: false,
  eggDue: false,
  guideDue: false,
  autonomyDue: false,
  introSeen: true,
} as const;

describe("where it is asked", () => {
  it("is the iPhone app alone: an iPad runs the same app, and Android, the web and the desktop app (a web bundle) never ask", () => {
    expect(asksAiConsent("ios")).toBe(true);
    for (const os of ["android", "web", "windows", "macos", "", undefined]) expect(asksAiConsent(os), String(os)).toBe(false);
  });

  it("where it isn't asked there is no step, its page is hidden, and nobody is held: a person who never said yes opens the app", () => {
    expect(liveSteps(notAsked)).not.toContain("consent");
    expect(screensNotLive(notAsked)).toContain("consent");
    expect(resumeRoute(notAsked, person)).toBe("/chat");
    expect(isOver(notAsked, person)).toBe(true);
    expect(resumeRoute(notAsked, { ...person, phase: "meet", eggDue: true })).toBe("/egg");
  });
});

describe("the gate", () => {
  it("holds a signed-in person on the consent screen until they say yes, and the app is not open to them meanwhile", () => {
    expect(liveSteps(asked)).toContain("consent");
    expect(resumeRoute(asked, person)).toBe("/consent");
    expect(isOver(asked, person)).toBe(false);
  });

  it("opens the app once they say yes", () => {
    expect(resumeRoute(asked, { ...person, consented: true })).toBe("/chat");
    expect(isOver(asked, { ...person, consented: true })).toBe(true);
  });

  it("is asked before the egg and Make it yours, so before a new person's first message, and after signing in", () => {
    expect(resumeRoute(asked, { ...person, phase: "meet", eggDue: true })).toBe("/consent");
    expect(resumeRoute(asked, { ...person, phase: "meet" })).toBe("/consent");
    expect(resumeRoute(asked, { ...person, phase: "signed-out" })).toBe("/sign-in");
    expect(resumeRoute(asked, { ...person, phase: "join" })).toBe("/new-device");
  });
});

describe("the router", () => {
  it("opens the app, Chat and Settings with it, only to someone whose walk is over, so nothing can be sent before the yes", () => {
    const layout = source("../../app/_layout.tsx");
    const state = source("../../state/onboarding.ts");
    expect(layout).toContain("const open = useAppOpen();");
    expect(layout).toMatch(/<Stack\.Protected guard=\{open\}>\s*(?:\{[^\n]*\}\s*)?<Stack\.Screen name="\(app\)"/);
    expect(state).toMatch(/export function useAppOpen\(\): boolean \{\s*const over = useOnboardingOver\(\);\s*return MOCK \|\| over;/);
  });
});

describe("an account's yes", () => {
  it("answers the disclosure shown now: none, or one to an older version, asks again", () => {
    expect(AI_CONSENT_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(consentCurrent(null)).toBe(false);
    expect(consentCurrent({ version: AI_CONSENT_VERSION, at: 1 })).toBe(true);
    expect(consentCurrent({ version: "2099-01-01", at: 1 })).toBe(true);
    expect(consentCurrent({ version: "2026-01-01", at: 1 })).toBe(false);
  });

  it("is asked again when what the screen discloses changes: the version names the list and the line it was written for", () => {
    // a change here is a new disclosure: set AI_CONSENT_VERSION to the day of the change, then this
    expect({ version: AI_CONSENT_VERSION, recipients: SHARED_FOR_REPLIES.map((r) => r.id), sentTo: CONSENT.sentTo, sent: CONSENT.sent.length }).toEqual({
      version: "2026-12-09",
      recipients: ["openrouter", "openai", "minimax", "groq", "mistral", "pictures", "exa", "composio", "weather", "places", "wikipedia"],
      sentTo: "Sent to: OpenRouter and its model hosts, OpenAI, MiniMax, Groq, Mistral, Microsoft, Google, Exa, Composio, Open-Meteo, Photon and Wikipedia.",
      sent: 8,
    });
  });

  it("is kept by the account a credential signs in to, never by the sign-in", () => {
    expect(consentAccount({ kind: "session", session: "a", user: "u1" })).toBe("u1");
    expect(consentAccount({ kind: "session", session: "b", user: "u1" })).toBe("u1");
    expect(consentAccount({ kind: "session", session: "a", user: "u2" })).toBe("u2");
    expect(consentAccount({ kind: "dev", token: "t" })).toBe("dev");
    expect(consentAccount(undefined)).toBeUndefined();
  });
});

/** This phone's storage, kept across launches within a test: each launch reads what the last one wrote. */
const kept = new Map<string, string>();
/** The backend's records, by user, kept across launches and phones within a test; `reviewer` is the deployment's review address, never answered. */
const held = new Map<string, AiConsentRecord>();
const backend = { reachable: true, reviewer: "", clock: 1 };
const ended: string[] = [];

/** The session's people routes for `user`, over the records above, as the backend answers them (rules 184, 220 and 221). */
function people(user: string) {
  const down = { ok: false, reason: "network" } as const;
  return {
    standing: async () => {
      if (!backend.reachable) return down;
      const record = user === backend.reviewer ? undefined : held.get(user);
      return { ok: true, value: { restricted: false, ...(record === undefined ? {} : { aiConsent: record }) } } as const;
    },
    recordAiConsent: async (version: string) => {
      if (!backend.reachable) return down;
      const was = held.get(user);
      if (was === undefined || was.version < version) held.set(user, { version, at: (backend.clock += 1) });
      return { ok: true, value: held.get(user) as AiConsentRecord } as const;
    },
    withdrawAiConsent: async () => {
      if (!backend.reachable) return down;
      held.delete(user);
      return { ok: true, value: null } as const;
    },
  };
}

/** Lets the read a sign-in starts (state/ai-consent.ts) come back. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

async function launch(os: "ios" | "android" | "web" = "ios") {
  vi.resetModules();
  vi.stubEnv("EXPO_OS", os);
  // the name and look sync is imported on the spot by a step change and nobody awaits it: a stand-in, as consent.test.ts says
  vi.doMock("../../state/profile-sync", () => ({ loadProfileSync: () => Promise.resolve({ syncProfile: () => {} }) }));
  vi.doMock("@/api/config", () => ({ MOCK: false }));
  vi.doMock("@/release", () => import("../../release"));
  vi.doMock("@/session/session", () => import("../../session/session"));
  vi.doMock("@/state/onboarding", () => import("../../state/onboarding"));
  vi.doMock("@/features/onboarding/path", () => import("./path"));
  // ending the session as Log out does reaches the whole app: what it did is noted instead
  vi.doMock("@/auth/endSession", () => ({ endSession: async () => void ended.push("signed out") }));
  vi.doMock("../../state/storage", async () => {
    const { createJSONStorage } = await import("zustand/middleware");
    return {
      zustandStorage: createJSONStorage(() => ({
        getItem: (name: string) => kept.get(name) ?? null,
        setItem: (name: string, value: string) => void kept.set(name, value),
        removeItem: (name: string) => void kept.delete(name),
      })),
    };
  });
  const app = await import("../../state/onboarding");
  const { deviceAiConsent } = await import("../../state/ai-consent");
  const answers = await import("./consent-answers");
  const { useSession } = await import("../../session/session");
  const signIn = (user: string) =>
    useSession.setState({
      loaded: true,
      credential: { kind: "session", session: "s", user },
      standing: "on",
      profile: { name: "Juno", character: "fox", isHeld: true },
      people: people(user),
    } as never);
  // what endSession does to the walk's store and the session; the account's yes is in neither
  const signOut = () => {
    app.useOnboarding.getState().reset();
    useSession.setState({ credential: undefined, profile: undefined, people: undefined } as never);
  };
  return { app, cache: deviceAiConsent, answers, signIn, signOut };
}

function reset() {
  kept.clear();
  held.clear();
  Object.assign(backend, { reachable: true, reviewer: "", clock: 1 });
  ended.length = 0;
}

describe("the yes on an iPhone", () => {
  beforeEach(reset);
  afterEach(() => vi.unstubAllEnvs());

  it("is a step of the walk, between where your Sylo lives and the egg", async () => {
    const { app } = await launch();
    const steps = app.ONBOARDING_STEPS;
    expect(steps).toContain("consent");
    expect(steps.indexOf("consent")).toBeGreaterThan(steps.indexOf("where"));
    expect(steps.indexOf("consent")).toBeLessThan(steps.indexOf("egg"));
  });

  it("is not met by signing in: the Terms the sign-in's line agrees to are a different answer", async () => {
    const { app, signIn } = await launch();
    signIn("u1");
    await settled();
    app.recordConsent();
    expect(app.useOnboarding.getState().consentedAt).not.toBeNull();
    expect(app.onboardingFacts().consented).toBe(false);
    expect(app.onboardingOver()).toBe(false);
    expect(app.onwardRoute()).toBe("/consent");
  });

  it("is met by Allow, recorded at the backend before it is kept here and before the walk goes on", async () => {
    const { app, cache, answers, signIn } = await launch();
    signIn("u1");
    await settled();
    expect(await answers.allowAiConsent()).toBe("/chat");
    expect(held.get("u1")).toMatchObject({ version: AI_CONSENT_VERSION });
    expect(cache.accepted("u1")).toEqual(held.get("u1"));
    expect(app.onboardingFacts().consented).toBe(true);
    expect(app.onboardingOver()).toBe(true);
  });

  it("is not taken when Allow can't reach the backend: nothing is kept, the walk stays on the screen, and Allow works once it can", async () => {
    const { app, cache, answers, signIn } = await launch();
    signIn("u1");
    await settled();
    backend.reachable = false;
    expect(await answers.allowAiConsent()).toBeUndefined();
    expect(held.has("u1")).toBe(false);
    expect(cache.accepted("u1")).toBeNull();
    expect(app.onwardRoute()).toBe("/consent");
    backend.reachable = true;
    expect(await answers.allowAiConsent()).toBe("/chat");
  });

  it("waits for a device another one removed to join again: never the screen it couldn't answer, then the answer goes through", async () => {
    const { app, answers, signIn } = await launch();
    signIn("u1");
    await settled();
    expect(app.onwardRoute()).toBe("/consent");
    const { useSession } = await import("../../session/session");
    // a removed device proves nothing for the account, so its people routes send nothing (core/people/backend.ts)
    useSession.setState({ standing: "off", people: undefined } as never);
    expect(app.onwardRoute()).toBe("/new-device");
    expect(app.onboardingOver()).toBe(false);
    signIn("u1");
    await settled();
    expect(app.onwardRoute()).toBe("/consent");
    expect(await answers.allowAiConsent()).toBe("/chat");
  });

  it("stays with the account through a sign-out: the same account signing in again goes straight on, before and after the backend answers", async () => {
    let phone = await launch();
    phone.signIn("u1");
    await settled();
    await phone.answers.allowAiConsent();
    phone.signOut();
    expect(phone.app.onboardingFacts().consented).toBe(false);
    phone.signIn("u1");
    expect(phone.app.onwardRoute()).toBe("/chat");
    await settled();
    expect(phone.app.onwardRoute()).toBe("/chat");
    phone = await launch();
    phone.signIn("u1");
    expect(phone.app.entryRoute({ onboarded: false, consentedAt: null })).toBe("/chat");
  });

  it("never counts for another account on the same phone: the second is asked for its own, and the first keeps its yes", async () => {
    const { app, cache, answers, signIn, signOut } = await launch();
    signIn("u1");
    await settled();
    await answers.allowAiConsent();
    signOut();
    signIn("u2");
    await settled();
    expect(app.onboardingFacts().consented).toBe(false);
    expect(app.onwardRoute()).toBe("/consent");
    expect(app.onboardingOver()).toBe(false);
    expect(cache.accepted("u2")).toBeNull();
    expect(cache.accepted("u1")).not.toBeNull();
  });

  it("given on another device, is taken from the backend at sign-in on a phone that never saw it", async () => {
    held.set("u1", { version: AI_CONSENT_VERSION, at: 7 });
    const { app, cache, signIn } = await launch();
    signIn("u1");
    // until the backend answers, the screen is shown: asking twice is harmless, sending without asking is not
    expect(app.onwardRoute()).toBe("/consent");
    await settled();
    expect(cache.accepted("u1")).toEqual({ version: AI_CONSENT_VERSION, at: 7 });
    expect(app.onwardRoute()).toBe("/chat");
  });

  it("is asked when the backend can't be read and this phone holds no yes", async () => {
    held.set("u1", { version: AI_CONSENT_VERSION, at: 7 });
    backend.reachable = false;
    const { app, signIn } = await launch();
    signIn("u1");
    await settled();
    expect(app.onwardRoute()).toBe("/consent");
  });

  it("withdrawn on another device, goes from this phone too once the backend says so: the account meets the screen again", async () => {
    const { answers, signIn } = await launch();
    signIn("u1");
    await settled();
    await answers.allowAiConsent();
    held.delete("u1");
    const again = await launch();
    again.signIn("u1");
    expect(again.app.onwardRoute()).toBe("/chat");
    await settled();
    expect(again.cache.accepted("u1")).toBeNull();
    expect(again.app.onwardRoute()).toBe("/consent");
  });

  it("is always asked of the review address: the backend never answers its yes, so each launch on each device meets the screen", async () => {
    backend.reviewer = "review";
    const iphone = await launch();
    iphone.signIn("review");
    await settled();
    expect(iphone.app.onwardRoute()).toBe("/consent");
    expect(await iphone.answers.allowAiConsent()).toBe("/chat");
    // the same iPhone launched again, then an iPad that never saw the account
    const again = await launch();
    again.signIn("review");
    await settled();
    expect(again.app.onwardRoute()).toBe("/consent");
    kept.clear();
    const ipad = await launch();
    ipad.signIn("review");
    await settled();
    expect(ipad.app.onwardRoute()).toBe("/consent");
  });

  it("is asked again of an account whose yes was to an older disclosure", async () => {
    held.set("u1", { version: "2026-01-01", at: 3 });
    const { app, answers, signIn } = await launch();
    signIn("u1");
    await settled();
    expect(app.onwardRoute()).toBe("/consent");
    await answers.allowAiConsent();
    expect(held.get("u1")?.version).toBe(AI_CONSENT_VERSION);
    expect(app.onwardRoute()).toBe("/chat");
  });

  it("holds a person who signed in on a build before the screen and never said yes: the next launch opens on it", async () => {
    // what an older build kept for someone through the walk: Terms agreed at sign-in, the words answered, onboarding over
    kept.set(
      "sylo.onboarding",
      JSON.stringify({ state: { step: "done", onboarded: true, consentedAt: 1, recoveryAnswered: true, introSeen: true, agentName: "Juno" }, version: 5 }),
    );
    const { app, signIn } = await launch();
    signIn("u1");
    await settled();
    expect(app.entryRoute({ onboarded: true, consentedAt: 1 })).toBe("/consent");
    expect(app.onboardingOver()).toBe(false);
  });

  it("keeps only what it wrote: a damaged copy is no yes, and no account id reaches an object's prototype", async () => {
    kept.set("sylo.ai-consent", JSON.stringify({ state: { accepted: { u1: { version: 5 }, u2: "yes", u3: null } }, version: 1 }));
    const { cache } = await launch();
    for (const user of ["u1", "u2", "u3", "__proto__", "constructor", "toString"]) expect(cache.accepted(user), user).toBeNull();
    cache.keep("__proto__", { version: AI_CONSENT_VERSION, at: 1 });
    expect(cache.accepted("__proto__")).not.toBeNull();
    expect(cache.accepted("u9")).toBeNull();
    expect(({} as Record<string, unknown>).version).toBeUndefined();
  });
});

describe("Android, the web and the desktop app", () => {
  beforeEach(reset);
  afterEach(() => vi.unstubAllEnvs());

  it.each(["android", "web"] as const)("on %s, walk no consent and hold nobody: an account that never said yes opens the app", async (os) => {
    const { app, signIn } = await launch(os);
    expect(app.ONBOARDING_STEPS).not.toContain("consent");
    signIn("u1");
    await settled();
    expect(app.onboardingFacts().consented).toBe(false);
    expect(app.onwardRoute()).toBe("/chat");
    expect(app.onboardingOver()).toBe(true);
  });
});

describe("the answers", () => {
  beforeEach(reset);
  afterEach(() => vi.unstubAllEnvs());

  it("Don't allow signs the person out and records nothing, here or at the backend, so the account is asked again at its next sign-in", async () => {
    const { app, cache, answers, signIn, signOut } = await launch();
    signIn("u1");
    await settled();
    await answers.denyAiConsent();
    expect(ended).toEqual(["signed out"]);
    expect(held.has("u1")).toBe(false);
    expect(cache.accepted("u1")).toBeNull();
    signOut();
    signIn("u1");
    await settled();
    expect(app.onwardRoute()).toBe("/consent");
  });

  it("Allow goes on to Chat and signs nobody out", async () => {
    const { answers, signIn } = await launch();
    signIn("u1");
    await settled();
    expect(await answers.allowAiConsent()).toBe("/chat");
    expect(ended).toEqual([]);
  });

  it("Withdraw deletes the yes at the backend and here, then signs the person out; one that doesn't arrive changes nothing", async () => {
    const { app, cache, answers, signIn } = await launch();
    signIn("u1");
    await settled();
    await answers.allowAiConsent();
    backend.reachable = false;
    expect(await answers.withdrawAndSignOut()).toBe(false);
    expect(held.has("u1")).toBe(true);
    expect(cache.accepted("u1")).not.toBeNull();
    expect(ended).toEqual([]);
    backend.reachable = true;
    expect(await answers.withdrawAndSignOut()).toBe(true);
    expect(held.has("u1")).toBe(false);
    expect(cache.accepted("u1")).toBeNull();
    expect(ended).toEqual(["signed out"]);
    expect(app.onwardRoute()).toBe("/consent");
  });

  it("are drawn as equals: two full buttons of one size, neither a link, a footnote or the quieter decline", () => {
    const screen = source("./Consent.tsx");
    expect(screen).not.toContain("DeclineButton");
    const buttons = screen.match(/<Button\b[\s\S]*?\/>/g) ?? [];
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toMatch(/^<Button\s+label=\{CONSENT\.allow\}\s+onPress=\{allow\}/);
    expect(buttons[1]).toMatch(/^<Button\s+variant="secondary"\s+label=\{CONSENT\.deny\}\s+onPress=\{deny\}/);
    for (const button of buttons) expect(button).not.toMatch(/\bsize=|block=\{false\}/);
    // and the heading says what is sent and to whom, with the Privacy Policy (who receives what, in full) under the answers
    for (const shown of ["lede={CONSENT_SHORT.lede}", "SITE.privacy"]) expect(screen.indexOf(shown), shown).toBeGreaterThan(-1);
  });
});

describe("the device's copy and the backend's record", () => {
  function cacheOf(): AiConsentCache & { readonly map: Map<string, AiConsentRecord> } {
    const map = new Map<string, AiConsentRecord>();
    return {
      map,
      accepted: (account) => map.get(account) ?? null,
      keep: (account, record) => void map.set(account, { ...record }),
      forget: (account) => void map.delete(account),
      subscribe: () => () => {},
    };
  }

  it("never lets a read that was on its way undo an Allow or a withdrawal made meanwhile", async () => {
    let answer: (value: AiConsentRecord | null) => void = () => {};
    const source: AiConsentSource = {
      read: () => new Promise((resolve) => (answer = resolve)),
      record: async (version) => ({ version, at: 9 }),
      withdraw: async () => true,
    };
    const cache = cacheOf();
    const reading = settleAiConsent(source, cache, "u1");
    expect(await acceptAiConsent(source, cache, "u1", AI_CONSENT_VERSION)).toBe(true);
    answer(null);
    await reading;
    expect(cache.accepted("u1")).toEqual({ version: AI_CONSENT_VERSION, at: 9 });
    const again = settleAiConsent(source, cache, "u1");
    expect(await withdrawAiConsent(source, cache, "u1")).toBe(true);
    answer({ version: AI_CONSENT_VERSION, at: 9 });
    await again;
    expect(cache.accepted("u1")).toBeNull();
  });

  it("keeps nothing here for an Allow the backend didn't take, and leaves the copy for a read that failed", async () => {
    const source: AiConsentSource = { read: async () => "unknown", record: async () => undefined, withdraw: async () => false };
    const cache = cacheOf();
    expect(await acceptAiConsent(source, cache, "u1", AI_CONSENT_VERSION)).toBe(false);
    expect(cache.accepted("u1")).toBeNull();
    cache.keep("u1", { version: AI_CONSENT_VERSION, at: 1 });
    await settleAiConsent(source, cache, "u1");
    expect(cache.accepted("u1")).not.toBeNull();
    expect(await withdrawAiConsent(source, cache, "u1")).toBe(false);
    expect(cache.accepted("u1")).not.toBeNull();
  });
});

describe("what the screen tells the person", () => {
  it("says what is sent", () => {
    const sent = CONSENT.sent.join(" ").toLowerCase();
    for (const word of ["messages", "files", "photos", "voice", "accounts"]) expect(sent).toContain(word);
    for (const word of ["messages", "photos"]) expect(CONSENT_SHORT.lede).toContain(word);
  });

  it("names the main AI service on the screen itself, not only behind the full list", () => {
    expect(CONSENT_SHORT.lede).toMatch(/AI services like OpenRouter/);
    const short = Object.values(Object.getOwnPropertyDescriptors(CONSENT_SHORT))
      .map((d) => d.get?.call(CONSENT_SHORT) ?? d.value)
      .join(" ");
    expect(short).not.toMatch(/\b(?:agents?|assistants?|bots?|machines?)\b|—/i);
  });

  it("names who receives it from the one list, each with what it gets, and says they are the only ones", () => {
    for (const r of SHARED_FOR_REPLIES) expect(r.what.length, r.id).toBeGreaterThan(20);
    expect(CONSENT.lede).toContain("These are the only services that receive it.");
  });

  it("asks in plain words: Allow, and a Don't allow that says it signs you out", () => {
    expect(CONSENT.allow).toBe("Allow and continue");
    expect(CONSENT.deny).toMatch(/^Don[’']t allow/);
    expect(CONSENT.deny).toMatch(/sign out/i);
    expect(CONSENT.denyHint).toMatch(/Nothing is sent/);
    const words = [...Object.values(Object.getOwnPropertyDescriptors(CONSENT)).map((d) => d.get?.call(CONSENT) ?? d.value)].flat().join(" ");
    expect(words).not.toMatch(/\b(?:agents?|assistants?|bots?|machines?)\b|—/i);
  });
});
