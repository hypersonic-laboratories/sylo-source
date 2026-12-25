import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Mepedia draws from one interface: the lines kept about you, what can be done to them, and whether the source has the encyclopedia of
// sample pages over them. These hold the line in the app's source: a build with a backend gets the live source and nothing sample, the
// tab is on, the list never reads a sample store or asks which build it is in, the sample pages are reached only through a source that
// has them, a correction, a removal and a put-back go through the source alone, a note's words go to no log and no storage, an import
// brings every line in with no step in front of it and shows no line of it, a file is read once and no copy kept, an import is taken out
// only by a hold, and the list reaches the person's setting for what is kept (What Sylo keeps) through the source alone: it reads it
// for its own sentence and leads to its page, and changes nothing of it (tools/src/keeping-screens.test.ts holds that page).
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");
const NOTED = "features/mepedia/noted";

/** An import of a sample store or a stand-in, or a look at the sample-data switch. */
const SAMPLE =
  /from "(?:\.\/sample|\.\/sample-import|\.\/pretend|\.\/dev-notes|\.\.\/store|\.\.\/mock|\.\.\/memory|\.\.\/ImportFetch|@\/mock[^"]*|@\/features\/mepedia\/store|@\/features\/mepedia\/mock)"|\bMOCK\b/;
/** The same, from the folder above the list's: where the import screen and the assistants it names live. */
const SAMPLE_ABOVE =
  /from "(?:\.\/store|\.\/mock|\.\/memory|\.\/ImportFetch|\.\/noted\/(?:sample|sample-import|pretend|dev-notes|use-noted)|@\/mock[^"]*|@\/features\/vault[^"]*)"|\bMOCK\b/;

/** Everything a signed-in build's Mepedia is made of: the screens, what they are worked out from, and the live source. */
const LIVE = [
  "NotesSheet.tsx",
  "leave-sheet.ts",
  "NotedRow.tsx",
  "FactDetail.tsx",
  "fact-detail.ts",
  "starter.ts",
  "FactHistory.tsx",
  "HiddenFact.tsx",
  "hidden-words.ts",
  "revealed.ts",
  "use-revealed.ts",
  "ExportPanel.tsx",
  "ForgetAllScreen.tsx",
  "RemoveImportScreen.tsx",
  "parts.tsx",
  "SubjectChips.tsx",
  "PageNotes.tsx",
  "page-marks.ts",
  "NotesOver.tsx",
  "view.ts",
  "sheet-view.ts",
  "add-memory.ts",
  "subjects.ts",
  "import-view.ts",
  "import-lines.ts",
  "made-by.ts",
  "use-held.ts",
  "pick-file.ts",
  "source.ts",
  "live.ts",
  "live-link.ts",
  "export.ts",
  "hand-over.ts",
  "hand-over.web.ts",
].map((file) => `${NOTED}/${file}`);

/** The import screen, which a signed-in build draws too, with the list of assistants it names and their marks: one folder up. */
const IMPORT = ["ImportScreen.tsx", "assistants.ts", "AssistantLogo.tsx"].map((file) => `features/mepedia/${file}`);

/** The stand-ins and samples: the sample-data build's and the tests' alone. */
const STAND_INS = [
  "sample.ts",
  "sample-import.ts",
  "pretend.ts",
  "dev-notes.ts",
  "dev-dates.ts",
  "dev-facts.ts",
  "dev-owner.ts",
  "dev-quotes.ts",
  "dev-saved.ts",
  "dev-imported.ts",
];

describe("Mepedia's screens", () => {
  it("accounts for every file beside the list: each is the signed-in build's, the picker, a stand-in or a test", () => {
    const files = readdirSync(join(APP, NOTED)).filter((file) => !file.endsWith(".test.ts"));
    expect(files.sort()).toEqual([...LIVE.map((file) => file.slice(NOTED.length + 1)), ...STAND_INS, "use-noted.ts"].sort());
  });

  it.each(LIVE)("%s reads no sample store, no stand-in, and never asks which build it is in", (file) => {
    expect(source(file)).not.toMatch(SAMPLE);
  });

  it.each(IMPORT)("%s reads no sample store, no stand-in, and never asks which build it is in", (file) => {
    expect(source(file)).not.toMatch(SAMPLE_ABOVE);
  });

  it("chooses the samples in one place, by the switch no shipped app can turn on", () => {
    const picker = source(`${NOTED}/use-noted.ts`);
    expect(picker).toMatch(
      /export function useMepediaSource\(\): MepediaSource \{\s*const stood = [^\n]*\n\s*if \(MOCK\) return stood \?\? sample;\s*return liveMepedia;\s*\}/,
    );
    // the dev states stand the list on a pretend session in the sample-data build only
    expect(picker).toContain('const notes = __DEV__ && MOCK ? (require("./dev-notes") as typeof import("./dev-notes")) : undefined;');
    expect(picker).toContain("if (!notes || state === undefined || state === dev?.state) return;");
    expect(picker).toContain('import { liveMepedia } from "./live-link";');
    expect(source("api/config.ts")).toContain('export const MOCK: boolean = __DEV__ && process.env.EXPO_PUBLIC_SYLO_MOCK === "1";');
    // and nothing else in the app reaches a stand-in
    for (const file of [...LIVE, ...IMPORT]) {
      expect(source(file), file).not.toMatch(/PretendSylo|standInNotes|SampleNoted|SampleBrings|SAMPLE_ANSWER/);
    }
  });

  it("gives a build with a backend the live source, linked to the session's chat, with the pages its notes make over it", () => {
    const link = source(`${NOTED}/live-link.ts`);
    expect(link).toContain("export const liveNoted = new KeptNoted({ newId, handOver });");
    expect(link).toContain(
      "export const liveMepedia: MepediaSource = {\n  noted: liveNoted,\n  hasPages: false,\n  pages: livePages,\n  brings: liveNoted,\n  keeping: liveKeeping,\n  rebuild: liveRebuild,\n  dreams: liveDreams,\n  articles: liveArticles,\n  sources: liveSources,\n};",
    );
    // the pages are the list's own (what is done to a page's note is the list's), with ids keyed by the device's own key
    expect(link).toContain(
      "export const livePages = new NotedPages(liveNoted, {\n  idOf: livePageId,\n  articles: liveWritten,\n  unreadable: (error) => unreadArticles?.(error),\n  person: () => personNow?.(),\n});",
    );
    // each page your Sylo keeps found among them by its subject, with the very same ids (C5), and the pages the globe draws read ahead, so
    // an article shows on the globe, in the index and on its page without the page opened first, a background-written one included
    expect(link).toContain("export const liveWritten = new ArticlePages(liveArticles, { idOf: livePageId, readAhead: DRAWN });");
    expect(link).toMatch(/keyed \?\?= keyedPageIds\(pageKey\(\)\);/);
    // and an exported file left in the cache goes when a session starts and when it ends; the pages your Sylo keeps go with the notes
    expect(link).toMatch(
      /export function linkNotes\(chat: NotesLink & PagesLink & SourcesLink, unread\?: \(error: unknown\) => void, person\?: \(\) => string \| undefined\): \(\) => void \{\s*unreadArticles = unread;\s*personNow = person;\s*factsSaidBy\(person\);\s*clearHandOvers\(\);\s*liveNoted\.link\(chat\);\s*liveArticles\.link\(chat\);\s*liveSources\.link\(chat\);\s*return \(\) => \{\s*liveNoted\.unlink\(chat\);\s*liveArticles\.unlink\(chat\);\s*liveSources\.unlink\(chat\);\s*liveWritten\.letGo\(\);\s*clearHandOvers\(\);\s*unreadArticles = undefined;\s*personNow = undefined;\s*factsSaidBy\(undefined\);\s*\};\s*\}/,
    );
    // an article this device can't read is told to GlitchTip, content-free, and its page drawn from its notes (pages/derived)
    expect(source("session/owner.ts")).toContain(
      'useEffect(() => (chat ? linkNotes(chat, (error) => reportError(error, "mepedia.article"), personName) : undefined), [chat]);',
    );
  });

  it("reads and changes notes through the chat's own connection, and nothing else", () => {
    const live = source(`${NOTED}/live.ts`);
    const imports = [...live.matchAll(/^import [^;]*? from "([^"]+)";/gms)].map((found) => found[1]);
    expect(imports).toEqual([
      "@sylo/protocol/client/frames",
      "@sylo/protocol/client/notes",
      "@/core/chat/store",
      "./export",
      "./import-lines",
      "./source",
      "./subjects",
    ]);
    // of the core it takes types alone: it holds no chat it wasn't handed
    expect(live).toContain('import type { ChatSnapshot, ChatStore, NoteEvent } from "@/core/chat/store";');
    expect(live).not.toMatch(/fetch\(|useSession|XMLHttpRequest|WebSocket/);
    // every change is one of the chat's four ops (a fact is written in Chat, so there is no addNote here), each asked in one place
    for (const op of ["editNote", "removeNotes", "restoreNote", "importNotes"]) {
      expect(live.match(new RegExp(`chat\\.${op}\\(`, "g")), op).not.toBeNull();
    }
    // a removal by id, many by id (a page's notes), everything, one import's notes, and a paste's import taken out again
    expect(live.match(/chat\.removeNotes\(/g)).toHaveLength(5);
    expect(live.match(/chat\.restoreNote\(/g)).toHaveLength(1);
    expect(live.match(/chat\.importNotes\(/g)).toHaveLength(1);
    // the screens ask the source, never the chat
    for (const file of [...LIVE, ...IMPORT].filter((each) => !each.endsWith("/live.ts"))) {
      expect(source(file), file).not.toMatch(/\b(?:addNote|editNote|removeNotes|restoreNote|importNotes|listNotes|moreNotes)\b/);
    }
  });

  it("never reads the words before a change your Sylo made", () => {
    for (const file of [...LIVE, ...IMPORT]) {
      expect(source(file), file).not.toMatch(/\.was\b|\bwas\?:|\bwas:/);
    }
  });

  it("keeps a note's words out of every log, report and store on the device", () => {
    for (const file of [...LIVE, ...IMPORT, ...STAND_INS.map((each) => `${NOTED}/${each}`), `${NOTED}/use-noted.ts`]) {
      const text = source(file);
      expect(text, file).not.toMatch(/console\.|logEvent|captureException|captureMessage|Sentry|analytics|\btrack\(/);
      expect(text, file).not.toMatch(/\bkv\b|MMKV|AsyncStorage|localStorage|sessionStorage|SecureStore|expo-secure-store|indexedDB/);
    }
    // the one file an export is written to is the hand-over's, in a folder it empties; the one file read is the one chosen for an
    // import, by the chooser (see "reads the one file chosen")
    for (const file of [...LIVE, ...IMPORT].filter((each) => !each.endsWith("/hand-over.ts") && !each.endsWith("/pick-file.ts"))) {
      expect(source(file), file).not.toMatch(/expo-file-system|expo-sharing|expo-document-picker/);
    }
    const handOver = source(`${NOTED}/hand-over.ts`);
    expect(handOver).toContain('const FOLDER = "mepedia-export";');
    expect(handOver).toMatch(/export async function handOver\(file: ExportFile\): Promise<HandOver> \{\s*clearHandOvers\(\);/);
    expect(handOver).toMatch(/\} finally \{\s*clearHandOvers\(\);\s*\}/);
    expect(handOver).toMatch(/\} finally \{\s*setTimeout\(clearHandOvers, ANDROID_READ_MS\);\s*\}/);
  });

  it("turns the tab on", () => {
    expect(source("release.ts")).toMatch(
      /tabs: \{\s*chat: true,\s*\/\*\*[^\n]*\n\s*feed: true,\s*\/\*\*[^\n]*\n\s*ideas: true,\s*\/\*\*[^\n]*\n\s*today: false,\s*\/\*\*[^\n]*\n\s*things: true,\s*library: false,\s*\/\*\*[^\n]*\n\s*mepedia: true,\s*\}/,
    );
  });

  it("draws the tab for every source, over every note in a sheet", () => {
    const screen = source("features/mepedia/MepediaScreen.tsx");
    // the tab is the screen's whole body: the graph first, then the period and its lists, over a list's notes or the pages alone (the samples, a dev world)
    expect(screen).toMatch(
      /export function MepediaScreen\(\) \{[\s\S]*?const source = useMepediaSource\(\);[\s\S]*?return <MepediaTab source=\{source\} params=\{params\} \/>;/,
    );
    const tab = source("features/mepedia/tab/MepediaTab.tsx");
    expect(tab.match(/<TabView\n/g)).toHaveLength(1);
    // the list is never a front: All notes opens the sheet over the tab, and nothing keeps a list under it
    const code = (screen + tab).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
    expect(code).not.toMatch(/<NotedScreen |<NotesSheet|seenList|setOnList|front=list|Show the globe/);
    expect(screen + tab).not.toMatch(/tabFront|keepsList/);
    // the sheet is a root route (app/notes.tsx), presented by the root stack; the tab keeps only its old address, which hands over
    expect(source("screens/notes.tsx")).toContain('import { NotesSheet } from "@/features/mepedia/noted/NotesSheet";');
    const old = source("screens/(app)/mepedia/notes.tsx");
    expect(old).not.toContain("NotesSheet");
    expect(old).toMatch(
      /if \(router\.canGoBack\(\)\) router\.back\(\);\s*else router\.replace\("\/mepedia"\);\s*router\.push\(\{ pathname: "\/notes", params \} as Href\);/,
    );
    expect(old).not.toMatch(/<Redirect|router\.replace\(\{? ?(?:pathname: )?"\/notes/);
  });

  it("redirects every route under the tab's own page unless the source has pages, and Forget everything unless the source can forget", () => {
    const layout = source("screens/(app)/mepedia/_layout.tsx");
    // the rule is one function, tested as it is (features/mepedia/noted/source.test.ts): the layout stays mounted while another tab or
    // a route over the app is in front, and must lead nowhere then
    expect(layout).toContain("const source = useMepediaSource();");
    expect(layout).toContain("const segments = useSegments() as string[];");
    expect(layout).toContain('if (!standing && leadsBackToList(segments, source)) return <Redirect href="/mepedia" />;');
    // the one exception is a dev link that stands the tab on a pretend state, in a dev build alone
    expect(layout).toContain('const standing = __DEV__ && typeof noted === "string" && noted !== "";');
    expect(layout.match(/<Redirect /g)).toHaveLength(1);
    const rule = source(`${NOTED}/source.ts`);
    expect(rule).toMatch(/const at = segments\.indexOf\("mepedia"\);\s*if \(at < 0\) return false;/);
    // the list's own pages go by what the source can do: forget (Forget everything, Remove an import), bring lines in (Import)
    expect(rule).toContain('if (under === "forget" || under === "remove") return source.noted.does === undefined;');
    expect(rule).toContain('if (under === "import") return source.brings === undefined;');
    // and What Sylo keeps by whether the source has the setting
    expect(rule).toContain('if (under === "keeping") return source.keeping === undefined;');
    expect(layout).not.toMatch(/const closed\b|const under\b/);
    // and the tab itself redirects where a build has no such tab
    expect(source("nav/TabStack.tsx")).toContain('if (!tabReachable(tab)) return <Redirect href="/chat" />;');
    // the routes under the tab: the sample pages' own, and the one page the list has
    const routes = readdirSync(join(APP, "app/(app)/mepedia")).sort();
    expect(routes).toEqual([
      "[id]",
      "_layout.tsx",
      "forget.tsx",
      "grow.tsx",
      "import.tsx",
      "importing.tsx",
      "index.tsx",
      "keeping.tsx",
      "memory.tsx",
      "notes.tsx",
      "remove.tsx",
      "sources",
    ]);
    // Memory, a page of the tab's own stack: there where the source has anything for it to hold (the setting, facts that can be forgotten,
    // pages that export; never for importing alone, which is the + beside its button)
    expect(rule).toContain('if (under === "memory") return !hasMemory(source);');
    expect(source(`${NOTED}/source.ts`)).toMatch(
      /export function hasMemory\(source: Pick<MepediaSource, "keeping" \| "noted" \| "pages">, keeps = true\): boolean \{\s*return \(keeps && source\.keeping !== undefined\) \|\| source\.noted\.does !== undefined \|\| source\.pages\.has\.export;\s*\}/,
    );
    // the setting's old address only hands over to it; the sheet the ROOT stack used to present is gone, with its route
    expect(layout).toContain('<Stack.Screen name="keeping" options={{ animation: "none" }} />');
    expect(layout).not.toContain('name="memory"');
    expect(source("app/_layout.tsx")).not.toContain('name="memory"');
    expect(source("screens/(app)/mepedia/memory.tsx")).toContain("return <MemoryScreen />;");
    // All notes, a sheet over the globe (a dialog on the web), only where the pages are the list's notes. The ROOT stack presents it,
    // as it does the sheets that work on iPhone: from the tab's own stack, a form sheet came up blank, then squashed to its foot
    expect(rule).toContain('if (under === "notes") return source.pages.notes === undefined;');
    expect(layout).toContain('<Stack.Screen name="notes" options={{ animation: "none" }} />');
    expect(layout).not.toContain("notesSheetOptions");
    expect(source("app/_layout.tsx")).toContain('<Stack.Screen name="notes" options={detailOptions} />');
    // one sheet for every platform: the shared DetailSheet (no native form sheet, no WebDialog), the list inside it with a height of its own
    const sheet = source(`${NOTED}/NotesSheet.tsx`);
    expect(sheet).toContain("<DetailSheet");
    expect(sheet).not.toMatch(/formSheet|WebDialog|notesSheetOptions/);
    expect(source("screens/(onboarding)/_layout.tsx")).toContain('<Stack.Screen name="country" options={detailOptions} />');
    // the facts a virtualized list filling the sheet, drawing only the rows on screen
    expect(sheet).toMatch(/<View collapsable=\{false\} style=\{\{ height: room \}\}>\s*\{listed \? \(\s*<PlaceList\s*style=\{styles\.fill\}/);
    // and goes back to the globe where there is no list: back where something is under it, never a replace that would stack a second app
    expect(sheet).toContain("const away = notes === undefined && !standing;");
    expect(sheet).toMatch(/function backToGlobe\(\) \{\s*if \(router\.canGoBack\(\)\) router\.back\(\);\s*else router\.replace\("\/mepedia" as Href\);\s*\}/);
    expect(source("screens/(app)/mepedia/forget.tsx")).toMatch(/const \{ noted \} = useMepediaSource\(\);\s*return <ForgetAllScreen source=\{noted\} \/>;/);
    // Import is handed what the source brings lines in with, and with none it leads back; Remove an import needs an import named
    expect(source("screens/(app)/mepedia/import.tsx")).toMatch(
      /const \{ brings, hasPages, pages \} = useMepediaSource\(\);\s*const extras = useImportExtras\(\);\s*if \(brings === undefined\) return <Redirect href="\/mepedia" \/>;[\s\S]*?return <ImportScreen source=\{brings\} pages=\{hasPages\} extras=\{extras\} globe=\{pages\.notes !== undefined \? pages : undefined\} \/>;/,
    );
    expect(source("screens/(app)/mepedia/remove.tsx")).toMatch(
      /if \(typeof batch !== "string" \|\| batch === ""\) return <Redirect href="\/mepedia" \/>;\s*return <RemoveImportScreen source=\{noted\} batch=\{batch\} \/>;/,
    );
  });

  it("has a source that reads, and does only what is built: forget, put back, forget everything, export, bring in, remove an import", () => {
    const contract = source(`${NOTED}/source.ts`);
    const reads = contract.slice(contract.indexOf("export interface NotedSource {"), contract.indexOf("/** What the import screen draws from"));
    expect(reads.match(/^ {2}(?:readonly )?\w+\??[(:]/gm)).toEqual(["  subscribe(", "  getState(", "  loadMore(", "  refresh(", "  readonly does?:"]);
    // the import screen reads a narrower one: the state, and what brings lines in
    const bringer = contract.slice(contract.indexOf("export interface BringsSource {"), contract.indexOf("/** Everything Mepedia draws from. */"));
    expect(bringer.match(/^ {2}(?:readonly )?\w+\??[(:]/gm)).toEqual(["  subscribe(", "  getState(", "  refresh(", "  readonly does:"]);
    const does = contract.slice(contract.indexOf("export interface NotedDoes extends NotedBrings {"), contract.indexOf("export interface NotedSource {"));
    expect(does.match(/^ {2}(?:readonly )?\w+\??[(:]/gm)).toEqual([
      "  weigh(",
      "  forget(",
      "  forgetMany(",
      "  settle(",
      "  putBack(",
      "  dropPutBack(",
      "  readAll(",
      "  forgetAll(",
      "  settleForgetAll(",
      "  exportAll(",
      "  settleExport(",
      "  removeImport(",
      "  settleRemoveImport(",
    ]);
    expect(contract).toContain("export interface NotedDoes extends NotedBrings {");
    // bringing lines in: start one, send the rest of one that stopped, end it there, let its outcome go, have what came in filed again.
    // Nothing that picks lines.
    const brings = contract.slice(contract.indexOf("export interface NotedBrings {"), contract.indexOf("/** What can be done to the lines."));
    expect(brings.match(/^ {2}(?:readonly )?\w+\??[(:]/gm)).toEqual([
      "  bringIn(",
      "  resumeImport(",
      "  stopImport(",
      "  settleImport(",
      "  fileImport(",
      "  readonly removes:",
    ]);
    // the person's setting for what is kept is a source of its own, a member of what Mepedia draws from: the list changes nothing of
    // it, holds no switch or topic of its own, and never reads the sample choices
    const whole = contract.slice(contract.indexOf("export interface MepediaSource {"), contract.indexOf("/**\n * Whether the route in front leads back"));
    expect(whole.match(/^ {2}(?:readonly )?\w+\??[(:]/gm)).toEqual([
      "  readonly noted:",
      "  readonly brings?:",
      "  readonly keeping?:",
      "  readonly rebuild?:",
      "  readonly dreams?:",
      "  readonly hasPages:",
      "  readonly pages:",
      "  readonly articles?:",
      "  readonly sources?:",
    ]);
    for (const file of [...LIVE, ...IMPORT]) {
      const text = source(file).replace(/\/\*\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
      expect(text, file).not.toMatch(/keeping_set|setKeeping|onKeeping|KeepingScreen|leaveOut|rememberNew|showWhenRemembered|useMemoryPrefs|\.does\.change\(/i);
      expect(text, file).not.toMatch(/\/mepedia\/keeping/);
    }
  });

  it("leads to the person's setting from Memory only where the source has it and the build shows it", () => {
    // the notes sheet holds no sentence about the setting and no way to it: Memory does
    expect(source(`${NOTED}/NotesSheet.tsx`)).not.toMatch(/keeping|Keeping/);
    expect(source("release.ts")).toMatch(/\n {2}mepedia: \{\n(?: {4}[^\n]*\n)*? {4}keeping: true,\n {2}\},\n/);
    // Memory goes by the release cut and a source that has the setting, and hands the setting's part the source's own
    const memory = source("features/mepedia/MemoryScreen.tsx");
    expect(memory).toContain("const keeping = RELEASE.mepedia.keeping ? source.keeping : undefined;");
    expect(memory).toContain('if (!hasMemory(source, RELEASE.mepedia.keeping)) return <Redirect href="/mepedia" />;');
    expect(memory).toMatch(
      /if \(keeping !== undefined\) \{\s*return \(\s*<KeepingScreen source=\{keeping\} rebuild=\{source\.rebuild\} preview=\{source\.hasPages\} title=\{title\} heading=\{keepingTitle\(name\)\}>/,
    );
    // and the setting's old address hands over to Memory, with the query it carried
    expect(source("screens/(app)/mepedia/keeping.tsx")).toContain("return <Redirect href={{ pathname: MEMORY_HREF, params } as Href} />;");
  });

  it("gives a line the members the screens and what comes later go by", () => {
    const contract = source(`${NOTED}/source.ts`);
    const line = contract.slice(contract.indexOf("export type NotedLine = {"), contract.indexOf("/**\n * How the read of the lines stands."));
    expect(line.match(/^ {2}(\w+\??):/gm)).toEqual([
      "  id:",
      "  text:",
      "  at:",
      "  by:",
      "  changed?:",
      "  from?:",
      "  batch?:",
      "  topic?:",
      "  about?:",
      "  sources?:",
      "  sensitive?:",
      "  importance?:",
      "  confidence?:",
      "  importanceBy?:",
      "  seen?:",
      "  lastSeen?:",
      "  faded?:",
      "  until?:",
      "  day?:",
      "  claim?:",
      "  replacedBy?:",
      "  waiting?:",
      "  key?:",
      "  value?:",
    ]);
    expect(contract).toContain('export type NotedBy = "sylo" | "you" | "import";');
  });

  it("asks for a change with the line as it was drawn, and offers nothing where a source only reads", () => {
    const row = source(`${NOTED}/NotedRow.tsx`);
    // a source that only reads: words, and nothing to press
    expect(row).toMatch(/if \(reads\) \{\s*return \(\s*<View role="listitem" style=\{ruled\}>\s*<View accessible accessibilityLabel=\{label\}/);
    // a row is only a row: its acts are in the fact's own sheet
    expect(row).not.toMatch(/acts\.forget|acts\.edit|acts\.correct|acts\.files|SubjectPicker|does\??\.forget/);
    const fact = source(`${NOTED}/FactDetail.tsx`);
    // a fact is forgotten only by a hold (ui/HoldToForget), never a tap, and asked only once the sheet's words have come apart
    expect(fact).toMatch(/<HoldToForget[\s\S]*?onConfirm=\{\(\) => \{\s*asked\.current = "armed";/);
    expect(fact).not.toMatch(/variant="danger"/);
    expect(fact).toContain("does?.forget(row.line);");
    expect(fact).toContain("does?.weigh(row.line, { text: trimmed });");
    expect(fact).not.toMatch(/acts\.correct|acts\.files|SubjectPicker/);
    expect(fact.match(/does\?\.forget\(/g)).toHaveLength(1);
  });

  it("has no in-place correct, no subject picker and no filing of many notes at once: correcting goes through Chat alone", () => {
    expect(readdirSync(join(APP, NOTED))).not.toContain("SubjectPicker.tsx");
    for (const file of LIVE) {
      expect(source(file), file).not.toMatch(/\.fileMany\(|\.correct\(|SubjectPicker|acts\.files|DraftFields/);
    }
  });

  it("lets go of the notes, and of any filing still waiting to go, as a session ends, not when the app has next drawn (review)", () => {
    // as Chat's receipts and the setting for what is kept do: a correction waiting on its pace would otherwise go out in between
    expect(source("auth/endSession.ts")).toMatch(/liveKeeping\.unlink\(\);\s*\/\/[^\n]*\n\s*liveNoted\.unlink\(\);/);
    expect(source("auth/endSession.ts")).toContain('import { liveNoted, liveWritten } from "@/features/mepedia/noted/live-link";');
    // and the drafts of the person's own page edits go with them (C5)
    expect(source("auth/endSession.ts")).toMatch(
      /liveNoted\.unlink\(\);\s*livePageReceipts\.unlink\(\);\s*liveDetailReceipts\.unlink\(\);\s*\/\/[^\n]*\n\s*liveWritten\.letGo\(\);/,
    );
  });

  it("forgets everything only by a hold, for the count the page shows, and never by a tap, a swipe or a default", () => {
    const page = source(`${NOTED}/ForgetAllScreen.tsx`);
    expect(page.match(/does\.forgetAll\(/g)).toHaveLength(1);
    // the hold starts over, and rests, when the list changes in any way: its number, or only which notes it holds
    expect(page).toContain("if (shown.lines !== state.lines) setShown(shownList(shown, state.lines));");
    expect(page).toContain("const holdFor = view.hold === undefined ? undefined : shown.turn;");
    expect(page).toMatch(/<HoldToForget\s*\/\/[^\n]*\n\s*key=\{holdFor\}/);
    expect(page).toMatch(/const t = setTimeout\(\(\) => setRested\(true\), REST_MS\);\s*return \(\) => clearTimeout\(t\);\s*\}, \[holdFor\]\);/);
    expect(page).toContain("disabled={!rested}");
    expect(page).toContain("if (hold === undefined || Date.now() - since.current < REST_MS) return;");
    expect(page).toContain("does.forgetAll({ count: hold.count, newest: hold.newest });");
    for (const file of LIVE.filter((each) => !each.endsWith("ForgetAllScreen.tsx") && !each.endsWith("/live.ts") && !each.endsWith("/source.ts"))) {
      expect(source(file), file).not.toMatch(/forgetAll\(/);
    }
    for (const file of LIVE) {
      expect(source(file), file).not.toMatch(/SwipeRow|onSwipe/);
    }
  });

  it("offers no way back for a forgotten note in Mepedia: the bar is gone, and the words kept for a put-back are the live source's alone", () => {
    expect(readdirSync(join(APP, NOTED))).not.toContain("PutBackBar.tsx");
    for (const file of ["NotesSheet.tsx", "NotesOver.tsx"]) {
      expect(source(`${NOTED}/${file}`), file).not.toMatch(/PutBackBar|onPutBack|dropPutBack|putBackView/);
    }
    // what floats over a page, the globe or its article is said once, and only on the screen in front (review)
    expect(source(`${NOTED}/NotesOver.tsx`)).toContain("const shown = useScreenFocused() && active;");
    expect(source("features/mepedia/PageScreen.tsx")).toContain(
      "<NotesOver source={notes} bottom={insets.bottom + 12} toastBottom={toastOver(insets.bottom)} />",
    );
    // one of a page's notes being forgotten is not the page being forgotten: the hold says only that something is going (review)
    expect(source("features/mepedia/PageScreen.tsx")).toContain("label={forgetting.going ? t`Forgetting…` : view.forgetNotes.label}");
    expect(source("features/mepedia/ArticleScreen.tsx")).toContain("<NotesOver source={notes} bottom={24} />");
    // the words kept for it are the live source's alone: no screen holds a forgotten note's words
    expect(source(`${NOTED}/live.ts`)).toContain("#shelf: Shelved[] = [];");
    for (const file of LIVE.filter((each) => !each.endsWith("/live.ts"))) {
      expect(source(file), file).not.toMatch(/shelf|Shelved/);
    }
  });

  it("changes a page's notes with the list's own row and calls, and forgets a page's notes in one place, by a hold for the notes shown", () => {
    const notes = source(`${NOTED}/PageNotes.tsx`);
    // the row and its acts are the list's: the same Correct in chat, forget and settle, the same rest before a press
    expect(notes).toContain("<NotedRow");
    // and a fact is changed in its own sheet, as in the list: edit, mark, forget
    expect(source(`${NOTED}/NotedRow.tsx`)).toContain("<FactDetail");
    // forgetting a page: the notes as the list holds them now, in one call, from one place
    expect(notes).toMatch(/forget: \(\) => does\?\.forgetMany\(lines\)/);
    for (const file of LIVE.filter((each) => !each.endsWith("/PageNotes.tsx") && !each.endsWith("/live.ts") && !each.endsWith("/source.ts"))) {
      expect(source(file), file).not.toMatch(/\.forgetMany\(/);
    }
    for (const file of ["PageScreen.tsx", "ArticleScreen.tsx"]) {
      const screen = source(`features/mepedia/${file}`);
      expect(screen, file).not.toMatch(/\.forgetMany\(/);
      // a hold, started again whenever any of the notes changes, comes or goes, and none while they are already going
      expect(screen, file).toMatch(/<HoldToForget\s*\/\/[^\n]*\n\s*key=\{forgetting\.turn\}/);
      expect(screen, file).toMatch(/disabled=\{forgetting\.going \|\| forgetting\.count === 0\}/);
      expect(screen, file).toContain("forgetting.forget();");
      // the sentence over the hold knows when the read stopped part-way: only the notes read go (review)
      expect(screen, file).toContain("const { pages, undoable, partial, loading } = usePages(source);");
      expect(screen, file).toContain("pageView(page, pages, source, things, shown, now, name, partial);");
      // a page opened before the notes are read (a subject pressed in Chat) shows its bones, and says it isn't here only once read
      expect(screen, file).toContain('if (pageShows(page, loading, unread) === "waits") {');
      // and where the notes couldn't all be read, it never says a page isn't here: it may be among those not read (review)
      expect(screen, file).toContain("const unread = notesUnread(noted.status, noted.lines.length, partial);");
      expect(screen, file).toContain("{unread ? t`This page couldn’t be read just now.` : t`This page isn’t here anymore.`}");
      expect(screen, file).toContain("<Skeleton loading label={t`Opening the page`} bones={<PageBones />}");
      expect(screen.indexOf('pageShows(page, loading, unread) === "waits"'), file).toBeLessThan(screen.indexOf("This page isn’t here anymore."));
    }
  });

  it("says a file was handed over only where the system says so", () => {
    const handOver = source(`${NOTED}/hand-over.ts`);
    // Android's sheet answers the same whether an app was picked or the sheet was closed
    expect(handOver).toMatch(/setTimeout\(clearHandOvers, ANDROID_READ_MS\);\s*\}\s*\/\/[^\n]*\n\s*return "offered";/);
    expect(handOver).toContain('return result.action === Share.dismissedAction ? "dismissed" : "shared";');
    expect(handOver.match(/return "shared"/g)).toBeNull();
  });

  it("holds the words written beside the controls to what the list's own words may claim about forgetting", () => {
    // view.test.ts holds every sentence view.ts makes; these are the labels, hints and lines written in the screens themselves
    const screens = [...LIVE, ...IMPORT].filter((file) => file.endsWith(".tsx"));
    expect(screens.map((file) => file.slice(file.lastIndexOf("/") + 1))).toEqual([
      "NotesSheet.tsx",
      "NotedRow.tsx",
      "FactDetail.tsx",
      "FactHistory.tsx",
      "HiddenFact.tsx",
      "ExportPanel.tsx",
      "ForgetAllScreen.tsx",
      "RemoveImportScreen.tsx",
      "parts.tsx",
      "SubjectChips.tsx",
      "PageNotes.tsx",
      "NotesOver.tsx",
      "ImportScreen.tsx",
      "AssistantLogo.tsx",
    ]);
    let tenMinutes = 0;
    for (const file of screens) {
      const drawn = source(file).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
      expect(drawn, file).not.toMatch(/everywhere|backup|permanent|for good|forever|irreversibl|irrevocabl|erased|wiped|destroyed|deleted/i);
      expect(drawn, file).not.toMatch(/(?:can(?:’|')?t|cannot|never) (?:come|comes|be brought|be recovered|be restored|be undone)/i);
      expect(drawn, file).not.toMatch(/nothing (?:is left|remains)|no trace|every trace|all copies|the model|AI model|Unlock Log|whole account/i);
      // a put-back is for ten minutes and from this device, wherever a control says so (none does in Mepedia now)
      for (const claim of drawn.match(/[^"`<>{}]*ten minutes[^"`<>{}]*/g) ?? []) {
        tenMinutes += 1;
        expect(claim, file).toMatch(/for ten minutes, from this device\./);
      }
    }
    // no control in Mepedia offers a put-back, so none says ten minutes
    expect(tenMinutes).toBe(0);
  });

  it("brings every line in at once: nothing between the text and the import, and no line of it drawn", () => {
    const screen = source("features/mepedia/ImportScreen.tsx");
    const code = screen.replace(/\/\*\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
    // one place hands the lines over, whole, straight from the reading: the paste, the field, the file and the fetch all end there
    expect(code.match(/does\.bringIn\(/g)).toHaveLength(1);
    // and where a Sylo takes a paste as a source, the same place sends it whole, once, outside onboarding: nothing is cut into lines there;
    // the other start is Deep import's, whole too: the export read on the device (features/mepedia/deep) goes the same way, as a source (a history:
    // `startHistory`, the dated body of every message, where a Sylo said history_import)
    expect(code.match(/importDesk\.start(?:History)?\(/g)).toHaveLength(2);
    expect(code).toMatch(
      /const bring = async \(text: string, word: NotedFrom, data = false\): Promise<void> => \{[\s\S]*?if \(guide === undefined && way === "takes"\) \{[\s\S]*?importDesk\.start\([\s\S]*?return;\s*\}\s*const read = readImport/,
    );
    expect(code).toMatch(
      /const bring = async \(text: string, word: NotedFrom, data = false\): Promise<void> => \{(?:[\s\S]*?if \(guide === undefined && way === "takes"\) \{[\s\S]*?return;\s*\}\s*)?const read = readImport\(text, \{ data \}\);\s*if \(read\.kind !== "lines"\) \{[\s\S]*?return;\s*\}\s*setProblem\(null\);\s*setFetching\(false\);\s*setByHand\(false\);\s*setTyped\(""\);\s*const before = subjectsNow\(globe\);\s*does\.bringIn\(read, word\);\s*const batch = source\.getState\(\)\.importing\?\.batch;\s*if \(batch !== undefined\) importStarted\(batch, before\);\s*\};/,
    );
    // what the clipboard or the chooser gives after the page has gone (the session ended while the system asked) is let go, not brought in
    expect(code).toMatch(/const got = await Clipboard\.getStringAsync\(\)\.catch\(\(\) => ""\);\s*asks\.current = false;\s*if \(!here\.current\) return;/);
    expect(code).toMatch(/const picked = await pickText\(\);\s*asks\.current = false;\s*if \(!here\.current\) return;/);
    expect(code).toMatch(/here\.current = true;\s*return \(\) => \{\s*here\.current = false;\s*\};/);
    // what an import came to is felt and said once: the mark of what was told outlives the page, so opening the page again on an
    // import that has ended plays nothing
    expect(screen).toMatch(/^const told = newImportTold\(\);$/m);
    expect(code).toMatch(
      /useEffect\(\(\) => \{\s*if \(view === undefined \|\| !told\.tells\(run\)\) return;\s*if \(view\.kind === "done"\) haptic\("success"\);\s*if \(view\.kind === "paused"\) haptic\("warning"\);\s*announce\(importSays\(view\), \{ assertive: view\.kind === "paused", shownIn: "live-region" \}\);/,
    );
    expect(code.match(/haptic\("success"\)/g)).toHaveLength(1);
    // why a paste or a file brought nothing in is said aloud as well as shown, each time, in one place
    expect(code).toMatch(
      /const fail = \(what: BringProblem, at: "paste" \| "file"\) => \{\s*haptic\("warning"\);\s*setProblem\(\{ what, at \}\);\s*announce\(bringProblemWords\(what\), \{ assertive: true, shownIn: "alert" \}\);\s*\};/,
    );
    expect(code.match(/setProblem\(\{/g)).toHaveLength(1);
    // three where the lines are cut here, one where a paste is sent whole as a source, one where the connection never came back,
    // and two where Deep import's export is sent whole (the connection never came back, the desk would not take it)
    expect(code.match(/\bfail\(/g)).toHaveLength(7);
    expect(code).toContain("bring(got, assistant.word);");
    expect(code).toContain('bring(picked.text, "file", picked.data);');
    expect(code).toContain("if (page.can && takes()) void bring(typed, assistant.word);");
    // the reading's lines are never read out on the screen: not listed, not counted to agree to, not picked over
    expect(code).not.toMatch(/\.lines\.(?:map|filter|slice|length)|read\.lines|reading\.lines/);
    expect(code).not.toMatch(/Alert\.|confirm\(|Checkbox|Switch\b|onToggle|selected|setKeep|exclude/i);
    // nor in what the words are worked out from: a run is numbers, where it came from and its id
    const contract = source(`${NOTED}/source.ts`);
    const run = contract.slice(contract.indexOf("export type NotedImport = {"), contract.indexOf("/** Removing an import's lines for good"));
    expect(run).not.toMatch(/lines: (?:readonly )?string\[\]|text: string/);
    // what was pasted is drawn as nothing but the person's own typing in the field: no Markdown, no link made of it
    for (const file of [...LIVE, ...IMPORT]) {
      expect(source(file), file).not.toMatch(/from "(?:\.\.?\/)+markdown"|dataDetectorType|dangerouslySetInnerHTML|Linkify|autolink/i);
    }
    // the one place the screen opens an address (the AI app, else its page, a new tab on the web): core/links, never a window of its own
    expect(code.match(/openApp\(/g)).toHaveLength(1);
    expect(code).not.toMatch(/openSystem\(/);
    expect(code).toContain("void openApp(assistant.app, assistant.url);");
  });

  it("keeps the sample reply and the pretend fetch to the sample-data build", () => {
    const screen = source("features/mepedia/ImportScreen.tsx");
    // the screen has them only as what it is handed
    expect(screen).toContain("const Fetch = CAN_FETCH ? extras?.Fetch : undefined;");
    expect(screen).toContain("const sample = __DEV__ && params.sample ? extras?.answer : undefined;");
    const picker = source(`${NOTED}/use-noted.ts`);
    expect(picker).toMatch(
      /export function useImportExtras\(\): ImportExtras \| undefined \{\s*const stood = [^\n]*\n\s*if \(!MOCK\) return undefined;\s*return stood === undefined \? SAMPLE_EXTRAS : DEV_EXTRAS;\s*\}/,
    );
    expect(picker).toContain("const DEV_EXTRAS: ImportExtras = { answer: SAMPLE_ANSWER };");
    // and the route takes them from the picker alone
    expect(source("screens/(app)/mepedia/import.tsx")).toContain("const extras = useImportExtras();");
    expect(source(`${NOTED}/live-link.ts`)).not.toMatch(/extras|Fetch|SAMPLE/);
  });

  it("reads the one file chosen, once, and keeps no copy of it", () => {
    const pick = source(`${NOTED}/pick-file.ts`);
    const code = pick.replace(/\/\*\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
    expect(code).toContain("multiple: false,");
    expect(code.match(/getDocumentAsync\(/g)).toHaveLength(1);
    // of the file system it takes the one class it reads and deletes the copy with: it lists no folder and writes nothing
    expect(code).toContain('import { File } from "expo-file-system";');
    expect(code).not.toMatch(/\bDirectory\b|\bPaths\b|\.write\(|\.create\(|\.copy\(|\.move\(|\.list\(/);
    expect(code.match(/new File\(/g)).toHaveLength(1);
    // the copy the system's chooser made goes, whatever the reading came to, and so does the address a browser made
    expect(code).toMatch(
      /\} finally \{\s*if \(address !== undefined && address\.startsWith\("blob:"\)\) URL\.revokeObjectURL\(address\);\s*try \{\s*if \(copy\?\.exists\) copy\.delete\(\);/,
    );
    // a file too large is refused before it is read, and what isn't text is refused whole
    // (how it behaves, file by file, is held in the chooser's own test, pick-file.test.ts)
    expect(code).toContain(
      'if (Math.max(asset.size ?? 0, asset.file?.size ?? 0, copy?.size ?? 0) > FILE_MAX_BYTES) return { kind: "failed", why: "file_too_big" };',
    );
    expect(code.indexOf("> FILE_MAX_BYTES) return")).toBeLessThan(code.indexOf(".bytes()"));
    expect(code.indexOf("> FILE_MAX_BYTES) return")).toBeLessThan(code.indexOf(".text()"));
    expect(code).toContain('return isText(text) ? { kind: "text", text, data } : { kind: "failed", why: "file_not_text" };');
    expect(code).toContain("export const FILE_MAX_BYTES = 1024 * 1024;");
    // the chooser is offered only where this build has it, and loaded only when it is used
    expect(code).toMatch(/export const CAN_PICK_FILE = Platform\.OS === "web" \|\| !!requireOptionalNativeModule\("ExpoDocumentPicker"\);/);
    expect(code).not.toMatch(/^import [^;]*expo-document-picker/m);
    expect(source("features/mepedia/ImportScreen.tsx")).toContain("{CAN_PICK_FILE ? (");
    // and it is the real chooser: no stand-in is bundled in its place (the stubs are the web build's local-authentication, its icon font, the symbol view that draws it and an empty stand-in for zod's unused translations)
    expect(source("../metro.config.js")).not.toContain('expo-document-picker":');
    expect(readdirSync(join(APP, "stubs")).sort()).toEqual([
      "expo-symbols-web.tsx",
      "local-authentication.ts",
      "material-symbols-web.ts",
      "zod-locales-web.ts",
    ]);
  });

  it("takes an import out only by a hold, for the count the page shows, and never by a tap, a swipe or a default", () => {
    const page = source(`${NOTED}/RemoveImportScreen.tsx`);
    expect(page.match(/does\.removeImport\(/g)).toHaveLength(1);
    expect(page).toMatch(/<HoldToForget\s*\/\/[^\n]*\n\s*key=\{view\.hold\.count\}/);
    expect(page).toContain("if (hold === undefined || Date.now() - since.current < REST_MS) return;");
    expect(page).toContain("does.removeImport({ batch: hold.batch, count: hold.count, newest: hold.newest });");
    // Export is offered on that page first
    expect(page).toContain("<ExportPanel state={state} does={does} name={name} />");
    for (const file of [...LIVE, ...IMPORT].filter(
      (each) => !each.endsWith("RemoveImportScreen.tsx") && !each.endsWith("/live.ts") && !each.endsWith("/source.ts"),
    )) {
      expect(source(file), file).not.toMatch(/removeImport\(/);
    }
    // the import screen only leads there, with the import's id
    const screen = source("features/mepedia/ImportScreen.tsx");
    expect(screen.match(/pathname: "\/mepedia\/remove"/g)).toHaveLength(1);
    // and rests after the page changes by itself, so a press lands on the button it was aimed at
    expect(screen).toContain("const takes = () => takesPress(movedAt.current, Date.now());");
    expect(screen).toContain("onResume={() => takes() && does.resumeImport()}");
    expect(screen).toContain("onStop={() => takes() && does.stopImport()}");
    expect(screen).toContain("onAgain={() => takes() && does.settleImport()}");
    expect(screen).toContain('if (takes()) router.push({ pathname: "/mepedia/remove", params: { batch } } as Href);');
    // nor is anything brought in where your Sylo can't be asked to keep notes: not connected, sealed, an older Sylo (the paste, the file, Deep import)
    expect(screen.match(/if \(asks\.current \|\| !page\.can \|\| !takes\(\)\) return;/g)).toHaveLength(3);
    // the clipboard and the chooser are asked once at a time, by a mark set in the press itself (and while a file waits for the connection, and while a deep import reads the other side's answers), not by what was last drawn
    expect(screen.match(/asks\.current = true;\s*setAsking\(true\);/g)).toHaveLength(5);
    expect(screen).toContain("disabled: !page.can || asking,");
    expect(screen).toContain('disabled={!page.can || typed.trim() === ""}');
    // and the source removes that import's notes alone, by the id they carry, under the marker the screen's line was drawn under
    const live = source(`${NOTED}/live.ts`);
    expect(live).toContain("if (!chat.removeNotes(opId, drawn.store, { batch: seen.batch })) this.#notTaken(opId);");
  });

  it("leads to Import from the + beside Memory's button, and back to the notes brought in, in the sheet over the globe", () => {
    expect(source("features/mepedia/header.ts")).toContain('onPress: () => router.push("/mepedia/import" as Href),');
    expect(source("features/mepedia/MemoryScreen.tsx")).not.toMatch(/\/mepedia\/import|brings/);
    expect(source("features/mepedia/ImportScreen.tsx")).toMatch(/else router\.replace\("\/mepedia"\);\s*router\.push\("\/notes" as Href\);/);
    // and Forget everything, once the old list's foot, is Memory's too
    expect(source("features/mepedia/MemoryScreen.tsx")).toContain("onPress={() => router.push(view.forget.href)}");
    expect(source("features/mepedia/memory-view.ts")).toContain('export const FORGET_HREF = "/mepedia/forget" as const;');
  });

  it("leaves the sample pages' nudges out of the list", () => {
    // add-memory.ts is the one place "Remember that " belongs: the start of the sentence the Add a fact button puts in Chat
    for (const file of [...LIVE, ...IMPORT].filter((each) => !each.endsWith("/add-memory.ts"))) {
      expect(source(file), file).not.toMatch(/Start in Chat|Remember that |learns only what you ask/);
    }
  });

  it("says in the list of who receives what that the notes go where the messages go", () => {
    const disclosure = source("features/privacy/disclosure.ts");
    expect(disclosure).toContain("return t`It also gets the facts Sylo keeps about you, the ones in Mepedia, whenever Sylo reads them.`;");
    expect(disclosure.match(/get fromNotes\(\)/g)).toHaveLength(1);
    expect(source("features/privacy/Recipients.tsx")).toMatch(/\{r\.fromNotes \? \(/);
  });
});
