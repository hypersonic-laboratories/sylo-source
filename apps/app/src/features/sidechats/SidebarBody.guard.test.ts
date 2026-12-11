/**
 * The sidebar's two sections: the main chat on its own row above the scroller, and a "Side chats" section under it that holds the archive button.
 * These read SidebarBody's source with TypeScript's own reader (the app's tests have no component renderer), so a revert to the old shape fails them.
 */
import ts from "typescript";
import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const source = () => {
  const text = ts.sys.readFile(filePathOf(new URL("./SidebarBody.tsx", import.meta.url)));
  if (text === undefined) throw new Error("can't read SidebarBody.tsx");
  return { text, file: ts.createSourceFile("SidebarBody.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX) };
};

/** Every JSX element in the file, by tag, with its source text and where it starts. */
const elements = (file: ts.SourceFile) => {
  const found: { tag: string; text: string; start: number; end: number }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const open = ts.isJsxElement(node) ? node.openingElement : node;
      found.push({ tag: open.tagName.getText(), text: node.getText(), start: node.getStart(), end: node.getEnd() });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
};

describe("a long side chat list is windowed", () => {
  const { text } = source();
  test("the list on show draws through WindowedRows from a length on, in the scroller, and swaps in place", () => {
    expect(text).toMatch(/windowed = sideRows\.length >= WINDOW_FROM/);
    expect(text).toMatch(/\{windowed \? \(\s*<WindowedRows/);
    // one list on show (chatListRows picks it), never both mounted for the toggle to hide
    expect(text).not.toMatch(/archived\.map\(row\)|live\.map\(row\)/);
    // a row in a long list has no move animation to run per row, and draws only when its own props change
    expect(text).toMatch(/const SideRow = memo\(/);
    // the other list starts at its top
    expect(text).toMatch(/scrollTo\(\{ y: 0, animated: false \}\)/);
  });
});

describe("the sidebar body's two sections", () => {
  const { text, file } = source();
  const els = elements(file);
  const scroller = els.find((e) => e.tag === "ScrollView");

  test("the main chat row is drawn once, outside the scroll container, and not behind the side chats or an app's own list", () => {
    expect(scroller).toBeDefined();
    if (!scroller) return;
    // the one place it is drawn
    const calls = [...text.matchAll(/mainChat\(mainRow\)/g)];
    expect(calls).toHaveLength(1);
    const at = calls[0]?.index ?? -1;
    expect(at).toBeLessThan(scroller.start);
    // its own row is never inside the scroller: there a phone's apps list draws Main chat as the first of its apps, from the same model's row
    expect(scroller.text).not.toMatch(/mainChat\(|sidebar-main-chat/);
    expect(text).toContain("const mainInApps = listsApps && !own;");
    expect(scroller.text).toMatch(/\{mainInApps \? \(\s*<>\s*<AppsList\s+tab=\{tab\}\s+close=\{close\}\s+main=\{\{/);
    // it is the pinned block's whole condition: the row exists (the model always has it), not "there are side chats" or "no app list"; an app with a
    // name of its own at the top (Code's "Sylo Code") has no row there at all: its + is beside its name, in the header
    const pinned = text.slice(text.lastIndexOf("mainRow?.kind", at), at);
    // (a wide window's, and an app's own list's: a phone lists it under Apps instead)
    expect(pinned).toMatch(/^mainRow\?\.kind === "main" && !mainInApps \?/);
    expect(pinned).not.toMatch(/live|archived|appSide|sideRows|threads/);
    expect(text.slice(text.lastIndexOf("{appSide && ownTitle ? null :", at), at)).toMatch(
      /^\{appSide && ownTitle \? null : mainRow\?\.kind === "main" && !mainInApps \?/,
    );
    // the + is one button in the header's end, beside the name, and starts the app's own thing; there is no second one in a row under the name
    const header = text.slice(text.indexOf("<View style={styles.headerEnd}>"), text.indexOf("{/* the main chat never scrolls away"));
    expect(header).toMatch(
      /\{appSide && ownTitle \? \(\s*<PressableScale[\s\S]*?appSide\.add\.run\(\);[\s\S]*?accessibilityLabel=\{appSide\.add\.label\}[\s\S]*?testID="sidebar-app-new"/,
    );
    expect(text.match(/testID="sidebar-app-new"/g)).toHaveLength(1);
  });

  test("a hairline closes the main row's block, before the scroller", () => {
    if (!scroller) return;
    const block = els.find((e) => e.tag === "View" && /styles\.pinned\b/.test(e.text.slice(0, 80)) && e.text.includes("mainChat(mainRow)"));
    expect(block).toBeDefined();
    expect(block?.text).toContain("styles.pinnedRule");
    expect(block?.end).toBeLessThanOrEqual(scroller.start);
  });

  test('the Side chats section has the archive button, and beside the rail the hover "+" that starts one', () => {
    const title = els.find((e) => e.tag === "SectionLabel");
    expect(title).toBeDefined();
    expect(title?.text).toMatch(/\{showArchived \? t`Archived` : t`Side chats`\}\s*<\/SectionLabel>$/);
    expect(title?.text).toContain('testID="sidebar-archive"');
    expect(title?.text).toContain("setShowArchived");
    expect(title?.text).toMatch(/accessibilityLabel=\{t`Archived chats, \$\{archivedCount\}`\}/);
    // the archive icon, and (a wide window's alone, its footer has no compose there) the "+" that shows over the side chats
    expect(title?.text.match(/<PressableScale/g)).toHaveLength(1);
    expect(title?.text).toMatch(/\{docked && !showArchived \? <NewSideChatPlus onPress=\{composeChat\} \/> : null\}/);
    expect(title?.text).not.toMatch(/square\.and\.pencil|New side chat/);
    // and it is inside the scroller, above the side chats
    expect(scroller && title && title.start > scroller.start && title.end < scroller.end).toBe(true);
    expect(text.indexOf("sideRows.map(row)")).toBeGreaterThan(title?.end ?? Number.POSITIVE_INFINITY);
  });
});

describe("the tab the sidebar draws for", () => {
  const { text } = source();
  const follow = ts.sys.readFile(filePathOf(new URL("./follow-tab.ts", import.meta.url))) ?? "";

  test("the body takes it from the one hook that keeps a closed sidebar on its tab's own sidebar", () => {
    expect(text).toMatch(/import \{ useTabWhileShown \} from "\.\/follow-tab"/);
    expect(text).toMatch(/const tab = useTabWhileShown\(/);
    // no second reading of the tab beside it: the store's subscription, set in the hook, is the only one
    expect(text).not.toMatch(/useShell\.subscribe|useLayoutEffect/);
  });

  test("the hook's subscription to the shell's tab is not tied to the sidebar being shown (a closed one follows too)", () => {
    const sub = follow.slice(follow.indexOf("useShell.subscribe") - 200, follow.indexOf("useShell.subscribe") + 200);
    expect(sub).toContain("followedTab(");
    // the revert: `if (!live) return;` before subscribing, with [live] as the effect's dependency
    expect(follow).not.toMatch(/if \(!live\) return;\s*\n\s*setTab\(focusedTab\(\)\);/);
    expect(follow).toMatch(/useShell\.subscribe\([\s\S]*?\}, \[\]\);/);
  });
});
