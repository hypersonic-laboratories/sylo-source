import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Settings' Data controls draws one interface: Mepedia's own source for the notes your Sylo keeps, "Download your data" (the whole
// account made on the device, or the samples in the sample-data build, through one row), and (for samples only) the designed page with
// its wipe. These hold the line in the app's source: a build with a backend is handed Mepedia's live source and the live download and
// nothing sample, whatever its release cut says; a row is offered by Mepedia's own rule for its routes and by no check written again
// here; the export is Mepedia's own panel and forgetting is Mepedia's own page, with no second hold; a row leaves Settings through the
// shell and keeps the place; no new privacy sentence is on the page; and Delete account is the screen pinned below, in the same place,
// asking the deletion with the deletion's own words.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");
const code = (path: string): string => source(path).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
/** The code alone, however it is laid out: no comments, one space for any run of them. */
const flat = (text: string): string =>
  text
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "")
    .replace(/\s+/g, " ")
    .trim();
const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

// the Row that opens "AI & your data", then the close of its Group and the place the page's children go
const AI_ROW = [
  "<Row icon={AI_DATA}",
  "title={t`AI & your data`}",
  'href={"/settings/ai-data" as Href}',
  "accessibility" + "Hint={t`Shows who your messages are sent to`} />",
  "</Group> {children}",
].join(" ");

const SETTINGS = "features/settings";
const DATA = `${SETTINGS}/data`;
const PAGE = `${DATA}/DataControls.tsx`;
const PICKER = `${DATA}/use-data.ts`;
const DESIGNED = `${SETTINGS}/DataScreen.tsx`;
const DELETE = `${SETTINGS}/DeleteAccountScreen.tsx`;

/** The live download: the row, its words, the whole account's source and where the file is written, on a phone and on the web. */
const DOWNLOAD = [`${DATA}/DownloadRow.tsx`, `${DATA}/download-view.ts`, `${DATA}/live-download.ts`, `${DATA}/export-files.ts`, `${DATA}/export-files.web.ts`];

/** Everything a signed-in build's page is made of, but Mepedia's own files (tools/src/mepedia-screens.test.ts holds those). */
const LIVE = [PAGE, `${DATA}/view.ts`, `${DATA}/source.ts`, DELETE, `${SETTINGS}/shell/place.ts`, ...DOWNLOAD];

/** An import of a sample store, a stand-in or the designed page, or a look at the sample-data switch. */
const SAMPLE =
  /from "(?:[^"]*\/DataScreen|[^"]*\/exportData|[^"]*\/dev-notes|[^"]*\/pretend|[^"]*\/sample[^"]*|@\/mock[^"]*|@\/features\/mepedia\/store|[^"]*\/vault[^"]*|[^"]*\/messaging)"|\bMOCK\b/;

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
const naming = (pattern: RegExp): string[] => everyFile().filter((file) => pattern.test(code(file)));

describe("Data controls: one interface", () => {
  it("accounts for every file of the page: the screen, what it is worked out from, the interface and the picker", () => {
    const files = readdirSync(join(APP, DATA)).filter((file) => !file.endsWith(".test.ts"));
    expect(files.sort()).toEqual(
      [
        "DataControls.tsx",
        "DownloadRow.tsx",
        "download-view.ts",
        "export-files.ts",
        "export-files.web.ts",
        "live-download.ts",
        "sample-download.ts",
        "source.ts",
        "use-data.ts",
        "view.ts",
      ].sort(),
    );
  });

  it.each(LIVE)("%s reads no sample store, no stand-in, not the designed page, and never asks which build it is in", (file) => {
    expect(source(file)).not.toMatch(SAMPLE);
    expect(source(file)).not.toMatch(/\bstandInNotes\b|\bPretendSylo\b|\bDesignedData\b|\bdownloadData\b|\buseWipe\b|\bwipeBlocked\b|\b__syloNotesDev\b/);
  });

  it("the route draws the page, in every build, at the address it had", () => {
    expect(code("screens/settings/data.tsx")).toMatch(
      /^\s*import \{ DataControls \} from "@\/features\/settings\/data\/DataControls";\s*export default DataControls;\s*$/,
    );
    const tabs = source(`${SETTINGS}/shell/tabs.ts`);
    expect(tabs).toContain('{ id: "data", title: "Data controls", href: "/settings/data",');
    expect(tabs).toMatch(/const TAB_ON: Record<SettingsTabId, boolean> = \{[^}]*\bdata: true,/);
    const hidden = tabs.slice(tabs.indexOf("export const HIDDEN_SETTINGS_ROUTES"), tabs.indexOf("export const TAB:"));
    expect(hidden).not.toMatch(/"data"|"ai-data"/);
    expect(source("screens/settings/_layout.tsx")).toContain('<Stack.Screen name="data" options={{ title: t`Data controls` }} />');
  });

  it("chooses the samples in one place, by the switch no shipped app can turn on", () => {
    const picker = source(PICKER);
    expect(flat(picker)).toContain(
      "export function dataSourceFor(mepedia: MepediaSource, build: DataBuild): DataSource { const tab = build.tab ? mepedia : undefined; if (build.mock) { const download = build.download || build.extras ? sampleDownload : undefined; return build.extras ? sampleData(tab, download) : liveData(tab, download); } return liveData(tab, build.download ? liveDownload : undefined); }",
    );
    // this build's answers to it are the sample-data switch and the release switches, and nothing else
    expect(picker).toContain("const BUILD: DataBuild = { mock: MOCK, tab: RELEASE.tabs.mepedia, extras: true, download: RELEASE.settings.dataDownload };");
    expect(picker).toMatch(
      /export function useDataSource\(\): DataSource \{\s*const mepedia = useMepediaSource\(\);\s*return useMemo\(\(\) => dataSourceFor\(mepedia, BUILD\), \[mepedia\]\);\s*\}/,
    );
    expect(source("api/config.ts")).toContain('export const MOCK: boolean = __DEV__ && process.env.EXPO_PUBLIC_SYLO_MOCK === "1";');
    // a build with a backend is handed Mepedia's source and the download it is given, and nothing else: no designed page, no wipe
    expect(flat(picker)).toContain(
      "export function liveData(mepedia: MepediaSource | undefined, download?: DownloadSource): DataSource { return { ...(mepedia === undefined ? {} : { mepedia }), ...(download === undefined ? {} : { download }) }; }",
    );
    expect(flat(picker)).toContain(
      "export function sampleData(mepedia: MepediaSource | undefined, download?: DownloadSource): DataSource { return { ...liveData(mepedia, download), Designed: DesignedData }; }",
    );
    // Mepedia's source is the one its own tab runs on, picked where Mepedia picks it
    expect(picker).toContain('import { devStateName, pretendNotes, setDevNoted, setDevSource, useMepediaSource } from "@/features/mepedia/noted/use-noted";');
    expect(code(PICKER).match(/\bMOCK\b/g)).toHaveLength(3);
    // the dev states stand the page on a pretend session in the sample-data build only
    expect(picker).toMatch(/export function setDevData\(state: string \| undefined\): void \{\s*if \(!MOCK \|\| state === undefined\) return;/);
    expect(code(PICKER).match(/pretendNotes\(/g)).toHaveLength(1);
    expect(code(PICKER).indexOf("pretendNotes(")).toBeGreaterThan(code(PICKER).indexOf("if (!MOCK || state === undefined) return;"));
  });

  it("the designed page, the whole account's file and the wipe are reached through the picker alone", () => {
    // the designed page: made in its own file, handed over by the picker, drawn by the page from the source
    expect(naming(/\bDesignedData\b/).sort()).toEqual([DESIGNED, PICKER].sort());
    expect(naming(/from "[^"]*\/DataScreen"/)).toEqual([PICKER]);
    // the sample file of "everything": made in one file, offered by the samples' download and nothing else, which the picker alone hands over
    expect(naming(/\bdownloadData\b|\bexportText\b|\bexportFileName\b/).sort()).toEqual([`${DATA}/sample-download.ts`, `${SETTINGS}/exportData.ts`].sort());
    expect(naming(/from "[^"]*\/exportData"/)).toEqual([`${DATA}/sample-download.ts`]);
    expect(naming(/from "[^"]*\/sample-download"/)).toEqual([PICKER]);
    // the whole account's download: made in its own file, handed over by the picker, and linked to the session by the session alone
    expect(naming(/from "[^"]*\/live-download"/).sort()).toEqual([PICKER, "session/owner.ts"].sort());
    expect(naming(/\bliveDownload\b/).sort()).toEqual([PICKER, `${DATA}/live-download.ts`].sort());
    // the sample wipe's Undo and its reasons to wait: the designed page's and their own file's
    expect(naming(/\buseWipe\b|\bwipeBlocked\b/).sort()).toEqual([DESIGNED, `${SETTINGS}/wipe.ts`].sort());
    // and the banner about the pod is drawn by the designed page alone, from its own file
    expect(naming(/\bPrivacyCard\b/)).toEqual([DESIGNED]);
    for (const file of [...LIVE, PICKER]) {
      expect(code(file), file).not.toMatch(/nobody can open your pod|Your pod is yours/);
    }
  });

  it("the designed page draws the rows it is handed, between who receives what you write and its own sample parts", () => {
    const designed = flat(source(DESIGNED));
    expect(designed).toContain("export function DesignedData({ children }: { children: ReactNode }) {");
    expect(designed).toContain([AI_ROW, `<GroupTitle> <Trans>Wipe your pod</Trans> </GroupTitle>`].join(" "));
    expect(code(DESIGNED).match(/\{children\}/g)).toHaveLength(1);
  });

  it("draws the designed page only where the source hands one over; anywhere else, Delete account with the rows beside it", () => {
    const page = code(PAGE);
    expect(page).toContain("const { Designed } = source;");
    expect(page).toMatch(/return Designed \? <Designed>\{rows\}<\/Designed> : <DeleteAccountScreen>\{rows\}<\/DeleteAccountScreen>;/);
    // the Activity row first, then Mepedia's rows and the download, in one fragment
    const rows = flat(source(PAGE));
    expect(rows).toContain("const rows = ( <> <Group> <Row icon={ACTIVITY} title={ACTIVITY_WORDS.row}");
    expect(rows).toContain('href={"/settings/activity" as Href}');
    expect(rows).toContain("</Group> <MepediaRows mepedia={source.mepedia} /> <DownloadRow download={source.download} /> </> );");
    // the page reads no release switch itself: its cut is one object, made from the switches in one place
    expect(page).not.toMatch(/\bRELEASE\b/);
    expect(source(PICKER)).toContain(
      "export const DATA_CUT: DataCut = { notes: RELEASE.settings.dataNotes && RELEASE.tabs.mepedia, keeping: RELEASE.mepedia.keeping };",
    );
  });

  it("splits the release switch: the rows over Mepedia and the download are release switches, the sample parts are the sample-data build's alone", () => {
    const release = code("release.ts");
    expect(release).toMatch(/\bdataNotes: true,/);
    // the designed page's sample parts are no release switch: only the sample-data build is handed them (the picker)
    expect(release).not.toMatch(/\bdataExtras\b/);
    expect(naming(/\bdataExtras\b/)).toEqual([]);
    expect(naming(/\bdataNotes\b/).sort()).toEqual([PICKER, "release.ts"].sort());
    expect(naming(/\bdataDownload\b/).sort()).toEqual([PICKER, "release.ts"].sort());
    expect(release).toMatch(/\bdataDownload: true,/);
    const settings = code(`${SETTINGS}/SettingsScreen.tsx`);
    expect(settings).toContain("const designedData = useDataSource().Designed !== undefined;");
    expect(settings).toContain("accessibilityHint={designedData ? t`Import, download or wipe what your pod holds` : dataHint(DATA_CUT, name)}");
  });
});

describe("Data controls: the rows over Mepedia", () => {
  it("asks Mepedia's own rule for its routes whether a page is drawn, and checks nothing of the source a second time", () => {
    const view = code(`${DATA}/view.ts`);
    expect(view).toMatch(/import \{ leadsBackToList, type MepediaSource \} from "\.\.\/\.\.\/mepedia\/noted\/source";/);
    expect(view).toMatch(
      /export function opens\(source: MepediaSource, page: MepediaPage\): boolean \{\s*return !leadsBackToList\(\["\(app\)", "mepedia", page\], source\);\s*\}/,
    );
    // every row is behind that one question
    expect(view).toContain('if (opens(source, "import")) {');
    // Memory's row goes by Memory's own rule, the one the tab's route rule is written with: the build's cut for the setting's part handed in
    expect(view).toContain("if (hasMemory(source, cut.keeping)) {");
    expect(source("features/mepedia/noted/source.ts")).toContain('if (under === "memory") return !hasMemory(source);');
    expect(view).not.toMatch(/source\??\.(?:brings|keeping|hasPages)\b|\.does\.|"remove"/);
    // and the rule itself is Mepedia's, the one its layout redirects by
    expect(source("screens/(app)/mepedia/_layout.tsx")).toContain('if (!standing && leadsBackToList(segments, source)) return <Redirect href="/mepedia" />;');
    // the page goes by the same switch here as it does itself, and the setting's old address hands over to it
    expect(source("features/mepedia/MemoryScreen.tsx")).toContain('if (!hasMemory(source, RELEASE.mepedia.keeping)) return <Redirect href="/mepedia" />;');
    expect(source("screens/(app)/mepedia/keeping.tsx")).toContain("return <Redirect href={{ pathname: MEMORY_HREF, params } as Href} />;");
  });

  it("opens only pages Mepedia has, by their own addresses", () => {
    const view = code(`${DATA}/view.ts`);
    expect(view).toContain('export const MEPEDIA_HREF = { memory: MEMORY_HREF, import: "/mepedia/import" } as const;');
    expect(code("features/mepedia/memory-view.ts")).toContain('export const MEMORY_HREF = "/mepedia/memory" as const;');
    for (const page of ["import", "importing", "memory", "forget"]) {
      expect(() => source(`screens/(app)/mepedia/${page}.tsx`), page).not.toThrow();
    }
    // no other address is written on the page or in what it is worked out from
    const addresses = [...`${view}\n${code(PAGE)}`.matchAll(/"(\/[a-z][^"\s]*)"/g)].map((found) => found[1]);
    expect([...new Set(addresses)].sort()).toEqual(["/mepedia/import", "/mepedia/importing", "/settings/activity", "/settings/data"]);
  });

  it("neither exports nor forgets: Memory in Mepedia does, with Mepedia's own panel and on Mepedia's own page", () => {
    const page = code(PAGE);
    // nothing of the export or of forgetting is drawn here a second time: the one row opens the page that holds them
    expect(page).not.toMatch(/ExportPanel|FORGET|notes\.forget|notes\.exports/);
    const memory = code("features/mepedia/MemoryScreen.tsx");
    expect(memory).toContain('import { ExportPanel } from "./noted/ExportPanel";');
    expect(memory).toContain("<ExportPanel state={state} does={does} name={name} words={view.exports} />");
    expect(memory).toContain("onPress={() => router.push(view.forget.href)}");
    expect(memory).not.toMatch(/HoldToConfirm|HoldToForget|forgetAll|readAll|removeImport|\.forget\(/);
    // the page asks nothing of the source itself: every act is the panel's, or a page of Mepedia's
    expect(page).not.toMatch(/\bdoes\.\w+|\bdoes\?\.\w+|exportAll|forgetAll|readAll|removeImport|\.forget\(|settleExport/);
    expect(page).not.toMatch(/HoldToConfirm|onConfirm|shareFile|expo-sharing|expo-file-system|Blob\(|createObjectURL/);
    for (const file of [`${DATA}/view.ts`, `${DATA}/source.ts`, PICKER]) {
      expect(code(file), file).not.toMatch(/exportAll|forgetAll|HoldToConfirm|shareFile|Blob\(/);
    }
    // the panel is the one Mepedia's list draws, taking only words for where it sits; the export it runs is unchanged
    const panel = code("features/mepedia/noted/ExportPanel.tsx");
    expect(panel).toContain("words?: { title: string; line: string };");
    expect(panel).toContain("{words?.title ?? view.title}");
    expect(panel).toMatch(/\{lastWordsTogether\(words\?\.line \?\? view\.line\)\}/);
    expect(panel.match(/does\.exportAll\(each\.format\);/g)).toHaveLength(1);
    // and the page that forgets is still the list's own, behind the route the row opens
    expect(source("screens/(app)/mepedia/forget.tsx")).toContain("return <ForgetAllScreen source={noted} />;");
    expect(naming(/<ForgetAllScreen\b/)).toEqual(["screens/(app)/mepedia/forget.tsx"]);
  });

  it("reads no note at all: the rows are worked out from the source alone", () => {
    const page = code(PAGE);
    expect(page).not.toMatch(/useSyncExternalStore|NO_NOTES|\.noted\b|NotedState/);
    expect(page).toContain("const view = dataView(mepedia, { name, cut: DATA_CUT });");
    // nothing of a note is kept, logged or put in an address here
    for (const file of [PAGE, `${DATA}/view.ts`, PICKER, `${SETTINGS}/shell/place.ts`]) {
      const text = code(file);
      expect(text, file).not.toMatch(/console\.|captureException|captureMessage|Sentry|analytics|\btrack\(/);
      expect(text, file).not.toMatch(/\bkv\b|MMKV|AsyncStorage|localStorage|sessionStorage|SecureStore|indexedDB/);
      expect(text, file).not.toMatch(/\.text\b|\.topic\b/);
    }
  });

  it("draws every word the view worked out, each where it belongs", () => {
    const page = flat(source(PAGE));
    // Memory: its heading, each row's title, line and hint, and the sentence under the card
    expect(page).toContain("<Group title={view.memory.title} note={view.memory.note}>");
    expect(page).toContain("<Row key={row.page} icon={KEEPING} title={row.title} line={row.line} href={row.href as Href}");
    // nothing else is drawn in the card: no row that comes and goes, so no control moves
    const card = (opening: string): string => page.slice(page.indexOf(opening), page.indexOf("</Group>", page.indexOf(opening)));
    // (Import memory is drawn by ImportRow: the same row, which reads the import's own line while one goes)
    expect(card("<Group title={view.memory.title}").match(/<[A-Z]\w*/g)).toEqual(["<Group", "<ImportRow", "<Row"]);
    // and Your facts (the panel before the row that forgets: the export is offered first) is Memory's, drawn only with a source that can forget
    const memory = flat(source("features/mepedia/MemoryScreen.tsx"));
    expect(memory).toContain("<Group title={view.title} note={view.kept}>");
    expect(memory.indexOf("<ExportPanel ")).toBeLessThan(memory.indexOf('<Row icon={FORGET} tone="danger"'));
    expect(memory).toContain("if (view === undefined || does === undefined) return null;");
  });

  it("every word on the page comes from the one file of them: the screen writes none of its own", () => {
    const page = code(PAGE);
    // no sentence in the JSX, and no string that reads as one (a string with a space in it)
    expect(page).not.toMatch(/>\s*[A-Z][^<>{}]{3,}</);
    const strings = [...page.matchAll(/(["`])((?:\\.|(?!\1)[^\\])*)\1/g)].map((found) => found[2] ?? "").filter((text) => /\s/.test(text.trim()));
    expect(strings).toEqual([]);
    // Settings' own row reads its hint from the same file
    expect(source(`${SETTINGS}/SettingsScreen.tsx`)).toContain('import { dataHint } from "./data/view";');
  });

  it("says nothing of a pod, of keys or of sealing, and nothing new about who can read what", () => {
    for (const file of [PAGE, `${DATA}/view.ts`]) {
      const text = code(file);
      expect(text, file).not.toMatch(/\bpod\b|\bsealed\b|\bkeys\b|encrypt|nobody can|including us/i);
    }
    // the sentence beside "AI & your data" is the one a signed-in build already showed, in the file that already showed it
    expect(naming(/Who receives what you write, and why\./).sort()).toEqual([DESIGNED, DELETE].sort());
  });
});

describe("Data controls: leaving for Mepedia", () => {
  it("a row closes Settings through the shell, which opens the page with Mepedia's list under it, and the place is kept first", () => {
    const page = code(PAGE);
    expect(page).toMatch(
      /const leave = \(row: LeavingRow\) => \{\s*keepPlace\("\/settings\/data", Date\.now\(\)\);\s*shell\.leaveTo\(row\.href as Href\);\s*\};/,
    );
    // nothing on the page navigates any other way: no push over Settings, no replace
    expect(page).not.toMatch(/\brouter\.|\.push\(|\.replace\(|\.navigate\(|\.dismiss/);
    // Memory settings, and Import memory plain and while it goes
    expect(page.match(/onPress=\{\(\) => leave\(/g)).toHaveLength(3);
    // each row is drawn as a link out, with its hint
    expect(page).toContain("href={row.href as Href} onPress={() => leave(row)} accessibilityHint={row.hint}");
    // the shell pops Settings as a whole, then pushes with the tab's own first page under it
    const shell = code(`${SETTINGS}/shell/context.ts`);
    expect(shell).toMatch(
      /export function leaveSettingsFor\(href: Href, settingsPopped: boolean\) \{\s*if \(settingsPopped\) router\.push\(href, \{ withAnchor: true \}\);\s*else router\.replace\(href, \{ withAnchor: true \}\);\s*\}/,
    );
    expect(source("screens/(app)/mepedia/_layout.tsx")).toContain('export const unstable_settings = { anchor: "index" };');
  });

  it("a row is taken by itself only in a dev build, only from its own address, and never one a finger couldn't press", () => {
    const page = code(PAGE);
    // the address names the row, and every row here takes a press
    expect(page).toContain("const taken = (view.memory?.rows ?? []).find((row) => row.page === autoplay);");
    // a shipped app (`__DEV__` false) never leaves Settings by itself, whatever its address says
    expect(page).toContain("const takes = __DEV__ && taken !== undefined;");
    expect(page).toMatch(/useEffect\(\(\) => \{\s*if \(!takes \|\| taken === undefined\) return;\s*const t = setTimeout\(\(\) => leave\(taken\), 1600\);/);
    expect(page.match(/__DEV__/g)).toHaveLength(1);
    expect(page.match(/setTimeout\(/g)).toHaveLength(1);
    // and the dev states are stood up before the first paint, from the page's own address (./use-data: the sample-data build alone)
    expect(page).toContain("useLayoutEffect(() => setDevData(dev), [dev]);");
    // `no-import` asks Mepedia which state it is on, so a second ask stands nothing up again
    expect(flat(source("features/mepedia/noted/use-noted.ts"))).toContain("export function devStateName(): string | undefined { return dev?.state; }");
  });

  it("Settings, opened again, takes the place once, and only at its own first page (when it is opened, not when it is mounted ahead)", () => {
    const layout = code("screens/settings/_layout.tsx");
    // Settings mounts when it is opened, not ahead, so the effect runs once, at its first page
    expect(layout).toMatch(
      /useEffect\(\(\) => \{\s*const place = takePlace\(Date\.now\(\)\);\s*if \(place !== undefined && page === undefined\) router\.push\(place as Href\);\s*\}, \[\]\);/,
    );
    expect(naming(/\btakePlace\(/).sort()).toEqual(["screens/settings/_layout.tsx", `${SETTINGS}/shell/place.ts`].sort());
    // Code keeps its own, unrelated place of a thread's scroll (apps/code/thread/place.ts), under the same name
    expect(
      naming(/\bkeepPlace\(/)
        .filter((file) => !file.startsWith("apps/code/"))
        .sort(),
    ).toEqual([PAGE, `${SETTINGS}/shell/place.ts`].sort());
    // the place is a page of Settings by name, held in memory: nothing read from an address or a store goes into it
    const place = code(`${SETTINGS}/shell/place.ts`);
    expect(place).toContain('export type SettingsPlace = "/settings/data";');
    expect(place).not.toMatch(/^import /m);
  });
});

/** A sha256 written as its eight words, read back as the usual hex. */
const hex = (words: readonly number[]): string => words.map((word) => word.toString(16).padStart(8, "0")).join("");
// re-pinned for groups (PR 23): the hand-on before a deletion, after the person's check (the chats spec, rule 47), and the line for web and desktop;
// and for a browser's chats (multiplayer phase 3, PR 15i): a browser hands on nothing and says the phone does, and the desktop app with groups hands on
const SCREEN_PINNED = hex([0xb43332a7, 0xce95f229, 0x3ba6f684, 0x8fc15e25, 0x6fdbd87c, 0x3d4a057b, 0x47a2dae4, 0x5a5de75b]);
const CALL_BEFORE = hex([0xcb9a6ab0, 0x052f7b81, 0x8ebe196a, 0x4e6b3495, 0x8a464f0b, 0x82807612, 0x03a0e2d0, 0x4808d5d5]);

describe("Data controls: Delete account is pinned", () => {
  // The screen, and the sample wipe's call: sha256 of the code alone (no comments, any layout). A change to how an account is deleted,
  // or to a word of it, changes one of these or the deletion's words: do that in a pull request that means to.

  it("the screen is the one pinned, taking what is drawn beside it as children", () => {
    const now = source(DELETE);
    // the three places children go, each once
    expect(now.match(/\{ children \}: \{ children\?: ReactNode \}/g)).toHaveLength(1);
    expect(now.match(/type ReactNode, /g)).toHaveLength(1);
    expect(now.match(/\{children\}/g)).toHaveLength(1);
    expect(code(DELETE).match(/\bchildren\b/g)).toHaveLength(3);
    const without = now.replace("{ children }: { children?: ReactNode }", "").replace("type ReactNode, ", "").replace("{children}", "");
    expect(digest(flat(without))).toBe(SCREEN_PINNED);
  });

  it("what is drawn beside it sits between who receives what you write and the hold, and is handed nothing of the screen's", () => {
    const now = flat(source(DELETE));
    expect(now).toContain([AI_ROW, `<GroupTitle> <Trans>Delete account</Trans> </GroupTitle>`].join(" "));
    // the rows are given no way to the hold, the call or the screen's state: they are an element, made before the screen draws
    expect(code(PAGE)).toMatch(/<DeleteAccountScreen>\{rows\}<\/DeleteAccountScreen>/);
    expect(code(PAGE)).not.toMatch(/wipePod|deleteMe|endSession|leaveApp|useOnboarding|\.\/wipe|\.\.\/wipe/);
    expect(naming(/<DeleteAccountScreen\b/)).toEqual([PAGE]);
  });

  it("its hold asks the deletion, and its words are the deletion's own", () => {
    const now = flat(source(DELETE));
    for (const words of [
      /<SettingsPage title=\{t`Data controls`\}>/,
      /const \{ snapshot, ask, cancel \} = useDeletion\(useSession\(\(s\) => s\.deletion\)\);/,
      /lastWordsTogether\(DELETION_WORDS\.about\)/,
      /<HoldToConfirm label=\{DELETION_WORDS\.hold\} action=\{DELETION_WORDS\.holdAction\} hint=\{DELETION_WORDS\.holdHint\} onConfirm=\{\(\) => void remove\(\)\} \/>/,
      /const asked = await ask\(first\);/,
      /const kept = await cancel\(\);/,
    ]) {
      expect(now, String(words)).toMatch(words);
    }
    // one hold on the screen, and no call of its own: signing, sending and signing out are the deletion's
    expect(now.match(/<HoldToConfirm\b/g)).toHaveLength(1);
    expect(code(DELETE)).not.toMatch(/wipePod|deleteMe|endSession|leaveApp|useOnboarding|\.\/wipe|\bfetch\(|\bapi\./);
    const words = source("core/deletion/words.ts");
    expect(words).toContain("return t`Hold to delete your account`;");
    expect(words).toContain("return t`Delete your account`;");
  });

  it("the sample wipe's call is the one that shipped, made by the designed page alone", () => {
    const wipe = flat(source(`${SETTINGS}/wipe.ts`));
    const call = wipe.slice(wipe.indexOf("export function wipePod()"), wipe.indexOf("function wipeSamples()"));
    expect(digest(call)).toBe(CALL_BEFORE);
    expect(call).toContain("if (MOCK) return wipeSamples(); return deleteAccount();");
    expect(naming(/\bwipePod\b/).sort()).toEqual([DESIGNED, `${SETTINGS}/wipe.ts`].sort());
  });

  it("AI & your data still leads back to it by the same address", () => {
    const ai = code(`${SETTINGS}/AiDataScreen.tsx`);
    expect(ai).toContain('href={"/settings/data" as Href}');
    expect(ai).toContain('onPress={() => router.dismissTo("/settings/data" as Href)}');
  });
});
