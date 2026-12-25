// biome-ignore-all lint/security/noSecrets: lines of the app's code, which only look random to the check.
// The globe being born (features/onboarding/born, over the guide): on the live globe's own model and renderer, a tap completing it, the
// calm twin under Reduce Motion, what a screen reader hears, once, and its dev states only in the sample-data build. Its timing is tested
// as a plan and as frames (features/mepedia/globe/birth.test.ts), the gate, once and the words beside the guide (guide/born.test.ts,
// guide/record.test.ts); these pin the screen's glue from the source, since the app's tests run with no renderer.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = "apps/app/src";
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const code = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "");

const born = code(`${SRC}/features/onboarding/born/GlobeBorn.tsx`);
const guide = code(`${SRC}/features/onboarding/guide/Guide.tsx`);

describe("the moment", () => {
  it("is drawn by the live globe itself, from the person's pages, never a video or a picture", () => {
    expect(born).toContain('import { Globe } from "@/features/mepedia/globe/Globe";');
    expect(born).toContain('const model = useGlobeModel(drawn, wide ? "wide" : "phone");');
    expect(born).toContain("birth={{ plan, t: clock }}");
    expect(born).not.toMatch(/expo-video|expo-av|<Image\b|\.mp4|\.gif|lottie/i);
    expect(born).not.toMatch(/from "@\/core\//);
  });

  it("completes on a tap anywhere while it plays, jumping to its end; Continue appears as it settles", () => {
    expect(born).toMatch(/<Pressable\s*ref=\{skipRef\}\s*style=\{StyleSheet\.absoluteFill\}\s*onPress=\{complete\}/);
    expect(born).toMatch(
      /const complete = \(\) => \{\s*if \(clock\.get\(\) >= plan\.total\) return;\s*jumped\.set\(true\);\s*cancelAnimation\(clock\);\s*clock\.set\(plan\.total\);/,
    );
    expect(born).toMatch(/\{settled \? null : \(\s*<Pressable/);
    expect(born).toContain('<Button variant="ink" label={t`Continue`} onPress={done} disabled={!settled}');
  });

  it("plays a light haptic per ring (never on a tap's jump) and one success haptic as it settles", () => {
    // a ring felt even where one slow frame passes two rings' starts (./birth `ringArrived`)
    expect(born).toContain('if (ringArrived(before, now) && !jumped.get()) scheduleOnRN(haptic, "commit");');
    expect(born).toMatch(/if \(thanked\.current\) return;\s*thanked\.current = true;\s*haptic\("success"\);/);
  });

  it("never plays under Reduce Motion: the settled globe fades in, with no hop and no travel", () => {
    expect(born).toContain("const clock = useSharedValue(at ?? (reduced ? plan.total : 0));");
    expect(born).toMatch(/if \(at !== undefined \|\| reduced\) \{\s*if \(reduced\) settle\(\);\s*return;\s*\}/);
    expect(born).toContain("if (!reduced) hop.set(");
    expect(born).toContain("transform: [{ translateY: reduced ? 0 : (1 - land.get()) * LAND_RISE }]");
  });

  it("starts its clock only once the globe is on a measured stage", () => {
    expect(born).toContain("const staged = r0 > 0;");
    // a tap before the stage was measured already jumped to the end: the build never starts over after it
    expect(born).toMatch(/if \(!staged \|\| clock\.get\(\) >= plan\.total\) return;\s*const raf = requestAnimationFrame/);
  });

  it("never calls the guide back after it has gone: Continue's fade is cleared with the moment (a sign-out mid-fade)", () => {
    expect(born).toMatch(/useEffect\(\(\) => \(\) => clearTimeout\(leaveTimer\.current\), \[\]\);/);
    expect(born).toContain("leaveTimer.current = setTimeout(onDone, ms(duration.fast));");
    expect(born).not.toMatch(/^\s*setTimeout\(onDone/m);
  });

  it("keeps the line and Continue from a screen reader until they're shown, and takes the keyboard's focus as it opens (the web)", () => {
    const hiddenUntil =
      /accessibilityElementsHidden=\{!settled\}\s+importantForAccessibility=\{settled \? "auto" : "no-hide-descendants"\}\s+aria-hidden=\{!settled\}/g;
    expect(born.match(hiddenUntil)).toHaveLength(2);
    expect(born).toMatch(/if \(Platform\.OS !== "web" \|\| settled\) return;[\s\S]{0,120}skipRef\.current/);
    expect(born).toMatch(/<Pressable\s*ref=\{skipRef\}/);
  });

  it("is modal to a screen reader: the count and first names, a Continue action, focus to the count once settled", () => {
    expect(born).toContain("accessibilityViewIsModal");
    expect(born).toContain("const label = bornLabel(count, names, count > names.length);");
    expect(born).toContain('const actions = [{ name: "continue", label: t`Continue` }];');
    expect(born).toMatch(/accessibilityRole="button"\s*accessibilityLabel=\{label\}/);
    expect(born).toMatch(/accessibilityRole="header"\s*accessibilityLabel=\{label\}\s*accessibilityActions=\{actions\}/);
    expect(born).toContain("if (tag) AccessibilityInfo.setAccessibilityFocus(tag);");
    expect(born).toContain('<View style={styles.ledge} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">');
  });
});

describe("over the guide", () => {
  it("is born once: marked the moment it begins, and Mepedia's own first moment spent by it", () => {
    expect(guide).toMatch(/const begin = \(pages: readonly PageEntry\[\]\) => \{\s*if \(moment\) return;\s*guideBorn\(\);\s*markGlobeRevealed\(\);/);
  });

  it("plays only with the guide in front and the pages showing someone (the gate), never under the import page", () => {
    expect(guide).toContain('{record.globe === "due" && pagesSource && !moment ? <BirthWatch source={pagesSource} ready={focused} onPlay={begin} /> : null}');
    expect(guide).toContain('const play = ready && birthGate(record, birthPages(pages, loading)) === "play";');
  });

  it("lets nothing behind the moment act while it's up: the way on, a task, a skip (the keyboard can still reach them on the web)", () => {
    expect(guide).toMatch(/const done = \(\) => \{\s*if \(moment\) return;/);
    expect(guide).toMatch(/const press = \(task: GuideTask\) => \{\s*if \(moment\) return;/);
    expect(guide).toContain("onSkip={() => moment === null && skip(row.task)}");
  });

  it("hides the guide from a screen reader while the moment is up", () => {
    expect(guide).toContain(
      '<View style={styles.fill} accessibilityElementsHidden={hidden} importantForAccessibility={hidden ? "no-hide-descendants" : "auto"} aria-hidden={hidden}>',
    );
  });

  it("waits a bounded moment for the filing when the way on is pressed, and goes on after the moment where every task is answered", () => {
    expect(guide).toMatch(/if \(filing \|\| record\.globe === "due"\) setWaiting\(true\);\s*else goOn\(\);/);
    expect(guide).toContain("const WAIT_FILING = 6000;");
    expect(guide).toContain("if (waiting || allSettled(useOnboarding.getState().guide ?? record)) setAfterBirth(true);");
  });

  it("goes on after the moment once the sticker it held is kept, never later than a bounded wait", () => {
    expect(guide).toContain("const WAIT_STICKER = 8000;");
    expect(guide).toContain("const stickerDue = useCelebration(cardDue);");
    expect(guide).toContain("const timer = setTimeout(() => goOnRef.current(), stickerDue ? WAIT_STICKER : 0);");
  });

  it("has the creature say it's sorting what came in while your Sylo files it, in place of its last line", () => {
    expect(guide).toContain('const filing = filingNow(record, importing?.kind === "done" ? importing.labels : undefined);');
    expect(guide).toContain("const said = filing && imported ? sorting(imported.notes) : heard ? reaction(heard.news, record) : opened;");
  });

  it("stands its dev states up only in the sample-data build", () => {
    expect(guide).toContain(
      'const births = __DEV__ && MOCK ? (require("@/features/mepedia/noted/dev-notes") as typeof import("@/features/mepedia/noted/dev-notes")) : undefined;',
    );
    expect(guide).toContain("const devBirth = births?.BIRTH_DEV_STATES.find(");
    expect(guide).toMatch(/\{\.\.\.\(devBirth && params\.at !== undefined \? \{ at: Number\(params\.at\) \|\| 0 \} : \{\}\)\}/);
  });
});
