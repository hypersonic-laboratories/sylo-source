// biome-ignore-all lint/security/noSecrets: sign-in addresses in the shapes the providers document, or made-up values.
// The edge reads the box's `tabs_list` text in four places (the merged listing, the chat's tab list, the current tab, the addresses the page-move
// hold and a restore use). The box writes a changed or hidden sign-in address with the sign-in mark after main's text, and the protocol's `readTabLines` is the one reader that takes it
// off. Each case here is a listing as main's box wrote it and the same listing with the mark on some tabs (what the head's writer adds, `written-address-consent.test.ts`, G1); each
// reader, given the marked listing, must answer exactly as main's reader answered on main's text. The `main*` functions are main's readers, verbatim.
import { describe, expect, it } from "vitest";
import { currentTabOf, mergeTabs, siteOf, tabsOf, tabsShown } from "./browser-tasks.ts";

const MARK = "……";

// main's `TAB_LINE`, `mergeTabs`, `tabsShown`, `titleOf`, `currentTabOf` and `tabsOf`
const MAIN_TAB_LINE = /^ {2}(t[1-9][0-9]*)( \(this one\))? (.*)$/;
type Where = "cloud" | "chrome";
function mainMergeTabs(
  cloud: string,
  chrome: string,
  current: Where,
): { readonly text: string; readonly names: ReadonlyMap<string, { readonly where: Where; readonly tab: string }> } {
  const tabLines = (text: string): RegExpExecArray[] =>
    text
      .split("\n")
      .map((line) => MAIN_TAB_LINE.exec(line))
      .filter((found): found is RegExpExecArray => found !== null);
  const names = new Map<string, { readonly where: Where; readonly tab: string }>();
  const lines = ["Tabs:"];
  const top = Math.max(0, ...tabLines(cloud).map((tab) => Number((tab[1] as string).slice(1))));
  for (const [where, text, offset] of [
    ["cloud", cloud, 0],
    ["chrome", chrome, top],
  ] as const) {
    for (const tab of tabLines(text)) {
      const own = tab[1] as string;
      const name = `t${Number(own.slice(1)) + offset}`;
      names.set(name, { where, tab: own });
      lines.push(
        `  ${name}${where === current && tab[2] !== undefined ? " (this one)" : ""} ${where === "cloud" ? "(your browser)" : "(their Chrome)"} ${tab[3]}`,
      );
    }
  }
  return { text: lines.join("\n"), names };
}
function mainTitleOf(quoted: string): string | undefined {
  try {
    const title: unknown = JSON.parse(quoted);
    return typeof title === "string" ? title : undefined;
  } catch {
    return undefined;
  }
}
function mainTabsShown(text: string): { readonly site: string; readonly title: string }[] {
  return text
    .split("\n")
    .slice(1)
    .flatMap((line) => {
      const [, quoted, address] = line.match(/^ {2}t[1-9][0-9]*(?: \(this one\))? ("(?:[^"\\]|\\.)*") (\S+)$/u) ?? [];
      const site = address === undefined ? undefined : siteOf(address);
      const title = quoted === undefined ? undefined : mainTitleOf(quoted);
      return site === undefined || title === undefined ? [] : [{ site, title }];
    });
}
function mainCurrentTabOf(text: string): string | undefined {
  const line = text
    .split("\n")
    .slice(1)
    .find((each) => /^ {2}t[1-9][0-9]* \(this one\) /.test(each));
  const url = line === undefined ? "" : line.slice(line.lastIndexOf(" ") + 1);
  return url === "" ? undefined : url;
}
function mainTabsOf(text: string): string[] {
  const lines = text.split("\n").slice(1);
  const tabs = lines.flatMap((line) => {
    const url = line.slice(line.lastIndexOf(" ") + 1);
    return url === "" ? [] : [{ url, current: /^ {2}t[1-9][0-9]* \(this one\) /.test(line) }];
  });
  return [...tabs.filter((tab) => !tab.current), ...tabs.filter((tab) => tab.current)].map((tab) => tab.url);
}

// What the box writes of an address after a fill, a mask or a cut: main's text (the account's words wiped out of it), which the head's writer marks. Among them the reviewers' two cases.
const ADDRESSES = [
  "https://your%20account.chase.com/",
  "https://your%20account.chase.com",
  "https://shop.example.com/your%20account/login",
  "https://your%20account.auth0.com/authorize",
  "https://your%20account.example.com/consent",
  "https://shop.example.com/x?u=your%20account&client_id=1&response_type",
  "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=x&response_type=code&redirect_uri=https%3A%2F%2Fzapier.com%2Fcb&state=[secret]",
  "https://accounts.google.com/o/oauth2/v2/auth?client_id=1&response_type=code",
  "https://www.lume.example.com/orders",
  "https://github.com/your%20account/widgets/settings",
  "https://shop.example.com/orders/1[secret]93",
  "https://www.example.com/search?q=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa…",
  "about:blank",
  "chrome://newtab/",
  "http://localhost:3000/",
  "https://café.example.com/ü",
  "https://x.example.com/a…b",
  "https://x.example.com/a b",
  "",
];
const TITLES = ["Menu", 'He said "hi"', "a b c", "é…", "", "back\\slash", "Sign in"];

/** A listing of three tabs, as the box writes `tabs_list`: the tab at index `current` is `(this one)`; `marks` says which addresses carry the mark. */
function listing(
  urls: readonly [string, string, string],
  titles: readonly [string, string, string],
  current: number,
  marks: readonly [boolean, boolean, boolean],
): string {
  return [
    "Tabs:",
    ...urls.map((url, at) => `  t${at + 1}${at === current ? " (this one)" : ""} ${JSON.stringify(titles[at])} ${url}${marks[at] ? MARK : ""}`),
  ].join("\n");
}

const MARKS: ReadonlyArray<readonly [boolean, boolean, boolean]> = [0, 1, 2, 3, 4, 5, 6, 7].map(
  (bits) => [(bits & 1) !== 0, (bits & 2) !== 0, (bits & 4) !== 0] as const,
);

function cases(): { readonly marked: string; readonly main: string }[] {
  return ADDRESSES.flatMap((address, at) =>
    [0, 1, 2].flatMap((current) =>
      MARKS.map((marks) => {
        const urls = [address, ADDRESSES[(at + 3) % ADDRESSES.length] ?? "", ADDRESSES[(at + 7) % ADDRESSES.length] ?? ""] as const;
        const titles = [TITLES[at % TITLES.length] ?? "", TITLES[(at + 2) % TITLES.length] ?? "", TITLES[(at + 4) % TITLES.length] ?? ""] as const;
        return { marked: listing(urls, titles, current, marks), main: listing(urls, titles, current, [false, false, false]) };
      }),
    ),
  );
}

describe("every reader of a listing answers on main's text, whatever the box added to an address (B16)", () => {
  const all = cases();

  it("tabsOf, currentTabOf and tabsShown on the marked listing equal main's readers on main's listing", () => {
    expect(all.length).toBeGreaterThan(400);
    for (const { marked, main } of all) {
      expect(tabsOf(marked), marked).toEqual(mainTabsOf(main));
      expect(currentTabOf(marked), marked).toEqual(mainCurrentTabOf(main));
      expect(tabsShown(marked), marked).toEqual(mainTabsShown(main));
    }
  });

  it("the readers on an unmarked listing are main's, and on text with no tab line", () => {
    for (const { main } of all) {
      expect(tabsOf(main)).toEqual(mainTabsOf(main));
      expect(currentTabOf(main)).toEqual(mainCurrentTabOf(main));
      expect(tabsShown(main)).toEqual(mainTabsShown(main));
    }
    for (const text of ["", "no tabs", "Tabs:", "refused: no window"]) {
      expect(tabsOf(text)).toEqual(mainTabsOf(text));
      expect(currentTabOf(text)).toEqual(mainCurrentTabOf(text));
      expect(tabsShown(text)).toEqual(mainTabsShown(text));
    }
  });

  it("the merged listing equals main's on the same input, so the mark is carried as text, and with the marks taken off it is main's merge of main's text", () => {
    for (const { marked, main } of all) {
      for (const current of ["cloud", "chrome"] as const) {
        const merged = mergeTabs(marked, marked, current);
        const mainMerged = mainMergeTabs(marked, marked, current);
        expect(merged.text, marked).toBe(mainMerged.text);
        expect([...merged.names]).toEqual([...mainMerged.names]);
        expect(merged.text.replaceAll(MARK, ""), marked).toBe(mainMergeTabs(main, main, current).text);
      }
    }
  });

  it("not vacuous: the corpus holds the reviewers' cases and a mark on the current tab, and the address the readers once returned is main's now", () => {
    const hold = "https://your%20account.example.com/consent";
    expect(all.some(({ marked }) => marked.includes(`${hold}${MARK}`))).toBe(true);
    expect(all.some(({ marked }) => marked.includes(`https://your%20account.chase.com${MARK}`))).toBe(true);
    expect(all.some(({ marked }) => /\(this one\) "[^\n]*" \S*……$/mu.test(marked))).toBe(true);
    expect(tabsOf(`Tabs:\n  t1 (this one) "Consent" ${hold}${MARK}`)).toEqual([hold]);
  });
});
