// biome-ignore-all lint/security/noSecrets: lines of the app's code, which only look random to the check.
// The onboarding egg is on the walk right after sign-in (agreeing is the sign-in's own line, no step of its own), before Make it yours (features/onboarding/egg/onPath.test.ts and walk.test.ts walk it):
// the path declares it live, the sample-data build's steps name it after the code, nothing links to it but its route, the path and the dev
// routes, and the screen moves the onboarding store only through the walk's own two moves (hatched, gone on). These pin that, from the source.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = "apps/app/src";
const EGG = `${SRC}/features/onboarding/egg`;
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
/** A file's code without its comments. */
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

function files(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (statSync(join(ROOT, path)).isDirectory()) {
      return files(path);
    }
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("the egg on the walk", () => {
  it("the sample-data build's steps name it right after the code, the steps behind flags and the iPhone's consent; the path declares it live after the consent step, done once gone on from", () => {
    const steps = code(`${SRC}/state/onboarding.ts`);
    const sample = steps.slice(steps.indexOf("const SAMPLE_STEPS"), steps.indexOf("export const ONBOARDING_STEPS"));
    // where your Sylo lives, then the computer path's recovery words where its setup is live, then consent where the app asks it, then the egg
    expect(sample).toMatch(
      /\["kit", RELEASE\.onboarding\.kit\],\s*\["where", WHERE_MODE !== "off"\],\s*\["computer-words", WHERE_MODE === "on"\],\s*\["consent", AI_CONSENT_ASKED\],\s*\["egg", true\],\s*\["name", true\],/,
    );
    expect(code(`${SRC}/session/session.ts`)).not.toMatch(/\/egg\b/);
    expect(code(`${SRC}/features/onboarding/path.ts`)).toMatch(
      /\{ step: "consent", live: flags\.aiConsent === true,[^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*\{ step: "egg", live: true, done: \(f\) => !f\.eggDue, route: at\("\/egg"\), screens: \["egg"\] \},/,
    );
    expect(code(`${SRC}/release.ts`)).not.toMatch(/\begg\b/);
  });

  it("nothing links to it but its own route, the path's declaration and the lab's dev routes", () => {
    const allowed = new Set([
      `${SRC}/screens/(onboarding)/egg.tsx`,
      `${SRC}/features/onboarding/devRoutes.ts`,
      `${SRC}/features/onboarding/path.ts`,
      `${SRC}/state/onboarding.ts`,
    ]);
    const linking = files(SRC)
      .filter((f) => !f.startsWith(`${EGG}/`) && !allowed.has(f))
      .filter((f) => /["'`]\/egg\b/.test(code(f)))
      .map((f) => relative(ROOT, join(ROOT, f)));
    expect(linking).toEqual([]);
  });

  it("the screen moves the onboarding store only through the walk's moves: hatched, and gone on", () => {
    for (const f of files(EGG)) {
      const source = code(f);
      expect(source, f).not.toMatch(/\.advance\(|useNextStep|getState\(\)\.(?:set|advance)|\bset\(\{/);
    }
    const screen = code(`${EGG}/Egg.tsx`);
    expect(screen).toContain("const next = STEP_ROUTE[leftEgg()];");
    expect([...screen.matchAll(/\beggHatched\(\)/g)]).toHaveLength(1);
  });

  it("nothing blocks: the plain Hatch button comes after 10 s, and the screen plays the calm twin under Reduce Motion", () => {
    const screen = code(`${EGG}/Egg.tsx`);
    expect(screen).toContain("const OFFER_HATCH = 10_000;");
    expect(screen).toContain("setTimeout(() => setOfferHatch(true), ms(OFFER_HATCH))");
    // the motion gate decides the twin: from what the app knows as the step opens, so the scene is there from the first frame, then the system's
    // settled answer (the system's setting, the app's dev override and the person's Motion choice) only where it differs
    expect(screen).toContain('const [twin, setTwin] = useState<Twin>(() => twinFor(forced ? rm === "1" : isReducedMotion()));');
    expect(screen).toContain("if (alive) setTwin((now) => (twinFor(calm) === now ? now : twinFor(calm)));");
    expect(screen).toContain('const forced = rm === "1" || rm === "0";');
  });

  it("the frame loop steps only when a step is due, keeps one registration, stops once settled, and the web paints only when the sim moved", () => {
    const screen = code(`${EGG}/Egg.tsx`);
    expect(screen).toContain("const tick = useCallback(");
    expect(screen).toContain("if (!frameTick(s, (info.timeSincePreviousFrame ?? 0) / 1000 / speed, meta)) return;");
    expect(screen).toContain("const loop = useFrameCallback(tick, false);");
    expect(screen).toContain("const running = focused && !start.frozen && !ui.settled;");
    expect(screen).not.toMatch(/useFrameCallback\(\s*\(/);
    const web = code(`${EGG}/EggCanvas.web.tsx`);
    expect(web).toContain("if (props.current.sim.get().n !== painted) paint();");
  });

  it("a hold lets go when the app leaves the foreground or the window loses focus", () => {
    const screen = code(`${EGG}/Egg.tsx`);
    expect(screen).toMatch(/AppState\.addEventListener\("change", \(next\) => \{\s*if \(next !== "active"\) release\(\);/);
    expect(screen).toContain('win?.addEventListener("blur", release);');
    expect(screen).toMatch(/const release = \(\) =>\s*sim\.modify\(\(s\) => \{\s*"worklet";\s*touchCancel\(s\);/);
  });

  it("once hatched, a screen reader's focus moves to the greeting (said once, not announced as well), and the web's screen-reader click cracks it", () => {
    const screen = code(`${EGG}/Egg.tsx`);
    expect(screen).toMatch(/if \(!ui\.greeted\) return;[\s\S]*?AccessibilityInfo\.setAccessibilityFocus\(tag\)[\s\S]*?\}, \[ui\.greeted\]\);/);
    expect(screen).toMatch(/if \(Platform\.OS === "web"\) \(node as unknown as \{ focus\?/);
    expect(screen).toMatch(/<Hello\s*ref=\{greetRef\}[\s\S]*?label=\{hatchedLine\(sylo, words\)\}/);
    expect(screen).toMatch(/ref=\{ref\}\s*accessible\s*accessibilityRole="header"\s*accessibilityLabel=\{label\}/);
    expect(screen).not.toMatch(/announce\(\s*hatchedLine|announce\(line\);\s*patch\(\{ greeted/);
    expect(screen).toContain("onClick: onWebClick");
    expect(screen).toContain('patch({ greeted: true, status: "" });');
    expect(screen).toMatch(/const onWebClick = \(\) =>\s*sim\.modify\(\(s\) => \{\s*"worklet";\s*click\(s\);/);
  });

  it("the calm twin never switches the creature's pose (with Reduce Motion the rig snaps between poses)", () => {
    const screen = code(`${EGG}/Egg.tsx`);
    // (a filmed hatch waves in its own clip, so only the hop waves)
    expect(screen).toMatch(/if \(twin === "full" && !hatchClip\) \{\s*setWaving\(true\);/);
    expect(screen).toContain('useState(twin === "full" && start.sim.emerged && !start.sim.settled)');
  });

  it("the creature's own shadow is off (the canvas keeps one on the ground), its bubble sits by its head, the look knows the canvas", () => {
    const screen = code(`${EGG}/Egg.tsx`);
    expect(screen).toMatch(/<Avatar\s+species=\{species\}[^>]*shadow=\{false\}/);
    expect(screen).toMatch(/<PlushBot shape=\{bot\}[^>]*shadow=\{false\}/);
    // what hatches is the look chosen: the bot when one is, otherwise the creature
    expect(screen).toMatch(/\{bot \? \(\s*<PlushBot shape=\{bot\}/);
    expect(screen).toContain("const look = lookFor({ species, bot }, dev.creature);");
    expect(screen).toContain("creature: CREATURE }");
    // its egg's colours, where it stands and where its bubble sits come from what hatches (palette.ts, head.ts: unit-tested there)
    expect(screen).toContain("const colors = useMemo(() => eggColors(bot, art), [bot, art]);");
    expect(screen).toContain("const { feet, bubbleBottom: speechBottom } = hatchlingFrame(bot, art, height, gy, CREATURE, FEET, filmed);");
    // the egg's edge is measured against the scene: the theme's canvas, or a filmed creature's own backdrop (so it hatches with no box)
    expect(screen).toContain("eggLook(colors, theme.isDark, canvas)");
    // (the room around a filmed creature follows the look: its pill's colour, or nothing when it is cut out)
    expect(screen).toContain('const room = useRoomFor(theme.isDark ? "dark" : "light");');
    expect(screen).toContain("const { canvas, frame } = eggScene(theme.colors.bg.canvas, filmed, room);");
    expect(screen).toContain("<View style={[styles.fill, { backgroundColor: canvas }]}>");
    expect(code(`${SRC}/presence/plush/PlushBot.native.tsx`)).toMatch(/if \(hasShadow\) \{/);
    expect(code(`${SRC}/presence/plush/PlushBot.web.tsx`)).toContain("{shadow ? <Ellipse");
    expect(code(`${SRC}/presence/rig/AvatarSvg.tsx`)).toContain("{shadow ? <Shadow P={P} size={size}");
    expect(code(`${SRC}/presence/rig/Avatar.native.tsx`)).toMatch(/if \(shadow\) \{\s*c\.save\(\);/);
  });

  it("its route is the screen and nothing else", () => {
    expect(code(`${SRC}/screens/(onboarding)/egg.tsx`).trim()).toBe('export { Egg as default } from "@/features/onboarding/egg/Egg";');
  });

  it("Continue hands the creature to the next page: pushed at once with handoff=1, the creature held on its still and sent up the way the pod will meet, and the page opens on it", () => {
    const screen = code(`${EGG}/Egg.tsx`);
    // pushed at once (the page mounts while what was said fades), the way is one curve both sides read, and no video surface is up as the screens change; it says whether the creature stood in a round window, so the pod opens window for window
    expect(screen).toContain('reduced || twin === "calm" ? "" : "handoff=1"');
    expect(screen).toMatch(
      /leaveHandoff\(\{ cx: bx, cy: creatureTop \+ CREATURE \/ 2 - liftPx, size: CREATURE, canvas, frame: creatureFrame, round: filmed \}\);/,
    );
    expect(screen).toMatch(/way\.set\(withTiming\(1, \{ duration: ms\(HANDOFF_MS\), easing: Easing\.linear/);
    // (under a filmed hatch it stays on its still until the hatch has landed)
    expect(screen).toContain("live={ui.emerged && hatchDone && !handedOver}");
    expect(screen).not.toContain("later(goOn");
    // the next page reads it as it mounts (never a stale one), carries the creature in its own pod and clears it
    const page = code(`${SRC}/screens/(onboarding)/name.tsx`);
    expect(page).toContain("peekHandoff()");
    expect(page).toContain("useEffect(() => clearHandoff(), []);");
    // and the route appears at once for that push, a fade for every other way in
    const layout = code(`${SRC}/screens/(onboarding)/_layout.tsx`);
    expect(layout).toContain('?.handoff === "1" ? "none" : "fade"');
  });
});
