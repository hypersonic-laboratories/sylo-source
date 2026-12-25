import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The designed routine card and Tasks' Routines section draw from one interface, which a signed-in build fills from the routines core and the
// sample-data build from its samples. These hold the line between the two in the app's source: what a signed-in person sees reads no sample
// store and never asks which build it is in, the samples are chosen in one place, and the plain stand-ins are gone.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");

/** An import of a sample store, or a look at the sample-data switch. */
const SAMPLE = /from "(?:\.\/sample|@\/mock[^"]*|@\/features\/things\/store|@\/features\/mepedia\/store|@\/features\/sylo\/routines)"|\bMOCK\b/;

/** The designed card and list, and what feeds them for a signed-in person. */
const DESIGNED = [
  "features/routines/RoutineCard.tsx",
  "features/routines/RoutineDock.tsx",
  "features/routines/RoutineSheet.tsx",
  "features/routines/RoutinesList.tsx",
  "features/routines/Terms.tsx",
  "features/routines/live.ts",
  "features/routines/model.ts",
  "features/routines/RoutineHub.tsx",
  "features/routines/edit.ts",
  "features/routines/facts.ts",
  "features/things/RoutinesSection.tsx",
];

describe("the routine screens", () => {
  it.each(DESIGNED)("%s reads no sample store and never asks which build it is in", (file) => {
    expect(source(file)).not.toMatch(SAMPLE);
  });

  it("chooses the samples in one place, by the switch no shipped app can turn on", () => {
    const picker = source("features/routines/source.ts");
    for (const file of ["features/routines/source.ts", "features/routines/facts-source.ts"]) {
      expect(source(file), file).toContain('const sample = __DEV__ && MOCK ? (require("./sample") as typeof import("./sample")) : undefined;');
    }
    expect(picker).toContain("export const useRoutineCardsSource: () => RoutineCardsSource = sample?.useSampleCards ?? useLiveCards;");
    expect(picker).toContain("export const useRoutinesSource: (now: number, name: string) => RoutinesSource = sample?.useSampleRoutines ?? useLiveRoutines;");
    expect(source("features/routines/facts-source.ts")).toContain(
      "export const useRoutineFacts: (routine: string, ranNow?: number) => RoutineFacts = sample?.useSampleFacts ?? useLiveFacts;",
    );
    expect(source("api/config.ts")).toContain('export const MOCK: boolean = __DEV__ && process.env.EXPO_PUBLIC_SYLO_MOCK === "1";');
  });

  it("answers a card and changes a routine only through the routines core's hooks", () => {
    const live = source("features/routines/live.ts");
    expect(live).toContain("useRoutineCards(chat, core)");
    expect(live).toContain("useRoutines(chat, core)");
    for (const file of DESIGNED) {
      expect(source(file), file).not.toMatch(/signRoutine|declineRoutine|pauseRoutine|renewRoutine|routine-device|routines-core/);
    }
  });

  it("keeps until when a card waits small and centred under its answers, and nothing of the card scrolls inside it", () => {
    const card = source("features/routines/RoutineCard.tsx");
    const answers = card.slice(card.indexOf("styles.answers, KEEP_WORDS"), card.indexOf("</CardShell>"));
    expect(answers).toContain("<HonestLine glyph={CLOCK} text={face.waits} />");
    // whole: every row shows, the conversation scrolls past it
    expect(card).not.toMatch(/ScrollView|More below/);
  });

  it("hands the card its answers only through the dock's rest, which every shift of the cards starts", () => {
    const dock = source("features/routines/RoutineDock.tsx");
    // each answer goes through the rest, for the card as it is drawn in that slot
    expect(dock).toContain("const drawn = drawnRoutine(entry.card);");
    expect(dock).toMatch(/onSign=\{restedAnswer\(rest, drawn, Date\.now, sign\)\}/);
    expect(dock).toMatch(/onDecline=\{restedAnswer\(rest, drawn, Date\.now, decline\)\}/);
    expect(source("features/routines/model.ts")).toMatch(/if \(rest\.takes\(drawn, clock\(\)\)\) \{\s*answer\(cardId, reading\);\s*\}/);
    // the rest starts when the cards move, and when what a waiting card says first shows or changes
    expect(dock).toMatch(/onSize=\{\(\) => rest\.moved\(Date\.now\(\)\)\}/);
    expect(dock).toMatch(/const waiting = drawnRoutines\(entries\);\s*const reads = [^\n]*\n\s*useEffect\(\(\) => \{\s*rest\.drew\(waiting, Date\.now\(\)\);/);
    expect(dock).toContain("}, [rest, reads]);");
    // no other way to an answer from the dock
    expect(dock.match(/\bsign\b/g)).toHaveLength(2);
    expect(dock.match(/\bdecline\b/g)).toHaveLength(2);
  });

  it("signs only from a face that can be signed, with that face's reading, and gives a card that changed the no alone", () => {
    const card = source("features/routines/RoutineCard.tsx");
    // one way to a signature on the card: the Sign of a face that takes one, pressed with the reading that face was drawn with
    expect(card.match(/onSign\(/g)).toHaveLength(1);
    expect(card).toContain("onSign(face.cardId, face.reading)");
    expect(card).toMatch(
      /\{face\.canAnswer && face\.canSign \? \(\s*\/\/[^\n]*\n\s*<View style=\{\[styles\.pair, stacked \? styles\.pairStacked : null\]\}>\s*<View style=\{stacked \? null : styles\.half\}>\s*<Button\s*size="card"\s*label=\{face\.signLabel\}/,
    );
    // a card that changed draws none of the routine's words, and one answer: Not now
    expect(card).toMatch(
      /\{face\.changed \? \(\s*\/\/[^\n]*\n\s*<Note glyph=\{PROBLEM\} text=\{face\.changed\} tone="secondary" \/>\s*\) : \(\s*<>[\s\S]{0,900}?<Terms/,
    );
    expect(card).toMatch(
      /\{face\.canAnswer && !face\.canSign \? \(\s*\/\/[^\n]*\n\s*<View style=\{styles\.actions\}>\s*<Button\s*variant="secondary"\s*size="card"\s*label=\{t`Not now`\}/,
    );
    expect(card.match(/label=\{face\.signLabel\}/g)).toHaveLength(1);
    // the answers are pinned below the scrolling rows and one press on the yes signs: no press that only scrolls, no yes disabled by how far the rows were read.
    // What it signs is named in one line beside the answers (every grant, or the count of those left out), so nothing needs to be scrolled to first.
    expect(card).toContain('disabled={face.busy === "decline"}');
    expect(card).not.toContain("!readAll");
    expect(card).toContain("onPress={() => onSign(");
    for (const gone of ["showsRest", "yesShowsRest", "restOffset", "reachedEnd", "scrollTo("]) {
      expect(card).not.toContain(gone);
    }
    // every grant the yes signs is a row of the card, whole and above the answers: what it reads and what it may do (no summary line beside them)
    expect(card).toContain("{ label: t`Reads`, lines: face.reads }");
    expect(card).toMatch(/\{ label: t`May`, lines: face\.allow\.lines \}/);
    expect(card.indexOf("<Terms rows={rows} />")).toBeGreaterThan(0);
    expect(card.indexOf("styles.answers")).toBeGreaterThan(card.indexOf("<Terms rows={rows} />"));
    expect(card).toContain('disabled={face.busy === "sign"}');
    // and the dock says it when a waiting card changes, by the one rule for what it says
    expect(source("features/routines/RoutineDock.tsx")).toContain("const lines = dockSays(known.current, entries, name, canAnswer);");
    // the dock hands the press on with what the card gave it, and the live source hands it to the routines core's hook untouched
    expect(source("features/routines/model.ts")).toContain("): (cardId: string, reading?: string) => void {");
    expect(source("features/routines/live.ts")).toContain("const canAnswer = core !== undefined;");
    expect(source("features/routines/live.ts")).toContain(
      "return useMemo(() => ({ cards, receipts, canAnswer, sign, decline }), [cards, receipts, canAnswer, sign, decline]);",
    );
  });

  it("draws the stop question and a routine's controls from the one rule that says which shows", () => {
    const sheet = source("features/routines/RoutineSheet.tsx");
    expect(sheet).toContain("const foot = detailFoot(detail, asking);");
    expect(sheet).toContain('{foot === "question" ? (');
    expect(sheet).toContain(') : foot === "controls" ? (');
    expect(sheet.match(/<HoldToConfirm/g)).toHaveLength(1);
    // the list only opens the sheet: nothing in it stops, pauses or resumes a routine
    expect(source("features/routines/RoutinesList.tsx")).not.toMatch(/HoldToConfirm|onStop|onPause|onResume/);
  });

  it("shows the designed card where the plain strip was, behind its switch", () => {
    const chat = source("app/(app)/chat/index.tsx");
    // at the conversation's end with the other asks, the conversation following them as they grow
    expect(source("features/chat/asks/ChatAsks.tsx")).toContain("{RELEASE.chat.routineCards ? <RoutineDock name={name} onGrow={onGrow} /> : null}");
    expect(chat).toContain("<ChatAsks name={name} onGrow={followDock} />");
    expect(chat).not.toContain("core/routines/routine-cards");
    expect(existsSync(join(APP, "core/routines/routine-cards.tsx"))).toBe(false);
  });

  it("has retired the plain list: its route only redirects to Tasks, and Settings has no row for it", () => {
    const route = source("screens/settings/routines.tsx");
    expect(route).toContain("<Redirect");
    expect(route).toContain("/things");
    expect(route).not.toContain("RoutinesPanel");
    expect(source("features/settings/SettingsScreen.tsx")).not.toContain("/settings/routines");
    expect(existsSync(join(APP, "core/routines/routines-panel.tsx"))).toBe(false);
  });

  // At 200% text the "next" column of a routine row took the width its title needed and left a one-word-a-line column.
  it("puts a routine's next time under its title at big text, not beside it", () => {
    const list = source("features/routines/RoutinesList.tsx");
    expect(list).toMatch(/const stacked = fontScale > STACK_AT/u);
    expect(list).toMatch(/\{stacked \? null : <View style=\{styles\.next\}>/u);
  });

  it("keeps the routine page's own edits off a screen that moves: its fields reveal themselves above the keyboard, and a link out returns to it", () => {
    expect(source("ui/Field.tsx")).toContain("RevealFocused");
    expect(source("ui/DetailSheet.tsx")).toContain("RevealFocused.Provider");
    // any input in a sheet, not only a Field: the keyboard showing, and a touch in the sheet, show the focused one
    expect(source("ui/DetailSheet.tsx")).toMatch(/Keyboard\.addListener\(event, reveal\)/u);
    // biome-ignore lint/security/noSecrets: a prop of the source being read
    expect(source("ui/DetailSheet.tsx")).toContain("onTouchEndCapture={reveal}");
    // the page's Back is the stack's: the Unlock Log takes no `from` of its own
    // biome-ignore lint/security/noSecrets: the source being read
    expect(source("features/routines/RoutineSheet.tsx")).toContain('openSettingsPage("unlock-log")');
    expect(source("features/unlock-log/UnlockLogScreen.tsx")).not.toMatch(/from === "routine"|useLocalSearchParams/u);
  });
});
