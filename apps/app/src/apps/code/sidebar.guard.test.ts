/**
 * Remote lists its sessions in the app's sidebar, as Sylo RS does, and keeps the archive's rules there: the row's menu (or a swipe on the phone) puts a session
 * away with a few seconds to take it back, and a session that waits on you is never offered the act.
 */
import { describe, expect, it } from "vitest";

import { keepsOwnSidebar } from "@/nav/app-sidebar";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string; existsSync(path: string): boolean };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");
const sidebar = read("./CodeSidebarColumn.tsx");
const row = read("./SessionRow.tsx");
const layout = read("./CodeApp.tsx");
const body = read("../../features/sidechats/SidebarBody.tsx");
const thread = read("./thread/ThreadView.tsx");
const undo = read("./ArchiveUndo.tsx");
const seam = read("../../nav/app-sidebar.ts");

describe("Remote's sidebar", () => {
  it("is provided by the layout and read by the app's sidebar, which never imports the app", () => {
    expect(layout).toMatch(/provideSidebar\("remote", \{/);
    expect(layout).toContain("Section: CodeSidebarSection");
    expect(layout).toContain("return t`Code settings`;");
    expect(body).toContain("useAppSidebar(tab)");
    expect(body).not.toMatch(/from "@\/apps\/code/);
  });

  it("has no list screen of its own and no way out of the app", () => {
    expect(fs.existsSync(filePathOf(new URL("./Sessions.tsx", import.meta.url)))).toBe(false);
    expect(fs.existsSync(filePathOf(new URL("../../app/(app)/code/sessions.tsx", import.meta.url)))).toBe(false);
    expect(fs.existsSync(filePathOf(new URL("../../app/(app)/code/new.tsx", import.meta.url)))).toBe(true);
    expect(sidebar).not.toMatch(/onBack|leaveTo|<Bar\b/);
  });

  it("puts a session away from the row's menu, by a swipe on the phone and by a screen-reader action, never by a button on hover, and never one that waits on you", () => {
    expect(sidebar).toContain("<SwipeGroup>");
    // the main chat list's menu (press and hold, a right-click, its ⋯), with Archive; no act at all on the web's hover
    expect(sidebar).toMatch(/import \{ (?:Dialog, )?ThreadMenu \} from "@\/features\/sidechats\/ThreadMenu"/);
    expect(sidebar).toMatch(/<ThreadMenu[\s\S]*?acts=\{\{/);
    expect(row).toMatch(/const swipe = act && Platform\.OS !== "web";/);
    expect(row).toMatch(/<SwipeRow \{\.\.\.\(swipe \? \{ trailing: act \} : \{ enabled: false \}\)\}>/);
    expect(row).toMatch(/needsYou\(session\.state\)\s*\? undefined/);
    expect(row).toContain("extra: { name: act.key, label: act.label, run: act.run }, onLongPress: onHold");
    expect(sidebar).toContain("partition(");
    // the way back: Undo for a few seconds, and Archived to bring one back later
    expect(layout).toContain("<ArchiveUndo />");
    expect(row).toContain('key: "unarchive"');
    expect(sidebar).toContain('testID="code-archived"');
  });

  it("is Remote's alone: no apps list and no manage icon while it is on show, then its groups, Recents before Archived (its settings are the footer gear's)", () => {
    expect(layout).toMatch(/Section: CodeSidebarSection,\s*ownList: true,/);
    expect(seam).toContain("readonly ownList?: true");
    expect(body).toMatch(/const own = appSide\?\.ownList === true/);
    expect(body).toContain("const mainInApps = listsApps && !own;");
    expect(body).toMatch(/\{mainInApps \? \(\s*<>\s*<AppsList\s/);
    // no manage icon anywhere in the header: beside the rail the rail sorts and hides apps itself, and the header's end puts the sidebar away
    expect(body).not.toMatch(/onPress=\{openManage\}/);
    expect(body).toMatch(/\{docked && !onHide && !titleRow \? \(\s*<PressableScale\s*onPress=\{toggleSidebar\}/);
    // Pinned, the person's own sections, Projects, Recents, then the archive (./code-sidebar.ts)
    const order = ['testID="code-pinned"', 'testID="code-section"', 'testID="code-projects"', 'testID="code-recents"', 'testID="code-archived"'].map((piece) =>
      sidebar.indexOf(piece),
    );
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(sidebar).toContain("t`Nothing archived`");
    // a section's Archive chats never puts away a session that waits on you
    expect(sidebar).toMatch(/if \(!needsYou\(x\.state\)\) useMarks\.getState\(\)\.archive\(x\)/);
    // one way to Remote's settings: the footer gear, not a row of the section
    expect(sidebar).not.toContain('label="Code settings"');
    expect(sidebar).not.toContain('testID="code-settings"');
    expect(sidebar).toContain('router.push("/code/settings")');
  });

  it("reads the time again only while the sidebar is open or docked", () => {
    expect(sidebar).toMatch(/useClock\(open \|\| docked, 30_000, clockNow\)/);
    expect(sidebar).not.toContain("setInterval");
  });

  it("shows a put-away row's way back in plain sight, as well as the swipe and the row's action", () => {
    expect(row).toMatch(/<Button[\s\S]{0,40}label=\{t`Unarchive`\}[\s\S]*?testID="code-unarchive"/);
    // as the row's `end`, a sibling of its press: a button passed as `trailing` sits inside the row's pressable, which took the tap (the pill did nothing)
    expect(row).toMatch(/\n\s+end=\{back\}/);
    expect(row).not.toMatch(/trailing=\{back\}/);
    expect(row).not.toMatch(/trailing=\{[^}]*<Button/);
    expect(row).toContain("label: t`Unarchive`");
  });

  it("has one new-session button, the sidebar's, and the thread's header has none", () => {
    // the sidebar's New chat row, under "Sylo Code" (nav/app-sidebar.ts `title`)
    expect(layout).toMatch(/return t`Sylo Code`;/);
    expect(layout).toMatch(
      /return t\(\{ message: "New", context: "start a new coding session" \}\);[\s\S]*?return t`Starts a coding session on one of your computers`;/,
    );
    expect(thread).not.toMatch(/onNewChat|square\.and\.pencil/);
    expect(thread).not.toMatch(/New session in/);
  });

  it("draws the Undo for a put-away session where the person is looking: in the open sidebar, which sits under the app's card on a phone, and over the composer otherwise", () => {
    // the note is made once: the thread's while no sidebar is open, the sidebar's while one is
    expect(layout).toContain("Over: SidebarUndo");
    expect(seam).toContain("readonly Over?: ComponentType<{ readonly foot: number }>");
    expect(body).toMatch(/appSide\?\.Over \? <appSide\.Over foot=\{/);
    expect(undo).toMatch(/useSideChats\(\(s\) => s\.drawer\)/);
    expect(undo).toContain("return sidebarOpen ? null : <UndoNote");
    expect(undo).toContain("return sidebarOpen ? <UndoNote");
  });
});

describe("Remote's sidebar on a cold start straight into it", () => {
  it("is provided when the layout's module loads, not in an effect, so the first frame already has it", () => {
    expect(layout).toMatch(/^provideSidebar\("remote", \{/m);
    expect(layout).not.toMatch(/useEffect\(\s*\(\) =>\s*provideSidebar/);
  });

  it("draws neither the apps list nor the side chats for the tab before its slot arrives", () => {
    expect(body).toMatch(/const waiting = !appSide && keepsOwnSidebar\(tab\)/);
    expect(body).toMatch(/const own = appSide\?\.ownList === true \|\| waiting/);
    // the section is Remote's, else a quiet empty one, and only else the side chats
    expect(body).toMatch(/\{appSide \? \(\s*<appSide\.Section \/>\s*\) : waiting \? \(\s*<View testID="sidebar-own-pending" \/>\s*\) : \(/);
  });

  it("says which tabs those are: Remote's, placed in the sidebar by the registry; not Drive, which has no list of its own", () => {
    expect(keepsOwnSidebar("remote")).toBe(true);
    expect(keepsOwnSidebar("library")).toBe(false);
    expect(keepsOwnSidebar("chat")).toBe(false);
    expect(keepsOwnSidebar(null)).toBe(false);
  });
});

describe("the sidebar's footer gear", () => {
  it("opens the settings of the app on show when it gives some, and the app's otherwise", () => {
    expect(seam).toContain("readonly settings?: { readonly label: string; readonly run: () => void }");
    expect(body).toMatch(/if \(appSide\?\.settings\) \{\s*appSide\.settings\.run\(\);\s*return;\s*\}[\s\S]*?router\.push\("\/settings"\)/);
    expect(body).toContain("label={appSide?.settings ? appSide.settings.label : t`Settings`}");
  });

  it("is Remote's settings in Remote, which has a last row that opens the app's", () => {
    const page = read("./SettingsScreen.tsx");
    expect(page).toMatch(/<Row title=\{t`All settings`\} chevron onPress=\{\(\) => router\.push\("\/settings"\)\}/);
    // last: nothing is drawn after it inside the page
    expect(page.indexOf("title={t`All settings`}")).toBeGreaterThan(page.indexOf("Turn off coding sessions"));
    expect(page.slice(page.indexOf("title={t`All settings`}"))).not.toMatch(/<Row |<ToggleRow |<Button /);
  });
});

describe("a session the computer lists and does not read", () => {
  it("has a row that says why, and a thread that says what to do and shows no lines or composer", () => {
    expect(row).toContain("unreadableStatus(session, off, hostName)");
    // the thread says why in the one notice it has (the refusal's place), opens no stream for it and draws no composer under it
    expect(thread).toContain("const unreadableNow = session.readable === false;");
    expect(thread).toMatch(/unreadableNow \|\| \(thread\.phase === "error" && thread\.refusal\)[\s\S]*readRefusalWords\(/);
    // that branch returns before the list and the composer are drawn
    expect(thread.indexOf('thread.phase === "error" && thread.refusal')).toBeLessThan(thread.indexOf("<ChatList\n"));
  });

  it("has no sentence left that sends the person to a folder setting", () => {
    for (const source of [sidebar, thread]) expect(source).not.toMatch(/Not turned on|NOT_TURNED_ON|notTurnedOnWords/);
  });
});
