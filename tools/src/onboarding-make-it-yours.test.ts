// biome-ignore-all lint/security/noSecrets: lines of the app's code, which only look random to the check.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Make it yours: your name (only when it isn't known), then the Sylo's name and its look (the creatures, and the shape bots as a second set) on
// one page; the look goes to your Sylo as the profile's one character id and is drawn wherever your Sylo appears. What the node tests can't
// render is held here, from the source: the picker's two sets and what a choice writes, the pod drawing a chosen bot, the step's halves.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");
const code = (path: string): string => source(path).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");

describe("the look picker", () => {
  it("offers the creatures and the shape bots as two sets, opens on the set of the look chosen, and a creature clears the bot", () => {
    const picker = code("features/settings/AvatarPicker.tsx");
    expect(picker).toContain("creatures: SPECIES.map((sp) => ({ id: sp.id, label: sp.label })),");
    expect(picker).toContain("bots: BOT_SET.map((id) => ({ id, label: SHAPES[id].label })),");
    expect(picker).toContain('useState<LookSet>(hasBot ? "bots" : "creatures")');
    // a tile sets what a profile naming it would (presence/looks.ts lookOf: a creature clears the bot, either clears a newer app's look)
    expect(picker).toContain("const pick = (id: string) => store(lookOf(id) ?? {});");
    expect(picker).toContain("const chosen = useOnboarding((s) => characterOf(s));");
    // Customize (Your Sylo) keeps the same picker, so a bot chosen in onboarding shows chosen there; Settings → Appearance links to it
    expect(code("features/sylo/customize/CustomizeTab.tsx")).toContain("<AvatarPicker");
    expect(code("features/settings/AppearanceScreen.tsx")).toContain("useOpenCustomize");
  });
});

describe("your Sylo drawn as the look chosen", () => {
  it("the pod window draws a chosen bot in the rig's place, unless a caller asked for a creature", () => {
    const pod = code("presence/SyloPresence.tsx");
    expect(pod).toContain("const chosenBot = useOnboarding((s) => s.bot);");
    // a caller that holds another look (the pod mid-switch) names the bot itself; otherwise a creature asked for means no bot
    expect(pod).toContain("const bot = botProp !== undefined ? botProp : speciesProp ? null : chosenBot;");
    expect(pod).toMatch(/\{rig && bot \? \([\s\S]*?<PlushBot shape=\{bot\} state=\{plushStateFor\(avatarState\)\}/);
  });

  it("the profile names the look by one id, and a change of bot alone is sent", () => {
    const profile = code("auth/profile.ts");
    expect(profile).toContain("const character = characterOf(s);");
    expect(profile).toContain("session.meet({ name, character, ...(said === undefined ? {} : { personName: said }) });");
    expect(code("state/onboarding.ts")).toContain("s.bot === seenBot &&");
  });
});

describe("Make it yours: your name only when it isn't known, then its name and look on one page", () => {
  it("opens on your name only while no name for the person is known, then the page; Back from the page returns to your name when it was asked", () => {
    const step = code("screens/(onboarding)/name.tsx");
    expect(step).toContain("return asksYourName(useOnboarding.getState().personName);");
    expect(step).toContain("const [askedYou] = useState(() => opensOnYou(dev));");
    expect(step).toContain('const [half, setHalf] = useState<Half>(askedYou ? "you" : "page");');
    // your name's half gives its words to the step's one stage (a hook: tools/src/onboarding-handovers.test.ts says why), and goes on to the page
    expect(step).toMatch(/const you = useYourName\(\{\s*asked: askedYou,\s*shown: half === "you",\s*onDone: \(\) => turnTo\("page"\),/);
    // the half that comes in for the other (your name -> its name, or Back) has its words rise in under the creature, which the stage counts
    // from the half it is given; the first half shown doesn't
    expect(step).toMatch(/const turnTo = \(next: Half\) => \{[\s\S]*?setHalf\(next\);\s*\};/);
    expect(step.match(/half=\{half\}/g)).toHaveLength(1);
    expect(step).toMatch(/const back = askedYou\s*\? \(\) => \{[\s\S]*?turnTo\("you"\);\s*\}\s*: exitStep;/);
    expect(step).toContain("onBack={yours ? leaveYou : back}");
    // the creature from the egg arrives on whichever half is shown first: the one stage's
    expect(step.match(/arrival=\{arrival\}/g)).toHaveLength(1);
    expect(code("features/onboarding/name/NameStage.tsx")).toContain("<StepBack onBack={onBack} />");
    expect(existsSync(join(APP, "features/onboarding/name/LookChoice.tsx"))).toBe(false);
  });

  it("puts the look under the name on the same page, Settings' own picker in one line, and one press gives both and goes on", () => {
    const step = code("screens/(onboarding)/name.tsx");
    expect(step).toContain('<AvatarPicker row={wide ? "wide" : "compact"} label={COPY.look} />');
    expect(step).toContain("look: t`And how should I look?`,");
    expect(step).toContain("change: t`You can change both any time.`,");
    // the button says the consequence (Call me Juno) and names it, with the look already in the store, and the walk goes on
    expect(step).toContain("<SwapButton label={callMeLabel(value)} onPress={confirm}");
    expect(step).toMatch(/const confirm = \(\) => \{[\s\S]*?useOnboarding\.getState\(\)\.set\(\{ agentName: name \}\);[\s\S]*?const step = madeItYours\(\);/);
    expect(step).not.toContain("Anything but a job title");
    // the picker in one line scrolls sideways where six don't fit, and is still the one radio group
    const picker = code("features/settings/AvatarPicker.tsx");
    expect(picker).toMatch(/\{row \? \(\s*<ScrollView horizontal/);
    expect(picker).toContain('accessibilityRole="radiogroup"');
  });

  it("asks the person's name plainly when it does ask (the Sylo has no name yet)", () => {
    const yours = code("features/onboarding/name/YourName.tsx");
    expect(yours).toContain("title: say`What should I call\\u00A0you?`,");
    expect(yours).not.toContain("syloName");
    expect(yours).toContain("useOnboarding.getState().set({ personName: name });");
    expect(yours).toContain("label={meetLabel(value)}");
  });

  it("Look is no longer a step of its own: no screen, no route, no release flag", () => {
    expect(existsSync(join(APP, "app/(onboarding)/look.tsx"))).toBe(false);
    expect(code("screens/(onboarding)/_layout.tsx")).not.toContain('name="look"');
    const release = code("release.ts");
    const onboarding = release.slice(release.indexOf("onboarding: {"), release.indexOf("}", release.indexOf("onboarding: {")));
    // agreeing to the Terms is the sign-in's line, and the iPhone's AI consent is asked by platform: no release flag for either
    expect(onboarding).not.toContain("consent:");
    expect(onboarding).not.toMatch(/\blook:/);
  });

  it("Consent is a page of its own, asked only where the app asks it (the iPhone app); the old data page stays gone", () => {
    expect(existsSync(join(APP, "app/(onboarding)/consent.tsx"))).toBe(true);
    expect(existsSync(join(APP, "screens/(onboarding)/consent.tsx"))).toBe(true);
    expect(code("screens/(onboarding)/_layout.tsx")).toContain('name="consent"');
    expect(code("features/onboarding/path.ts")).toContain('{ step: "consent", live: flags.aiConsent === true,');
    expect(existsSync(join(APP, "app/(onboarding)/data.tsx"))).toBe(false);
    expect(code("screens/(onboarding)/_layout.tsx")).not.toContain('name="data"');
  });
});

describe("a bot drawn the same on the web as on a phone", () => {
  it("both renderers draw the shared outlines, on the same canvas, with the same eyes", () => {
    const native = code("presence/plush/PlushBot.native.tsx");
    const web = code("presence/plush/PlushBot.web.tsx");
    expect(code("presence/plush/outlines.native.ts")).toContain("[id, () => build(OUTLINE[id])]");
    expect(web).toContain("const outline = OUTLINE[shape];");
    // the canvas: the native { x, y, w } is the web's viewBox
    const view = /const VIEW = \{ x: (-?\d+), y: (-?\d+), w: (\d+) \};/.exec(native);
    expect(view).not.toBeNull();
    const [, x, y, w] = view as RegExpExecArray;
    expect(web).toContain(`const VIEW = "${x} ${y} ${w} ${w}";`);
    // the eyes: one spacing and size for both
    const eye = /const EYE = \{[^}]*\};/.exec(native);
    expect(eye).not.toBeNull();
    expect(web).toContain((eye as RegExpExecArray)[0]);
  });
});
