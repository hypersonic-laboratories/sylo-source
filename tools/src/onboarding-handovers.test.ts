// biome-ignore-all lint/security/noSecrets: lines of the app's code, which only look random to the check.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The walk's hand-overs, one step to the next: one motion at a time, the next thing arriving whole, and nothing on screen jumping. The rules
// each one stands on are tested in the app (features/onboarding/name/halves.test.ts, signin/focus.test.ts, arrival/landing.test.ts). These
// hold what a node test can't render: that the screens are wired to those rules, each of which was a jump seen on a phone.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");
const code = (path: string): string => source(path).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");

describe("Make it yours: your name gives way to your Sylo's name on one stage", () => {
  const step = code("screens/(onboarding)/name.tsx");
  const stage = code("features/onboarding/name/NameStage.tsx");
  const yours = code("features/onboarding/name/YourName.tsx");

  it("has one stage and one pod for both halves, so the creature is never mounted a second time as the words change", () => {
    // each half was a stage of its own: the second mounted another pod (its picture drawn again, its clip from the start) and another
    // reading of the keyboard, which began at "down" with the keyboard still up
    expect(step.match(/<NameStage\b/g)).toHaveLength(1);
    expect(step.match(/<SyloPresence\b/g)).toHaveLength(1);
    expect(step).not.toMatch(/<YourName\b/);
    expect(step).not.toMatch(/if \(half === "you"\)\s*return/);
    // your name's half is its words alone: it draws no stage and no pod of its own
    expect(yours).toContain("export function useYourName(");
    expect(yours).not.toMatch(/<NameStage\b|<SyloPresence\b/);
  });

  it("the words of the half that comes in mount at the start of their rise, keyed by the stage's count of changes", () => {
    expect(stage).not.toContain("swapIn");
    expect(stage).toMatch(/let turn = shown\.turn;\s*if \(half !== shown\.half\) \{\s*turn \+= 1;\s*setShown\(\{ half, turn \}\);\s*\}/);
    for (const part of ["top", "head", "entry", "foot"]) {
      expect(stage, part).toContain(`<Rising key={\`${part}:\${turn}\`} {...part}`);
    }
    // a part reads the reveal in its own style, less its turn (halves.ts): 0 at the commit that shows it
    expect(stage).toContain("const rising = useAnimatedStyle(() => (rises ? rise(risenAt(reveal.get(), turn), from, travel) : {}));");
    expect(stage).toContain('reveal.set(withTiming(restAt(turn), tween(SWAP_IN_MS, "out")));');
    // the pod is not one of them: it is drawn once, outside every keyed part
    expect(stage).not.toMatch(/<Rising[^>]*>\s*\{typeof pod/);
  });

  it("the page keeps the lift it had while the keyboard leaves, and the heading's two fades are on two views", () => {
    // a taller entry read at once lifted the whole page in a frame, the keyboard still on its way down
    expect(stage).toContain("if (keepsLift(now.held, kbDown.get())) return;");
    expect(stage).toMatch(/Math\.min\(liftBottom\.get\(\) - y \+ 8 - visibleBottom, liftTop\.get\(\) - y - insets\.top - 8\)/);
    expect(stage).not.toMatch(/entryBottom\.get\(\) - y/);
    // receding with the keyboard and rising in were one view's two opacities, each written over the other
    expect(stage).toMatch(/<Animated\.View style=\{recede\}>\s*<Rising key=\{`head:\$\{turn\}`\}/);
    expect(stage).not.toMatch(/style=\{\[recede,/);
  });

  it("only transform and opacity move, and Reduce Motion keeps the fade without the travel", () => {
    expect(stage).toContain("return { opacity: r, transform: [{ translateY: (1 - r) * travel }] };");
    expect(stage).toContain("const travel = turn === 0 ? 12 : reduced ? 0 : distance.base;");
  });
});

describe("signing in: the address gives way to the code", () => {
  const screen = code("features/onboarding/signin/SignIn.tsx");

  it("the companion stays tucked while the keyboard is handed from the address to the code", () => {
    expect(screen).toContain('const held = carriedFocus(focus, view.step, view.step === "code");');
    expect(screen).toContain("if (held !== focus) setFocus(held);");
    expect(screen).toContain("const fieldFocused = hasKeyboard(held, view.step);");
    expect(screen).toContain("setFocus((prev) => heardFocus(prev, step, on))");
  });

  it("makes each step's enter and exit once, not again on every key typed", () => {
    // every builder is made inside stepMotion's cache
    expect(screen.match(/Fade(In|InLeft|InRight|Out)\.duration\(/g)).toHaveLength(4);
    expect(screen.match(/stepMotion\("(calm|code|email|exit)", \(\) => Fade/g)).toHaveLength(4);
  });
});

describe("the intro after signing in", () => {
  const intro = code("features/onboarding/arrival/Arrival.tsx");

  it("shows the closed mark with the stack's fade and starts its script once the fade has landed", () => {
    expect(code("screens/(onboarding)/_layout.tsx")).toContain('<Stack.Screen name="arrival" options={{ animation: "fade", gestureEnabled: MOCK }} />');
    expect(intro).toContain("const [landed, setLanded] = useState(() => startsAtOnce(Platform.OS, arrivalOwnsSplash()));");
    expect(intro).toContain('const off = navigation.addListener("transitionEnd", done);');
    expect(intro).toContain("const cap = setTimeout(done, LAND_CAP_MS);");
    // the mark is on screen before the wait, never popped in after it
    expect(intro).toMatch(/shown\.current = true;\s*releaseSplash\(\);\s*fadeIn\.set\(1\);\s*\}\s*if \(mode === "play" && !landed\) return;/);
    // a tap that skipped it while the page came in leaves no clock running under the end state
    expect(intro).toMatch(/if \(skipped\.current\) return;\s*const freeze = Number\(dev\.freeze\);/);
  });
});

describe("where your Sylo lives", () => {
  it("a card that opens already picked is simply there: the hop answers a press, never the page coming in", () => {
    const parts = code("features/onboarding/where/parts.tsx");
    expect(parts).toMatch(
      /const was = useRef\(selected\);\s*useEffect\(\(\) => \{\s*const picked = selected && !was\.current;\s*was\.current = selected;\s*if \(!picked \|\| reduced\) return;/,
    );
    expect(parts).not.toContain("if (!selected || reduced) return;");
  });
});
