import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// The Unlock Log screen draws from one interface, which a signed-in build fills from the log's core and the sample-data build from its
// sample. These hold a few lines in the app's source: what a signed-in person sees reads no sample and never asks which build it is in,
// the log is read only through the core's hook, every sentence on the screen is the core's or sits in the screen's one file of words, a
// suspect entry's reasons are never behind a press, nothing of the log leaves the screen, and the plain list is gone.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const FEATURE = join(APP, "features/unlock-log");
const source = (path: string): string => readFileSync(join(APP, path), "utf8");

/** The designed screen and what feeds it for a signed-in person. */
const DESIGNED = ["UnlockLogScreen.tsx", "copy.ts", "live.ts", "model.ts"];

/** Every string a file holds that isn't an import's path: plain and template literals (their fixed parts) and the text between JSX tags. */
function strings(path: string): string[] {
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      return;
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isJsxText(node)) {
      found.push(node.text);
    }
    if (ts.isTemplateExpression(node)) {
      found.push(node.head.text, ...node.templateSpans.map((span) => span.literal.text));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Two words side by side: a sentence, or part of one, that someone reads. */
const isProse = (text: string): boolean => /[A-Za-z]{2,}\s+[A-Za-z]{2,}/.test(text);

describe("the Unlock Log screen", () => {
  it("is these files and no others", () => {
    expect(readdirSync(FEATURE).sort()).toEqual([
      "UnlockLogScreen.tsx",
      "copy.ts",
      "live.test.ts",
      "live.ts",
      "model.test.ts",
      "model.ts",
      "sample-log.ts",
      "sample.ts",
      "source.ts",
    ]);
  });

  it.each(DESIGNED)("%s reads no sample and never asks which build it is in", (file) => {
    expect(source(`features/unlock-log/${file}`)).not.toMatch(/from "\.\/sample(?:-log)?"|@\/mock|\bMOCK\b|EXPO_PUBLIC/);
  });

  it("chooses the sample in one place, by the switch no shipped app can turn on", () => {
    const picker = source("features/unlock-log/source.ts");
    expect(picker).toContain('const sample = __DEV__ && MOCK ? (require("./sample") as typeof import("./sample")) : undefined;');
    expect(picker).toContain("export const useUnlockLogSource: () => UnlockLogSource = sample?.useSampleUnlockLog ?? useLiveUnlockLog;");
    expect(source("api/config.ts")).toContain('export const MOCK: boolean = __DEV__ && process.env.EXPO_PUBLIC_SYLO_MOCK === "1";');
    // only the picker and the screen that calls it know of the source at all
    expect(source("features/unlock-log/UnlockLogScreen.tsx")).toContain("const source = useUnlockLogSource();");
  });

  it("reads the log only through the core's hook, and reads again only through the core", () => {
    const live = source("features/unlock-log/live.ts");
    expect(live).toContain("const core = useSession((s) => s.unlockLog);");
    expect(live).toContain("const log = useUnlockLog(core);");
    expect(live).toContain("return useMemo(() => ({ log, refresh: log.refresh, setAside: log.setAside }), [log]);");
    for (const file of DESIGNED) {
      const text = source(`features/unlock-log/${file}`);
      // nothing opens, verifies, fetches or keeps anything itself: types of the core's are all it takes from those modules
      expect(text, file).not.toMatch(/core-reader|unlock-log\/keeper|unlock-log\/backend|\bfetch\(|new UnlockLogCore|verify\(|\.open\(/);
      for (const line of text.split("\n").filter((each) => /from ".*unlock-log\/(entries|unlock-log-core|receipts)"/.test(each))) {
        expect(line, file).toMatch(/^import type /);
      }
    }
  });

  it.each(["UnlockLogScreen.tsx", "live.ts", "model.ts", "source.ts"])("%s holds no sentence of its own: what isn't the core's is in copy.ts", (file) => {
    expect(strings(join(FEATURE, file)).filter(isProse)).toEqual([]);
  });

  it.each(["UnlockLogScreen.tsx", "live.ts", "model.ts", "source.ts"])("%s holds no word of its own either: one word can be a claim", (file) => {
    // "Verified" or "Checked" beside a glyph is one word, which the test of sentences above doesn't see
    const held = strings(join(FEATURE, file));
    expect(held.filter((text) => /\b[A-Z][a-z]+/.test(text))).toEqual([]);
    // nor a claim in small letters, as a label might hold
    expect(held.filter((text) => /\b(verif\w*|secure\w*|safe\w*|trust\w*|genuine|authentic\w*|proven|guarantee\w*)\b/i.test(text))).toEqual([]);
    // and nothing is written between tags: every word drawn is a value from the view, the core's words or copy.ts
    const page = ts.createSourceFile(file, readFileSync(join(FEATURE, file), "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const written: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isJsxText(node) && node.text.trim() !== "") {
        written.push(node.text.trim());
      }
      ts.forEachChild(node, visit);
    };
    visit(page);
    expect(written).toEqual([]);
  });

  it("takes its sentences about the log from the core's words", () => {
    const model = source("features/unlock-log/model.ts");
    expect(model).toContain(
      'import { checkParts, checkWords, deviceWords, entryWords, failureWords, forkWords, hourStyle, LOG_WORDS, scopeWord } from "../../core/unlock-log/words";',
    );
    expect(model).toContain("const words = entryWords(entry);");
    // the row's words are the core's members, as they are
    expect(model).toMatch(/what: words\.what,\s*who: words\.who,\s*when: words\.when,/);
    expect(model).toContain("suspect: words.suspect,");
    // no sentence of the screen's own says how a check came out: every line of the checks is the core's
    const copy = strings(join(FEATURE, "copy.ts")).filter((text) => /\b(checks?|checked|verif\w*|signed|suspect|link up|compared|match\w*)\b/i.test(text));
    expect(copy).toEqual(["This device's checks", "Shows what was checked, in full", "Signed by", "Checked to", "Matched before"]);
    expect(model).toContain("return checkParts(checks).map((said): CheckLine => {");
  });

  it("never puts a suspect entry's reasons, or any of an entry's words, behind a press or a clip", () => {
    const screen = source("features/unlock-log/UnlockLogScreen.tsx");
    const entry = screen.slice(screen.indexOf("function Entry("), screen.indexOf("function Chevron("));
    const alwaysShown = entry.slice(0, entry.indexOf("{open ? ("));
    // what happened, who, the detail and every reason are drawn whether or not the entry is open
    for (const part of ["{row.what}", "{row.who}", "{row.detail}", "{LOG_WORDS.suspect}", "{row.suspect.map((reason) => ("]) {
      expect(alwaysShown, part).toContain(part);
    }
    // and what decides whether each is drawn is the entry alone, never whether it is open
    expect([...alwaysShown.matchAll(/^\s*\{([^{}\n]+) \? \($/gm)].map((match) => match[1])).toEqual([
      "row.detail",
      'row.check && row.check !== "plain"',
      "row.suspect.length > 0",
    ]);
    // a suspect entry is tinted, carries the warning glyph and says so: three marks, none of them alone
    expect(entry).toContain('const isFlagged = row.standing === "suspect" || row.standing === "failed";');
    expect(entry).toContain("isFlagged ? { backgroundColor: colors.status.dangerSubtle } : null");
    expect(entry).toContain("name={isFlagged ? WARN : ENTRY_GLYPH[row.glyph]}");
    for (const file of DESIGNED) {
      expect(source(`features/unlock-log/${file}`), file).not.toMatch(/numberOfLines|ellipsizeMode|textOverflow/);
    }
  });

  it("draws a tick and a green only for a standing the view calls good, and a problem with its glyph, its red and its words", () => {
    const screen = source("features/unlock-log/UnlockLogScreen.tsx");
    const cases = (from: RegExp, to: RegExp): string[][] => {
      const body = screen.slice(screen.search(from), screen.search(to));
      return [...body.matchAll(/(?:case "(\w+)"|(default)):\s*return ([\w.]+);/g)].map((found) => [found[1] ?? found[2] ?? "", found[3] ?? ""]);
    };
    // the view decides each standing from the core's states (model.ts, held by the tests beside it); this is all that draws one
    expect(cases(/function toneGlyph\(/, /function useToneTint\(/)).toEqual([
      ["good", "TICK"],
      ["waiting", "CLOCK"],
      ["caution", "LOOK"],
      ["problem", "WARN"],
      ["default", "INFO"],
    ]);
    expect(cases(/function useToneTint\(/, /function CheckLineRow\(/)).toEqual([
      ["good", "colors.status.successText"],
      ["caution", "colors.status.warningText"],
      ["problem", "colors.status.dangerText"],
      ["default", "colors.text.secondary"],
    ]);
    // the tick and the green are drawn nowhere else
    expect(screen).toMatch(/const TICK: Glyph = \{ ios: "checkmark\.circle\.fill", android: "check_circle", web: "check_circle" \};/);
    expect(screen.match(/\bTICK\b/g)).toHaveLength(2);
    expect(screen.match(/successText|checkmark|check_circle/g)).toHaveLength(4);
    // a failed check: its line in a red band, in red words, beside the warning glyph
    const line = screen.slice(screen.search(/function CheckLineRow\(/), screen.search(/function FirstLineGlyph\(/));
    expect(line).toContain('line.tone === "problem" && [styles.lineProblem, { backgroundColor: colors.status.dangerSubtle }]');
    expect(line).toMatch(/name=\{toneGlyph\(line\.tone\)\} tint=\{tint\}/);
    expect(line).toContain('color={line.tone === "problem" ? "danger" : "primary"}');
    // a receipt that doesn't check out: red words beside its glyph
    expect(screen).toMatch(/<FirstLineGlyph name=\{toneGlyph\(row\.check\)\} tint=\{checkTint\}/);
    expect(screen).toContain('const checkTint = useToneTint(row.check ?? "plain");');
    expect(screen).toContain('color={row.check === "problem" ? "danger" : "secondary"}');
    // a suspect entry waiting behind the count: the count is red, with the warning glyph, and says so (the view's words)
    expect(screen).toContain('const heldProblem = held?.tone === "problem";');
    expect(screen).toContain("{held && heldProblem ? <FirstLineGlyph name={WARN} tint={colors.status.dangerText}");
    expect(screen).toContain('color={held ? (heldProblem ? "danger" : "primary") : "secondary"}');
    expect(screen).toContain('{held ? held.text : isAsking ? LOG_WORDS.reading : (view.lastRead ?? "")}');
  });

  it("tells a screen reader of a problem as it appears, and gives it the days as headings and every line of a field", () => {
    const screen = source("features/unlock-log/UnlockLogScreen.tsx");
    // the suspect count and every failed check, said at once wherever the reader's focus is
    expect(screen).toContain(
      'const problem = [summary.suspectsLine, ...summary.lines.filter((line) => line.tone === "problem").map((line) => line.text)].filter(Boolean).join(" ");',
    );
    expect(screen).toMatch(/useEffect\(\(\) => \{\s*announce\(problem, \{ assertive: true, shownIn: "live-region" \}\);\s*\}, \[problem\]\);/);
    expect(screen).toMatch(/<Text style=\{styles\.offscreen\} accessibilityLiveRegion="assertive" aria-live="assertive">\s*\{problem\}\s*<\/Text>/);
    // iOS reads no live region: entries that arrived and a read that didn't reach the backend are said as they appear too
    expect(screen).toMatch(/useEffect\(\(\) => \{\s*announce\(waiting, \{ shownIn: "live-region" \}\);\s*\}, \[waiting\]\);/);
    expect(screen).toMatch(
      /const \{ unreachable \} = view;\s*useEffect\(\(\) => \{\s*announce\(unreachable, \{ shownIn: "live-region" \}\);\s*\}, \[unreachable\]\);/,
    );
    // the checks and each day are headings
    expect(screen).toMatch(/<GroupTitle>\{COPY\.checks\}<\/GroupTitle>/);
    expect(screen).toMatch(/<GroupTitle>\{day\.title\}<\/GroupTitle>/);
    expect(source("features/settings/parts.tsx")).toMatch(/export function GroupTitle\([^)]*\) \{\s*return \(\s*<Text [^>]*accessibilityRole="header"/);
    // a folded field is still read whole
    expect(screen).toContain('const factLines = fact.lines.join("; ");');
    expect(screen).toMatch(/accessibilityLabel=\{fact\.note \? t`\$\{factLabel\}: \$\{factLines\}\. \$\{factNote\}` : t`\$\{factLabel\}: \$\{factLines\}`\}/);
  });

  it("says a read didn't reach the backend above everything that read left, the checks included", () => {
    const screen = source("features/unlock-log/UnlockLogScreen.tsx");
    const checks = screen.slice(screen.indexOf("function Checks("), screen.indexOf("function toneGlyph("));
    const at = (part: string): number => {
      expect(checks, part).toContain(part);
      return checks.indexOf(part);
    };
    // the core's sentence ends "What's below is from the last read.": the suspect count and the checks' ticks are from that read too, and
    // a log that failed its check has no entry below to mean
    expect(at("{view.unreachable ? (")).toBeLessThan(at("{summary.suspectsLine ? ("));
    expect(at("{summary.suspectsLine ? (")).toBeLessThan(at("{summary.lines.map((line) => ("));
    expect(checks.match(/\{view\.unreachable\}/g)).toHaveLength(1);
  });

  it("rests a press on a row after the rows move, and turns the pull's spinner only for a pull", () => {
    const screen = source("features/unlock-log/UnlockLogScreen.tsx");
    // the rest is the shared one (features/chat/cards/rest.ts), for the card above the rows resizing and for the rows themselves moving
    expect(screen).toContain('import { takesPress } from "@/features/chat/cards/rest";');
    expect(screen).toContain("if (!takesPress(movedAt.current, now) || !takesPress(screen.listMovedAt, now)) return;");
    expect(source("features/unlock-log/live.ts")).toContain('import { takesPress } from "../chat/cards/rest";');
    // a phone moves the whole page down to show a spinner that is turned for it: "Read again" must not do that under the finger
    expect(screen).toContain('<RefreshControl refreshing={screen.isPulling} onRefresh={() => void screen.ask("pull")}');
    expect(screen).not.toMatch(/refreshing=\{screen\.isAsking\}/);
  });

  it("sends nothing of the log to a console, a report, analytics or an address", () => {
    for (const file of [...DESIGNED, "source.ts", "sample.ts", "sample-log.ts"]) {
      expect(source(`features/unlock-log/${file}`), file).not.toMatch(
        /console\.|captureException|captureMessage|reportError|diagnostics|analytics|track\(|router\.|Linking|href=|setParams|localStorage|AsyncStorage|mmkv/i,
      );
    }
  });

  it("is the page at Settings, Unlock Log, in both builds, and the plain list is gone", () => {
    expect(existsSync(join(APP, "core/unlock-log/unlock-log-screen.tsx"))).toBe(false);
    const route = source("screens/settings/unlock-log.tsx");
    expect(route).toContain('import { UnlockLogScreen } from "@/features/unlock-log/UnlockLogScreen";');
    expect(route).toContain("return <UnlockLogScreen />;");
    expect(route).not.toMatch(/core\/theme|core\/ui|UnlockLogPanel/);
    expect(source("screens/settings/_layout.tsx")).toContain('<Stack.Screen name="unlock-log" options={{ title: t`Unlock Log` }} />');
    // the row is hidden only by the release switch: the sample-data build has the page too, on its sample
    const settings = source("features/settings/SettingsScreen.tsx");
    expect(settings).toMatch(/function UnlockLogRow\(\) \{\s*(?:const \{ t \} = useLingui\(\);\s*)?if \(!RELEASE\.settings\.unlockLog\) return null;/);
    expect(settings.match(/<UnlockLogRow \/>/g)).toHaveLength(2);
    expect(source("release.ts")).toMatch(/unlockLog: true,/);
  });

  it("is linked from a signed routine's detail only where the build has the page, and never from an entry", () => {
    const sheet = source("features/routines/RoutineSheet.tsx");
    // it opens through the one door into a Settings page, which leaves the routine page under it: Back from the log returns to the routine
    expect(sheet).toContain('onUnlockLog={RELEASE.settings.unlockLog ? () => openSettingsPage("unlock-log") : undefined}');
    expect(sheet).toMatch(/signed === "" \? null : onUnlockLog \? \(/);
    // the routine card's own words are the core's, untouched
    expect(source("features/routines/RoutineCard.tsx")).not.toMatch(/unlock-log|onUnlockLog/);
  });
});
