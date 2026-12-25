// biome-ignore-all lint/security/noSecrets: lines of the app's code, which only look random to the check.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Sign-in, the Emergency Kit and Join on the prototype's look: their flows are tested in the app (signin/flow.test.ts, kit/flow.test.ts,
// join/flow.test.ts, walk.test.ts). These hold what a node test can't render: the routes hand the flows the session's real pieces, the
// screens' timers and leaving do what the flows' tests stand in for, the sample stand-ins are the sample-data build's alone, nothing that
// holds words logs, and src/core's screens are no longer what the signed-in onboarding shows.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");
const code = (path: string): string => source(path).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
const files = (dir: string): string[] =>
  readdirSync(join(APP, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));

describe("the sign-in route", () => {
  it("drives the flow with the session's backend, identity and sign-in, goes on by the walk, and says why on a sign-in once more", () => {
    const route = code("screens/(onboarding)/sign-in.tsx");
    expect(route).toContain("const flow = useFlow({ client, identity, onSignedIn,");
    expect(route).toContain('useOnward(["signed-out", "sign-in-again"], { root: true });');
    expect(route).toContain("{...(isAgain ? { reason: signInAgainLine() } : {})}");
    expect(route).toContain("acceptsDevTokens={endpoints.acceptsDevTokens}");
    expect(route).toContain("export default MOCK ? SampleSignIn : LiveSignIn;");
    // sent back to sign in once more while still on the page: the address again
    expect(route).toMatch(/useEffect\(\(\) => \{\s*if \(isAgain\) flow\.again\(\);\s*\}, \[isAgain, flow\]\);/);
    // the flow reads the latest session at each call, never the one at mount
    expect(route).toMatch(/latest\.current = deps;\s*const \[flow\] = useState\(\(\) => new SignInFlow\(\(\) => latest\.current, seed\)\);/);
    expect(route).not.toContain("@/core/auth/sign-in-screen");
  });

  it("hands the session on only after the seal closes, never loses it on leaving, and empties the wells after a shake", () => {
    const screen = code("features/onboarding/signin/SignIn.tsx");
    expect(screen).toMatch(
      /setTimeout\(\s*\(\) => \{\s*input\.current\?\.blur\(\);\s*flow\.finish\(\);\s*\},\s*ms\(codeRightDoneMs\(wells\) \+ HAND_ON_MS\),?\s*\)/,
    );
    // the page itself, not the code step: a code still being checked when it goes hands its session on as it lands
    expect(screen).toMatch(/const view = useFlowView\(flow\);\s*useEffect\(\(\) => \{\s*flow\.arrive\(\);\s*return \(\) => flow\.leave\(\);\s*\}, \[flow\]\);/);
    expect(screen).not.toContain("() => flow.finish(), [flow]");
    expect(screen).toContain("const t = setTimeout(() => flow.settleWrong(), ms(codeWrongDoneMs(wells)));");
    expect(screen).toContain("const t = setTimeout(() => flow.tick(), 1000);");
    // Back and Android's back from the code go to the address, not out of sign-in
    expect(screen).toMatch(/if \(view\.step === "code"\) flow\.backToEmail\(\);\s*else leave\(\);/);
    expect(screen).toContain('flow.view.step === "code" ? (flow.backToEmail(), true) : false');
    // the code's wells are the shared CodeField; a whole code from Mail or Messages goes through the flow
    expect(screen).toContain("onChangeText={(text) => void flow.typeCode(text)}");
    // their kind is the flow's, so a server of the person's own gets letter wells with nothing offered to fill them in (ui/codeInput.ts)
    expect(screen).toContain("kind={codes}");
    expect(screen).toContain("const codes = flow.codes;");
  });
});

describe("the Emergency Kit", () => {
  it("has no Not now of its own, and goes on without words only where it can't make them or they were refused", () => {
    const kit = code("features/onboarding/kit/EmergencyKit.tsx");
    expect(kit).not.toMatch(/Skip|Later/);
    // the one Not now is the computer path's offer before the egg: shown only where a route passes onNotNow, and only that route does
    expect(kit.match(/Not now/g)).toHaveLength(1);
    expect(kit).toContain('{later ? <Button label={t`Not now`} variant="ghost" haptic={null} disabled={held} onPress={onNotNow} /> : null}');
    expect(kit).toContain("const later = onNotNow !== undefined &&");
    // only the computer path's route hands the Kit a Not now (other screens have props of that name for their own sheets)
    const passing = files("")
      .filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts"))
      .filter((f) => /<EmergencyKit\b[^>]*\bonNotNow=/.test(code(f)));
    expect(passing.sort()).toEqual(["screens/(onboarding)/computer-words.tsx"]);
    expect(code("screens/(onboarding)/recovery-words.tsx")).not.toContain("onNotNow");
    expect(kit).toContain('if (view.phase === "cannot") return <Button label={t`Continue`} onPress={() => flow.goOn()} />;');
    expect(kit.match(/flow\.goOn\(\)/g)).toHaveLength(2);
    expect(kit).toMatch(/if \(view\.refused\) \{[\s\S]*?flow\.goOn\(\)/);
    // nothing to do with the words (I've saved it, Save it for me, Save a copy) is offered until a word was looked at
    expect(kit).toMatch(
      /if \(!view\.seen\) return <View style=\{styles\.placeholder\} \/>;[\s\S]*const saved = \(\s*<Button\s*label=\{retry \? t`Try again` : t`I’ve saved it`\}/,
    );
  });

  it("draws the words only on the card, under the fog, covered and refogged whenever the app leaves the foreground", () => {
    const card = code("features/kit/KitCard.tsx");
    expect(card).toMatch(
      /AppState\.addEventListener\("change", \(s\) => \{\s*if \(s === "active"\) setCovered\(false\);\s*else \{\s*setCovered\(true\);\s*setShowAll\(false\);\s*setResetKey\(\(k\) => k \+ 1\);/,
    );
    expect(card).toContain("{covered || captured ? <View style={[StyleSheet.absoluteFill, styles.coverAll, { backgroundColor: c.bg.surface }]} /> : null}");
    expect(card).toContain("accessibilityElementsHidden={!readable}");
    // the web: react-native-web reads neither accessibilityElementsHidden nor importantForAccessibility, only aria-hidden. Without it the
    // words under the fog are in the page for any screen reader to read before Show words
    expect(card).toMatch(/<View\s+style=\{styles\.words\}\s+aria-hidden=\{!readable\}/);
    expect(card).toContain("selectable={false}");
    // the real Kit hands the card nothing but the view's words
    expect(code("features/onboarding/kit/EmergencyKit.tsx")).toContain("words={view.words}");
    // the card tells "seen" once in its life: new words after a refusal need a fresh card, or "I've saved it" never comes back
    expect(card).toMatch(/if \(shownNow && !seen\.current\) \{\s*seen\.current = true;\s*onSeen\?\.\(\);/);
    expect(code("features/onboarding/kit/EmergencyKit.tsx")).toMatch(/<KitCard\s+key=\{view\.batch\}/);
  });

  it("on its route reads the session's Recovery again as it changes, and drops the words on leaving", () => {
    const route = code("screens/(onboarding)/recovery-words.tsx");
    expect(route).toContain("const recovery = useSession((s) => s.recovery);");
    expect(route).toContain("useEffect(() => () => flow.leave(), [flow]);");
    expect(route).not.toContain("@/core/recovery/recovery-words-screen");
  });
});

describe("the same errors as src/core's screens", () => {
  // the flows copy src/core's lines (its screens don't export them): each line src/core's screen says, the flow says word for word
  const linesOf = (text: string): string[] => [...text.matchAll(/(?:return|fail\()\s*t?([`"])((?:(?!\1).)+)\1/g)].map((m) => m[2] ?? "");

  it("sign-in says every line src/core's sign-in screen says, for the same problems", () => {
    const core = linesOf(code("core/auth/sign-in-screen.tsx").replace(/fail\(found === "empty" \? ("[^"]+") : ("[^"]+")\)/, "fail($1); fail($2)"));
    expect(core.length).toBeGreaterThanOrEqual(10);
    const flow = source("features/onboarding/signin/flow.ts");
    for (const line of core) {
      expect(flow, line).toContain(line);
    }
  });

  it("Join says every line src/core's entry screen says, for the same problems", () => {
    const core = linesOf(code("core/recovery/recovery-entry-screen.tsx"));
    expect(core.length).toBeGreaterThanOrEqual(4);
    const flow = source("features/onboarding/join/flow.ts");
    // the two lines that are not a plain return: the count's plural and the unknown word's line
    expect(flow).toContain("You've entered # word. Your recovery words are 24.");
    expect(flow).toContain("isn't one of the recovery words. Check its spelling.");
    for (const line of core) {
      expect(flow, line).toContain(line);
    }
  });
});

describe("the dev-only ?cover=0", () => {
  // A browser screenshot hides the page, which covers and refogs the card; the sample-data build's dev states take ?cover=0 to be pictured.
  // It must never reach a card that draws real words: only the sample-data route passes it, only in a dev build, and the card checks too.
  const route = code("screens/(onboarding)/recovery-words.tsx");
  const between = (text: string, from: string, to: string): string => {
    const start = text.indexOf(from);
    const end = text.indexOf(to, start + from.length);
    expect(start, from).toBeGreaterThanOrEqual(0);
    expect(end, to).toBeGreaterThan(start);
    return text.slice(start, end);
  };

  it("is read only by the sample-data Kit, in a dev build, and the sample-data Kit is only that build's", () => {
    expect(code("api/config.ts")).toContain('export const MOCK: boolean = __DEV__ && process.env.EXPO_PUBLIC_SYLO_MOCK === "1";');
    expect(route).toContain("export default MOCK ? SampleKit : LiveKit;");
    const live = between(route, "function LiveKit()", "function SampleKit()");
    expect(live).toContain("<EmergencyKit flow={flow} name={name} />");
    expect(live).not.toMatch(/devKeepOnHide|params\.cover|useLocalSearchParams/);
    const sample = between(route, "function SampleKit()", "export default");
    expect(sample).toContain('devKeepOnHide={__DEV__ && params.cover === "0"}');
    expect(route.match(/devKeepOnHide/g)).toHaveLength(1);
    // the sample-data route opens only by a dev state in a dev build (the layout), on sample words (sampleRecovery)
    expect(sample).toContain("const [recovery] = useState(() => sampleRecovery(state));");
  });

  it("is passed on by nothing else, and the card itself keeps the cover outside a dev build", () => {
    const card = code("features/kit/KitCard.tsx");
    expect(card).toContain("if (__DEV__ && devKeepOnHide) return;");
    expect(card.match(/devKeepOnHide/g)).toHaveLength(4); // the prop, its default, the check, the effect's dependency
    const passing = files("")
      .filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".test.ts"))
      .filter((f) => /devKeepOnHide=/.test(code(f)));
    expect(passing.sort()).toEqual(["features/onboarding/kit/EmergencyKit.tsx", "screens/(onboarding)/recovery-words.tsx"]);
    expect(code("features/onboarding/kit/EmergencyKit.tsx")).toContain("devKeepOnHide={devKeepOnHide}");
  });
});

describe("Join", () => {
  it("joins through the Recovery that answers the words offer, and drops the typed words on leaving", () => {
    const route = code("screens/(onboarding)/join.tsx");
    expect(route).toContain("const recovery = useMemo(() => (held === undefined ? undefined : joinAnswers(held)), [held]);");
    expect(route).toContain("useEffect(() => () => flow.leave(), [flow]);");
    expect(route).toContain("const name = useUnnamed();");
    expect(route).toContain("<Join flow={flow} onSignOut={() => void endSession()} name={name} />");
    expect(route).toContain("export default MOCK ? SampleJoin : LiveJoin;");
    expect(route).not.toContain("@/core/recovery/recovery-entry-screen");
  });

  it("covers the typed words whenever the app leaves the foreground", () => {
    const screen = code("features/onboarding/join/Join.tsx");
    expect(screen).toContain('const sub = AppState.addEventListener("change", (s) => setCovered(s !== "active"));');
    expect(screen).toContain("{covered ? <View style={[StyleSheet.absoluteFill, styles.cover, { backgroundColor: c.bg.surface }]} /> : null}");
  });

  it("types the words into a field that offers no autofill, correction or spelling", () => {
    const screen = code("features/onboarding/join/Join.tsx");
    for (const prop of [
      "autoCorrect={false}",
      'autoComplete="off"',
      "spellCheck={false}",
      'importantForAutofill="no"',
      'textContentType="none"',
      'autoCapitalize="none"',
    ]) {
      expect(screen).toContain(prop);
    }
  });
});

describe("what holds words or a code", () => {
  it("never logs", () => {
    const held = [
      ...files("features/onboarding/signin"),
      ...files("features/onboarding/kit"),
      ...files("features/onboarding/join"),
      "features/kit/KitCard.tsx",
      "screens/(onboarding)/sign-in.tsx",
      "screens/(onboarding)/recovery-words.tsx",
      "screens/(onboarding)/join.tsx",
    ].filter((f) => !f.endsWith(".test.ts"));
    expect(held.length).toBeGreaterThan(10);
    for (const file of held) {
      expect(code(file), file).not.toMatch(/console\.|appLog|logEvent|captureMessage|Sentry/);
    }
  });

  it("keeps the stand-ins and sample words to the sample-data build, opened only by a dev state in a dev build", () => {
    expect(code("screens/(onboarding)/_layout.tsx")).toMatch(
      /const devState =\s*__DEV__ && MOCK && typeof state === "string" && \(SAMPLE_DEV_STATE_PAGES\.has\(page \?\? ""\) \|\| \(page === "keys" && keys\?\.isKeysDevState\(state\) === true\)\);/,
    );
    for (const route of ["sign-in", "recovery-words", "join"]) {
      expect(code(`screens/(onboarding)/${route}.tsx`), route).toMatch(/export default MOCK \? Sample\w+ : Live\w+;/);
    }
  });
});

// The companion while someone types: one small steady lift (no hop per character), its head turning a degree or two along the field, a little
// smaller from its bottom edge while a field has the keyboard, and a page that lifts by no more than the plate's line needs, so its ring never goes under the status bar on a 360 pt phone (seen on an emulator).
describe("the companion while a field has the keyboard", () => {
  const mascot = code("features/onboarding/StepMascot.tsx");
  // the number the constant is set to; the whole file's text (NaN) when it isn't there
  const constant = (name: string): number => Number(mascot.replace(new RegExp(`^[\\s\\S]*export const ${name} = (\\d*\\.?\\d+);[\\s\\S]*$`), "$1"));

  it("rises a few points while keys come, turns its head a degree or two, and tucks by a small share, from its bottom edge", () => {
    const lift = constant("LIFT");
    const gaze = constant("GAZE");
    const tuck = constant("TUCK");
    expect(lift).toBeGreaterThan(0);
    expect(lift).toBeLessThanOrEqual(3);
    expect(gaze).toBeGreaterThan(0);
    expect(gaze).toBeLessThanOrEqual(2.5);
    expect(tuck).toBeGreaterThanOrEqual(0.1);
    expect(tuck).toBeLessThanOrEqual(0.2);
    expect(mascot).toContain('transformOrigin: "50% 100%"');
    // the lift is held, then eased back after the last key: no spring, so nothing bounces per character
    expect(mascot).toMatch(/withTiming\(-LIFT,[\s\S]*?\}\),\s*withDelay\(ms\(\d+\), withTiming\(0,/);
    expect(mascot).not.toMatch(/withSpring/);
  });

  it("is tucked by every step that types: the address, the code, the phone number", () => {
    // sign-in draws one companion for both of its steps (it stays put as the address gives way to the code), tucked while either field has the keys
    const signIn = code("features/onboarding/signin/SignIn.tsx");
    expect(signIn).toContain("<StepMascot tilt={tilt} hop={hop} mood={mood} rise={rise} tucked={fieldFocused || !!forceFocus} />");
    expect(signIn.match(/<StepMascot\b/g)).toHaveLength(1);
    expect(signIn).toContain('onFocusChange={onFocusFor("email")}');
    expect(signIn).toContain('onFocusChange={onFocusFor("code")}');
    expect(code("screens/(onboarding)/phone.tsx")).toContain("tucked={focused}");
    expect(code("screens/(onboarding)/phone-code.tsx")).toContain("tucked={typing");
  });

  it("lifts the page by the room a plate's line needs above Continue, not a whole plate more", () => {
    const room = constant("KEY_CLEAR");
    expect(room).toBeGreaterThanOrEqual(44);
    expect(room).toBeLessThanOrEqual(52);
    expect(code("features/onboarding/signin/SignIn.tsx")).toContain("bottomOffset={isEmail ? KEY_CLEAR + footerOpen : scrollRoom}");
    expect(code("screens/(onboarding)/phone.tsx")).toContain("bottomOffset={KEY_CLEAR + footerOpen}");
  });
});
