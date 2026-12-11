/**
 * A coding session's header is Remote's own (./CodeHeader.tsx): ≡ and the session's name on a pill over the program on its computer, and nothing else. It is never the
 * main chat's ChatHeader: no hedgehog, no "Working on it…" name pill, no sliders, tasks or ⋯ circles (they overlapped each other and the thread's text). A tap on the name
 * opens the session's options (Rename, Model, Background tasks, Archive, Delete). The app's tests have no component renderer, so these read the sources (and
 * run the rules that are pure), and a return to the chat's header, a ⋯ button or a timer in the thread fails them.
 */
import { describe, expect, it } from "vitest";

import { swipesSidebar } from "@/nav/app-sidebar";
import { filePathOf } from "../../../test-support/file-path";
import { refocusAfterSheet } from "./composerRules";
import { deleteWords, sessionMenuKeys } from "./menuItems";
import { headerLine } from "./model";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string; existsSync(path: string): boolean };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");
const menu = read("./SessionMenu.tsx");
const menuHook = read("./useSessionMenu.tsx");
const fresh = read("./NewThread.tsx");
const thread = read("./thread/ThreadView.tsx");
const composer = read("./CodeComposer.tsx");
const sessionSettings = read("./SessionSettings.tsx");
const header = read("./CodeHeader.tsx");
const phoneDrawer = read("../../features/sidechats/SideDrawer.tsx");
const webDrawer = read("../../features/sidechats/SideDrawer.web.tsx");
const settings = read("./SettingsScreen.tsx");

/** The code of a file without its comments, so a rule is held against what runs and not against what is said. */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("Remote's header", () => {
  const here = (name: string) => filePathOf(new URL(name, import.meta.url));

  it("never renders the main chat's header: no avatar, no name pill with a status, no sliders, tasks or ⋯ circles", () => {
    for (const source of [thread, fresh, menu, menuHook]) {
      // the thread's `StillHeader` is its own CodeHeader held still with `memo`, not the chat's
      expect(code(source).replace(/\bStillHeader\b/g, "CodeHeader"), "the chat's header").not.toMatch(/\bChatHeader\b|\bStillHeader\b|HeaderSaid/);
      expect(code(source), "the chat's circles and avatar").not.toMatch(
        /onMore\b|moreHelpers|helpers=|identity\b|<Bust\b|SyloPresence|onNewChat|onHistory|openYourSylo|status=\{/,
      );
    }
    // the header itself draws the sidebar button and the pill, and imports nothing of the chat's header but that one button and its top pad
    expect(code(header)).toContain('import { MenuButton, MenuPill, PILL_TOP, TOP_PAD } from "@/features/chat/ChatHeader"');
    expect(code(header)).not.toMatch(/Bust|NamePill|onMore|helpers|GlassIconButton|useHeaderGeometry/);
    // the sessions are listed by ≡ and named by the pill, never a ⋯ button
    expect(code(thread + fresh + header)).not.toMatch(/more_horiz|"ellipsis"|Side chat options/);
  });

  it("is Remote's own header in the session, in the session the computer lists and does not read, and in the new-session screen", () => {
    // a pattern, not the line's text: the apps-folders test reads a quoted import in a test file as the test's own import and refuses it
    expect(code(thread)).toMatch(/import \{ CodeHeader \} from "\.\.\/CodeHeader"/);
    expect(code(thread)).toContain("const StillHeader = memo(CodeHeader);");
    // both the session on show (held still) and the one whose read was refused
    expect(thread.match(/<(?:Still|Code)Header\b/g)).toHaveLength(2);
    expect(fresh.match(/<CodeHeader\b/g)).toHaveLength(1);
    expect(code(fresh)).toContain('import { CodeHeader } from "./CodeHeader"');
    expect(fs.existsSync(here("NewSessionHeader.tsx"))).toBe(false);
  });

  it("gives it the session's name, the program on its computer with how it stands, and the foot it tells the thread", () => {
    for (const source of [thread, fresh]) {
      expect(source).toContain("onLayout={chrome.onHeaderLayout}");
      expect(source).toMatch(/onMenu=\{RELEASE\.chat\.sideChats && !sidebarShown \? openDrawer : undefined\}/);
      expect(source).toContain("menuNeedsYou={otherNeedsYou}");
    }
    expect(thread).toContain("name={marks[sessionKey]?.name ?? session.title}");
    expect(thread.match(/line=\{headerLine\(\{ harness: session\.harness, state \}, hostName\)\}/g)).toHaveLength(2);
    expect(fresh).toContain("name={t`New session`}");
  });

  it('says the program on its computer and how it stands: "Codex on MacBook · Needs you", the place alone at rest', () => {
    expect(headerLine({ harness: "codex", state: "asking" }, "MacBook")).toBe("Codex on MacBook · Needs you");
    expect(headerLine({ harness: "codex", state: "waiting" }, "MacBook")).toBe("Codex on MacBook");
    expect(headerLine({ harness: "claude", state: "working" }, "Bison")).toMatch(/^Claude Code on Bison · Working/);
  });

  it("opens the session's options from the name, which offer Rename, Model, Background tasks, Archive and Delete", () => {
    expect(thread.match(/onPill=\{openOptions\}/g)).toHaveLength(2);
    expect(thread.match(/\{options\.menu\}/g)).toHaveLength(2);
    expect(thread).toMatch(/useSessionMenu\(session, hostName, \{/);
    expect(menuHook).toContain("<SessionMenu");
    expect(sessionMenuKeys({ needsYou: false })).toEqual(["rename", "archive", "delete"]);
    expect(sessionMenuKeys({ needsYou: false, settings: true, tasks: true })).toEqual(["rename", "settings", "tasks", "archive", "delete"]);
    expect(sessionMenuKeys({ needsYou: true, tasks: true })).toEqual(["rename", "tasks"]);
    for (const word of ["label: t`Rename`", "label: t`Archive`", "label: t`Delete`", "label: t`Model`", "label: t`Background tasks`"])
      expect(menu).toContain(word);
    // it hangs under the pill, its end on the pill's
    expect(menuHook).toMatch(/top: frame\.y \+ frame\.height \+ BELOW/);
    expect(header).toContain('testID="code-session-pill"');
  });

  it("offers Unarchive in place of Archive on a session that is put away, and brings it back without leaving it", () => {
    expect(sessionMenuKeys({ needsYou: false, archived: true })).toEqual(["rename", "unarchive", "delete"]);
    expect(menu).toContain("label: t`Unarchive`");
    expect(menuHook).toMatch(/archived=\{archived\}/);
    expect(menuHook).toContain("onUnarchive={() => useMarks.getState().unarchive(session.key)}");
  });

  it("offers neither Archive nor Delete while the session waits on you", () => {
    expect(sessionMenuKeys({ needsYou: true })).toEqual(["rename"]);
    expect(menuHook).toMatch(/needsYou=\{waitsOnYou\(session\.state\)\}/);
  });

  it("says what Delete does, once, in the words the person was promised, and never calls a session by a forbidden word or draws a dash", () => {
    const words = deleteWords("Claude Code", "Bison");
    expect(words).toEqual({
      title: "Delete this session?",
      line: "It leaves Code on all your devices. Claude Code on Bison keeps its own copy.",
    });
    expect(menu).toMatch(/title=\{words\.title\}/);
    expect(menu).toMatch(/\{ label: t`Cancel`, onPress: close \}/);
    expect(menu).toMatch(/label: t`Delete`,\s*danger: true/);
    for (const source of [menu, menuHook, read("./menuItems.ts"), read("./CodeSidebarColumn.tsx")]) {
      const shown = [...code(source).matchAll(/(?:label|title|hint|accessibilityLabel|accessibilityHint|placeholder)=?:?\s*[={]*\s*["'`]([^"'`]+)["'`]/g)].map(
        (m) => m[1],
      );
      for (const text of shown) expect(text, text).not.toMatch(/—|\b(agent|assistant|bot|worker)\b/i);
    }
  });

  it("renames in the side chats' dialog: Return or Save keeps the name, Cancel or Escape leaves it, and a title the computer gave is not stored as the person's", () => {
    expect(menu).toContain("<RenameDialog");
    expect(menu).toContain("onSubmitEditing={() => ok && onSave(value)}");
    expect(menu).toContain("onEscape={onCancel}");
    expect(menu).toMatch(/\{ label: t`Save`, primary: true, disabled: !ok,/);
    expect(menu).toContain("selectTextOnFocus");
    // it is a dialog of the menu's own window, so there is no window to hand off to
    expect(code(menu)).not.toMatch(/dropOnBack|setEditing|RenameWindow|NameField/);
    expect(menuHook).toMatch(/setName\(session\.key, cleanName\(typed\) === session\.title \? undefined : typed\)/);
  });

  it("archives and deletes through the one place that opens the next session", () => {
    expect(menuHook).toContain('leaveSession(session, "archive")');
    expect(menuHook).toContain('leaveSession(session, "remove")');
    const sidebar = read("./CodeSidebarColumn.tsx");
    expect(sidebar).toMatch(/router\.replace\("\/code\/new"\)/);
    expect(sidebar).toMatch(/\.listed\.find\(\(s\) => s\.key !== session\.key\)/);
  });

  it("opens the model and permissions and the Background tasks sheets from the session's menu, the tasks sheet always mounted (it keeps its own place: TasksSheet)", () => {
    expect(thread).toMatch(/<SessionSettingsButton\s+sessionKey=\{sessionKey\}\s+session=\{session\}/);
    // a wide window shows the tasks as a pane of the session's right-hand panel (./PanelDock.web.tsx), opened from the rail and the header's ⋯; a phone's circle opens the sheet
    expect(thread).toContain("<PanelDock session={session} tasks={tasks} host={host} />");
    expect(thread).toContain("tasksPane.open(sessionKey, pick)");
    expect(thread).toContain("{sheets}");
    expect(code(thread)).not.toMatch(/latched|setLatched/);
    // with the menu holding them, neither sheet draws a circle
    expect(sessionSettings).toContain("{shown ? null : (");
    // and while its own panel is open the circle steps aside (the panel's ✕ closes it)
    expect(read("./TasksSheet.tsx")).toContain("{menu || open ? null : <TasksCircle");
  });

  it("names the computer under the new-session name and makes the name the computer choice only with more than one on", () => {
    expect(fresh).toContain("line={host ? t`$" + "{harnessLabel} on $" + "{hostLabel}` : harness.label}");
    expect(fresh).toMatch(/host && online\.length > 1 \? \{ onPill: \(\) => setHostsOpen\(true\), pillHint: t`Choose the computer it runs on` \}/);
    expect(code(thread)).not.toMatch(/\?\? "your computer"\s*[,}]\s*veil/);
    expect(thread).toContain("host?.label ?? t`your computer`");
  });
});

describe("the swipe that opens the sidebar", () => {
  it("is on in the main chat and in Remote, and nowhere else", () => {
    expect(swipesSidebar("chat")).toBe(true);
    expect(swipesSidebar("remote")).toBe(true);
    for (const tab of ["things", "feed", "ideas", "mepedia", null, undefined] as const) expect(swipesSidebar(tab), String(tab)).toBe(false);
  });

  it("is asked by the phone's drawer pan and by the web's touch swipe, from the same predicate", () => {
    expect(phoneDrawer).toMatch(/useShell\(\(s\) => swipesSidebar\(s\.tab\)\)/);
    expect(phoneDrawer).toMatch(/enabled: !open && swipes,/);
    expect(webDrawer).toMatch(/\(!HAS_TAB_BAR \|\| swipesSidebar\(tab\)\)/);
    expect(phoneDrawer).not.toMatch(/tab === "chat"/);
    expect(webDrawer).not.toMatch(/tab === "chat"/);
  });
});

describe("Remote's composer", () => {
  it("shows the read note whenever the read was refused, whatever the code, and not while the messages are only unread; the idle one is the away line's to say", () => {
    expect(composer).toMatch(/refusal !== undefined && !unread && idleNote/);
    expect(code(composer)).not.toMatch(/showsReadNote/);
  });

  it("gives the settings sheet's focus back to the field only if the keyboard was up when the sheet opened", () => {
    expect(refocusAfterSheet({ web: false, keyboardWasUp: false })).toBe(false);
    expect(refocusAfterSheet({ web: false, keyboardWasUp: true })).toBe(true);
    expect(refocusAfterSheet({ web: true, keyboardWasUp: false })).toBe(true);
    expect(sessionSettings).toContain("KeyboardController.isVisible()");
    // opened from the name, the keyboard is read when the name is pressed (the menu may have shut it by the time the sheet opens)
    expect(thread).toMatch(/keyboardWasUp\.current = KeyboardController\.isVisible\(\);\s+options\.open\(frame\)/);
    expect(thread).toContain("onClose: closeSheet, keyboardWasUp }");
    expect(sessionSettings).toMatch(/refocusAfterSheet\(\{ web: Platform\.OS === "web", keyboardWasUp: keyboardWasUp\.current \}\)/);
    expect(sessionSettings.match(/refocus\(\);/g)).toHaveLength(1);
    // the keyboard is read when the sheet opens, and forgotten once the sheet has closed
    expect(sessionSettings).toMatch(/keyboardWasUp\.current = false/);
  });

  it("holds no model or permission chip over the field: they are in the session's options", () => {
    expect(code(composer)).not.toMatch(/ModelChip|ModeChip|<Tools|tools:/);
    expect(thread).toMatch(/<SessionSettingsButton\s+sessionKey=\{sessionKey\}/);
  });

  it("draws no approval card and keeps no clock for one", () => {
    expect(composer).not.toMatch(/useClock|toolCard|Docked/);
  });
});

describe("timers", () => {
  it("keeps none in the thread: its clock went with the 15 second interval", () => {
    expect(code(thread)).not.toMatch(/setInterval|clearInterval/);
    expect(code(thread)).not.toMatch(/setNow|useState\(Date\.now\)/);
  });

  it("keeps the clock in one hook that runs only while it is wanted and the app is in front", () => {
    const clock = read("./useClock.ts");
    expect(clock).toMatch(/if \(!active \|\| !front\) return;/);
    expect(clock).toContain("AppState");
  });
});

describe("the page for a person's computers", () => {
  const page = read("./computersPage.ts");
  const tabs = read("../../features/settings/shell/tabs.ts");

  it("is Computer use only where that page exists (the desktop window), and Devices on the web and the phone, which the Settings tabs do list", () => {
    expect(page).toContain('export const COMPUTERS_PAGE = HANDS_HERE ? "computer" : "devices";');
    expect(tabs).toMatch(/\.\.\.\(HANDS_HERE \? \[\] : \["computer",/);
    expect(tabs).toMatch(/devices: true,/);
    expect(tabs).not.toMatch(/HIDDEN_SETTINGS_ROUTES[\s\S]{0,400}"devices"/);
  });

  it("is opened from the one place by every Remote screen that sends a person to their computers", () => {
    for (const file of ["./SettingsScreen.tsx", "./CodeSidebarColumn.tsx", "./NewThread.tsx"]) {
      expect(read(file), file).toContain("openComputers()");
      expect(read(file), file).not.toMatch(/openSettingsPage\("computer"\)/);
    }
  });
});

describe("Remote's settings", () => {
  it("has a Computers row that opens the app's page for them, and still hides the switches nothing enforces", () => {
    expect(settings).toContain("title={t`Computers`}");
    expect(settings).toContain("openComputers()");
    expect(settings).toMatch(/const ENFORCED = false;/);
  });
});
