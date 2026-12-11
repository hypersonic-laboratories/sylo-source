import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The designed Things draw from one interface, which a signed-in build fills from your Sylo's background runs and the sample-data build
// from its samples. These hold the line between the two in the app's source: what a signed-in person sees reads no sample store and never
// asks which build it is in, the samples are chosen in one place, a stop and a reply go only through the chat, and the bar that Things
// brings (two tabs where there was one) is built from the one table on every platform.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");

/** An import of a sample store or the samples, or a look at the sample-data switch. */
const SAMPLE = /from "(?:\.\/sample|\.\/mock|\.\/store|\.\/handoff|@\/mock[^"]*|@\/features\/things\/(?:store|mock|sample))"|\bMOCK\b|\buseThings\b/;

/** The designed screens, and what feeds them for a signed-in person. */
const DESIGNED = [
  "features/things/ThingsScreen.tsx",
  "features/things/ThingSheet.tsx",
  "features/things/ThingsGroups.tsx",
  "features/things/Activity.tsx",
  "features/things/tasks.ts",
  "features/things/sections.ts",
  "features/things/ThingsParts.tsx",
  "features/things/TaskRow.tsx",
  "features/things/NeedsCard.tsx",
  "features/things/ThingPage.tsx",
  "features/things/ThingDetail.tsx",
  "features/things/ThingMark.tsx",
  "features/things/TodoParts.tsx",
  "features/things/TaskMenu.tsx",
  "features/things/Checkbox.tsx",
  "features/things/todo-join.ts",
  "features/things/todo-model.ts",
  "features/things/order.ts",
  "features/things/derive.ts",
  "features/things/acts.ts",
  "features/things/shape.ts",
  "features/things/live.ts",
  "features/things/live-model.ts",
  "features/things/run-link.ts",
  "features/things/runs.ts",
  "features/chat/run-aim.ts",
];

describe("the Things screens", () => {
  it.each(DESIGNED)("%s reads no sample store and never asks which build it is in", (file) => {
    expect(source(file)).not.toMatch(SAMPLE);
  });

  it("chooses the samples in one place, by the switch no shipped app can turn on", () => {
    const picker = source("features/things/source.ts");
    expect(picker).toContain("const useBaseSource: () => ThingsSource = MOCK ? useSampleOrStandIn : useLiveThings;");
    expect(source("api/config.ts")).toContain('export const MOCK: boolean = __DEV__ && process.env.EXPO_PUBLIC_SYLO_MOCK === "1";');
    // the only screens that ask for a source ask for that one
    for (const file of ["features/things/ThingsScreen.tsx", "features/things/ThingDetail.tsx"]) {
      expect(source(file), file).toContain("const source = useThingsSource();");
    }
    for (const file of DESIGNED) {
      expect(source(file), file).not.toMatch(/useSampleThings|useSampleOrStandIn/);
    }
  });

  it("keeps the pretend session a dev state stands up out of every build but the sample-data one, and out of a real session", () => {
    const standIn = source("features/things/dev-runs.ts");
    expect(standIn).toContain("if (!__DEV__ || !MOCK || standing || useSession.getState().chat !== undefined) return;");
    // only the screens' dev entry reaches it
    const users = DESIGNED.filter((file) => source(file).includes("dev-runs"));
    expect(users).toEqual(["features/things/ThingsScreen.tsx", "features/things/ThingDetail.tsx"]);
    for (const file of users) {
      expect(source(file)).toMatch(/if \(!__DEV__\) return;\s*(?:[^\n]*\n\s*)*?standInRuns\(params\.runs\);/);
    }
  });

  it("stops and replies only through the chat: its own stop, once, and its own aim", () => {
    const link = source("features/things/run-link.ts");
    // one way to a stop, guarded by the book
    expect(link.match(/\.stopRun\(/g)).toHaveLength(1);
    expect(link).toMatch(
      /if \(!takesStop\(going\)\) return "asked";\s*const before = linked\.getSnapshot\(\)\.notice\?\.id;\s*\/\/[^\n]*\n\s*publish\(stopAsked\(bookNow\(\), runId, clock\(\)\), linked\.getSnapshot\(\)\);\s*flushRuns\(\);\s*linked\.stopRun\(runId\);/,
    );
    // a reply: the run's chat on screen first, then the aim
    expect(link).toMatch(/if \(!run \|\| !app\.openChat\(run\.thread\)\) return;\s*if \(!aimLive\(runId\)\) \{/);
    for (const file of DESIGNED.filter((each) => each !== "features/things/run-link.ts")) {
      expect(source(file), file).not.toMatch(/\.stopRun\(|\.steer\(|\.stopTurn\(/);
    }
    // the one place a message is aimed at a run: the chat's own send, for the aim it takes once, in the chat the message was written in (it may go after
    // an earlier message's pictures are up, when another chat is on screen)
    const chat = source("features/chat/live-chat.ts");
    expect(chat.match(/\.steer\(/g)).toHaveLength(1);
    expect(chat).toMatch(
      /const aim = tapped === undefined \? takeAim\(message\.thread, goingRuns\(linked\)\) : null;\s*if \(aim\) linked\.steer\(aim\.runId, aboutTask\(text, aim\.title\), where\);\s*else linked\.send\(text, \{ \.\.\.where, \.\.\.replyFor\(linked, reply\), \.\.\.\(tapped === undefined \? \{\} : \{ tapped: tappedOn\(tapped\) \}\), clientMessageId \}\);/,
    );
    expect(chat).toMatch(/export function showThread\(next: string \| null\) \{\s*\/\/[^\n]*\n\s*if \(next !== thread\) dropAim\(\);/);
  });

  it("links the runs for as long as the chat's connection lives, and nowhere else", () => {
    const bridge = source("session/owner.ts");
    expect(bridge).toContain("useEffect(() => (chat ? linkRuns(chat, Date.now, liveJournal, RUN_KEEPER, BROWSER_RECORDS) : undefined), [chat]);");
  });

  it("hands the page's presses to the one rule that says whether a press counts", () => {
    const page = source("features/things/ThingPage.tsx");
    // an act that leads to a chat runs through the sheet's leave, so the sheet closes first (iPhone: the task's route stayed up over Chat)
    expect(page).toMatch(
      /if \(!takesAct\(act, movedAtRef\.current, Date\.now\(\)\)\) return;\s*if \(leave && leadsAway\(act\)\) leave\(act\.run\);\s*else act\.run\(\);/,
    );
    // no other way from the page to an act: both of its runs are in that one press
    expect(page.match(/\bact\.run\b/g)).toHaveLength(2);
    expect(page.match(/onPress=\{press\(act\)\}/g)).toHaveLength(2);
    // the acts rest from when they show and whenever they read differently or move
    expect(page).toMatch(/const shown = actsKey\(thing\.id, acts\);\s*useEffect\(\(\) => \{\s*movedAtRef\.current = Date\.now\(\);\s*\}, \[shown\]\);/);
    expect(page).toContain("if (actsYRef.current !== undefined && actsYRef.current !== y) movedAtRef.current = Date.now();");
  });

  it("tells a screen reader what a page says by itself, on iOS too, and only while that page is the one on screen", () => {
    const page = source("features/things/ThingPage.tsx");
    expect(page).toMatch(
      /const news = pageNews\(heardRef\.current, words\);\s*heardRef\.current = words;\s*if \(focused\) announce\(news, \{ shownIn: "live-region" \}\);/,
    );
    expect(page).toContain('const words: PageWords = { id: thing.id, state: thing.state, stateWords: state.replace(" · ", ", "), busy, said };');
    const parts = source("features/things/ThingsParts.tsx");
    expect(parts).toMatch(
      /if \(toldRef\.current === words\) return;\s*toldRef\.current = words;\s*if \(focused\) announce\(words, \{ shownIn: "live-region" \}\);/,
    );
  });

  it("says on a thing's own page when the list can't be read, and never that a thing is gone when nothing was read", () => {
    expect(source("features/things/ThingPage.tsx")).toContain("{source.unavailable ? <Unavailable words={source.unavailable} /> : null}");
    // the web's sheet says the same, in the sheet
    const detail = source("features/things/ThingDetail.tsx");
    expect(detail).toContain("const unread = !thing && !loading && source.things.length === 0 ? source.unavailable : null;");
    expect(detail).toContain("words={unread ??");
    expect(detail).toContain("{unread ?? t`This task isn’t here anymore.`}");
  });

  it("offers Chat's own stop only while there is a turn for it to stop, never for a background run alone", () => {
    expect(source("features/chat/link.ts")).toContain("canStop: canStopTurn(snapshot) });");
    const composer = source("features/chat/Composer.tsx");
    expect(composer).toContain("const chatCanStop = useChat((s) => s.canStop);");
    expect(composer).toContain("const stoppable = (port ? port.canStop : chatCanStop) && working;");
    expect(composer).toContain("const mode: Mode = slotMode(sendable && !heldBack, stoppable, stopAsked);");
    expect(composer).toContain("if (stopAsked && !stoppable) setStopAsked(false);");
  });

  it("draws the sample's parts of a page only for a thing that has them", () => {
    const page = source("features/things/ThingPage.tsx");
    expect(page).toContain("{parts.series && thing.series ? (");
    expect(page).toContain("{parts.next && next && !closed ? (");
    expect(page).toContain("{parts.facts && thing.facts ? (");
    expect(page).toContain("{parts.record ? (");
    expect(page).toContain("{source.words.pageNote ? (");
    expect(page.match(/<Activity /g)).toHaveLength(1);
    expect(page.match(/<Sparkline /g)).toHaveLength(1);
  });
});

describe("the bar Things brings", () => {
  it("turns Things on, and the presence accessory", () => {
    const release = source("release.ts");
    // Mepedia came on after it (tools/src/mepedia-screens.test.ts holds that), then Feed: Things is as it was
    expect(release).toMatch(
      /tabs: \{\s*chat: true,\s*\/\*\*[^\n]*\n\s*feed: true,\s*\/\*\*[^\n]*\n\s*ideas: true,\s*\/\*\*[^\n]*\n\s*today: false,\s*\/\*\*[^\n]*\n\s*things: true,\s*library: false,\s*\/\*\*[^\n]*\n\s*mepedia: true,\s*\}/,
    );
    expect(release).toContain("accessory: true,");
  });

  it("builds every platform's bar from the one table, cut by the release", () => {
    expect(source("nav/tabs.ts")).toContain("const TABLE = buildTabs(ALL_TABS, { tabs: RELEASE.tabs, accessory: RELEASE.chat.accessory });");
  });

  it("puts every app in one capsule on Android and the web (and iOS below 26 / iPad): no circle", () => {
    expect(source("nav/sylonav/SyloNav.tsx")).not.toMatch(/TabCircle|CIRCLE/);
    expect(source("nav/sylonav/SyloNav.web.tsx")).not.toMatch(/sn-circle|CIRCLE/);
  });

  it("draws the system tab bar on an iPhone on iOS 26+ (owner decision; apps/app/src/nav/ios-native-tabs.guard.test.ts says why)", () => {
    expect(source("app/(app)/_layout.tsx")).toMatch(/if \(NATIVE_TABS\)\s*return \(\s*<NativeShell>/);
    expect(source("nav/NativeShell.ios.tsx")).toContain('import { NativeTabs } from "expo-router/unstable-native-tabs";');
  });

  it("keeps one bar for every app, apps only: the docked apps, a divider and the slot, with the menu on a long press", () => {
    const bar = source("nav/sylonav/SyloNav.tsx");
    // the sidebar's button is at the top left of every page (nav/TabHeader.tsx), never in the bar
    expect(bar).not.toContain("<SidebarButton");
    expect(source("nav/TabHeader.tsx")).toMatch(/<ChatHeader[\s\S]*onMenu=\{toggleSidebar\}/);
    expect(bar).toMatch(/delayLongPress=\{HOLD\}/);
    expect(bar).toContain("onAccessibilityAction");
    // a touch acts when the finger lifts, never when it lands
    expect(bar).not.toMatch(/onPressIn=\{\(\) => \{\s*[^}]*onActivate\(\)/);
  });

  it("keeps the sidebar's tab lit while a route is open over the app, and names in Settings the keys this build has", () => {
    const shell = source("app/(app)/_layout.tsx");
    expect(shell).toMatch(
      /const \[last, setLast\] = useState\(shown\);\s*if \(shown !== null && shown !== last\) setLast\(shown\);\s*const tab = shown \?\? last;/,
    );
    for (const file of ["features/settings/SettingsScreen.tsx", "features/settings/AppearanceScreen.tsx"]) {
      expect(source(file), file).toMatch(/keyboardShortcuts\(TABS\.length\)/);
    }
  });

  it("hands the search shortcut to the app on show, with no peeking Ask anywhere", () => {
    const web = source("nav/sylonav/SyloNav.web.tsx");
    expect(web).toMatch(/if \(runAppKey\(tab, "search"\)\) e\.preventDefault\(\);/);
    expect(web).not.toMatch(/useAsk|askPeeks|composerFocus/);
    expect(source("app/(app)/_layout.tsx")).not.toMatch(/AskPeek|useAsk/);
  });
});
