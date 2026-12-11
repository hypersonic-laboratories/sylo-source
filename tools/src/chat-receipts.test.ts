import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Chat's receipts for what your Sylo noted, changed or forgot draw from one interface: a signed-in build fills it from the chat's own
// connection, the sample-data build from the sample chat. These hold the line in the app's source: a build with a backend reaches no
// sample and no stand-in, a receipt's ops go through the chat's connection and the notes' one shelf of put-backs and nowhere else, the
// words before a change are read in one file and put on no row, no word of a note goes to a log or a store on the device, a press counts
// only after a rest, and the switch is on for the live receipts alone.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");
const NOTED = "features/chat/noted";

/** An import of a sample store or a stand-in, or a look at the sample-data switch. */
const SAMPLE = /from "(?:\.\/pretend-chat|\.\/dev-receipts|[^"]*\/pretend|[^"]*\/dev-notes|@\/mock[^"]*|@\/features\/mepedia\/store)"|\bMOCK\b/;

/**
 * Everything a signed-in build's receipts are made of: the holder, its link, what a row carries, the words, who or what a note is about,
 * the picker and the capsule.
 */
const LIVE = [
  `${NOTED}/live.ts`,
  `${NOTED}/live-link.ts`,
  `${NOTED}/receipt.ts`,
  `${NOTED}/words.ts`,
  `${NOTED}/subjects.ts`,
  `${NOTED}/person-name.ts`,
  `${NOTED}/use-receipts.ts`,
  `${NOTED}/grown.ts`,
  `${NOTED}/page-receipts.ts`,
  `${NOTED}/detail-receipts.ts`,
  `${NOTED}/detail-receipts-link.ts`,
  `${NOTED}/detail-words.ts`,
  `${NOTED}/page-receipts-link.ts`,
  `${NOTED}/page-words.ts`,
  `${NOTED}/todo-receipts.ts`,
  `${NOTED}/todo-receipts-link.ts`,
  `${NOTED}/todo-words.ts`,
  "features/chat/KeptCapsule.tsx",
];

/** The sample chat's own receipt, and the stand-ins: the sample-data build's and the tests' alone. */
const SAMPLES = ["sample.ts"];
const STAND_INS = ["pretend-chat.ts", "dev-receipts.ts"];

describe("Chat's receipts", () => {
  it("accounts for every file beside the holder: each is the signed-in build's, the sample chat's, a stand-in or a test", () => {
    const files = readdirSync(join(APP, NOTED)).filter((file) => !file.endsWith(".test.ts"));
    expect(files.sort()).toEqual(
      [...LIVE.filter((file) => file.startsWith(NOTED)).map((file) => file.slice(NOTED.length + 1)), ...SAMPLES, ...STAND_INS].sort(),
    );
  });

  it.each(LIVE)("%s reads no sample store, no stand-in, and never asks which build it is in", (file) => {
    expect(source(file)).not.toMatch(SAMPLE);
    expect(source(file)).not.toMatch(/PretendSylo|PretendChat|standInReceipts|playScenario|useMepedia\b/);
  });

  it("stands a pretend session up only in the sample-data build, and never beside a real one", () => {
    const dev = source(`${NOTED}/dev-receipts.ts`);
    expect(dev).toContain("if (!__DEV__ || !MOCK || standing || useSession.getState().chat !== undefined) return;");
    expect(source("api/config.ts")).toContain('export const MOCK: boolean = __DEV__ && process.env.EXPO_PUBLIC_SYLO_MOCK === "1";');
    // reached only as a dev state of the chat
    expect(source("features/chat/dev/noted.ts")).toContain('import { RECEIPTS_DEV_STATES, standInReceipts } from "../noted/dev-receipts";');
    expect(source("features/mepedia/noted/use-noted.ts")).toMatch(
      /export function setDevSource\(state: string, source: MepediaSource\): void \{\s*if \(!MOCK\) return;/,
    );
  });

  it("speaks the minor that carries subjects in the dev states, so each receipt shows its chips, and reads the list where a state says so", () => {
    const dev = source(`${NOTED}/dev-receipts.ts`);
    // below it the pretend Sylo sends no `about`, and every chip would quietly go (review)
    expect(dev).toMatch(
      /new PretendSylo\(\{[^}]*\bminor:\s+which === "noted-replayed"\s+\? RECEIPTS_MINOR\s+: which === "details"\s+\? DETAILS_MINOR\s+: which === "todos" \|\| which === "todos-replayed"\s+\? RECEIPTS_MINOR\s+: which === "noted-page"\s+\? PAGE_RECEIPTS_MINOR\s+: which === "noted-sensitive"\s+\? SOURCES_MINOR\s+: NOTE_SUBJECTS_MINOR,/,
    );
    // the shared forgetting needs the list read, as after a look at Mepedia: without it no chip of a forgotten note opens
    expect(dev).toContain('if (which === "noted-forgot-shared") liveNoted.subscribe(() => undefined);');
  });

  it("links the holder to the session's chat, on the notes' own put-backs, and the mirror places what it holds", () => {
    const link = source(`${NOTED}/live-link.ts`);
    // made on the notes' own put-backs, and on the app's one live holder of the person's setting, for whether "Remembered" shows
    expect(link).toMatch(/export const liveReceipts = new LiveReceipts\(\{\s*newId,\s*putBacks: liveNoted\.putBacks,\s*keeping: liveKeeping,/);
    expect(link).toContain('import { liveKeeping } from "@/features/mepedia/keeping/live-link";');
    expect(link).toMatch(
      /export function linkReceipts\(chat: ReceiptsLink\): \(\) => void \{\s*liveReceipts\.link\(chat\);\s*return \(\) => liveReceipts\.unlink\(chat\);\s*\}/,
    );
    expect(source("session/owner.ts")).toContain("useEffect(() => (chat ? linkReceipts(chat) : undefined), [chat]);");
    // and a sign-out lets go of what it holds at once, with the chat, before the stores are cleared
    expect(source("auth/endSession.ts")).toMatch(/endLive\(\);\s*\/\/[^\n]*\n\s*liveReceipts\.unlink\(\);/);
    const mirror = source("features/chat/link.ts");
    expect(mirror).toContain(
      "const placed = RELEASE.chat.memoryReceipts && liveReceipts.isLinkedTo(live.chat) ? liveReceipts.place(snapshot, now) : NOTHING_PLACED;",
    );
    expect(mirror).toContain("threadItems(snapshot, live.memo, now, live.thread, placed, paged, paced.heldThreads.has(live.thread), detailed, todoed, chats);");
    // the to-do and reminder cards the server saved show whatever the memory receipts' switch says
    expect(mirror).toContain("const todoed = liveTodoReceipts.isLinkedTo(live.chat) ? liveTodoReceipts.place(snapshot) : NO_TODO_RECEIPTS;");
    expect(mirror).toContain("const unhear = liveReceipts.subscribe(mirror);");
    // what it says aloud of them is the teller's to remember, by the chat on screen, with no word of a note; and it forgets with the
    // chat: as one is linked, as that link ends, and when the mirror finds the chat let go (a sign-out)
    expect(mirror).toContain("const teller = newTeller(say);");
    expect(mirror).toContain("teller.look(live.thread, receiptsShown(items), usePresence.getState().snapshot.agentName);");
    expect(mirror).toMatch(/reacted = null;\s*teller\.forget\(\);/);
    expect(mirror).toMatch(/detach\(\);\s*teller\.forget\(\);\s*\};/);
    expect(mirror).toMatch(/if \(!live\) \{\s*\/\/[^\n]*\n\s*teller\.forget\(\);\s*return;\s*\}/);
    expect(mirror).not.toMatch(/tellReceipts|ToldReceipts|NotedReceipt/);
  });

  it("changes a note through the chat's own connection, and puts one back through the notes' shelf alone", () => {
    const live = source(`${NOTED}/live.ts`);
    const imports = [...live.matchAll(/^import [^;]*? from "([^"]+)";/gms)].map((found) => found[1]);
    // the protocol's own placing of a turn's change (client protocol, rule 173) and its note frame's schema, to read a card told again (rule 862),
    // are what it takes from outside the app
    // and the one reading of a note's owner for an account with no name held ("Your locker ..."), which is words alone
    expect(imports).toEqual([
      "@sylo/mepedia/names",
      "@sylo/protocol/client/frames",
      "@sylo/protocol/client/turns",
      "@/core/chat/store",
      "@/features/mepedia/noted/source",
      "../../mepedia/noted/live",
      "../thread-map",
      "./receipt",
      "./subjects",
    ]);
    expect(live).toContain('import { type HeldMessage, replyOf } from "@sylo/protocol/client/turns";');
    // of the core it takes types alone: it holds no chat it wasn't handed
    expect(live).toContain('import type { ChatSnapshot, ChatStore, NoteEvent, ReceiptEvent } from "@/core/chat/store";');
    expect(live).not.toMatch(/fetch\(|useSession|XMLHttpRequest|WebSocket/);
    expect(live.match(/chat\.removeNotes\(/g)).toHaveLength(1);
    expect(live.match(/chat\.editNote\(/g)).toHaveLength(1);
    // a removal names the note at the version the receipt heard, an edit goes from it, and both go under the receipt's own marker
    expect(live).toContain("chat.removeNotes(opId, store, { notes: [{ note: held.note, version: held.version }] })");
    // and the edit names the time the words before are let go, so the session holds them no longer than this file does (rule 174)
    expect(live).toContain("chat.editNote(opId, store, held.note, held.version, change, { giveUpAt: before.until })");
    expect(live).toContain("if (!ask(chat, opId, held.store))");
    // no put-back of its own, no new note, and no marker read afresh for an op
    expect(live).not.toMatch(/restoreNote|addNote|listNotes|moreNotes|forgetNotes/);
    expect(live.match(/this\.#putBacks\.putBack\(/g)).toHaveLength(1);
    expect(live.match(/this\.#putBacks\.hold\(/g)).toHaveLength(2);
    expect(live.match(/notes\.store/g)).toHaveLength(1);
    expect(live).toContain("const store = this.#chat?.notes.store;");
    // nothing else in the receipts asks the chat for anything
    for (const file of LIVE.filter((each) => !each.endsWith("/live.ts"))) {
      expect(source(file), file).not.toMatch(/\b(?:addNote|editNote|removeNotes|restoreNote|listNotes|moreNotes)\b/);
    }
  });

  it("reads the words before a change in the holder alone, and puts them on no row", () => {
    // whoever hears your Sylo's changes to notes, outside the core that hands them on
    const hearers: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(join(APP, dir), { withFileTypes: true })) {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory()) {
          walk(path);
        } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && /\.onNotes\(/.test(source(path))) {
          hearers.push(path);
        }
      }
    };
    for (const dir of ["features", "session", "app", "nav", "state", "ui", "presence"]) {
      walk(dir);
    }
    expect(hearers.sort()).toEqual([`${NOTED}/live.ts`, "features/mepedia/noted/live.ts", "features/mepedia/sources/live.ts"]);
    // of the two, the receipts' holder alone reads the words before
    expect(source(`${NOTED}/live.ts`)).toMatch(/frame\.was\b/);
    expect(source("features/mepedia/noted/live.ts")).not.toMatch(/\.was\b|\bwas\?:|\bwas:/);
    expect(source("features/mepedia/sources/live.ts")).not.toMatch(/\.was\b|\bwas\?:|\bwas:/);
    // what a row carries has a note's words as they may be shown, and no member for the ones before: who or what the note is about
    // goes with its words, and a change of subjects alone says what it was taken off (by name while the words before are held, for
    // Undo, and by count after)
    const row = source(`${NOTED}/receipt.ts`);
    const carried = row.slice(row.indexOf("export type NotedReceipt = {"), row.indexOf("/** The mark at the capsule's head. */"));
    expect(carried.match(/^ {2}(\w+\??):/gm)).toEqual([
      "  id:",
      "  what:",
      "  standing:",
      "  text?:",
      "  sensitive?:",
      "  can?:",
      "  held?:",
      "  failed?:",
      "  about?:",
      "  filing?:",
    ]);
    // and the holder builds a row from the note as it reads, or from the shelf: never from the words before, of which it reads only
    // when they are let go, and the subjects they had, for what a change of subjects alone took
    const live = source(`${NOTED}/live.ts`);
    expect(live).toContain("const text = out ? back?.text : held.now?.text;");
    const building = live.slice(live.indexOf("  #shown(held: Held"), live.indexOf("// ───────────────────────────────────────── what your Sylo says"));
    expect(building).not.toMatch(/before\.text|before\.topic|seen/);
    expect([...new Set(building.match(/before\??\.\w+/g))].sort()).toEqual(["before.about", "before.until"]);
    expect(building).toContain("if (held.before !== undefined) return { filing: filingOf(held.before.about, now) };");
    // subjects show with a note's words and only with them
    expect(live).toContain("const about = text === undefined ? undefined : this.#aboutShown(held, out ? back?.about : held.now?.about, out);");
  });

  it("keeps a note's words out of every log, report and store on the device", () => {
    for (const file of [...LIVE, ...SAMPLES.map((each) => `${NOTED}/${each}`), ...STAND_INS.map((each) => `${NOTED}/${each}`)]) {
      const text = source(file);
      expect(text, file).not.toMatch(/console\.|logEvent|captureException|captureMessage|Sentry|analytics|\btrack\(/);
      expect(text, file).not.toMatch(/\bkv\b|MMKV|AsyncStorage|localStorage|sessionStorage|SecureStore|expo-secure-store|indexedDB|persist\(/);
      expect(text, file).not.toMatch(/expo-file-system|expo-sharing|expo-clipboard/);
    }
    // the chat's rows are in memory alone: its store is never written to the device
    expect(source("features/chat/store.ts")).not.toMatch(/persist\(|\bkv\b|AsyncStorage|MMKV/);
    // and a receipt's route carries no word of it
    expect(source("features/chat/KeptCapsule.tsx")).not.toMatch(/router|navigate|href/);
  });

  it("draws one interface, and takes a press only for the capsule as drawn, after it has rested", () => {
    const capsule = source("features/chat/KeptCapsule.tsx");
    expect(capsule).toContain("const receipts = useReceipts(turn);");
    expect(capsule).toContain("if (!rest.takes({ cardId: each.id, reading: each.view.reading }, Date.now())) return;");
    expect(capsule.match(/each\.act\(/g)).toHaveLength(1);
    // the capsule's one press, and the head's own, for a receipt that opens what it is about (a detail kept)
    expect(capsule.match(/onAct\(/g)).toHaveLength(2);
    // nor while any receipt on the page has only just grown: the capsules of a later reply slid down with it
    expect(capsule).toContain("if (!restedSinceGrowth(Date.now())) return;");
    expect(capsule).toContain("if (tall.current !== undefined && height > tall.current + 0.5) receiptGrew(Date.now());");
    // a capsule that moved in its reply, or opened to show all of a note, rests its reply's actions
    expect(capsule).toContain("if (top.current !== undefined && Math.abs(y - top.current) > 0.5) onMoved?.();");
    expect(capsule).toMatch(/onMoved\?\.\(\);\s*setOpen\(true\);/);
    expect(capsule).toContain("onMoved={() => rest.moved(Date.now())}");
    // nothing on its way takes a press: the actions aren't drawn then
    expect(capsule).toMatch(/\{view\.pending !== undefined \? \(/);
    // it never asks what kind of receipt it draws
    expect(capsule).not.toMatch(/turn\.kept|turn\.noted|liveReceipts|sampleView|receiptView|unkeep/);
    const turn = source("features/chat/Messages.tsx");
    expect(turn).toContain("{extras && hasReceipts(turn) ? (");
    expect(turn.match(/<TurnReceipts turn=\{turn\} \/>/g)).toHaveLength(1);
    expect(turn).not.toMatch(/turn\.kept|turn\.noted/);
  });

  it("fades a part of the capsule in only when it took another's place, decided once as the part mounts", () => {
    const capsule = source("features/chat/KeptCapsule.tsx");
    // the fade is a part's from its mount or never: handed to a part already drawn, it would start on words that hadn't changed
    expect(capsule).toContain("const [swap] = useState(fades ? SWAP : null);");
    expect(capsule).not.toMatch(/isThere\.current \? SWAP/);
    expect(capsule.match(/\bSWAP\b/g)).toHaveLength(2);
    expect(capsule.match(/<Animated\.View/g)).toHaveLength(1);
    expect(capsule.match(/<Part key=\{view\.title\} fades=\{isThere\.current\}>/g)).toHaveLength(1);
    expect(capsule.match(/<Part key=\{acting\} fades=\{isThere\.current\} /g)).toHaveLength(2);
    // and the capsule is there only once it has mounted
    expect(capsule).toMatch(/const isThere = useRef\(false\);\s*useEffect\(\(\) => \{\s*isThere\.current = true;\s*\}, \[\]\);/);
  });

  it("is read as one sentence, then each action as a button saying what it does, with a long note opening whole", () => {
    const capsule = source("features/chat/KeptCapsule.tsx");
    expect(capsule).toContain("<View accessible={view.opens === undefined} accessibilityLabel={view.opens === undefined ? view.label : undefined}>");
    expect(capsule).toMatch(/accessibilityRole="button"\s*accessibilityLabel=\{act\.label\}\s*accessibilityHint=\{act\.hint\}/);
    expect(capsule).toMatch(/accessibilityRole="button"\s*accessibilityLabel=\{t`Show all`\}\s*accessibilityHint=\{t`Shows the whole fact`\}/);
    // the mark, the unseen copy of the note that measures it, a subject with no page to open (heard in the sentence) and the chevron of a receipt that opens what it is about are not read
    expect(capsule.match(/importantForAccessibility="no-hide-descendants"/g)).toHaveLength(4);
    expect(capsule.match(/accessibilityElementsHidden/g)).toHaveLength(4);
    // a subject with a page is a button named for it ("Open Ana, person"), outside the sentence a screen reader hears as one
    expect(capsule).toMatch(
      /chip\.opens \? \(\s*<PressableScale\s*key=\{chip\.key\}\s*onPress=\{\(\) => onOpen\?\.\(chip\)\}\s*pressScale="pressSmall"\s*hitSlop=\{CHIP_SLOP\}\s*accessibilityRole="button"\s*accessibilityLabel=\{chip\.label\}\s*accessibilityHint=\{chip\.hint\}/,
    );
    expect(capsule.indexOf("{view.chips !== undefined")).toBeGreaterThan(
      capsule.indexOf("<View accessible={view.opens === undefined} accessibilityLabel={view.opens === undefined ? view.label : undefined}>"),
    );
    // outside it, not only after its opening: inside an accessible view no button is reached on its own (review)
    const sentence = capsule.slice(
      capsule.indexOf("<View accessible={view.opens === undefined} accessibilityLabel={view.opens === undefined ? view.label : undefined}>"),
      capsule.indexOf("{long && !open ? ("),
    );
    expect(sentence).not.toMatch(/chip/i);
    expect(capsule.indexOf("{view.chips !== undefined")).toBeGreaterThan(capsule.indexOf("{long && !open ? ("));
    // a chip that opens a page says so to the eye too, with the list's own chevron; one that opens nothing has none (review)
    expect(capsule).toMatch(/<SubjectChip name=\{chip\.name\} kind=\{chip\.kind\} main=\{chip\.main\} maxWidth=\{CHIP_MAX\} end=\{opensMark\} \/>/);
    expect(capsule.match(/end=\{opensMark\}/g)).toHaveLength(1);
    expect(capsule).toContain('const CHEVRON = { ios: "chevron.forward", android: "chevron_right", web: "chevron_right" } as const;');
    // 34 pt to press: a 22 pt chip with 6 over and under, and 3 either side so neighbours' slop never meets in the 6 between them
    expect(capsule).toContain("const CHIP_SLOP = { top: 6, bottom: 6, left: 3, right: 3 };");
    expect(source("features/mepedia/noted/SubjectChips.tsx")).toContain("minHeight: 22,");
    expect(capsule).toContain("gap: 6,");
    // and it opens on the same terms as an action: the capsule as drawn, once rested, never while a receipt has just grown
    expect(capsule).toMatch(
      /onOpen=\{\(chip\) => \{\s*\/\/[^\n]*\n\s*if \(!restedSinceGrowth\(Date\.now\(\)\)\) return;\s*if \(!rest\.takes\(\{ cardId: each\.id, reading: each\.view\.reading \}, Date\.now\(\)\)\) return;\s*each\.open\(chip\);/,
    );
    // "Show all" shows all of it: no line is cut once it is open
    expect(capsule).toContain("numberOfLines={open ? undefined : FOLD_LINES}");
    // every action is the capsule's height to press (40 pt), and "Show all" its 28 with the pressable's own slop
    expect(capsule).toContain('action: { minHeight: CAPSULE, paddingHorizontal: 8, justifyContent: "center" },');
    expect(capsule).toContain("const CAPSULE = 40;");
    // only a capsule with another under it keeps its height: the last one's room is the turn's own
    expect(capsule).toContain("keepsHeight={i < receipts.length - 1}");
  });

  it("picks which receipts a reply has from the reply's own data, the live ones behind their switch", () => {
    const picker = source(`${NOTED}/use-receipts.ts`);
    expect(picker).toContain(
      "(RELEASE.chat.memoryReceipts && (!!turn.noted?.length || !!turn.paged?.length)) || !!turn.detailed?.length || !!turn.todoed?.length || !!turn.kept?.say",
    );
    expect(picker).toContain("if (RELEASE.chat.memoryReceipts) {");
    expect(picker).toContain("if (kept?.say) {");
    // a live receipt's press goes to the holder as the key it was, in one place: which way back it is, is the holder's to carry out
    expect(picker).toContain('if (key !== "view") liveReceipts.act(receipt.id, key);');
    // a subject's page opens by the page's id alone, the id the pages source gives that subject, and only where it stands
    // biome-ignore lint/security/noSecrets: a line of the picker's code, which only looks random to the check.
    expect(picker).toContain("if (chip.opens) router.navigate(subjectHref(chip.name, livePageId, personNameNow()) as Href);");
    expect(picker).toContain('import { livePageId, livePages } from "@/features/mepedia/noted/live-link";');
    // and a page receipt's Open: the person's own page, or the subject's by its id alone; a to-do card's View opens Tasks
    expect(picker.match(/router\.navigate\(/g)).toHaveLength(6);
    expect(picker).toContain('else if (key === "view" && receipt.title !== undefined) router.navigate(subjectHref(receipt.title, livePageId) as Href);');
    expect(picker.match(/liveReceipts\./g)).toHaveLength(1);
    // the live chat's mirror is the only thing that writes a row's live receipts
    const writers = ["features/chat/store.ts", "features/chat/link.ts", "features/chat/live-chat.ts", "features/chat/fromApi.ts", "features/chat/live.ts"];
    for (const file of writers) {
      expect(source(file), file).not.toMatch(/noted:\s*\[|\.noted\s*=/);
    }
    expect(source("features/chat/thread-map.ts").match(/noted: \[\.\.\./g)).toHaveLength(2);
  });

  it("turns the live receipts on", () => {
    const release = source("release.ts");
    expect(release).toMatch(/\n {4}memoryReceipts: true,\n/);
  });

  it("draws a page your Sylo changed under its reply with Open and the person's own removal, and never an undo (rules 201 to 203)", () => {
    const holder = source(`${NOTED}/page-receipts.ts`);
    // one op, the person's own removal, at the version the receipt names and under the marker it came under
    expect(holder.match(/chat\.removePage\(/g)).toHaveLength(1);
    expect(holder).toContain("chat.removePage(opId, held.store, held.page, held.version)");
    expect(holder).not.toMatch(/editPage|getPage|editNote|removeNotes|restoreNote/);
    // placed by the protocol's own rule for a turn's change
    expect(holder).toContain('import { type HeldMessage, replyOf } from "@sylo/protocol/client/turns";');
    const words = source(`${NOTED}/page-words.ts`);
    expect(words).not.toMatch(/[Uu]ndo|[Pp]ut back/);
    // linked as the session links the notes' receipts, let go of at a sign-out, and placed by the mirror
    expect(source("session/owner.ts")).toContain("useEffect(() => (chat ? linkPageReceipts(chat) : undefined), [chat]);");
    expect(source("auth/endSession.ts")).toMatch(/liveNoted\.unlink\(\);\s*livePageReceipts\.unlink\(\);/);
    const mirror = source("features/chat/link.ts");
    expect(mirror).toContain("livePageReceipts.isLinkedTo(live.chat) ? livePageReceipts.place(snapshot) : NO_PAGE_RECEIPTS;");
    expect(source("features/chat/thread-map.ts").match(/paged: \[\.\.\./g)).toHaveLength(2);
  });
});
