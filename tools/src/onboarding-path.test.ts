// biome-ignore-all lint/security/noSecrets: lines of the app's code, which only look random to the check.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The signed-in onboarding is one path (features/onboarding/path.ts) and one function of the session and the device decides where a person
// lands. These hold the line in the app's source: every place that routes or asks whether onboarding is over goes through it, the screens
// do what the walk test stands in for, the sample-data build keeps the prototype's path (signing in first), and sign-in's welcome back reads
// only what the device kept.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");
const code = (path: string): string => source(path).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");

describe("the sample-data build's onboarding", () => {
  it("is the designed order on the prototype's screens, cut by release.ts, and steps on to the next in the list", () => {
    const store = code("state/onboarding.ts");
    const sample = store.match(/const SAMPLE_STEPS: readonly OnboardingStep\[\] = \(\s*\[([\s\S]*?)\] as const/)?.[1] ?? "";
    expect([...sample.matchAll(/\["([a-z-]+)",/g)].map((m) => m[1])).toEqual([
      "phone",
      "code",
      "arrival",
      "keys",
      "kit",
      "where",
      "computer-words",
      "consent",
      "egg",
      "name",
      "connect",
      "autonomy",
      "done",
    ]);
    expect(store).toContain("export const ONBOARDING_STEPS: readonly OnboardingStep[] = MOCK ? SAMPLE_STEPS : liveSteps(SIGNED_IN_PATH);");
    expect(store).toContain("const next = MOCK ? sampleNext(from) : nextStep(SIGNED_IN_PATH, from, onboardingFacts(useSession.getState(), get()));");
    expect(store).toMatch(/function sampleNext\(from: OnboardingStep\): OnboardingStep \{\s*const i = ONBOARDING_STEPS\.indexOf\(from\);/);
  });
});

describe("where a signed-in person lands", () => {
  it("is decided by the walk wherever the app opens, and the gate is open exactly when the walk is over", () => {
    const store = code("state/onboarding.ts");
    expect(store).toContain("if (!MOCK) return resumeRoute(SIGNED_IN_PATH, onboardingFacts()) ?? START_ROUTE;");
    expect(store).toContain('export const FIRST_STEP: OnboardingStep = ONBOARDING_STEPS[0] ?? "sign-in";');
    expect(store).toContain("export const START_ROUTE: string = STEP_ROUTE[FIRST_STEP];");
    expect(store).toMatch(/const over = useOnboardingOver\(\);\s*return MOCK \|\| over;/);
    expect(store).toContain("return isOver(SIGNED_IN_PATH, onboardingFacts());");
    // what the device holds goes in as facts, never as a route of its own
    expect(store).toMatch(
      /return \{\s*phase,\s*keysDue: s\.keys !== null,\s*wordsAnswered: s\.recoveryAnswered,\s*consented,\s*eggDue: s\.egg !== null,\s*guideDue: s\.guide !== null,\s*autonomyDue: s\.autonomyDue === true,\s*introSeen: s\.introSeen === true,\s*(?:\/\/[^\n]*\s*)?where: isPinned\(\) \? null : whereRoute\(s\.where \?\? null, s\.whereLeft === true \|\| pastWhere\(s\.step\), WHERE_CONTEXT\),\s*onComputer: !isPinned\(\) && s\.where\?\.where === "computer",\s*\};/,
    );
    // the hook the gate, the prompt and the bridge's settle read reads the record through the same function as onboardingOver(), and the account's
    // yes to the AI consent through the same reading as the walk's facts (a yes kept for the account redraws the gate)
    expect(store).toMatch(
      /export function useOnboardingOver\(\): boolean \{\s*const phase = useSession\(sessionPhase\);\s*const consented = useAiConsented\(\);\s*return useOnboarding\(\(s\) => isOver\(SIGNED_IN_PATH, factsFrom\(phase, s, consented\)\)\);\s*\}/,
    );
    expect(store).toMatch(
      /export function useAiConsented\(\): boolean \{\s*const credential = useSession\(\(s\) => s\.credential\);\s*const read = \(\) => consentedBy\(credential\);\s*return useSyncExternalStore\(aiConsent\.subscribe, read, read\);\s*\}/,
    );
    expect(store).toMatch(/return factsFrom\(sessionPhase\(session\), s, consentedBy\(session\.credential\)\);/);
  });

  it("asks for notifications only at a moment the person chose (a routine signed, the card's button, Settings), opens Chat from a tap only when the walk is over, and keeps the device's record in step with it", () => {
    // the session lives in the owner; the layout's bridge only says where the routes are and when the walk is over
    const bridge = `${code("session/owner.ts")}\n${code("session/SessionBridge.tsx")}`;
    expect(bridge).toContain("const over = useOnboardingOver();");
    // never on a timer after the walk: the system's prompt follows the person's own signing of a routine (core/notifications/ask-on-routine.ts)
    expect(bridge).not.toContain("isPastOnboarding");
    expect(bridge).toContain("askWhenRoutineSigned(routines, () => notificationsRef.current)");
    // and the one card the first task or question brings: it offers, and only its button asks (features/chat/notice/NotifyDock.tsx)
    expect(bridge).toContain("offerWhenItMatters(chat, () => notificationsRef.current, offerPlace)");
    // a tap opens its place once the walk is over, read from the same `over`, and waits for it (and for the routes) when it launched the app
    expect(bridge).toContain("useTapReadiness(over);");
    expect(bridge).toContain("new TapRouting((kind, link) => {");
    expect(bridge).toContain("router.navigate((route ?? TAPPED_ROUTES[tappedPlace(kind)]) as Href);");
    expect(bridge).toContain('const TAPPED_ROUTES = { conversation: "/chat", devices: DEVICES_ROUTE, approve: ASKED_ROUTE, tasks: TASKS_ROUTE } as const;');
    expect(bridge).toContain("const readiness = tapReadiness({ sessionLoading, routesUp, at, onboardingOver: over });");
    expect(bridge).toMatch(/useEffect\(\(\) => \{\s*if \(over\) settleOver\(\);\s*\}, \[over\]\);/);
    expect(bridge).toContain(
      "const route = heardHeldProfile({ name: profile.name, character: profile.character, personName: profile.personName ?? null }, at.current);",
    );
    // where the person is now, not where they were when the bridge first drew
    expect(bridge).toMatch(/const pathname = usePathname\(\);\s*const at = useRef\(pathname\);\s*at\.current = pathname;/);
    // a device that kept a standing, or stood on an account in this run, still says welcome back after a sign-out
    expect(bridge).toContain('if (standing === "on" && !wasOn) setWasOn(true);');
    expect(bridge).toContain("const returning = (loaded?.hasStood ?? false) || wasOn;");
    expect(bridge).toMatch(
      /this\.#adopt\(\{\s*credential: undefined,\s*profile: undefined,\s*phoneCheckedFor: undefined,\s*hasStood: this\.loaded\.get\(\)\?\.hasStood \?\? false,\s*hasLeft: !again,\s*\}\);/,
    );
    // what the device kept is in the store before the first publish, taken by your Sylo or not (the walk test's launch stands in for this)
    expect(bridge).toMatch(/if \(kept\.profile\) showKeptProfile\(kept\.profile\);\s*o\.loadKept\(kept\);/);
    // no second opinion: the bridge reads neither the device's record of the end nor the list of steps
    expect(bridge).not.toMatch(/\.onboarded\b|ONBOARDING_STEPS/);
  });

  it("goes on from the session's pages by the walk, and nowhere by the session's phase alone", () => {
    expect(code("session/onward.ts")).toMatch(
      /const route = onwardRoute\(\);\s*if \(!route\) return;\s*if \(root\) goOnAsRoot\(route, router\);\s*else router\.replace\(route as Href\);/,
    );
    // a confirmed sign-in goes on as the walk's root: Back never comes back to the code (features/onboarding/root-step.ts)
    expect(code("screens/(onboarding)/sign-in.tsx")).toContain('useOnward(["signed-out", "sign-in-again"], { root: true });');
    expect(code("screens/(onboarding)/phone-code.tsx")).toContain("goOnAsRoot(to, router);");
    // signed in with no name known yet, the page waits a moment for your Sylo to say what it holds, so Name doesn't flash past
    expect(code("session/onward.ts")).toMatch(/if \(phase !== "meet"\) \{\s*go\(\);\s*return;\s*\}/);
    for (const file of ["session/session.ts", "session/onward.ts", "state/onboarding.ts", "session/owner.ts"]) {
      expect(code(file), file).not.toContain("routeForPhase");
    }
  });
});

describe("the screens the walk test stands in for", () => {
  it("answer the recovery words through the walk, only on a device on the account, with no way back", () => {
    const words = code("screens/(onboarding)/recovery-words.tsx");
    expect(words).toContain('useOnward(["meet", "ready"]);');
    expect(words).toContain("router.replace(STEP_ROUTE[answerRecovery()] as Href);");
    // the Kit can be answered more than once as the session changes (the account's words found again): one answer, one move
    expect(words).toMatch(/const flow = useKitFlow\(recovery, \(\) => \{\s*if \(left\.current\) return;\s*left\.current = true;/);
    // the real Kit on the session's Recovery, read again as it changes, and the words dropped on leaving
    expect(words).toContain("<EmergencyKit flow={flow} name={name} />");
    expect(words).toMatch(/useEffect\(\(\) => \{\s*void flow\.start\(\);\s*\}, \[flow, recovery\]\);/);
    expect(words).toContain("useEffect(() => () => flow.leave(), [flow]);");
    // the sample words are the sample-data build's alone
    expect(words).toContain("export default MOCK ? SampleKit : LiveKit;");
    expect(code("screens/(onboarding)/_layout.tsx")).toContain('<Stack.Screen name="recovery-words" options={{ gestureEnabled: false }} />');
  });

  it("join with recovery that answers the words offer", () => {
    const route = code("screens/(onboarding)/join.tsx");
    expect(route).toContain("joinAnswers(held)");
    expect(route).toContain('useOnward(["join"]);');
  });

  it("step on with the store's advance, as the walk test does", () => {
    // the intro's Next keeps it seen, then steps on (state/onboarding.ts leftIntro)
    expect(code("features/onboarding/arrival/Arrival.tsx")).toContain("const step = leftIntro();");
    expect(code("state/onboarding.ts")).toMatch(
      /export function leftIntro\(\): OnboardingStep \{\s*useOnboarding\.getState\(\)\.set\(\{ introSeen: true \}\);\s*return useOnboarding\.getState\(\)\.advance\("arrival"\);\s*\}/,
    );
    // Make it yours steps on and starts no guide record (state/onboarding.ts madeItYours); recording the agreement (at the code) makes the egg due, and the egg's hatch and its
    // Continue keep the device's record
    expect(code("screens/(onboarding)/name.tsx")).toContain("const step = madeItYours();");
    expect(code("state/onboarding.ts")).toMatch(
      /export function madeItYours\(\): OnboardingStep \{\s*return useOnboarding\.getState\(\)\.advance\("name"\);\s*\}/,
    );
    expect(code("features/onboarding/egg/Egg.tsx")).toMatch(/patch\(\{ emerged: true \}\);\s*if \(!devState\) eggHatched\(\);/);
    expect(code("features/onboarding/egg/Egg.tsx")).toContain("const next = STEP_ROUTE[leftEgg()];");
    // and opens hatched where it hatched before (read once, before the hatch writes it)
    expect(code("features/onboarding/egg/Egg.tsx")).toContain('const [hatchedBefore] = useState(() => useOnboarding.getState().egg === "hatched");');
    expect(code("features/onboarding/egg/Egg.tsx")).toContain('if (hatchedBefore) return devStart("hatched", base, meta);');
    // signing in is the agreement: recorded where the code is verified, on the real sign-in and the sample-data number alike
    expect(code("screens/(onboarding)/phone-code.tsx")).toMatch(/recordConsent\(\);\s*const step = useOnboarding\.getState\(\)\.advance\("code"\);/);
    expect(code("screens/(onboarding)/sign-in.tsx")).toMatch(/recordConsent\(\);\s*signIn\(credential\);/);
    expect(code("features/onboarding/flow.ts")).toContain("const step = useOnboarding.getState().advance(from);");
  });
});

describe("sign-in's welcome back", () => {
  it("says welcome back on a device the session says signed in before, and only with a backend (sample data: its dev state)", () => {
    const route = code("screens/(onboarding)/sign-in.tsx");
    expect(route).toContain("const returning = useSession((s) => s.returning);");
    expect(route).toContain("returning={returning}");
    expect(route).toContain('returning={__DEV__ && params.returning === "1"}');
    expect(code("features/onboarding/signin/SignIn.tsx")).toContain("title={returning ? COPY.welcomeBack : COPY.welcome}");
    // the intro after sign-in has no welcome back: returning people never see it
    expect(code("features/onboarding/arrival/Arrival.tsx")).not.toMatch(/returning|useSession/);
  });

  it("is told from the standing the device kept, read and never written", () => {
    expect(code("session/owner.ts")).toContain("readKept(store, { isCompanion })");
    expect(code("session/kept.ts")).toContain("hasKeptStanding(store).catch(() => false)");
    expect(code("core/recovery/standing.ts")).toMatch(
      /export async function hasKeptStanding\(store: DeviceStore\): Promise<boolean> \{\s*return \(await store\.get\(STANDING_KEY\)\.catch\(\(\) => undefined\)\) !== undefined;\s*\}/,
    );
  });
});
