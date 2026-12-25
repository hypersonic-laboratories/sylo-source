import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// "What Sylo keeps" draws from one interface: the person's setting for what their Sylo keeps, and what can be asked of it. These hold
// the line in the app's source: a build with a backend gets the setting its Sylo keeps and nothing kept on the device, every change
// goes through the chat's connection as the whole setting from the version that was drawn, a topic is checked by the protocol's own
// check and by no rule written here, a press counts only after a rest, the holder lets go of everything between sessions, nothing of
// the setting goes to a log or a store, the sample choices are reached only by the sample-data build, and Chat's receipts and
// Mepedia's sentence read the one live setting.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");
const code = (path: string): string => source(path).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
const KEEPING = "features/mepedia/keeping";
const SCREEN = "features/mepedia/KeepingScreen.tsx";

/** An import of a sample store or a stand-in, or a look at the sample-data switch. */
const SAMPLE =
  /from "(?:\.\/sample|\.\/dev-keeping|\.\/keeping\/(?:sample|dev-keeping)|[^"]*\/pretend|[^"]*\/dev-notes|[^"]*\/memory|\.\.?\/store|\.\.?\/mock|@\/mock[^"]*|@\/features\/mepedia\/store)"|\bMOCK\b/;

/** Everything a signed-in build's page is made of: the screen, what it is worked out from, and the live holder. */
const LIVE = [`${KEEPING}/source.ts`, `${KEEPING}/change.ts`, `${KEEPING}/live.ts`, `${KEEPING}/live-link.ts`, `${KEEPING}/view.ts`, SCREEN];
/** The sample choices' filler, and the stand-in: the sample-data build's and the tests' alone. */
const SAMPLES = ["sample.ts"];
const STAND_INS = ["dev-keeping.ts"];

/** Every source file of the app but its tests. */
function everyFile(dir = ""): string[] {
  return readdirSync(join(APP, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      return everyFile(path);
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("What Sylo keeps", () => {
  it("accounts for every file of the setting: each is the signed-in build's, the sample choices', a stand-in or a test", () => {
    const files = readdirSync(join(APP, KEEPING)).filter((file) => !file.endsWith(".test.ts"));
    expect(files.sort()).toEqual(
      [...LIVE.filter((file) => file.startsWith(KEEPING)).map((file) => file.slice(KEEPING.length + 1)), ...SAMPLES, ...STAND_INS].sort(),
    );
  });

  it.each(LIVE)("%s reads no sample choices, no stand-in, and never asks which build it is in", (file) => {
    expect(source(file)).not.toMatch(SAMPLE);
    expect(source(file)).not.toMatch(/PretendSylo|standInKeeping|SampleKeeping|useMemoryPrefs|rememberNew|showWhenRemembered|leaveOutTopics/);
  });

  it("gives a build with a backend the live holder, linked to the session's chat, and lets go of it at sign-out", () => {
    const link = source(`${KEEPING}/live-link.ts`);
    expect(link).toContain("export const liveKeeping = new LiveKeeping({ newId });");
    expect(link).toMatch(
      /export function linkKeeping\(chat: KeepingLink\): \(\) => void \{\s*liveKeeping\.link\(chat\);\s*return \(\) => liveKeeping\.unlink\(chat\);\s*\}/,
    );
    expect(source("session/owner.ts")).toContain("useEffect(() => (chat ? linkKeeping(chat) : undefined), [chat]);");
    // the topics a person leaves out go with the session at once, as Chat's receipts do, not when the app has next drawn
    expect(source("auth/endSession.ts")).toMatch(/liveReceipts\.unlink\(\);\s*\/\/[^\n]*\n\s*liveKeeping\.unlink\(\);/);
    // Mepedia's source hands it to the screens, and the samples are chosen in one place, by the switch no shipped app can turn on
    expect(source("features/mepedia/noted/live-link.ts")).toMatch(
      /keeping: liveKeeping,\s*rebuild: liveRebuild,\s*dreams: liveDreams,\s*articles: liveArticles,\s*sources: liveSources,\s*\};/,
    );
    const picker = source("features/mepedia/noted/use-noted.ts");
    expect(picker).toMatch(/if \(MOCK\) return stood \?\? sample;\s*return liveMepedia;/);
    expect(picker).toContain("brings: sampleBrings,\n  keeping: sampleKeeping,\n  rebuild: new SampleRebuild(),\n  dreams: new SampleDreams(),\n};");
    expect(picker).toContain('const keepings = __DEV__ && MOCK ? (require("../keeping/dev-keeping") as typeof import("../keeping/dev-keeping")) : undefined;');
    expect(picker).toMatch(/export function setDevKeeping\(state: string \| undefined\): void \{\s*if \(!keepings \|\| /);
    expect(picker.match(/standInKeeping\(/g)).toHaveLength(1);
  });

  it("lets go of everything it holds as a session is linked and as one is unlinked", () => {
    const live = code(`${KEEPING}/live.ts`);
    expect(live).toMatch(
      /link\(chat: KeepingLink\): void \{\s*if \(this\.#chat === chat\) return;\s*this\.unlink\(\);\s*this\.#letGo\(\);\s*this\.#chat = chat;/,
    );
    expect(live).toMatch(/this\.#unhear = undefined;\s*this\.#chat = undefined;\s*this\.#letGo\(\);\s*this\.#publish\(\);/);
    // and what it lets go of is all it holds of a person: the setting read, what was drawn, the change on its way, what was said
    const letGo = live.slice(live.indexOf("  #letGo(): void {"), live.indexOf("  readonly subscribe ="));
    for (const held of ["#read", "#shown", "#from", "#op", "#failed", "#said"]) {
      expect(letGo, held).toContain(`this.${held} = `);
    }
    // with no session linked a change is nobody's: nothing is asked, and nothing is kept
    expect(live).toMatch(/const chat = this\.#chat;\s*if \(chat === undefined \|\| this\.#op !== undefined\) return;/);
  });

  it("reads and changes the setting through the chat's own connection, and nothing else", () => {
    const live = source(`${KEEPING}/live.ts`);
    const imports = [...live.matchAll(/^import [^;]*? from "([^"]+)";/gms)].map((found) => found[1] ?? found[2]);
    expect(imports).toEqual(["@sylo/protocol/client/keeping", "@/core/chat/store", "./change", "./source"]);
    // of the core it takes types alone: it holds no chat it wasn't handed
    expect(live).toContain('import type { ChatSnapshot, ChatStore, KeepingEvent } from "@/core/chat/store";');
    expect(live).not.toMatch(/fetch\(|useSession|XMLHttpRequest|WebSocket/);
    // one place sends a change: the whole setting made from the one drawn, at the version that one was drawn at
    expect(live.match(/\.setKeeping\(/g)).toHaveLength(1);
    // and under the marker that one was read under, kept with what was drawn and never read afresh (client protocol, rule 176)
    expect(live).toContain("if (!chat.setKeeping(opId, after.setting, drawn.version, drawn.store) && this.#op?.opId === opId) {");
    expect(live).toContain("const after = settingAfter(shown.setting, change);");
    expect(live).toContain("const drawn = this.#from.get(shown);");
    // the version is the drawn setting's, never the session's read afresh as the person presses
    const press = code(`${KEEPING}/live.ts`);
    const change = press.slice(press.indexOf("  #change(shown: KeepingShown"), press.indexOf("  #take(view:"));
    expect(change).not.toMatch(/\.keeping\b|\bview\b|#read\b/);
    // a press on a setting that has moved on since it was drawn sends nothing
    // and says why: it changed, or your Sylo read it again under another store's marker. Either way nothing is asked of the chat
    expect(change).toMatch(
      /if \(shown !== this\.#shown\) \{\s*const now = [^;]+;\s*this\.#failed = \{ change, why: now !== undefined && now\.store !== drawn\.store \? "reread" : "changed" \};\s*this\.#publish\(\);\s*return;\s*\}/,
    );
    // and only a setting that is your Sylo's now, or one it says it can't read, takes a change at all
    expect(change).toContain('if (status !== "ready" && status !== "unavailable") return;');
    expect(change).toContain('if (drawn.anew !== again || (status === "unavailable") !== again) return;');
    // the screens ask the source, never the chat
    for (const file of LIVE.filter((each) => !each.endsWith("/live.ts"))) {
      expect(source(file), file).not.toMatch(/\b(?:setKeeping|onKeeping|takesKeeping)\b|keeping_set|keeping_result/);
    }
    // and nobody else in the app sends a change of the setting, or hears one
    const askers = everyFile().filter((file) => !file.startsWith("core/") && /\.setKeeping\(|\.onKeeping\(/.test(source(file)));
    expect(askers).toEqual([`${KEEPING}/live.ts`]);
  });

  it("checks a topic with the protocol's own check, and holds no limit or rule of its own", () => {
    const change = source(`${KEEPING}/change.ts`);
    expect(change).toContain(
      'import { type KeepingProblem, type KeepingSetting, keptTopic, leaveOutProblem, sameKeeping } from "@sylo/protocol/client/keeping";',
    );
    expect(change).toMatch(/const kept = keptTopic\(typed\);\s*if \(kept === ""\) return "topic_empty";\s*return leaveOutProblem\(\[\.\.\.topics, kept\]\);/);
    // the list is full when the protocol's check says no topic would fit: by its count or by its length
    expect(change).toContain('if (problem !== "topic_twice") return problem === "too_many" || problem === "too_long_together";');
    for (const file of [`${KEEPING}/change.ts`, `${KEEPING}/live.ts`, `${KEEPING}/view.ts`, `${KEEPING}/source.ts`, `${KEEPING}/sample.ts`]) {
      const text = code(file);
      // no number of topics, of characters or of bytes, and no expression for what a topic may hold
      expect(text, file).not.toMatch(/\b(?:8|32|128)\b/);
      expect(text, file).not.toMatch(/\\p\{|\.normalize\(|new RegExp|TextEncoder|utf8/i);
    }
    // the one length the words name is the protocol's own constant
    expect(source(`${KEEPING}/view.ts`)).toContain('import { keptTopic, MAX_LEFT_OUT_TOPIC } from "@sylo/protocol/client/keeping";');
    // the sample choices are held to the same check
    expect(source(`${KEEPING}/sample.ts`)).toContain("const after = settingAfter(shown.setting, change);");
  });

  it("never names the protocol's minor as a number", () => {
    const files = [
      ...readdirSync(join(APP, KEEPING)).map((file) => `${KEEPING}/${file}`),
      "features/mepedia/noted/pretend.ts",
      "features/mepedia/noted/dev-notes.ts",
      "features/chat/noted/live.test.ts",
      "features/chat/noted/live.ts",
    ];
    for (const file of files) {
      expect(source(file), file).not.toMatch(/\bminor:\s*\d|\bminor\s*[<>=]=?\s*\d|\b1\.(?:9|10)\b|MINOR\s*=\s*\d/);
    }
    expect(source("features/mepedia/noted/pretend.ts")).toContain("return this.minor ?? this.#options.minor ?? KEEPING_MINOR;");
  });

  it("draws one interface, shows the setting as answered, and takes a press only after the controls have rested", () => {
    const screen = source(SCREEN);
    // the setting's own interface, and what Memory hands it as the first part of its page: the page's name, a heading, and what follows
    expect(screen).toMatch(
      /export function KeepingScreen\(\{\s*source,\s*rebuild,\s*preview = false,\s*title,\s*heading,\s*children,\s*\}: \{\s*source: KeepingSource;/,
    );
    expect(screen).toContain("const state = useSyncExternalStore(source.subscribe, source.getState, source.getState);");
    // every press goes through one place, with the setting as drawn, after a rest since the controls last moved by themselves
    expect(screen).toMatch(
      /const ask = \(change: KeepingChange\): void => \{\s*if \(shown === undefined \|\| !takesPress\(movedAt\.current, Date\.now\(\)\)\) return;\s*source\.does\.change\(shown, change\);\s*\};/,
    );
    expect(screen.match(/\.does\.change\(/g)).toHaveLength(1);
    // the controls moved when the setting reads otherwise, or when a sentence above any of them came, went or changed (./keeping/view
    // `placesOf`, whose own test says which sentences those are)
    expect(screen).toContain("const places = placesOf(view);");
    // noted as the draw is committed (a layout effect), so no press comes between the controls moving and their rest beginning
    expect(screen).toMatch(
      /useLayoutEffect\(\(\) => \{\s*if \(drawn\.current\.shown !== shown \|\| drawn\.current\.places !== places\) movedAt\.current = Date\.now\(\);/,
    );
    expect(screen).toMatch(/drawn\.current = \{ shown, places \};\s*\}, \[shown, places\]\);/);
    // a switch reads as the view says, which is the setting as answered: the screen keeps no value of its own for it
    expect(screen).toContain("value={view.remember.value}");
    expect(screen).toContain("value={view.say.value}");
    // what it keeps between draws is what is typed, whether Add was pressed on it, a toast's words, whether the rebuild's sheet is asking, and whether the Rebuild row was pressed while pages were being written: nothing of the setting
    expect([...code(SCREEN).matchAll(/const \[(\w+), \w+\] = useState/g)].map((found) => found[1])).toEqual(["draft", "asked", "toast", "asking", "again"]);
    // the one thing it holds is what is typed, which leaves the field only when that topic is on the list
    expect(screen).toMatch(/if \(said\.change\.kind === "leave"\) \{\s*setDraft\(""\);\s*setAsked\(false\);\s*\}/);
    expect(screen.match(/setDraft\(""\)/g)).toHaveLength(1);
    expect(screen).toContain('if (view.leaveOut?.add.ready) ask({ kind: "leave", topic: draft });');
    // Set it again is offered only where the view offers it
    expect(screen).toMatch(/\{view\.again \? \(\s*<Button/);
    expect(screen).toContain('onPress={() => ask({ kind: "again" })}');
    // and the setting is never put in a route
    expect(screen).not.toContain("router.push(");
    expect(screen.match(/openSettingsPage\(/g)).toHaveLength(1);
    expect(screen).toContain('openSettingsPage("ai-data")');
    // a switch that can't be changed is off to the finger and to assistive tech, not only dimmed
    const row = source("features/settings/parts.tsx");
    expect(row).toContain("const off = disabled || busy;");
    expect(row).toContain("disabled={off}");
    expect(source("features/settings/toggle-access.ts")).toContain(
      "accessibilityState: { disabled: facts.disabled || facts.busy, busy: facts.busy, checked: facts.value }",
    );
  });

  it("says a change aloud as it lands or arrives, and why one wasn't made", () => {
    const screen = source(SCREEN);
    expect(screen).toContain("const words = keepingSays(said);");
    expect(screen).toContain('if (said.kind === "moved") setToast(words);');
    expect(screen).toContain('announce(failedWords(state.failed, name), { assertive: true, shownIn: "live-region" });');
    // what is said under the controls is read out by Android and the web as it changes
    expect(screen.match(/accessibilityLiveRegion="polite"/g)?.length).toBeGreaterThanOrEqual(3);
    expect(screen.match(/aria-live="polite"/g)?.length).toBeGreaterThanOrEqual(3);
    // every chip and Add is a button that says what it does and whether it can
    expect(screen).toMatch(
      /accessibilityRole="button"\s*accessibilityLabel=\{each\.label\}\s*accessibilityHint=\{each\.hint\}\s*accessibilityState=\{\{ disabled: each\.disabled, busy: each\.busy \}\}/,
    );
    expect(screen).toMatch(/accessibilityLabel=\{add\.add\}\s*accessibilityHint=\{t`Leaves this topic out from now on`\}/);
    // a chip is 34 pt with slop to 44, and Add 44
    expect(screen).toContain("minHeight: 34,");
    expect(screen).toContain("const CHIP_SLOP = { top: 5, bottom: 5, left: 4, right: 4 };");
    expect(screen).toContain('add: { minHeight: 44, justifyContent: "center", paddingStart: 4 },');
  });

  it("keeps the setting out of every log, report and store on the device", () => {
    for (const file of [...LIVE, "features/chat/noted/live.ts", "features/chat/noted/live-link.ts"]) {
      const text = source(file);
      expect(text, file).not.toMatch(/console\.|logEvent|captureException|captureMessage|Sentry|analytics|\btrack\(/);
      expect(text, file).not.toMatch(/\bkv\b|MMKV|AsyncStorage|localStorage|sessionStorage|SecureStore|expo-secure-store|indexedDB|persist\(|zustand/);
      expect(text, file).not.toMatch(/expo-file-system|expo-sharing|expo-clipboard/);
    }
    // the stand-in logs nothing either
    for (const file of [...SAMPLES, ...STAND_INS]) {
      expect(source(`${KEEPING}/${file}`), file).not.toMatch(/console\.|logEvent|captureException|Sentry|analytics/);
    }
  });

  it("leaves no switch of this device's in a build with a backend: the sample choices are reached by the sample-data build alone", () => {
    // whoever reads the sample store's choices
    const readers = everyFile().filter(
      (file) => file !== "features/mepedia/memory.ts" && /useMemoryPrefs|rememberNew|showWhenRemembered|leaveOutTopics/.test(code(file)),
    );
    expect(readers.sort()).toEqual(["features/chat/dev/run.ts", "features/mepedia/noted/use-noted.ts", "mock/scenarios.ts"]);
    // the picker hands them to the sample filler, which a build with a backend never draws
    const picker = source("features/mepedia/noted/use-noted.ts");
    expect(picker).toContain("const sampleKeeping = new SampleKeeping({");
    expect(picker.match(/sampleKeeping\b/g)).toHaveLength(2);
    // the chat's dev states write them only in the sample-data build
    const chat = code("features/chat/dev/run.ts");
    expect(chat.match(/useMemoryPrefs/g)).toHaveLength(2);
    expect(chat).toMatch(/if \(MOCK\) \{\s*const prefs = useMemoryPrefs\.getState\(\);/);
    // the sample filler holds no store of its own: it is handed the choices
    expect(source(`${KEEPING}/sample.ts`)).not.toMatch(/from "[^"]*memory"|zustand|persist\(|MMKV|localStorage/);
    // and no other store on the device holds a setting for what is kept
    const stores = everyFile().filter((file) => /persist\(/.test(code(file)) && /remember|leaveOut|keeping/i.test(code(file)));
    expect(stores).toEqual(["features/mepedia/memory.ts"]);
  });

  it("has Chat's receipts read whether to say so from the one live setting, and hide only a Remembered nobody has pressed", () => {
    const link = source("features/chat/noted/live-link.ts");
    expect(link).toContain("keeping: liveKeeping,");
    const holder = source("features/chat/noted/live.ts");
    expect(holder).toContain("return this.#keeping?.says ?? true;");
    expect(holder).toContain("if (!says && isOnlyRemembered(held)) continue;");
    expect(holder.match(/isOnlyRemembered\(/g)).toHaveLength(2);
    expect(holder).toMatch(
      /function isOnlyRemembered\(held: Held\): boolean \{\s*if \(held\.what !== "added" \|\| held\.failed !== undefined \|\| held\.pressed\) return false;\s*return held\.standing === "made" \|\| held\.standing === "changed_since" \|\| held\.standing === "gone_since" \|\| held\.standing === "reread";\s*\}/,
    );
    // the holder of the setting answers from what your Sylo last sent under this session, and says so until it has
    expect(source(`${KEEPING}/live.ts`)).toContain("return this.#read?.setting.say ?? true;");
    // what the mirror says aloud forgets when the setting brings receipts back: they were there all along
    expect(source("features/chat/link.ts")).toMatch(
      /if \(liveReceipts\.saysRemembered !== saidRemembered\) \{\s*saidRemembered = liveReceipts\.saysRemembered;\s*teller\.forget\(\);\s*\}/,
    );
    // nothing else in Chat decides whether a live receipt shows
    for (const file of [
      "features/chat/noted/use-receipts.ts",
      "features/chat/KeptCapsule.tsx",
      "features/chat/noted/words.ts",
      "features/chat/thread-map.ts",
    ]) {
      expect(source(file), file).not.toMatch(/saysRemembered|\.says\b|showWhenRemembered|useMemoryPrefs/);
    }
  });

  it("holds the words written beside the controls to what the page's own words may claim", () => {
    // view.test.ts holds every sentence view.ts makes; these are the labels, hints and titles written in the screen itself
    const drawn = code(SCREEN);
    expect(drawn).not.toMatch(/stops? (?:reading|using)|no longer (?:reads?|uses?)|understand|avoid|subject|\balways\b|for good|forever|permanent/i);
    expect(drawn).not.toMatch(/stays? on (?:this|your) device|never leaves?|not sent|never sent|private|only you/i);
    expect(drawn).not.toMatch(/\beight\b|\bbytes?\b/i);
    const quoted = [...drawn.matchAll(/(?:accessibilityHint|accessibilityLabel|title|label)=(?:"([^"]+)"|\{t`([^`]+)`\})/g)].map(
      (found) => found[1] ?? found[2],
    );
    // the Rebuild row's hint follows its state, so it is written in rebuild/view.ts and held by rebuild/live.test.ts
    expect(quoted.sort()).toEqual(["Leave out", "Leaves this topic out from now on"]);
  });

  it("says in the list of who receives what that the topics go where the messages go", () => {
    const disclosure = source("features/privacy/disclosure.ts");
    expect(disclosure).toContain(
      "return t`If you list topics for Sylo to leave out of its facts, it gets those topics too: they are sent with Sylo’s instructions.`;",
    );
    expect(disclosure.match(/get fromKeeping\(\)/g)).toHaveLength(1);
    // on the one recipient that gets what your Sylo reads, beside the notes' own line
    expect(disclosure).toMatch(/get fromNotes\(\) \{\s*return t`[^`]+`;\s*\},\s*get fromKeeping\(\)/);
    const list = source("features/privacy/Recipients.tsx");
    expect(list).toMatch(/\{r\.fromKeeping \? \(/);
    expect(list).toContain("r.fromNotes, r.fromKeeping,");
    // and the page itself says it, with the way to that list
    expect(source(`${KEEPING}/view.ts`)).toContain("See who gets them");
  });
});
