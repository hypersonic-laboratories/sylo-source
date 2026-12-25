import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Mepedia's pages (the globe, the index, the card, the panel, the page, the article, a line's source, a page's history) read one
// interface, features/mepedia/pages/source.ts, and ask it what parts its pages have. These hold the line in the app's source: no
// screen reads the sample store or the sample things, the sample pages and the pages worked out from notes are reached only through
// the one picker, a build with a backend still has no pages, the routes go by the parts a source has, a part a source hasn't is never
// mounted, and the words only some sources can stand behind come to the screens from pages/view.ts alone.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");
const MEPEDIA = "features/mepedia";

/** The screens, and everything they are drawn from. */
const SCREENS = [
  "MepediaScreen.tsx",
  "PageScreen.tsx",
  "ArticleScreen.tsx",
  "HistoryScreen.tsx",
  "IndexParts.tsx",
  "KindChips.tsx",
  "PageRow.tsx",
  "ConnectionChips.tsx",
  "Lead.tsx",
  "Infobox.tsx",
  "FactRow.tsx",
  "NoteLine.tsx",
  "PageAvatar.tsx",
  "connections.ts",
  "refs.ts",
  "article.ts",
  "markdown.ts",
  "words.ts",
  "globe/model.ts",
  "globe/nodes.ts",
  "globe/place.ts",
  "pages/source.ts",
  "pages/view.ts",
  "pages/use-pages.ts",
  "pages/derive.ts",
  "pages/derived.ts",
  "pages/noted.ts",
  "pages/key.ts",
  "pages/links.ts",
  "pages/articles.ts",
  "pages/written.ts",
  "pages/written-view.ts",
  "noted/PageNotes.tsx",
  "noted/NotesOver.tsx",
  "WrittenParts.tsx",
  "tab/MepediaTab.tsx",
  "tab/TabView.tsx",
  "tab/RowViews.tsx",
  "tab/Parts.tsx",
  "tab/use-data.ts",
  "tab/use-unread.ts",
  "tab/use-tab.ts",
].map((file) => `${MEPEDIA}/${file}`);

/** An import of the sample store, the sample things or their samples, or a look at the sample-data switch. */
const SAMPLE =
  /from "(?:\.\/store|\.\.\/store|\.\/mock|\.\.\/mock|\.\/pages\/sample|\.\/sample|\.\/dev-worlds|\.\.\/pages\/dev-worlds|@\/features\/mepedia\/(?:store|mock)|@\/features\/things\/(?:store|mock)|@\/mock[^"]*)"|\buseMepedia\b|\buseThings\b|\bMOCK\b/;

/** Every source file of the app, as a path under src. */
function appFiles(dir = ""): string[] {
  return readdirSync(join(APP, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : appFiles(path);
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** The words the design keeps to sources that can stand behind them: a lead, a line's source, history, relevance, samples. */
const CUT =
  /overview|\bsources?\b|history|relevan|confiden|sensitive|used for|open loops|learned|refreshed|last interaction|last changed|sample|preview|citation|references|in things|at a glance|about this page/i;

/** What a top-level statement declares: a function's name, a variable's names, or else the kind of statement it is. */
function declarationName(statement: ts.Statement, file: ts.SourceFile): string {
  if (ts.isFunctionDeclaration(statement) && statement.name) {
    return statement.name.text;
  }
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.map((each) => each.name.getText(file)).join(",");
  }
  return ts.SyntaxKind[statement.kind] ?? "statement";
}

/**
 * The words a file says on its own, by the top-level declaration they are in: its string literals, its template literals' fixed parts
 * and its JSX text. Not its module paths, and not a glyph's name (`{ ios: "…", android: "history" }`), which are names, not words.
 */
function wordsByDeclaration(path: string): Map<string, string[]> {
  const file = ts.createSourceFile(path, source(path), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out = new Map<string, string[]>();
  for (const statement of file.statements) {
    if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) {
      continue;
    }
    const name = declarationName(statement, file);
    const words: string[] = [];
    const visit = (node: ts.Node): void => {
      const glyph = ts.isPropertyAssignment(node.parent) && /^(?:ios|android|web|material)$/.test(node.parent.name.getText(file));
      if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && !glyph) {
        words.push(node.text);
      } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
        words.push(node.text);
      } else if (ts.isJsxText(node)) {
        words.push(node.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(statement);
    out.set(name, [...(out.get(name) ?? []), ...words]);
  }
  return out;
}

describe("Mepedia's pages", () => {
  it("accounts for every file of the pages: the interface, what is drawn from it, the sources, the hooks and the dev worlds", () => {
    const files = readdirSync(join(APP, MEPEDIA, "pages")).filter((file) => !file.endsWith(".test.ts"));
    expect(files.sort()).toEqual([
      "articles.ts",
      "bar.ts",
      "cited.ts",
      "counted.ts",
      "derive.ts",
      "derived.ts",
      "dev-worlds.ts",
      "edit-chat.ts",
      "grow-notes.ts",
      "hmac.ts",
      "key.ts",
      "last-front.ts",
      "links.ts",
      "live.ts",
      "noted.ts",
      "pretend-pages.ts",
      "sample.ts",
      "source.ts",
      "use-counted.ts",
      "use-pages.ts",
      "view.ts",
      "worthy.ts",
      "written-view.ts",
      "written.ts",
    ]);
  });

  it.each(SCREENS)("%s reads no sample store, no sample things, and never asks which build it is in", (file) => {
    expect(source(file)).not.toMatch(SAMPLE);
  });

  it("reaches the sample pages and the pages worked out from notes only through the one picker, in the sample-data build", () => {
    const reach = /from "[^"]*pages\/(?:sample|derived|dev-worlds)"/;
    const within = /from "\.\/(?:sample|derived|dev-worlds)"/;
    const reaching = appFiles().filter((file) => reach.test(source(file)) || (file.startsWith(`${MEPEDIA}/pages/`) && within.test(source(file))));
    // the picker, the dev worlds, which stand the derived pages up for it, and the live pages, which work them out over the list
    expect(reaching.sort()).toEqual([`${MEPEDIA}/noted/use-noted.ts`, `${MEPEDIA}/pages/dev-worlds.ts`, `${MEPEDIA}/pages/noted.ts`]);
    // the live pages reach the derived ones for the pure working-out alone, and never the samples or the dev worlds
    expect(source(`${MEPEDIA}/pages/noted.ts`)).toContain('import { derivedEntries } from "./derived";');
    expect(source(`${MEPEDIA}/pages/noted.ts`)).not.toMatch(/from "\.\/(?:sample|dev-worlds)"/);
    const picker = source(`${MEPEDIA}/noted/use-noted.ts`);
    expect(picker).toContain('const worlds = __DEV__ && MOCK ? (require("../pages/dev-worlds") as typeof import("../pages/dev-worlds")) : undefined;');
    expect(picker).toMatch(/export function setDevPages\(world: string \| undefined\): void \{\s*if \(!notes \|\| !worlds \|\| !tab \|\| world === undefined/);
    expect(picker).toContain("pages: sampleEncyclopedia");
    // and the derived pages have nothing to do: what is done to a note is the list's
    expect(source(`${MEPEDIA}/pages/derived.ts`)).not.toMatch(/\bdoes\b\s*[:=]/);
    expect(source(`${MEPEDIA}/pages/noted.ts`)).not.toMatch(/\bdoes\b\s*[:=]/);
  });

  it("gives a build with a backend the pages its notes make, over its own list: the tab always, the list one press away", () => {
    const link = source(`${MEPEDIA}/noted/live-link.ts`);
    expect(link).toContain(
      "export const liveMepedia: MepediaSource = {\n  noted: liveNoted,\n  hasPages: false,\n  pages: livePages,\n  brings: liveNoted,\n  keeping: liveKeeping,\n  rebuild: liveRebuild,\n  dreams: liveDreams,\n  articles: liveArticles,\n  sources: liveSources,\n};",
    );
    // over the list itself: no sample pages, no dev world, nothing derived from notes made up
    expect(link).toContain('import { NotedPages } from "../pages/noted";');
    expect(link).not.toMatch(/pages\/(?:sample|dev-worlds|derived)"/);
    // the pages your Sylo keeps (their articles) ride beside the notes, and nothing draws them yet
    expect(link).toContain("export const liveArticles = new KeptArticles({ newId });");
    // the screen is a shell over the tab: the source it reads, and nothing of its own to draw
    const screen = source(`${MEPEDIA}/MepediaScreen.tsx`);
    expect(screen).toContain("<MepediaTab source={source} params={params} />");
    const tab = source(`${MEPEDIA}/tab/MepediaTab.tsx`);
    // pages whose lines are the list's notes: every note one press away in a sheet over the tab (All notes), and a press on a fact opens its sheet
    expect(tab).toMatch(/<NotesOver source=\{notes\}[^\n]*\/>/);
    expect(tab).toContain("const press = factPress(fact, notes === undefined ? undefined : (held ?? new Set([fact.lineId])));");
    // and a toast over the tab rises in clear of the phone's nav (review)
    expect(tab).toContain("bottom={toastOver(insets.bottom)}");
    // the tab of you alone never passes for an empty Mepedia where the notes weren't read: why, and All notes beside it (review)
    expect(tab).toContain("useUnread(source.noted, name)");
    expect(source(`${MEPEDIA}/tab/use-unread.ts`)).toContain("frontUnread(noted.status, noted.lines.length, name)");
    expect(tab).toContain("<Hello canImport={source.brings !== undefined} unread={unread} />");
    // loading draws a quiet loading state, not placeholders of a tab that is not there yet
    expect(tab).toContain("data === undefined || !painted ? <Loading /> :");
    // in the one list the tab always draws, under the status bar: the page draws its own title on every platform (no system bar on iOS)
    expect(tab).toContain("top={insets.top}");
    expect(tab).not.toContain("DRAWS_OWN_TITLE");
    // no rule makes the list the front: not for want of a subject, not for want of a note, not while the notes are read
    expect(tab).not.toMatch(/tabFront|keepsList|NotedScreen|onList|styles\.hidden/);
    // no bar over the tab adds a fact: the header's + does, through Chat, and writes nothing itself
    expect(tab).not.toMatch(/AddMemory/);
    const header = source(`${MEPEDIA}/header.ts`);
    expect(header).toContain("onPress: () => openInChat(ADD_MEMORY.draft)");
    expect(header).not.toMatch(/TextInput|does\.|useNotedState/);
  });

  it("moves the graph as Reduce Motion asks, in the tab and its card (review)", () => {
    expect(source(`${MEPEDIA}/tab/TabView.tsx`)).toMatch(/const reduced = useReducedMotion\(\);\s*const tab = useTab\(data, dev\?\.init, reduced\);/);
    expect(source(`${MEPEDIA}/tab/Parts.tsx`)).toContain("reduced={reduced}");
  });

  it("routes a page by the parts its source has: a page always (every source has pages), its history only where they have it", () => {
    const rule = source(`${MEPEDIA}/noted/source.ts`);
    expect(rule).not.toContain("source.pages === undefined");
    expect(rule).toMatch(
      /if \(under !== "\[id\]"\) return false;\s*const part = segments\[at \+ 2\];\s*if \(part === "history"\) return !source\.pages\.has\.history;\s*return false;/,
    );
    // and the screen a part opens draws nothing for a source without it, should a route ever reach it
    expect(source(`${MEPEDIA}/HistoryScreen.tsx`)).toContain("return source?.has.history ? <History source={source} /> : null;");
    // and say they are samples only where the pages are
    expect(source(`${MEPEDIA}/HistoryScreen.tsx`)).toMatch(
      /\{source\.samples \? \(\s*<>\s*<View style=\{\[styles\.rule[^\n]*\n\s*<Text variant="footnote" color="tertiary">\s*\{`\$\{t`A sample page/,
    );
  });

  it("opens a page's lines at first as the view says, and reads open loops' things as the view says", () => {
    expect(source(`${MEPEDIA}/PageScreen.tsx`)).toMatch(/return new Set<SectionId>\(linesStartOpen\(source\.has, asked\) \? \["facts"\] : \[\]\);/);
    expect(source(`${MEPEDIA}/pages/use-pages.ts`)).toMatch(/const things = pageThings\(source\);/);
  });

  it("hands every screen pages held to the parts their source has, through one hook", () => {
    const hook = source(`${MEPEDIA}/pages/use-pages.ts`);
    // held to the source's parts, with your own two pages under the names the profile holds now
    expect(hook).toContain("namedPages(held(state.pages, source.has), names)");
    expect(hook).toContain("return { pages, loading: state.loading, undoable: state.undoable, partial: state.partial };");
    for (const file of ["tab/MepediaTab.tsx", "PageScreen.tsx", "ArticleScreen.tsx", "HistoryScreen.tsx"]) {
      const text = source(`${MEPEDIA}/${file}`);
      expect(text, file).toContain("usePages(");
      // and subscribes to no store of its own
      expect(text, file).not.toMatch(/useSyncExternalStore/);
    }
  });

  /** For each screen, the declarations drawn only for a part (each mounted behind its gate, below): they may name the part. */
  const FullOnly: Record<string, string[]> = {
    "MepediaScreen.tsx": [],
    "PageScreen.tsx": [],
    "ArticleScreen.tsx": ["LeadBlock", "Reference"],
    "PageRow.tsx": [],
    "ConnectionChips.tsx": [],
    "KindChips.tsx": [],
    "NoteLine.tsx": [],
    "IndexParts.tsx": ["Learned"],
    "WrittenParts.tsx": [],
  };

  it.each(Object.keys(FullOnly))("%s says none of the words only some sources can stand behind: they come from pages/view.ts", (file) => {
    const said: string[] = [];
    for (const [name, words] of wordsByDeclaration(`${MEPEDIA}/${file}`)) {
      if ((FullOnly[file] ?? []).includes(name)) {
        continue;
      }
      for (const word of words) {
        if (CUT.test(word)) {
          said.push(`${name}: ${word.trim()}`);
        }
      }
    }
    expect(said).toEqual([]);
  });

  /** A part's own component, where it is mounted, and the gate in front of it. */
  const Gates: [file: string, mount: string, gate: string][] = [
    ["PageScreen.tsx", "<Lead ", "{view.lead ? ("],
    ["PageScreen.tsx", "<Infobox", "{view.infobox ? ("],
    ["PageScreen.tsx", "<FactRow", "{from && does ? ("],
    ["PageScreen.tsx", "<RelevanceMeter", "{view.relevance ? ("],
    ["ArticleScreen.tsx", "<LeadBlock", "{view.lead ? ("],
    ["ArticleScreen.tsx", "<Reference", "{view.sources?.refs.length ? ("],
    ["ArticleScreen.tsx", "<About ", "{view.about ? "],
  ];

  it.each(Gates)("%s mounts %s only behind %s", (file, mount, gate) => {
    const text = source(`${MEPEDIA}/${file}`);
    const at = [...text.matchAll(new RegExp(mount.replace(/[<{}?.()]/g, "\\$&"), "g"))].map((found) => found.index ?? 0);
    expect(at.length).toBeGreaterThan(0);
    for (const index of at) {
      const before = text.slice(Math.max(0, index - 700), index);
      const opened = before.lastIndexOf(gate);
      expect(opened, `${mount} at ${index}`).toBeGreaterThanOrEqual(0);
      // nothing between the gate and the mount closes the gate's branch
      expect(before.slice(opened), `${mount} at ${index}`).not.toMatch(/\) : null\}/);
    }
  });

  it("draws the words only some sources can stand behind in pages/view.ts, each behind what the source has", () => {
    const view = source(`${MEPEDIA}/pages/view.ts`);
    expect(view).toContain("if (recent.length) view.recent = { title: t`Recently learned`");
    expect(view).toMatch(/if \(has\.lead && page\.lead !== undefined\)\s*view\.overview = \{ title: t`Overview`/);
    expect(view).toContain("if (loops.length) view.loops = { title: t`Open loops`");
    expect(view).toContain("const loops = has.loops ? openLoops(page, things, now) : [];");
    expect(view).toContain("if (!source.has.relevance || page.relevance === undefined) return undefined;");
    expect(view).toContain("if (source.samples) {\n    const note = previewNote(name);\n    view.footnote =");
    expect(view).toContain("const recent = recentLines(pages, has, RECENT);");
    expect(view).toMatch(/export function recentLines\([^)]*\): RecentLine\[\] \{\s*if \(!has\.sources\) return \[\];/);
    // a source's pages are held to its parts before any of this reads them
    expect(view).toMatch(/export function heldPage\(page: PageEntry, has: PagesHas\): PageEntry \{/);
  });

  it("reads a written article with the store's own parser, in one place, and the pretend Sylo's pages only from the dev states and tests", () => {
    const reading = appFiles().filter((file) => /^import \{[^}]*\} from "@sylo\/mepedia\/article";/m.test(source(file)));
    // the pages' one reading of an article and of a draft, and the stand-in, which keeps what it is sent as the store does
    expect(reading.sort()).toEqual([`${MEPEDIA}/pages/pretend-pages.ts`, `${MEPEDIA}/pages/written.ts`]);
    expect(source(`${MEPEDIA}/pages/written.ts`)).toContain("const derived = deriveArticle(read.article);");
    // and no screen reads an article's text of its own: the view hands them blocks and rows
    for (const file of ["PageScreen.tsx", "ArticleScreen.tsx", "WrittenParts.tsx"]) {
      expect(source(`${MEPEDIA}/${file}`), file).not.toMatch(/\.article\.split|parseArticle|deriveArticle/);
    }
    const pretend = appFiles().filter((file) => /pages\/pretend-pages"/.test(source(file)) || /from "\.\/pretend-pages"/.test(source(file)));
    expect(pretend.sort()).toEqual([
      "features/chat/noted/dev-receipts.ts",
      `${MEPEDIA}/noted/dev-dates.ts`,
      `${MEPEDIA}/noted/dev-facts.ts`,
      `${MEPEDIA}/noted/dev-imported.ts`,
      `${MEPEDIA}/noted/dev-notes.ts`,
      `${MEPEDIA}/noted/dev-owner.ts`,
    ]);
  });

  it("has a sentence for every code the store's gate may give the person's edit, and says the rest as nothing kept", () => {
    const store = readFileSync(join(APP, "../../../packages/loop/src/store.ts"), "utf8");
    const codes = [...(store.match(/export const pageRefusals = \[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([a-z_]+)"/g)].map((found) => found[1]);
    expect(codes.length).toBeGreaterThan(10);
    const words = source(`${MEPEDIA}/pages/written-view.ts`);
    // what only your Sylo's or an import's writing meets (the person's own words are theirs to write), said by the default sentence
    const notTheirs = ["bad_author", "subject_malformed", "uncited", "foreign_subject", "remember_off", "left_out", "keeping_unavailable", "pinned"];
    for (const code of codes) {
      if (notTheirs.includes(code as string)) {
        continue;
      }
      expect(words, code).toContain(`case "${code}":`);
    }
  });

  it("turns on, for a build with a backend, only the parts an article makes true, and draws them only where a page has one", () => {
    const noted = source(`${MEPEDIA}/pages/noted.ts`);
    expect(noted).toContain(
      "export const ARTICLE_PARTS: PagesHas = Object.freeze({ ...NO_PARTS, lead: true, infobox: true, relationLabels: true, citations: true });",
    );
    expect(noted).toContain("this.has = options.articles === undefined ? NO_PARTS : ARTICLE_PARTS;");
    // the samples' box and About this page stay theirs: a source of articles draws the article's own, and none for a page without one
    const view = source(`${MEPEDIA}/pages/view.ts`);
    expect(view.match(/if \(has\.infobox && source\.articles === undefined\)/g)).toHaveLength(2);
    expect(view).toContain("lead: has.lead && page.lead !== undefined && page.article === undefined,");
    expect(source(`${MEPEDIA}/pages/written-view.ts`)).toMatch(
      /if \(written === undefined \|\| !\(has\.lead \|\| has\.infobox \|\| has\.citations\)\) return undefined;/,
    );
  });

  // Every screen that counts or draws pages reads them through `useCountedPages` (pages/counted.ts): reverting one to the raw `usePages` brings a page of
  // hidden facts back into that screen's count or picture (the full-screen graph, Watch it grow, the import's record and its live view).
  it.each(["graph/FullGraph.tsx", "graph/GrowScreen.tsx", "imports/ImportLiveScreen.tsx", "imports/use-import-live.ts"])(
    "%s reads the pages that count, not every page",
    (file) => {
      const text = source(`${MEPEDIA}/${file}`);
      expect(text).toMatch(/\buseCountedPages\(/);
      expect(text).not.toMatch(/\busePages\(/);
    },
  );
});
