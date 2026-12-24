// What the vectors can't express: thrown encode errors, the clientMessageId on refusals, when the server closes, and that the limits fit.
import { describe, expect, test } from "vitest";
import { utf8Length } from "../json.ts";
import {
  decodeClientFrame,
  decodeServerFrame,
  decodeToHostFrame,
  encodeClientFrame,
  encodeHostFrame,
  encodeServerFrame,
  encodeToHostFrame,
  errorFrame,
  FrameError,
  receiveClientFrame,
} from "./codec.ts";
import {
  type ApprovalCardFrame,
  ARTICLE_FRAME_TYPES,
  BROWSER_VIEW_MINOR,
  type CardFrame,
  CODEC_MINOR,
  COMPANION_CONNECT_MINOR,
  COMPANION_MINOR,
  COMPANION_VIEW_MINOR,
  type ConnectionsHeldFrame,
  DEVICE_ONLY_TYPES,
  type DevicesFrame,
  type DiagnosticsEntry,
  type DiagnosticsFrame,
  FEED_VISUALS_MINOR,
  forMinor,
  frameLimit,
  frameMinor,
  IMPORT_TASK_MINOR,
  isDiagnosticsEvent,
  isDiagnosticsFieldName,
  isDiagnosticsFieldValue,
  isSiteName,
  type KeepingSetFrame,
  type KeptReactionFrame,
  keepingSetFits,
  keptNoteOf,
  LABELS_MINOR,
  type ListedHost,
  type ListedRoutine,
  MAX_ACTION_TEXT,
  MAX_ARG_ITEMS,
  MAX_ARGS,
  MAX_ARGS_TEXT,
  MAX_AROUND,
  MAX_AROUND_TEXT,
  MAX_ARTICLE_BYTES,
  MAX_DIAGNOSTICS_CODE,
  MAX_DIAGNOSTICS_ENTRIES,
  MAX_ENTRY_FIELDS,
  MAX_FEED_MEDIA_FRAME_BYTES,
  MAX_FEED_MEDIA_TEXT,
  MAX_FRAME_BYTES,
  MAX_HOSTS,
  MAX_IMPORT_LINES,
  MAX_LISTED_DEVICES,
  MAX_LISTED_LOGINS,
  MAX_NOTE_SUBJECTS,
  MAX_NOTE_TEXT,
  MAX_NOTE_TOPIC,
  MAX_PAGE_FRAME_BYTES,
  MAX_PAGE_LINES,
  MAX_PAGE_NOTES,
  MAX_PAGE_SLUG,
  MAX_PAGE_SOURCES,
  MAX_PAGE_TEXT,
  MAX_PAGE_TITLE,
  MAX_PERSON_NAME,
  MAX_QUOTE,
  MAX_REMOVE_NOTES,
  MAX_RESULT_TEXT,
  MAX_ROUTINE_EPOCHS,
  MAX_ROUTINE_INTENT_TEXT,
  MAX_ROUTINE_TITLE,
  MAX_ROUTINES,
  MAX_SCHEDULE_TIMES,
  MAX_SEARCH_EXCERPT,
  MAX_SEARCH_HITS,
  MAX_SEARCH_MARKS,
  MAX_SEEN,
  MAX_SOURCE_MIME,
  MAX_SOURCE_REFS,
  MAX_SOURCE_TITLE,
  MAX_SOURCE_VALUE,
  MAX_STICKERS_EARNED,
  MAX_STICKERS_OFFERED,
  MAX_SUBJECT_NAME,
  MAX_TEXT,
  type MessagesPageFrame,
  NOTE_SUBJECTS_MINOR,
  type NoteFrame,
  type NoteOpFrame,
  type NoteResultFrame,
  type NoteSubject,
  noteCodes,
  noteOpFits,
  noteSubjectKinds,
  noteTextLength,
  OPEN_BROWSER_MINOR,
  PAGES_MINOR,
  type PageArticleFrame,
  type PageEditFrame,
  PERSON_NAME_MINOR,
  PING_WIRE,
  POD_ANY_CLIENT_TYPES,
  PONG_WIRE,
  PROTOCOL_MINOR,
  PROTOCOL_VERSION,
  REMOTE_ANY_CLIENT_TYPES,
  type RoutineCardFrame,
  RUN_PLACE_MINOR,
  RUN_PROGRESS_MINOR,
  RUN_SITE_MINOR,
  type Schedule,
  SEALED_VIEW_MINOR,
  type SearchPageFrame,
  type ServerFrame,
  SOURCE_REF_COST,
  SOURCES_MINOR,
  STICKERS_MINOR,
  type StepFrame,
  type StickersFrame,
  type ThreadFrame,
  TODO_NAME_MINOR,
  TODOS_MINOR,
  type TodosFrame,
  TURN_NAMES_MINOR,
  typeMinors,
  VAULT_HANDOVER_MINOR,
  VIEW_HANDS_MINOR,
  type ViewOfferFrame,
} from "./frames.ts";
import { personNameProblem } from "./session.ts";
import { MAX_STARTER_ID } from "./starters.ts";
import { MAX_STICKER_ID } from "./stickers.ts";
import { MAX_STARTERS_OFFERED, MAX_TODO_ITEMS, MAX_TODO_ORDER, MAX_TODO_TITLE } from "./todos.ts";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);
// Control characters encode as six-byte escapes, the most any code point takes on the wire.
const widest = (length: number): string => "\u0001".repeat(length);
const longestId = "i".repeat(64);
const routineId = "AAECAwQFBgcICQoLDA0ODw";
// The longest schedule: the longest zone name, every time of day it may hold at four digits each, and every weekday.
const widestSchedule: Schedule = {
  tz: "Z".repeat(64),
  at: Array.from({ length: MAX_SCHEDULE_TIMES }, (_, index) => 1439 - MAX_SCHEDULE_TIMES + 1 + index),
  days: [1, 2, 3, 4, 5, 6, 7],
};
// The widest routine `routines` lists: four-byte characters in its title, the most scope epochs, and every optional member.
const widestRoutine = (index: number): ListedRoutine => ({
  routine: `${index}`.padStart(22, "A"),
  title: "\u{1F994}".repeat(MAX_ROUTINE_TITLE),
  schedule: widestSchedule,
  scopes: Array.from({ length: MAX_ROUTINE_EPOCHS }, () => ({ scope: "conversation", epoch: 4_294_967_295 })),
  root: "A".repeat(43),
  intent: "A".repeat(43),
  exp: Number.MAX_SAFE_INTEGER,
  state: "active",
  next: Number.MAX_SAFE_INTEGER,
  needs: "renewal",
});

function refusalOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof FrameError) {
      return error.code;
    }
    throw error;
  }
  return undefined;
}

describe("encoding", () => {
  test("writes the keepalives as their exact texts", () => {
    expect(encodeClientFrame({ type: "ping" })).toBe(PING_WIRE);
    expect(encodeServerFrame({ type: "pong" })).toBe(PONG_WIRE);
  });

  test("writes v first and type second", () => {
    expect(encodeClientFrame({ text: "Hi", clientMessageId: "msg-1", type: "send" })).toBe('{"v":1,"type":"send","clientMessageId":"msg-1","text":"Hi"}');
  });

  test("refuses a frame decoding would refuse", () => {
    expect(refusalOf(() => encodeClientFrame({ type: "send", clientMessageId: "msg-1", text: "\ud800" }))).toBe("invalid_frame");
    expect(refusalOf(() => encodeClientFrame({ type: "send", clientMessageId: "msg 1", text: "Hi" }))).toBe("invalid_frame");
    const card: CardFrame = { type: "card", cardId: "c", kind: "choice", state: "open", title: "Pick", options: [{ id: "a", label: "A" }], multiple: false };
    expect(refusalOf(() => encodeServerFrame({ ...card, chosen: ["a"] }))).toBe("invalid_frame");
  });

  test("counts text in code points", () => {
    const hedgehogs = "\u{1F994}".repeat(MAX_TEXT);
    expect(decodeClientFrame(encodeClientFrame({ type: "send", clientMessageId: "msg-1", text: hedgehogs }))).toMatchObject({ ok: true });
    expect(refusalOf(() => encodeClientFrame({ type: "send", clientMessageId: "msg-1", text: `${hedgehogs}!` }))).toBe("invalid_frame");
  });

  // Rule 6 for the notes of 1.7: the widest page, import, change and answer each fit, with every member at its limit and every code point of
  // the page's and the import's 16000 a six-byte escape.
  test("fits the longest notes frames within the frame limit", () => {
    const each = MAX_PAGE_TEXT / MAX_PAGE_NOTES;
    const widestNote = (id: number) => ({
      note: Number.MAX_SAFE_INTEGER - id,
      version: Number.MAX_SAFE_INTEGER,
      at: Number.MAX_SAFE_INTEGER,
      by: "import" as const,
      // A topic holds no control character, so its widest is four bytes a code point, where the words' is six: the widest note spends
      // all but one code point on its words.
      text: widest(each - 1),
      changed: Number.MAX_SAFE_INTEGER,
      topic: "\u{1F994}",
      from: "f".repeat(32),
      batch: longestId,
      seq: Number.MAX_SAFE_INTEGER,
    });
    const page = encodeServerFrame({
      type: "notes_page",
      requestId: longestId,
      notes: Array.from({ length: MAX_PAGE_NOTES }, (_, index) => widestNote(index)),
      more: false,
      store: longestId,
    });
    const frames = [
      page,
      encodeClientFrame({
        type: "notes_import",
        opId: longestId,
        batch: longestId,
        from: "f".repeat(32),
        lines: Array.from({ length: MAX_IMPORT_LINES }, () => widest(MAX_PAGE_TEXT / MAX_IMPORT_LINES)),
      }),
      encodeServerFrame({
        type: "note",
        ...widestNote(0),
        text: widest(MAX_NOTE_TEXT),
        cause: "run",
        thread: longestId,
        runId: longestId,
        topic: "\u{1F994}".repeat(MAX_NOTE_TOPIC),
        was: { text: widest(MAX_NOTE_TEXT), topic: "\u{1F994}".repeat(MAX_NOTE_TOPIC) },
      }),
      encodeClientFrame({
        type: "notes_remove",
        opId: longestId,
        store: longestId,
        notes: Array.from({ length: MAX_REMOVE_NOTES }, (_, index) => ({ note: Number.MAX_SAFE_INTEGER - index, version: Number.MAX_SAFE_INTEGER })),
      }),
      encodeServerFrame({
        type: "note_result",
        opId: longestId,
        outcome: "done",
        notes: Array.from({ length: MAX_REMOVE_NOTES }, (_, index) => Number.MAX_SAFE_INTEGER - MAX_REMOVE_NOTES + 1 + index),
      }),
      encodeClientFrame({ type: "note_restore", opId: longestId, store: longestId, note: Number.MAX_SAFE_INTEGER, text: widest(MAX_NOTE_TEXT) }),
    ];
    for (const text of frames) {
      expect(utf8Length(text)).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    }
    // The page is the widest of them, and not by a hair: a fifth of the frame is left.
    expect(utf8Length(page)).toBeGreaterThan(100_000);
    expect(utf8Length(page)).toBeLessThan(MAX_FRAME_BYTES - 16_000);
    // One code point past the page's limit, or one note more, and the encoder refuses: no page can outgrow its frame.
    const past = Array.from({ length: MAX_PAGE_NOTES }, (_, index) => ({ ...widestNote(index), text: widest(each - 1 + (index === 0 ? 1 : 0)) }));
    expect(refusalOf(() => encodeServerFrame({ type: "notes_page", requestId: "list-1", notes: past, more: false, store: "store-a" }))).toBe("invalid_frame");
  });

  // Rule 6 for the sources of 1.29 (rule 374): a page spends its 16000 on words at six bytes a code point, and each note adds at most 500
  // bytes the count does not see; citations and typed facts are counted, so they only take room from the words.
  test("fits the longest notes pages and sources frames of 1.29 within the frame limit", () => {
    const sourceIds = Array.from({ length: MAX_SOURCE_REFS }, (_, index) => `AAECAwQFBgcICQoLDA0O${String(index).padStart(2, "0")}`);
    const widestNote = (id: number, text: number, refs: number, quote: number) => ({
      note: Number.MAX_SAFE_INTEGER - id,
      version: Number.MAX_SAFE_INTEGER,
      at: Number.MAX_SAFE_INTEGER,
      by: "import" as const,
      text: widest(text),
      changed: Number.MAX_SAFE_INTEGER,
      topic: "\u{1F994}",
      from: "f".repeat(32),
      batch: longestId,
      seq: Number.MAX_SAFE_INTEGER,
      about: Array.from({ length: MAX_NOTE_SUBJECTS }, () => ({ name: "\u{1F994}", kind: "interest" as const })),
      sensitive: true as const,
      key: "k",
      value: "\u{1F994}",
      importance: 100,
      confidence: 100,
      importanceBy: "you" as const,
      seen: MAX_SEEN,
      lastSeen: Number.MAX_SAFE_INTEGER,
      faded: true as const,
      ...(refs === 0 ? {} : { sources: sourceIds.slice(0, refs).map((source) => ({ source, ...(quote === 0 ? {} : { quote: "\u{1F994}".repeat(quote) }) })) }),
    });
    const pageOf = (notes: readonly ReturnType<typeof widestNote>[]) =>
      encodeServerFrame({ type: "notes_page", requestId: longestId, notes: [...notes], more: false, store: longestId });
    // Each note spends 5 code points beside its words (topic, three subjects, key, value: 6) and the page the rest on words.
    const each = MAX_PAGE_TEXT / MAX_PAGE_NOTES;
    const words = each - 6;
    const fullest = pageOf(Array.from({ length: MAX_PAGE_NOTES }, (_, index) => widestNote(index, words, 0, 0)));
    expect(utf8Length(fullest)).toBeLessThan(MAX_FRAME_BYTES - 5000);
    // What the count does not see of a note, its numbers, fixed words, marks and weights, is at most 600 bytes (rule 374).
    const outside = (utf8Length(fullest) - 6 * (MAX_PAGE_TEXT - 6 * MAX_PAGE_NOTES) - 4 * 6 * MAX_PAGE_NOTES) / MAX_PAGE_NOTES;
    expect(outside).toBeLessThanOrEqual(600);
    // A note with eight citations and quotes of 200 code points spends 8 * 240 of the 16000, so a page holds fewer notes, and fits as well.
    const cited = widestNote(0, 1, MAX_SOURCE_REFS, MAX_QUOTE);
    const perCited = noteTextLength(cited);
    expect(perCited).toBe(1 + 6 + MAX_SOURCE_REFS * (MAX_QUOTE + SOURCE_REF_COST));
    const fits = Math.floor(MAX_PAGE_TEXT / perCited);
    expect(utf8Length(pageOf(Array.from({ length: fits }, (_, index) => widestNote(index, 1, MAX_SOURCE_REFS, MAX_QUOTE))))).toBeLessThan(MAX_FRAME_BYTES);
    expect(() => pageOf(Array.from({ length: fits + 1 }, (_, index) => widestNote(index, 1, MAX_SOURCE_REFS, MAX_QUOTE)))).toThrow(FrameError);
    // A citation without its quote spends 40 for about 47 bytes: more citations never make a page wider than words would.
    const bare = widestNote(0, 1, MAX_SOURCE_REFS, 0);
    expect(noteTextLength(bare)).toBe(1 + 6 + MAX_SOURCE_REFS * SOURCE_REF_COST);
    // The longest `note`, with every member at its limit and a `was`, and the longest sources page, are far under a frame.
    const note = encodeServerFrame({
      type: "note",
      ...widestNote(0, MAX_NOTE_TEXT, MAX_SOURCE_REFS, MAX_QUOTE),
      value: "\u{1F994}".repeat(MAX_SOURCE_VALUE),
      cause: "run",
      thread: longestId,
      runId: longestId,
      was: { text: widest(MAX_NOTE_TEXT), topic: "\u{1F994}".repeat(MAX_NOTE_TOPIC) },
    });
    expect(utf8Length(note)).toBeLessThan(MAX_FRAME_BYTES / 2);
    const longestSource = {
      source: sourceIds[0] ?? "",
      kind: "x".repeat(24),
      at: Number.MAX_SAFE_INTEGER,
      version: Number.MAX_SAFE_INTEGER,
      state: "deleted" as const,
      deletedAt: Number.MAX_SAFE_INTEGER,
      anchor: { thread: longestId, from: Number.MAX_SAFE_INTEGER - 1, to: Number.MAX_SAFE_INTEGER },
      facts: Number.MAX_SAFE_INTEGER,
      mime: `application/${"x".repeat(MAX_SOURCE_MIME - "application/".length)}`,
      title: "\u{1F994}".repeat(MAX_SOURCE_TITLE),
    };
    const sources = Array.from({ length: MAX_PAGE_SOURCES }, (_, index) => ({
      ...longestSource,
      source: `AAECAwQFBgcICQoL${String(999_999 - index)}`,
      at: Number.MAX_SAFE_INTEGER - index,
    }));
    const sourcesPage = encodeServerFrame({ type: "sources_page", requestId: longestId, sources, more: true, store: longestId });
    expect(utf8Length(sourcesPage)).toBeLessThan(MAX_FRAME_BYTES / 2);
  });

  // Rule 6 for the messages around one, of 1.30: the most messages of a page, each with every optional member at its longest and the words
  // together at the bound, the widest of them written as control characters (six bytes a code point), fit the frame; one code point or one
  // message more, and the encoder refuses.
  test("fits the widest messages_page within the frame limit, and refuses one code point or one message more", () => {
    const count = 2 * MAX_AROUND + 1;
    const message = (index: number, size: number): MessagesPageFrame["messages"][number] => ({
      seq: Number.MAX_SAFE_INTEGER - index,
      at: Number.MAX_SAFE_INTEGER,
      from: "person",
      text: widest(size),
      clientMessageId: longestId,
      runId: longestId,
      cardId: longestId,
      // Told as the id alone (rule 641), so the page still fits its frame with one on every entry.
      replyTo: { messageId: longestId },
    });
    const pageOf = (each: readonly number[]): MessagesPageFrame => ({
      type: "messages_page",
      requestId: longestId,
      messages: each.map((size, index) => message(each.length - 1 - index, size)),
      found: true,
      moreBefore: true,
      moreAfter: true,
    });
    const widths = Array.from({ length: count }, (_, index) => (index === 0 ? MAX_AROUND_TEXT - (count - 1) : 1));
    const frame = pageOf(widths);
    const text = encodeServerFrame(frame);
    expect(utf8Length(text)).toBeLessThan(MAX_FRAME_BYTES);
    expect(decodeServerFrame(text)).toEqual({ ok: true, frame });
    expect(refusalOf(() => encodeServerFrame(pageOf([MAX_AROUND_TEXT - (count - 1) + 1, ...widths.slice(1)])))).toBe("invalid_frame");
    expect(refusalOf(() => encodeServerFrame(pageOf([...widths, 1])))).toBe("invalid_frame");
    expect(refusalOf(() => encodeServerFrame(pageOf([MAX_AROUND_TEXT + 1])))).toBe("invalid_frame");
  });

  // Rule 6 for a search of 1.41: the most hits, each in a side thread with the longest excerpt in four-byte characters and the most marks,
  // fit the frame with room to spare; one hit, one code point or one mark more, and the encoder refuses.
  test("fits the widest search_page within the frame limit, and refuses one hit, one code point or one mark more", () => {
    const marks = Array.from({ length: MAX_SEARCH_MARKS }, (_, index) => [index * 9, index * 9 + 8] as [number, number]);
    const hit = (index: number, excerpt = "\u{1F994}".repeat(MAX_SEARCH_EXCERPT), hitMarks = marks): SearchPageFrame["hits"][number] => ({
      seq: Number.MAX_SAFE_INTEGER - index,
      at: Number.MAX_SAFE_INTEGER,
      from: "sylo",
      thread: longestId,
      excerpt,
      marks: hitMarks,
    });
    const pageOf = (hits: SearchPageFrame["hits"]): SearchPageFrame => ({ type: "search_page", requestId: longestId, hits, next: 1 });
    const frame = pageOf(Array.from({ length: MAX_SEARCH_HITS }, (_, index) => hit(index)));
    const text = encodeServerFrame(frame);
    expect(utf8Length(text)).toBeLessThan(MAX_FRAME_BYTES / 2);
    expect(decodeServerFrame(text)).toEqual({ ok: true, frame });
    expect(refusalOf(() => encodeServerFrame(pageOf(Array.from({ length: MAX_SEARCH_HITS + 1 }, (_, index) => hit(index)))))).toBe("invalid_frame");
    expect(refusalOf(() => encodeServerFrame(pageOf([hit(0, "\u{1F994}".repeat(MAX_SEARCH_EXCERPT + 1))])))).toBe("invalid_frame");
    expect(refusalOf(() => encodeServerFrame(pageOf([hit(0, undefined, [...marks, [150, 151]])])))).toBe("invalid_frame");
  });

  // Rule 6 for the diagnostics of 1.10: the widest answer, every entry with the most fields at their longest, fits with room to spare.
  test("fits the longest diagnostics within the frame limit, and refuses one entry or one field more", () => {
    const widestFields = (): Record<string, string> =>
      Object.fromEntries(Array.from({ length: MAX_ENTRY_FIELDS }, (_, index) => [`f${index}`.padEnd(32, "f"), "C".repeat(MAX_DIAGNOSTICS_CODE)]));
    const widestEntry = (index: number): DiagnosticsEntry => ({
      n: Number.MAX_SAFE_INTEGER - index,
      at: Number.MAX_SAFE_INTEGER,
      event: "e".repeat(48),
      fields: widestFields(),
    });
    const frame: DiagnosticsFrame = {
      type: "diagnostics",
      requestId: longestId,
      serverMinor: Number.MAX_SAFE_INTEGER,
      version: "V".repeat(MAX_DIAGNOSTICS_CODE),
      model: false,
      keys: "unsealed",
      approvals: Number.MAX_SAFE_INTEGER,
      routineCards: Number.MAX_SAFE_INTEGER,
      routines: MAX_ROUTINES,
      entries: Array.from({ length: MAX_DIAGNOSTICS_ENTRIES }, (_, index) => widestEntry(index)),
      more: true,
    };
    const text = encodeServerFrame(frame);
    expect(utf8Length(text)).toBeLessThan(MAX_FRAME_BYTES - 16_000);
    expect(decodeServerFrame(text)).toEqual({ ok: true, frame });
    const more = [...frame.entries, widestEntry(MAX_DIAGNOSTICS_ENTRIES)];
    expect(refusalOf(() => encodeServerFrame({ ...frame, entries: more }))).toBe("invalid_frame");
    const crowded = { ...widestEntry(0), fields: { ...widestFields(), extra: 1 } };
    expect(refusalOf(() => encodeServerFrame({ ...frame, entries: [crowded] }))).toBe("invalid_frame");
  });

  test("tells a server which names and values an entry may hold, as the frame takes them", () => {
    expect(["turn.end", "command.ran", "keyrelease.key_set_refused"].every(isDiagnosticsEvent)).toBe(true);
    expect(["Turn.end", "1turn", "turn end", "e".repeat(49)].some(isDiagnosticsEvent)).toBe(false);
    expect(["duration_ms", "f".repeat(32)].every(isDiagnosticsFieldName)).toBe(true);
    expect(["_steps", "durationMs", "f".repeat(33), "__proto__"].some(isDiagnosticsFieldName)).toBe(false);
    expect([0, -3, true, "TypeError", "test send", "C".repeat(MAX_DIAGNOSTICS_CODE)].every(isDiagnosticsFieldValue)).toBe(true);
    expect(
      [0.5, Number.NaN, 2 ** 53, "", "test  send", " send", "a/b", "C".repeat(MAX_DIAGNOSTICS_CODE + 1), null, [1], {}].some(isDiagnosticsFieldValue),
    ).toBe(false);
  });

  test("refuses a field named `__proto__`, which a record would skip, as decoded", () => {
    const wire = (name: string): string =>
      `{"v":1,"type":"diagnostics","requestId":"d-1","serverMinor":10,"model":true,"keys":"awake","approvals":0,"routineCards":0,"routines":0,"entries":[{"n":1,"at":0,"event":"turn.end","fields":{"${name}":1}}],"more":false}`;
    expect(decodeServerFrame(wire("steps"))).toMatchObject({ ok: true });
    expect(decodeServerFrame(wire("__proto__"))).toEqual({ ok: false, code: "invalid_frame" });
    expect(decodeServerFrame(wire("Steps"))).toEqual({ ok: false, code: "invalid_frame" });
  });

  test("gives a connection of minor 9 neither diagnostics frame nor the server's highest minor in welcome, and a newer one both", () => {
    const answer: DiagnosticsFrame = {
      type: "diagnostics",
      requestId: "diag-1",
      serverMinor: 10,
      model: true,
      keys: "sleeping",
      approvals: 0,
      routineCards: 0,
      routines: 0,
      entries: [],
      more: false,
    };
    const welcome: ServerFrame = { type: "welcome", minor: 10, latestSeq: 0, serverMinor: 10 };
    for (const frame of [answer, welcome]) {
      expect(frameMinor(frame)).toBe(10);
      expect(refusalOf(() => encodeServerFrame(frame, 9))).toBe("unknown_frame");
      expect(decodeServerFrame(encodeServerFrame(frame, 10))).toEqual({ ok: true, frame });
    }
    const older: ServerFrame = { type: "welcome", minor: 9, latestSeq: 0 };
    expect(frameMinor(older)).toBe(0);
    expect(refusalOf(() => encodeServerFrame({ type: "welcome", minor: 10, latestSeq: 0 }))).toBe("invalid_frame");
    expect(refusalOf(() => encodeServerFrame({ type: "welcome", minor: 11, latestSeq: 0, serverMinor: 10 }))).toBe("invalid_frame");
    const list = encodeClientFrame({ type: "diagnostics_list", requestId: "diag-1" });
    expect(receiveClientFrame("open", list, { role: "client", minor: 9 })).toMatchObject({ ok: false, code: "unknown_frame", close: false });
    expect(receiveClientFrame("open", list, { role: "client", minor: 10 })).toMatchObject({ ok: true, phase: "open" });
    expect(receiveClientFrame("open", list, { role: "host", minor: 10 })).toMatchObject({ ok: false, code: "unknown_frame" });
  });

  test("gives a connection of minor 6 none of the notes frames, and a newer one all of them", () => {
    const frames: ServerFrame[] = [
      { type: "notes", store: "store-a", count: 1, changed: AT },
      { type: "notes_page", requestId: "list-1", notes: [], more: false, store: "store-a" },
      { type: "note", note: 1, version: 2, gone: AT, cause: "device" },
      { type: "note_result", opId: "op-1", outcome: "refused", code: "gone" },
    ];
    for (const frame of frames) {
      expect(frameMinor(frame)).toBe(7);
      expect(refusalOf(() => encodeServerFrame(frame, 6))).toBe("unknown_frame");
      expect(decodeServerFrame(encodeServerFrame(frame, 7))).toEqual({ ok: true, frame });
    }
    const open = { role: "client", minor: 6 } as const;
    expect(receiveClientFrame("open", encodeClientFrame({ type: "note_add", opId: "op-1", text: "Likes oat milk" }), open)).toMatchObject({
      ok: false,
      code: "unknown_frame",
      close: false,
    });
  });

  // Rule 177: the members `TURN_NAMES_MINOR` added go to no older connection, and each frame without them is the frame the minor before sent.
  test("writes a turn's name, a delta's run and the setting's marker only for a connection of the minor that added them", () => {
    const kept = { type: "note", note: 1, version: 1, at: AT, by: "sylo", text: "Likes oat milk", cause: "turn" } as const;
    const gone = { type: "note", note: 1, version: 2, gone: AT, cause: "turn", was: { text: "Likes oat milk" } } as const;
    const message = { type: "message", seq: 2, at: AT, from: "sylo", text: "Noted.", messageId: "m-1" } as const;
    const delta = { type: "delta", messageId: "m-1", text: "Noted.", thread: "side-1" } as const;
    const keeping: ServerFrame = { type: "keeping", version: 2, remember: true, say: false, leaveOut: ["health"], at: AT };
    const unreadable = { type: "keeping", version: 2, unavailable: true } as const;
    const cases: readonly (readonly [ServerFrame, ServerFrame])[] = [
      [{ ...kept, turn: "turn-1" }, kept],
      [{ ...gone, turn: "turn-1" }, gone],
      [{ ...message, turn: "turn-1" }, message],
      [{ ...delta, turn: "turn-1" }, delta],
      [{ ...delta, runId: "run-1" }, delta],
      [{ ...keeping, store: "store-a" }, keeping],
      [{ ...unreadable, store: "store-a" }, unreadable],
    ];
    for (const [named, bare] of cases) {
      // none of them needs the minor to be sent at all: the frame goes, without the member
      expect(frameMinor(named)).toBe(frameMinor(bare));
      expect(decodeServerFrame(encodeServerFrame(named, TURN_NAMES_MINOR))).toEqual({ ok: true, frame: named });
      expect(decodeServerFrame(encodeServerFrame(named))).toEqual({ ok: true, frame: named });
      expect(encodeServerFrame(named, TURN_NAMES_MINOR - 1)).toBe(encodeServerFrame(bare, TURN_NAMES_MINOR - 1));
      expect(decodeServerFrame(encodeServerFrame(named, TURN_NAMES_MINOR - 1))).toEqual({ ok: true, frame: bare });
      expect(forMinor(named, TURN_NAMES_MINOR)).toBe(named);
      expect(forMinor(bare, TURN_NAMES_MINOR - 1)).toEqual(bare);
    }
    // a run's message always named its run, and still does for every connection; the person's message is as it was
    const report = { ...message, runId: "run-1" } as const;
    expect(decodeServerFrame(encodeServerFrame(report, 0))).toEqual({ ok: true, frame: report });
    const theirs = { type: "message", seq: 1, at: AT, from: "person", text: "Remember oat milk", clientMessageId: "c-1", runId: "run-1" } as const;
    expect(forMinor(theirs, 0)).toBe(theirs);
    // a frame of a type the older connection doesn't have is still refused, not stripped into one it could read
    expect(refusalOf(() => encodeServerFrame({ ...kept, turn: "turn-1" }, 6))).toBe("unknown_frame");
    expect(refusalOf(() => encodeServerFrame({ ...keeping, store: "store-a" }, 8))).toBe("unknown_frame");
  });

  test("takes a keeping_set with the store's marker exactly on a connection of the minor that added it", () => {
    const set: KeepingSetFrame = { type: "keeping_set", opId: "op-1", keeping: { remember: false, say: true, leaveOut: [] }, version: 2 };
    const marked = encodeClientFrame({ ...set, store: "store-a" });
    const bare = encodeClientFrame(set);
    const newer = { role: "client", minor: TURN_NAMES_MINOR } as const;
    const older = { role: "client", minor: TURN_NAMES_MINOR - 1 } as const;
    expect(receiveClientFrame("open", marked, newer)).toMatchObject({ ok: true, frame: { store: "store-a" } });
    expect(receiveClientFrame("open", bare, newer)).toEqual({ ok: false, code: "invalid_frame", close: false });
    expect(receiveClientFrame("open", bare, older)).toMatchObject({ ok: true, frame: { opId: "op-1" } });
    expect(receiveClientFrame("open", marked, older)).toEqual({ ok: false, code: "invalid_frame", close: false });
    expect(keepingSetFits({ ...set, store: "store-a" }, TURN_NAMES_MINOR + 1)).toBe(true);
    // below the minor that brought the setting the frame is unknown, whatever it carries
    expect(receiveClientFrame("open", marked, { role: "client", minor: 8 })).toMatchObject({ ok: false, code: "unknown_frame" });
  });

  test("fits the frames a turn's name was added to, with every member at its limit", () => {
    const frames = [
      encodeServerFrame({
        type: "message",
        seq: Number.MAX_SAFE_INTEGER,
        at: AT,
        from: "sylo",
        text: widest(MAX_TEXT),
        messageId: longestId,
        thread: longestId,
        turn: longestId,
      }),
      encodeServerFrame({ type: "delta", messageId: longestId, text: widest(MAX_TEXT), thread: longestId, turn: longestId }),
      encodeServerFrame({
        type: "note",
        note: Number.MAX_SAFE_INTEGER,
        version: Number.MAX_SAFE_INTEGER,
        at: AT,
        by: "sylo",
        text: widest(MAX_NOTE_TEXT),
        changed: AT,
        topic: "\u{1F994}".repeat(MAX_NOTE_TOPIC),
        seq: Number.MAX_SAFE_INTEGER,
        cause: "turn",
        thread: longestId,
        turn: longestId,
        was: { text: widest(MAX_NOTE_TEXT), topic: "\u{1F994}".repeat(MAX_NOTE_TOPIC) },
      }),
    ];
    for (const frame of frames) {
      expect(utf8Length(frame)).toBeLessThan(MAX_FRAME_BYTES);
    }
  });

  // Rule 6: a frame whose members are all within their limits never hits the frame limit.
  test("fits the longest frames within the frame limit", () => {
    const frames = [
      encodeServerFrame({
        type: "message",
        seq: Number.MAX_SAFE_INTEGER,
        at: AT,
        from: "person",
        text: widest(MAX_TEXT),
        clientMessageId: longestId,
        runId: longestId,
        cardId: longestId,
        thread: longestId,
      }),
      encodeServerFrame({
        type: "card",
        cardId: longestId,
        kind: "choice",
        state: "answered",
        title: widest(300),
        note: widest(600),
        options: Array.from({ length: 12 }, (_, index) => ({ id: `${index}`.padStart(64, "i"), label: widest(200) })),
        multiple: true,
        chosen: Array.from({ length: 12 }, (_, index) => `${index}`.padStart(64, "i")),
        runId: longestId,
      }),
      encodeServerFrame({
        type: "card",
        cardId: longestId,
        kind: "approval",
        state: "approved",
        action: "A".repeat(MAX_ACTION_TEXT),
        expires: Number.MAX_SAFE_INTEGER,
        outcome: "interrupted",
        runId: longestId,
        thread: longestId,
      }),
      encodeServerFrame({
        type: "card",
        cardId: longestId,
        kind: "routine",
        state: "declined",
        routine: routineId,
        schedule: widestSchedule,
        scopes: ["connectors", "conversation", "core", "files", "profile"],
        expires: Number.MAX_SAFE_INTEGER,
        runId: longestId,
        thread: longestId,
      }),
      encodeServerFrame({
        type: "routines",
        routines: Array.from({ length: MAX_ROUTINES }, (_, index) => widestRoutine(index)),
        paused: Number.MAX_SAFE_INTEGER,
        releases: { since: Number.MAX_SAFE_INTEGER, seq: Number.MAX_SAFE_INTEGER, id: "A".repeat(43) },
      }),
      encodeClientFrame({ type: "routine_intent", intent: "A".repeat(MAX_ROUTINE_INTENT_TEXT), cardId: longestId }),
      encodeServerFrame({ type: "account_consent", connectId: longestId, url: `https://${"a".repeat(4088)}`, expires: Number.MAX_SAFE_INTEGER }),
      encodeClientFrame({ type: "approve", cardId: longestId, approval: "A".repeat(2731) }),
      encodeClientFrame({ type: "steer", clientMessageId: longestId, runId: longestId, text: widest(MAX_TEXT) }),
      encodeClientFrame({ type: "session", intent: "A".repeat(16_384), sealedKeys: "A".repeat(16_384) }),
      encodeHostFrame({ type: "host_result", callId: longestId, outcome: "done", text: widest(MAX_RESULT_TEXT), grant: "asked" }),
      encodeToHostFrame({
        type: "host_call",
        callId: longestId,
        op: "o".repeat(32),
        args: widestArgs(),
        budgetMs: 780_000,
        origin: "outside",
        work: longestId,
      }),
      encodeServerFrame({
        type: "hosts",
        hosts: Array.from(
          { length: MAX_HOSTS },
          (_, index): ListedHost => ({
            hostId: `${index}`.padStart(64, "i"),
            platform: "macos",
            state: "paused",
            since: Number.MAX_SAFE_INTEGER,
            linkedAt: Number.MAX_SAFE_INTEGER,
            label: "\u{1F994}".repeat(40),
            acting: "a".repeat(32),
          }),
        ),
      }),
    ];
    for (const text of frames) {
      expect(utf8Length(text)).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    }
  });
});

// The widest arguments a call takes: the most members, with the longest names, each a list of the most items (each item costs bytes of its own),
// and the most text, all of it four-byte characters.
function widestArgs(): Record<string, string[]> {
  const items = Array.from({ length: MAX_ARG_ITEMS }, () => "\u{1F994}".repeat(MAX_ARGS_TEXT / (MAX_ARGS * MAX_ARG_ITEMS)));
  return Object.fromEntries(Array.from({ length: MAX_ARGS }, (_, index) => [`a${index}`.padEnd(32, "a"), items]));
}

describe("a wide part of an attachment in a host_call (device-host change host-attach-wide)", () => {
  const call = (args: Record<string, string | number>): string =>
    JSON.stringify({ v: 1, type: "host_call", callId: "c1", op: "code_session_attach", args, budgetMs: 15_000, origin: "turn", work: "w1" });

  test("`data` may hold 87382 base64url characters, apart from the 24000 the other arguments hold together, and no other argument may pass 20000", () => {
    const wide = "A".repeat(87_382);
    expect(utf8Length(call({ session: "s", data: wide }))).toBeLessThan(MAX_FRAME_BYTES);
    expect(decodeToHostFrame(call({ session: "s", data: wide })).ok).toBe(true);
    expect(decodeToHostFrame(call({ session: "s", data: `${wide}A` })).ok).toBe(false);
    expect(decodeToHostFrame(call({ session: "s", data: `${"A".repeat(30_000)}.` })).ok).toBe(false);
    expect(decodeToHostFrame(call({ session: "s", text: "A".repeat(20_001) })).ok).toBe(false);
    expect(decodeToHostFrame(call({ session: "s", text: "A".repeat(20_000), more: "A".repeat(4_001), data: "A" })).ok).toBe(false);
  });
});

describe("decoding", () => {
  test("refuses binary messages, and measures them first", () => {
    expect(decodeClientFrame(new TextEncoder().encode(PING_WIRE))).toEqual({ ok: false, code: "malformed" });
    expect(decodeClientFrame(new ArrayBuffer(MAX_FRAME_BYTES + 1))).toEqual({ ok: false, code: "frame_too_large" });
  });

  test("keeps the clientMessageId of a refused frame when it is an id", () => {
    expect(decodeClientFrame('{"v":1,"type":"send","clientMessageId":"msg-1"}')).toEqual({ ok: false, code: "invalid_frame", clientMessageId: "msg-1" });
    expect(decodeClientFrame('{"v":2,"type":"send","clientMessageId":"msg-1"}')).toEqual({ ok: false, code: "unsupported_version", clientMessageId: "msg-1" });
    expect(decodeClientFrame('{"v":1,"type":"send","clientMessageId":"msg 1","text":"Hi"}')).toEqual({ ok: false, code: "invalid_frame" });
    expect(decodeClientFrame('{"v":1,"type":"send","clientMessageId":"msg-1","clientMessageId":"msg-2"}')).toEqual({ ok: false, code: "malformed" });
  });

  test("reads a server's error frame for a refusal", () => {
    const refusal = { ok: false, code: "invalid_frame", clientMessageId: "msg-1" } as const;
    expect(decodeServerFrame(encodeServerFrame(errorFrame(refusal)))).toEqual({
      ok: true,
      frame: { type: "error", code: "invalid_frame", version: PROTOCOL_VERSION, clientMessageId: "msg-1" },
    });
    expect(errorFrame({ ok: false, code: "malformed" })).toEqual({ type: "error", code: "malformed", version: PROTOCOL_VERSION });
  });
});

describe("receiving on the server", () => {
  const hello = '{"v":1,"type":"hello","minor":0,"afterSeq":0}';
  const client = { role: "client", minor: 1 } as const;
  const host = { role: "host", minor: 1 } as const;
  const hostResult = '{"v":1,"type":"host_result","callId":"call-1","outcome":"cancelled"}';
  const hostHello = `{"v":1,"type":"host_hello","hostId":"mac-1","secret":"${"A".repeat(43)}","platform":"macos","label":"Studio Mac","app":"sylo-mac/0.1.0","ops":["status"],"state":"ready"}`;

  test("closes after any refusal before hello", () => {
    expect(receiveClientFrame("hello", '{"v":1,"type":"typing"}', client)).toMatchObject({ ok: false, code: "hello_required", close: true });
    expect(receiveClientFrame("hello", '{"v":1,"type":"hello","minor":0}', client)).toMatchObject({ ok: false, code: "invalid_frame", close: true });
    expect(receiveClientFrame("hello", "not json", client)).toMatchObject({ ok: false, code: "malformed", close: true });
  });

  test("closes an open connection only for another major version", () => {
    expect(receiveClientFrame("open", '{"v":2,"type":"typing"}', client)).toMatchObject({ ok: false, code: "unsupported_version", close: true });
    expect(receiveClientFrame("open", hello, client)).toMatchObject({ ok: false, code: "hello_repeated", close: false });
    expect(receiveClientFrame("open", '{"v":1,"type":"typing","at":1}', client)).toMatchObject({ ok: false, code: "invalid_frame", close: false });
    expect(receiveClientFrame("open", '{"v":1,"type":"dance"}', client)).toMatchObject({ ok: false, code: "unknown_frame", close: false });
  });

  test("opens on hello and stays open", () => {
    expect(receiveClientFrame("hello", hello, client)).toEqual({ ok: true, phase: "open", frame: { type: "hello", minor: 0, afterSeq: 0 } });
    expect(receiveClientFrame("open", '{"v":1,"type":"stop"}', client)).toEqual({ ok: true, phase: "open", frame: { type: "stop" } });
  });

  test("refuses host frames on a client's connection, and a client's frames on a host's", () => {
    expect(receiveClientFrame("open", hostResult, client)).toEqual({ ok: false, code: "unknown_frame", close: false });
    expect(receiveClientFrame("open", '{"v":1,"type":"stop"}', host)).toEqual({ ok: false, code: "unknown_frame", close: false });
    expect(receiveClientFrame("open", '{"v":1,"type":"host_pause"}', host)).toEqual({ ok: false, code: "unknown_frame", close: false });
  });

  test("refuses on a connection of minor 0 every frame minor 1 added", () => {
    const minorZero = { role: "client", minor: 0 } as const;
    expect(receiveClientFrame("open", '{"v":1,"type":"pause_host","hostId":"mac-1"}', minorZero)).toEqual({ ok: false, code: "unknown_frame", close: false });
    expect(receiveClientFrame("open", '{"v":1,"type":"forget_host","hostId":"mac-1"}', minorZero)).toEqual({ ok: false, code: "unknown_frame", close: false });
    expect(receiveClientFrame("open", '{"v":1,"type":"pause_host","hostId":"mac-1"}', client)).toMatchObject({ ok: true, frame: { type: "pause_host" } });
  });

  test("refuses on a connection of minor 1 every frame minor 2 added, and on a host's connection of any minor", () => {
    const threadSet = '{"v":1,"type":"thread_set","thread":"side-1","pinned":true}';
    expect(receiveClientFrame("open", threadSet, client)).toEqual({ ok: false, code: "unknown_frame", close: false });
    expect(receiveClientFrame("open", threadSet, { role: "client", minor: 2 })).toMatchObject({ ok: true, frame: { type: "thread_set" } });
    expect(receiveClientFrame("open", threadSet, { role: "host", minor: 2 })).toEqual({ ok: false, code: "unknown_frame", close: false });
  });

  test("takes a host's hello, then its host_hello, closing on any refusal until then", () => {
    expect(receiveClientFrame("hello", '{"v":1,"type":"hello","minor":1,"afterSeq":0}', host)).toMatchObject({ ok: true, phase: "host_hello" });
    expect(receiveClientFrame("hello", '{"v":1,"type":"hello","minor":0,"afterSeq":0}', host)).toEqual({ ok: false, code: "invalid_frame", close: true });
    expect(receiveClientFrame("hello", '{"v":1,"type":"hello","minor":1,"afterSeq":3}', host)).toEqual({ ok: false, code: "invalid_frame", close: true });
    expect(receiveClientFrame("host_hello", hostResult, host)).toEqual({ ok: false, code: "hello_required", close: true });
    expect(receiveClientFrame("host_hello", '{"v":1,"type":"ping"}', host)).toMatchObject({ ok: true, phase: "host_hello" });
    expect(receiveClientFrame("host_hello", hostHello, host)).toMatchObject({ ok: true, phase: "open", frame: { type: "host_hello", hostId: "mac-1" } });
    expect(receiveClientFrame("open", hostHello, host)).toEqual({ ok: false, code: "hello_repeated", close: false });
    expect(receiveClientFrame("open", hostResult, host)).toMatchObject({ ok: true, phase: "open" });
  });
});

describe("minors", () => {
  const device: StepFrame = { type: "step", stepId: "step-1", state: "running", kind: "device", app: "notes", label: "Adding a note on your Mac" };

  test("writes a device step for a client of minor 0 as one of another kind, without its app", () => {
    expect(encodeServerFrame(device, 0)).toBe('{"v":1,"type":"step","stepId":"step-1","state":"running","kind":"other","label":"Adding a note on your Mac"}');
    expect(decodeServerFrame(encodeServerFrame(device))).toEqual({ ok: true, frame: device });
  });

  test("never writes a frame type a client's minor doesn't define", () => {
    expect(refusalOf(() => encodeServerFrame({ type: "hosts", hosts: [] }, 0))).toBe("unknown_frame");
    expect(encodeServerFrame({ type: "hosts", hosts: [] }, 1)).toBe('{"v":1,"type":"hosts","hosts":[]}');
  });

  test("writes a side thread only for a client of minor 2 or more", () => {
    const kept: ThreadFrame = { type: "thread", thread: "side-1", at: 0, title: "Lisbon weekend", pinned: true, archived: false };
    expect(refusalOf(() => encodeServerFrame(kept, 1))).toBe("unknown_frame");
    expect(decodeServerFrame(encodeServerFrame(kept, 2))).toEqual({ ok: true, frame: kept });
    expect(decodeToHostFrame(encodeServerFrame(kept))).toEqual({ ok: false, code: "unknown_frame" });
  });

  test("refuses a change to a side thread that changes nothing", () => {
    expect(decodeClientFrame('{"v":1,"type":"thread_set","thread":"side-1"}')).toEqual({ ok: false, code: "invalid_frame" });
    expect(refusalOf(() => encodeClientFrame({ type: "thread_set", thread: "side-1" }))).toBe("invalid_frame");
  });

  test("names the version of the minor the server speaks in its errors", () => {
    expect(errorFrame({ ok: false, code: "unknown_frame" }, 0)).toEqual({ type: "error", code: "unknown_frame", version: "1.0" });
    expect(errorFrame({ ok: false, code: "unknown_frame" })).toEqual({ type: "error", code: "unknown_frame", version: PROTOCOL_VERSION });
  });

  test("writes an approval card only for a client of minor 3 or more, and a choice card for any", () => {
    const approval: ApprovalCardFrame = { type: "card", cardId: "card-1", kind: "approval", state: "open", action: "oWF2AQ", expires: 0 };
    const choice: CardFrame = {
      type: "card",
      cardId: "card-2",
      kind: "choice",
      state: "open",
      title: "Which day?",
      options: [{ id: "a", label: "A" }],
      multiple: false,
    };
    expect(frameMinor(approval)).toBe(3);
    expect(frameMinor(choice)).toBe(0);
    expect(refusalOf(() => encodeServerFrame(approval, 2))).toBe("unknown_frame");
    expect(decodeServerFrame(encodeServerFrame(approval, 3))).toEqual({ ok: true, frame: approval });
    expect(decodeServerFrame(encodeServerFrame(choice, 0))).toEqual({ ok: true, frame: choice });
  });

  test("refuses on a connection of minor 2 every frame minor 3 added", () => {
    const approve = '{"v":1,"type":"approve","cardId":"card-1","approval":"oWF2AQ"}';
    expect(receiveClientFrame("open", approve, { role: "client", minor: 2 })).toEqual({ ok: false, code: "unknown_frame", close: false });
    expect(receiveClientFrame("open", approve, { role: "client", minor: 3 })).toMatchObject({ ok: true, frame: { type: "approve" } });
    expect(refusalOf(() => encodeServerFrame({ type: "intent_request", requestId: "r-1", state: "open", scope: "connectors", reason: "use" }, 2))).toBe(
      "unknown_frame",
    );
  });

  test("writes a routine card only for a client of minor 4 or more", () => {
    const routine: RoutineCardFrame = {
      type: "card",
      cardId: "card-3",
      kind: "routine",
      state: "open",
      schedule: { tz: "Europe/Madrid", at: [420], days: [1, 2, 3, 4, 5] },
      scopes: ["connectors", "core"],
      expires: 0,
    };
    expect(frameMinor(routine)).toBe(4);
    expect(refusalOf(() => encodeServerFrame(routine, 3))).toBe("unknown_frame");
    expect(decodeServerFrame(encodeServerFrame(routine, 4))).toEqual({ ok: true, frame: routine });
    expect(refusalOf(() => encodeServerFrame({ type: "routines", routines: [] }, 3))).toBe("unknown_frame");
  });

  test("refuses on a connection of minor 3 every frame minor 4 added", () => {
    const pause = `{"v":1,"type":"routine_pause","routine":"${routineId}","paused":true}`;
    expect(receiveClientFrame("open", pause, { role: "client", minor: 3 })).toEqual({ ok: false, code: "unknown_frame", close: false });
    expect(receiveClientFrame("open", pause, { role: "client", minor: 4 })).toMatchObject({ ok: true, frame: { type: "routine_pause" } });
    expect(receiveClientFrame("open", pause, { role: "host", minor: 4 })).toEqual({ ok: false, code: "unknown_frame", close: false });
  });

  test("writes your Sylo's reaction only for a client of minor 5 or more, and the person's for every minor in the text it always had", () => {
    const persons: KeptReactionFrame = { type: "reaction", seq: 7, at: 1000, emoji: "👍" };
    const sylos: KeptReactionFrame = { ...persons, from: "sylo" };
    const before = '{"v":1,"type":"reaction","seq":7,"at":1000,"emoji":"👍"}';
    for (const minor of [0, 1, 2, 3, 4, 5]) {
      expect(encodeServerFrame(persons, minor)).toBe(before);
      expect(encodeServerFrame({ type: "reaction", seq: 7, at: 1000 }, minor)).toBe('{"v":1,"type":"reaction","seq":7,"at":1000}');
    }
    expect(frameMinor(persons)).toBe(0);
    expect(frameMinor(sylos)).toBe(5);
    const takenBack: KeptReactionFrame = { type: "reaction", seq: 7, at: 1000, from: "sylo" };
    expect(frameMinor(takenBack)).toBe(5);
    // Any `from`, a later minor's too: the fan-out skips the frame for an older connection rather than failing to write it.
    const fromAnother = { type: "reaction", seq: 7, at: 1000, from: "host" };
    expect(frameMinor(fromAnother)).toBe(5);
    for (const minor of [0, 1, 2, 3, 4]) {
      expect(refusalOf(() => encodeServerFrame(sylos, minor))).toBe("unknown_frame");
      expect(refusalOf(() => encodeServerFrame(takenBack, minor))).toBe("unknown_frame");
    }
    expect(encodeServerFrame(sylos, 5)).toBe('{"v":1,"type":"reaction","seq":7,"at":1000,"emoji":"👍","from":"sylo"}');
    expect(encodeServerFrame(sylos)).toBe(encodeServerFrame(sylos, 5));
    expect(decodeServerFrame(encodeServerFrame(sylos))).toEqual({ ok: true, frame: sylos });
    expect(decodeServerFrame(before)).toEqual({ ok: true, frame: persons });
  });

  test("takes a client's reaction as the person's on every minor, and refuses one that says whose it is", () => {
    const persons = '{"v":1,"type":"reaction","seq":7,"emoji":"👍"}';
    for (const minor of [0, 4, 5]) {
      expect(receiveClientFrame("open", persons, { role: "client", minor })).toEqual({
        ok: true,
        phase: "open",
        frame: { type: "reaction", seq: 7, emoji: "👍" },
      });
      for (const from of ["sylo", "person"]) {
        const claimed = `{"v":1,"type":"reaction","seq":7,"emoji":"👍","from":"${from}"}`;
        expect(receiveClientFrame("open", claimed, { role: "client", minor })).toEqual({ ok: false, code: "invalid_frame", close: false });
        expect(receiveClientFrame("open", `{"v":1,"type":"reaction","seq":7,"from":"${from}"}`, { role: "client", minor })).toMatchObject({ ok: false });
      }
    }
    expect(decodeServerFrame('{"v":1,"type":"reaction","seq":7,"at":1000,"emoji":"👍","from":"person"}')).toEqual({ ok: false, code: "invalid_frame" });
  });

  test("keeps a card's members to its kind", () => {
    const wire = '{"v":1,"type":"card","cardId":"card-1","kind":"approval","state":"open","action":"oWF2AQ","expires":0,"multiple":false}';
    expect(decodeServerFrame(wire)).toEqual({ ok: false, code: "invalid_frame" });
    expect(decodeServerFrame('{"v":1,"type":"card","cardId":"card-1","kind":"other","state":"open"}')).toEqual({ ok: false, code: "invalid_frame" });
  });

  test("keeps a host's frames and a host's calls apart from a client's", () => {
    expect(decodeServerFrame('{"v":1,"type":"host_pause"}')).toEqual({ ok: false, code: "unknown_frame" });
    expect(decodeToHostFrame('{"v":1,"type":"presence","state":"idle","since":0}')).toEqual({ ok: false, code: "unknown_frame" });
    expect(decodeToHostFrame(encodeToHostFrame({ type: "host_pause" }))).toEqual({ ok: true, frame: { type: "host_pause" } });
  });
});

// Rules 179 to 185: who or what a note is about, from `NOTE_SUBJECTS_MINOR` on.
describe("filing an import", () => {
  const label = { type: "notes_label", opId: "op-1", store: "store-a", batch: "batch-1" } as const;

  test("takes a filing op only on a connection of the minor that added it, and refuses one of another shape", () => {
    const wire = encodeClientFrame(label);
    expect(frameMinor(label)).toBe(LABELS_MINOR);
    expect(receiveClientFrame("open", wire, { role: "client", minor: LABELS_MINOR })).toMatchObject({ ok: true, frame: label });
    expect(receiveClientFrame("open", wire, { role: "client", minor: LABELS_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
    expect(receiveClientFrame("open", wire, { role: "client", minor: NOTE_SUBJECTS_MINOR })).toEqual({ ok: false, code: "unknown_frame", close: false });
    for (const frame of [
      { v: 1, type: "notes_label", opId: "op-1", batch: "batch-1" },
      { v: 1, type: "notes_label", opId: "op-1", store: "store-a" },
      { v: 1, type: "notes_label", opId: "op-1", store: "store-a", batch: "batch 1" },
      { v: 1, type: "notes_label", opId: "op-1", store: "store-a", batch: "batch-1", lines: ["x"] },
      { v: 1, type: "notes_label", opId: "op-1", store: "store-a", batch: "batch-1", about: [{ name: "Ana", kind: "person" }] },
    ]) {
      expect(decodeClientFrame(JSON.stringify(frame))).toEqual({ ok: false, code: "invalid_frame" });
    }
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(LABELS_MINOR);
  });

  test("answers what a filing came to as counts beside the notes filed, and only so", () => {
    const done = { type: "note_result", opId: "op-1", outcome: "done", count: 9, subjects: 4, inUse: 12, missed: 0 } satisfies NoteResultFrame;
    expect(decodeServerFrame(encodeServerFrame(done))).toEqual({ ok: true, frame: done });
    // one note under three subjects, and a filing that filed nothing
    for (const frame of [
      { ...done, count: 1, subjects: 3 },
      { ...done, count: 0, subjects: 0, missed: 4 },
    ]) {
      expect(decodeServerFrame(encodeServerFrame(frame))).toEqual({ ok: true, frame });
    }
    const refused: NoteResultFrame[] = [
      { type: "note_result", opId: "op-1", outcome: "refused", code: "label_failed" },
      { type: "note_result", opId: "op-1", outcome: "refused", code: "labelling" },
    ];
    for (const frame of refused) {
      expect(decodeServerFrame(encodeServerFrame(frame))).toEqual({ ok: true, frame });
    }
    for (const frame of [
      { ...done, inUse: undefined },
      { ...done, missed: undefined },
      { ...done, count: undefined },
      { ...done, subjects: 28 },
      { ...done, count: 0, subjects: 1 },
      { ...done, count: 2, subjects: 0 },
      { ...done, count: undefined, notes: [1, 2] },
      { type: "note_result", opId: "op-1", outcome: "refused", code: "label_failed", subjects: 0, inUse: 0, missed: 3 },
    ]) {
      expect(decodeServerFrame(JSON.stringify({ v: 1, ...frame }))).toEqual({ ok: false, code: "invalid_frame" });
    }
    expect(noteCodes).toEqual(expect.arrayContaining(["labelling", "label_failed"]));
  });
});

describe("subjects", () => {
  const ana: NoteSubject = { name: "Ana", kind: "person" };
  const lisbon: NoteSubject = { name: "Lisbon", kind: "place" };
  const kept = { type: "note", note: 4, version: 2, at: AT, by: "sylo", text: "Ana moved to Lisbon", about: [ana, lisbon], cause: "turn" } satisfies NoteFrame;
  const widestName = "\u{1F994}".repeat(MAX_SUBJECT_NAME);
  const longestKind = noteSubjectKinds.reduce((longest, kind) => (kind.length > longest.length ? kind : longest));

  test("carries a note's subjects in a page, a note, its words before, and the three ops, at their limits", () => {
    const three: NoteSubject[] = noteSubjectKinds.slice(0, MAX_NOTE_SUBJECTS).map((kind, index) => ({ name: `${widestName.slice(0, -2)}${index}`, kind }));
    const frames: (NoteFrame | NoteOpFrame | ServerFrame)[] = [
      kept,
      { ...kept, about: three },
      { type: "note", note: 4, version: 3, at: AT, by: "sylo", text: "Ana", cause: "run", was: { text: "Ana moved", about: [ana] } },
      { type: "note", note: 4, version: 3, gone: AT, cause: "turn", was: { text: "Ana moved", topic: "Moves", about: three } },
      { type: "notes_page", requestId: "list-1", notes: [keptNoteOf(kept) ?? fail()], more: false, store: "store-a" },
    ];
    for (const frame of frames) {
      expect(decodeServerFrame(encodeServerFrame(frame as ServerFrame))).toEqual({ ok: true, frame });
    }
    const ops: NoteOpFrame[] = [
      { type: "note_add", opId: "op-1", text: "Ana moved to Lisbon", about: three },
      { type: "note_edit", opId: "op-2", store: "store-a", note: 4, version: 2, about: [lisbon] },
      { type: "note_edit", opId: "op-3", store: "store-a", note: 4, version: 2, about: [] },
      { type: "note_edit", opId: "op-4", store: "store-a", note: 4, version: 2, text: "Ana lives in Lisbon", about: [ana] },
      { type: "note_restore", opId: "op-5", store: "store-a", note: 4, text: "Ana moved to Lisbon", topic: "Moves", about: [lisbon, ana] },
    ];
    for (const op of ops) {
      expect(decodeClientFrame(encodeClientFrame(op))).toEqual({ ok: true, frame: op });
    }
    // every kind the store keeps, and no other: the list is the store's own
    for (const kind of noteSubjectKinds) {
      expect(decodeClientFrame(encodeClientFrame({ type: "note_add", opId: "op-1", text: "x", about: [{ name: "Ana", kind }] }))).toMatchObject({ ok: true });
    }
  });

  test("holds a subject to the store's limits, and a list to its shape, from a client and from the server", () => {
    const at = (about: unknown): string => JSON.stringify({ v: 1, type: "note_add", opId: "op-1", text: "x", about });
    const listed = (about: unknown): string =>
      JSON.stringify({ v: 1, type: "note", note: 1, version: 1, at: AT, by: "you", text: "x", about, cause: "device" });
    const refused: unknown[] = [
      [],
      [ana, lisbon, { name: "Porto", kind: "place" }, { name: "Rui", kind: "person" }],
      [{ name: "Ana", kind: "friend" }],
      [{ name: "Ana", kind: "Person" }],
      [{ name: "Ana" }],
      [{ kind: "person" }],
      [{ name: "", kind: "person" }],
      [{ name: "x".repeat(MAX_SUBJECT_NAME + 1), kind: "person" }],
      [{ name: `${widestName}!`, kind: "person" }],
      [{ name: "Ana\nSilva", kind: "person" }],
      [{ name: `Ana${"\u2028"}Silva`, kind: "person" }],
      [{ name: "Ana\u0007", kind: "person" }],
      [{ name: " Ana", kind: "person" }],
      [{ name: "Ana ", kind: "person" }],
      [{ name: "Ana", kind: "person", note: 1 }],
      [{ name: 7, kind: "person" }],
      ["Ana"],
      [null],
      { name: "Ana", kind: "person" },
      "Ana",
    ];
    for (const about of refused) {
      expect(decodeClientFrame(at(about))).toEqual({ ok: false, code: "invalid_frame" });
      expect(decodeServerFrame(listed(about))).toEqual({ ok: false, code: "invalid_frame" });
    }
    // half of a pair alone, which no subject's name may hold: never written, and never read, as the strict parser refuses its escape
    expect(refusalOf(() => encodeClientFrame({ type: "note_add", opId: "op-1", text: "x", about: [{ name: "Ana\ud83e", kind: "person" }] }))).toBe(
      "invalid_frame",
    );
    expect(decodeClientFrame('{"v":1,"type":"note_add","opId":"op-1","text":"x","about":[{"name":"\\ud83e","kind":"person"}]}')).toEqual({
      ok: false,
      code: "malformed",
    });
    expect(decodeClientFrame(at([{ name: widestName, kind: longestKind }]))).toMatchObject({ ok: true });
    // only a correction takes an empty list, which takes the subjects away; a page, a note, a was, an add and a put-back hold none for none
    const edit = (about: unknown) => JSON.stringify({ v: 1, type: "note_edit", opId: "op-1", store: "store-a", note: 1, version: 1, about });
    expect(decodeClientFrame(edit([]))).toMatchObject({ ok: true, frame: { about: [] } });
    const restore = (about: unknown) => JSON.stringify({ v: 1, type: "note_restore", opId: "op-1", store: "store-a", note: 1, text: "x", about });
    expect(decodeClientFrame(restore([]))).toEqual({ ok: false, code: "invalid_frame" });
    const was = JSON.stringify({ v: 1, type: "note", note: 1, version: 2, gone: AT, cause: "turn", was: { text: "x", about: [] } });
    expect(decodeServerFrame(was)).toEqual({ ok: false, code: "invalid_frame" });
    // a removed note holds nothing of what it was about, only its words before do
    expect(decodeServerFrame(JSON.stringify({ v: 1, type: "note", note: 1, version: 2, gone: AT, cause: "device", about: [ana] }))).toEqual({
      ok: false,
      code: "invalid_frame",
    });
    // the store's own rule past the frame's limits is the server's to answer: the frame carries a name that is the person, or twice
    expect(decodeClientFrame(at([{ name: "me", kind: "person" }]))).toMatchObject({ ok: true });
    expect(decodeClientFrame(at([ana, { name: "ana", kind: "place" }]))).toMatchObject({ ok: true });
  });

  test("takes a correction of subjects alone, and still refuses one that changes nothing", () => {
    const bare = { type: "note_edit", opId: "op-1", store: "store-a", note: 1, version: 1 } as const;
    expect(refusalOf(() => encodeClientFrame(bare as unknown as NoteOpFrame))).toBe("invalid_frame");
    expect(decodeClientFrame(encodeClientFrame({ ...bare, about: [] }))).toEqual({ ok: true, frame: { ...bare, about: [] } });
  });

  // Rule 184: the subjects go to no older connection, and each frame without them is the frame 1.11 sent.
  test("writes a note's subjects only for a connection of the minor that added them", () => {
    const words = { text: "Ana moved", topic: "Moves" } as const;
    const page = (about?: readonly NoteSubject[]): ServerFrame => ({
      type: "notes_page",
      requestId: "list-1",
      notes: [
        { note: 5, version: 1, at: AT, by: "you", text: "Rui", ...(about === undefined ? {} : { about: [...about] }) },
        { note: 4, version: 1, at: AT, by: "you", text: "no subject" },
      ],
      more: true,
      store: "store-a",
    });
    const { about: _, ...bareKept } = kept;
    const cases: readonly (readonly [ServerFrame, ServerFrame])[] = [
      [kept, bareKept],
      [
        { ...kept, turn: "turn-1", was: { ...words, about: [ana] } },
        { ...bareKept, turn: "turn-1", was: words },
      ],
      [
        { ...bareKept, was: { ...words, about: [ana] } },
        { ...bareKept, was: words },
      ],
      [
        { type: "note", note: 4, version: 3, gone: AT, cause: "turn", was: { ...words, about: [ana] } },
        { type: "note", note: 4, version: 3, gone: AT, cause: "turn", was: words },
      ],
      [page([ana]), page()],
    ];
    for (const [named, bare] of cases) {
      expect(frameMinor(named)).toBe(frameMinor(bare));
      expect(decodeServerFrame(encodeServerFrame(named, NOTE_SUBJECTS_MINOR))).toEqual({ ok: true, frame: named });
      expect(decodeServerFrame(encodeServerFrame(named))).toEqual({ ok: true, frame: named });
      expect(encodeServerFrame(named, NOTE_SUBJECTS_MINOR - 1)).toBe(encodeServerFrame(bare, NOTE_SUBJECTS_MINOR - 1));
      expect(decodeServerFrame(encodeServerFrame(named, NOTE_SUBJECTS_MINOR - 1))).toMatchObject({ ok: true, frame: bare });
      expect(forMinor(named, NOTE_SUBJECTS_MINOR)).toBe(named);
      // a frame with nothing to take away goes as it is
      expect(forMinor(bare, NOTE_SUBJECTS_MINOR - 1)).toBe(bare);
    }
    // below the minor before, the turn goes too, and a type the connection lacks is still refused
    expect(decodeServerFrame(encodeServerFrame({ ...kept, turn: "turn-1" }, TURN_NAMES_MINOR - 1))).toEqual({ ok: true, frame: bareKept });
    expect(refusalOf(() => encodeServerFrame(kept, 6))).toBe("unknown_frame");
  });

  test("takes an op's subjects only on a connection of the minor that added them", () => {
    const newer = { role: "client", minor: NOTE_SUBJECTS_MINOR } as const;
    const older = { role: "client", minor: NOTE_SUBJECTS_MINOR - 1 } as const;
    const ops: NoteOpFrame[] = [
      { type: "note_add", opId: "op-1", text: "Ana moved", about: [ana] },
      { type: "note_edit", opId: "op-2", store: "store-a", note: 4, version: 2, text: "Ana moved", about: [ana] },
      { type: "note_edit", opId: "op-3", store: "store-a", note: 4, version: 2, about: [] },
      { type: "note_restore", opId: "op-4", store: "store-a", note: 4, text: "Ana moved", about: [ana] },
    ];
    for (const op of ops) {
      expect(noteOpFits(op, NOTE_SUBJECTS_MINOR)).toBe(true);
      expect(noteOpFits(op, NOTE_SUBJECTS_MINOR - 1)).toBe(false);
      expect(receiveClientFrame("open", encodeClientFrame(op), newer)).toEqual({ ok: true, phase: "open", frame: op });
      expect(receiveClientFrame("open", encodeClientFrame(op), older)).toEqual({ ok: false, code: "invalid_frame", close: false });
      const { about: _, ...without } = op as NoteOpFrame & { about?: unknown };
      if (without.type !== "note_edit" || "text" in without) {
        // without them the op is the one 1.11 took, on either
        expect(receiveClientFrame("open", encodeClientFrame(without as NoteOpFrame), older)).toMatchObject({ ok: true });
        expect(receiveClientFrame("open", encodeClientFrame(without as NoteOpFrame), newer)).toMatchObject({ ok: true });
      }
    }
    // an op that names no subject fits every minor that has it; the import and the removal have none to name
    expect(noteOpFits({ type: "notes_import", opId: "op-5", batch: "b-1", from: "paste", lines: ["x"] }, 7)).toBe(true);
    // An import that is a task is one of its own minor (rule 297).
    const task: NoteOpFrame = { type: "notes_import", opId: "op-5", batch: "b-1", from: "chatgpt", lines: ["x"], task: true, total: 3 };
    expect(noteOpFits(task, IMPORT_TASK_MINOR)).toBe(true);
    expect(noteOpFits(task, IMPORT_TASK_MINOR - 1)).toBe(false);
    expect(noteOpFits({ type: "notes_remove", opId: "op-6", store: "store-a", through: 3 }, 7)).toBe(true);
    expect(decodeClientFrame('{"v":1,"type":"notes_import","opId":"op-5","batch":"b-1","from":"paste","lines":["x"],"about":[]}')).toEqual({
      ok: false,
      code: "invalid_frame",
    });
  });

  test("hands on the subjects a note frame holds as the note it shows", () => {
    expect(keptNoteOf(kept)).toEqual({ note: 4, version: 2, at: AT, by: "sylo", text: "Ana moved to Lisbon", about: [ana, lisbon] });
    const { about: _, ...bare } = kept;
    expect(keptNoteOf(bare)).not.toHaveProperty("about");
  });

  // Rule 181: a page's 16000 code points count its subjects' names, so the widest page still fits its frame with a fifth to spare.
  test("fits the widest page of notes about subjects within the frame limit, and refuses one code point more", () => {
    const widestNote = (id: number, about: readonly NoteSubject[], text: number) => ({
      note: Number.MAX_SAFE_INTEGER - id,
      version: Number.MAX_SAFE_INTEGER,
      at: Number.MAX_SAFE_INTEGER,
      by: "import" as const,
      text: widest(text),
      changed: Number.MAX_SAFE_INTEGER,
      topic: "\u{1F994}",
      from: "f".repeat(32),
      batch: longestId,
      seq: Number.MAX_SAFE_INTEGER,
      about: [...about],
    });
    const each = MAX_PAGE_TEXT / MAX_PAGE_NOTES;
    // three subjects of 48 four-byte characters on every note, the brief's measure: the words get what is left
    const named = Array.from({ length: MAX_NOTE_SUBJECTS }, (_, index): NoteSubject => ({ name: `${widestName.slice(0, -2)}${index}`, kind: longestKind }));
    const longNames = Array.from({ length: MAX_PAGE_NOTES }, (_, index) => widestNote(index, named, each - 1 - MAX_NOTE_SUBJECTS * MAX_SUBJECT_NAME));
    // the most bytes a code point of names can buy: three one-character names, each with the longest kind, and every other point a six-byte escape
    const short = Array.from({ length: MAX_NOTE_SUBJECTS }, (_, index): NoteSubject => ({ name: String.fromCodePoint(0x1f994 + index), kind: longestKind }));
    const shortNames = Array.from({ length: MAX_PAGE_NOTES }, (_, index) => widestNote(index, short, each - 1 - MAX_NOTE_SUBJECTS));
    const sizes: number[] = [];
    for (const notes of [longNames, shortNames]) {
      expect(notes.reduce((length, note) => length + noteTextLength(note), 0)).toBe(MAX_PAGE_TEXT);
      const page = encodeServerFrame({ type: "notes_page", requestId: longestId, notes, more: true, store: longestId });
      sizes.push(utf8Length(page));
      // measured: 100103 bytes with the long names, 114653 with the short ones, against 131072
      expect(utf8Length(page)).toBeLessThan(MAX_FRAME_BYTES - 16_000);
      // one code point more is past the page's limit, in a name where one has room, else in the words: the encoder refuses it
      const [first, ...rest] = notes;
      const [main, ...others] = first?.about ?? [];
      if (first === undefined || main === undefined) {
        throw new Error("no note");
      }
      const grown =
        [...main.name].length < MAX_SUBJECT_NAME ? { ...first, about: [{ ...main, name: `${main.name}x` }, ...others] } : { ...first, text: `${first.text}x` };
      const past = [grown, ...rest];
      expect(refusalOf(() => encodeServerFrame({ type: "notes_page", requestId: longestId, notes: past, more: true, store: longestId }))).toBe("invalid_frame");
    }
    // were the names not counted, three of the longest on every note of the widest page of the minor before would be past the frame
    // (measured: 143303 bytes)
    const uncounted = Array.from({ length: MAX_PAGE_NOTES }, (_, index) => widestNote(index, named, each - 1));
    const wire = JSON.stringify({ v: 1, type: "notes_page", requestId: longestId, notes: uncounted, more: true, store: longestId });
    expect(utf8Length(wire)).toBeGreaterThan(MAX_FRAME_BYTES);
    expect(Math.max(...sizes)).toBeGreaterThan(100_000);
  });

  test("fits a note with the most subjects, before and after, and each op with them, within the frame limit", () => {
    const three = Array.from({ length: MAX_NOTE_SUBJECTS }, (_, index): NoteSubject => ({ name: `${widestName.slice(0, -2)}${index}`, kind: longestKind }));
    const frames = [
      encodeServerFrame({
        type: "note",
        note: Number.MAX_SAFE_INTEGER,
        version: Number.MAX_SAFE_INTEGER,
        at: Number.MAX_SAFE_INTEGER,
        by: "import",
        text: widest(MAX_NOTE_TEXT),
        changed: Number.MAX_SAFE_INTEGER,
        topic: "\u{1F994}".repeat(MAX_NOTE_TOPIC),
        from: "f".repeat(32),
        batch: longestId,
        seq: Number.MAX_SAFE_INTEGER,
        about: three,
        cause: "run",
        thread: longestId,
        runId: longestId,
        was: { text: widest(MAX_NOTE_TEXT), topic: "\u{1F994}".repeat(MAX_NOTE_TOPIC), about: three },
      }),
      encodeClientFrame({ type: "note_add", opId: longestId, text: widest(MAX_NOTE_TEXT), topic: "\u{1F994}".repeat(MAX_NOTE_TOPIC), about: three }),
      encodeClientFrame({
        type: "note_edit",
        opId: longestId,
        store: longestId,
        note: Number.MAX_SAFE_INTEGER,
        version: Number.MAX_SAFE_INTEGER,
        text: widest(MAX_NOTE_TEXT),
        topic: "\u{1F994}".repeat(MAX_NOTE_TOPIC),
        about: three,
      }),
      encodeClientFrame({
        type: "note_restore",
        opId: longestId,
        store: longestId,
        note: Number.MAX_SAFE_INTEGER,
        text: widest(MAX_NOTE_TEXT),
        topic: "\u{1F994}".repeat(MAX_NOTE_TOPIC),
        about: three,
      }),
    ];
    for (const text of frames) {
      expect(utf8Length(text)).toBeLessThan(MAX_FRAME_BYTES / 4);
    }
  });
});

function fail(): never {
  throw new Error("no note");
}

describe("what the person would like to be called", () => {
  const AtTime = Date.UTC(2026, 9, 14, 12, 0, 0);
  const named = { type: "profile", name: "Pip", character: "hedgehog", personName: "Hamed", at: AtTime } as const;

  test("travels on both profiles from its minor on, and a connection below it gets your Sylo's without it", () => {
    expect(decodeServerFrame(encodeServerFrame(named, PERSON_NAME_MINOR))).toEqual({ ok: true, frame: named });
    const { personName: _, ...older } = named;
    expect(decodeServerFrame(encodeServerFrame(named, PERSON_NAME_MINOR - 1))).toEqual({ ok: true, frame: older });
    expect(decodeServerFrame(encodeServerFrame(named, 0))).toEqual({ ok: true, frame: older });
  });

  test("a device's profile carries it only where the connection's minor does, a name taken away included", () => {
    for (const personName of ["Hamed", null]) {
      const wire = encodeClientFrame({ type: "profile", name: "Pip", character: "hedgehog", personName });
      expect(receiveClientFrame("open", wire, { role: "client", minor: PERSON_NAME_MINOR })).toMatchObject({ ok: true, frame: { personName } });
      expect(receiveClientFrame("open", wire, { role: "client", minor: PERSON_NAME_MINOR - 1 })).toMatchObject({
        ok: false,
        code: "invalid_frame",
        close: false,
      });
    }
    const bare = encodeClientFrame({ type: "profile", name: "Pip", character: "hedgehog" });
    expect(receiveClientFrame("open", bare, { role: "client", minor: PERSON_NAME_MINOR - 1 })).toMatchObject({ ok: true });
  });

  test("holds a name of 40 code points at most, one line, with no space at either end; your Sylo never says null", () => {
    const longest = "\u{1F994}".repeat(MAX_PERSON_NAME);
    expect(decodeClientFrame(encodeClientFrame({ type: "profile", name: "Pip", character: "hedgehog", personName: longest }))).toMatchObject({ ok: true });
    for (const personName of ["", " Hamed", "Ha\nmed", `${longest}x`]) {
      expect(() => encodeClientFrame({ type: "profile", name: "Pip", character: "hedgehog", personName })).toThrow(FrameError);
    }
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...named, personName: null }))).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  test("holds nothing that hides, reorders or breaks the line it is written on: no invisible format character but the joiners, no line or paragraph separator", () => {
    // it goes into your Sylo's prompt ("Call them …"), so nothing in it may hide words from the person or start a line of its own
    // biome-ignore lint/security/noSecrets: characters a name may or may not hold, and a Persian name; not a secret.
    for (const personName of ["Ha\u202Emed", "Ha\u2066med", "Ha\u200Bmed", "Ha\uFEFFmed", "Ha\u00ADmed", "Ham\u{E0041}ed", "Ha\u2028med", "Ha\u2029med"]) {
      expect(() => encodeClientFrame({ type: "profile", name: "Pip", character: "hedgehog", personName })).toThrow(FrameError);
      expect(personNameProblem(personName)).toBe("malformed");
    }
    // the joiners some names are written with stay: Persian's zero-width non-joiner, and an emoji's joiner
    // biome-ignore lint/security/noSecrets: characters a name may or may not hold, and a Persian name; not a secret.
    for (const personName of ["محمد\u200Cرضا", "👩\u200D💻 Ana"]) {
      expect(decodeClientFrame(encodeClientFrame({ type: "profile", name: "Pip", character: "hedgehog", personName }))).toMatchObject({ ok: true });
      expect(personNameProblem(personName)).toBeUndefined();
    }
  });
});

describe("pages", () => {
  const pageId = "AAECAwQFBgcICQoLDA0ODw";
  const otherId = "AAECAwQFBgcICQoLDA0OEA";
  const line = { page: pageId, address: "person/ana", title: "Ana", version: 2, by: "you" as const, at: AT, size: 42 };
  const whole = {
    store: "store-a",
    page: pageId,
    address: "person/ana",
    title: "Ana",
    article: "Ana is a [[person/ana|friend]] [^n4].",
    version: 2,
    by: "you" as const,
    at: AT,
    pins: 1,
    conflicts: 0,
  };
  // The longest address: the longest kind and the longest slug.
  const longestAddress = `decision/${"a".repeat(MAX_PAGE_SLUG)}`;
  const widestTitle = "\u{1F994}".repeat(MAX_PAGE_TITLE);
  const widestName = "\u{1F994}".repeat(MAX_SUBJECT_NAME);
  const longestKind = noteSubjectKinds.reduce((longest, kind) => (kind.length > longest.length ? kind : longest));

  test("round-trips every page frame, each from the side that sends it", () => {
    const client = [
      { type: "pages_list", requestId: "list-1" },
      { type: "pages_list", requestId: "list-2", before: { at: AT, page: pageId } },
      { type: "page_get", requestId: "get-1", page: pageId },
      { type: "page_get", requestId: "get-2", address: "person/you" },
      { type: "page_edit", opId: "op-1", store: "store-a", page: pageId, version: 2, article: "Ana." },
      { type: "page_edit", opId: "op-2", store: "store-a", subject: { name: "Ana", kind: "person" }, version: 0, article: "Ana." },
      { type: "page_edit", opId: "op-3", store: "store-a", you: true, version: 0, article: "" },
      { type: "page_remove", opId: "op-4", store: "store-a", page: pageId, version: 3 },
    ] as const;
    for (const frame of client) {
      expect(decodeClientFrame(encodeClientFrame(frame))).toEqual({ ok: true, frame });
    }
    const server: ServerFrame[] = [
      { type: "pages", store: "store-a", count: 2, changed: AT },
      { type: "pages", store: "store-a", count: 2, changed: AT + 1, after: AT },
      { type: "pages_page", requestId: "list-1", pages: [line, { ...line, page: otherId, at: AT - 1 }], more: true, store: "store-a" },
      { type: "pages_page", requestId: "list-1", pages: [], more: false, code: "no_keys" },
      { type: "page", ...line },
      { type: "page", page: pageId, version: 3, gone: AT },
      { type: "page_article", requestId: "get-1", ...whole },
      { type: "page_article", opId: "op-1", ...whole },
      { type: "page_article", requestId: "get-1", ...whole, article: "" },
      { type: "page_article", requestId: "get-1", code: "gone" },
      { type: "page_result", opId: "op-1", outcome: "done", page: pageId, version: 3 },
      { type: "page_result", opId: "op-1", outcome: "done", page: pageId, version: 3, long: true },
      { type: "page_result", opId: "op-1", outcome: "refused", code: "changed" },
      { type: "page_result", opId: "op-1", outcome: "refused", code: "article_unparsed", line: 7 },
      { type: "page_result", opId: "op-1", outcome: "refused", code: "citation_unknown", ref: "n12" },
      { type: "page_result", opId: "op-1", outcome: "refused", code: "citation_foreign", ref: "t3", line: 2 },
    ];
    for (const frame of server) {
      expect(frameMinor(frame)).toBe(PAGES_MINOR);
      expect(decodeServerFrame(encodeServerFrame(frame))).toEqual({ ok: true, frame });
    }
  });

  test("refuses page frames whose members don't hold together, from a client and from the server", () => {
    const refusedFromClient = [
      { type: "pages_list", requestId: "list-1", before: { at: AT } },
      { type: "page_get", requestId: "get-1" },
      { type: "page_get", requestId: "get-1", page: pageId, address: "person/ana" },
      { type: "page_get", requestId: "get-1", page: "short" },
      { type: "page_get", requestId: "get-1", address: "Person/Ana" },
      { type: "page_get", requestId: "get-1", address: "people/ana" },
      { type: "page_get", requestId: "get-1", address: "person/ana/more" },
      { type: "page_get", requestId: "get-1", address: "person/-ana" },
      { type: "page_get", requestId: "get-1", address: `person/${"a".repeat(MAX_PAGE_SLUG + 1)}` },
      // a page by its id at version 0, a page to make at a version, two targets, none
      { type: "page_edit", opId: "op-1", store: "store-a", page: pageId, version: 0, article: "Ana." },
      { type: "page_edit", opId: "op-1", store: "store-a", you: true, version: 1, article: "Ana." },
      { type: "page_edit", opId: "op-1", store: "store-a", you: true, page: pageId, version: 1, article: "Ana." },
      { type: "page_edit", opId: "op-1", store: "store-a", version: 0, article: "Ana." },
      { type: "page_edit", opId: "op-1", store: "store-a", you: false, version: 0, article: "Ana." },
      { type: "page_edit", opId: "op-1", page: pageId, version: 1, article: "Ana." },
      { type: "page_edit", opId: "op-1", store: "store-a", subject: { name: "Ana" }, version: 0, article: "Ana." },
      { type: "page_edit", opId: "op-1", store: "store-a", page: pageId, version: 1, article: "a".repeat(MAX_ARTICLE_BYTES + 1) },
      { type: "page_remove", opId: "op-1", store: "store-a", page: pageId, version: 0 },
      { type: "page_remove", opId: "op-1", page: pageId, version: 1 },
    ];
    for (const frame of refusedFromClient) {
      expect(decodeClientFrame(JSON.stringify({ v: 1, ...frame }))).toMatchObject({ ok: false, code: "invalid_frame" });
    }
    // a lone surrogate in an article never leaves an encoder, and a strict parser refuses its escape
    const lone = { type: "page_edit", opId: "op-1", store: "store-a", page: pageId, version: 1, article: "Ana \ud800" } as PageEditFrame;
    expect(refusalOf(() => encodeClientFrame(lone))).toBe("invalid_frame");
    expect(decodeClientFrame(JSON.stringify({ v: 1, ...lone }))).toMatchObject({ ok: false, code: "malformed" });
    const { pins: _, ...withoutPins } = whole;
    const refusedFromServer = [
      { type: "pages_page", requestId: "list-1", pages: [line, { ...line, at: AT - 1 }], more: false, store: "store-a" },
      { type: "pages_page", requestId: "list-1", pages: [{ ...line, at: AT - 1 }, line], more: false, store: "store-a" },
      { type: "pages_page", requestId: "list-1", pages: [line, { ...line, page: "AAECAwQFBgcICQoLDA0ODx" }], more: false, store: "store-a" },
      { type: "pages_page", requestId: "list-1", pages: [line], more: false },
      { type: "pages_page", requestId: "list-1", pages: [line], more: false, code: "no_keys" },
      { type: "pages_page", requestId: "list-1", pages: [], more: true, code: "busy" },
      {
        type: "pages_page",
        requestId: "list-1",
        pages: Array.from({ length: MAX_PAGE_LINES + 1 }, (_unused, n) => ({ ...line, at: AT - n })),
        more: false,
        store: "s",
      },
      { type: "page", ...line, article: "Ana." },
      { type: "page", page: pageId, version: 3, gone: AT, title: "Ana" },
      { type: "page", page: pageId, version: 3 },
      { type: "page", ...line, title: "Ana\nSilva" },
      { type: "page", ...line, title: " Ana" },
      { type: "page", ...line, size: MAX_ARTICLE_BYTES + 1 },
      { type: "page_article", ...whole },
      { type: "page_article", requestId: "get-1", opId: "op-1", ...whole },
      { type: "page_article", opId: "op-1", code: "gone" },
      { type: "page_article", requestId: "get-1", code: "gone", page: pageId },
      { type: "page_article", requestId: "get-1", ...withoutPins },
      { type: "page_result", opId: "op-1", outcome: "done" },
      { type: "page_result", opId: "op-1", outcome: "done", page: pageId, version: 3, code: "changed" },
      { type: "page_result", opId: "op-1", outcome: "done", page: pageId, version: 3, line: 2 },
      { type: "page_result", opId: "op-1", outcome: "refused" },
      { type: "page_result", opId: "op-1", outcome: "refused", code: "changed", page: pageId, version: 3 },
      { type: "page_result", opId: "op-1", outcome: "refused", code: "changed", page: pageId },
      { type: "page_result", opId: "op-1", outcome: "refused", code: "changed", version: 3 },
      { type: "page_result", opId: "op-1", outcome: "refused", code: "changed", long: true },
      { type: "page_result", opId: "op-1", outcome: "refused", code: "citation_unknown", ref: "n04" },
      { type: "page_result", opId: "op-1", outcome: "refused", code: "citation_unknown", ref: "x4" },
      { type: "page_result", opId: "op-1", outcome: "refused", code: "article_unparsed", line: 0 },
    ];
    for (const frame of refusedFromServer) {
      expect([frame, decodeServerFrame(JSON.stringify({ v: 1, ...frame }))]).toMatchObject([frame, { ok: false, code: "invalid_frame" }]);
    }
  });

  test("gives a connection of minor 12 none of the page frames, and takes none from it", () => {
    const server: ServerFrame[] = [
      { type: "pages", store: "store-a", count: 0, changed: 0 },
      { type: "pages_page", requestId: "list-1", pages: [], more: false, store: "store-a" },
      { type: "page", page: pageId, version: 2, gone: AT },
      { type: "page_article", requestId: "get-1", code: "gone" },
      { type: "page_result", opId: "op-1", outcome: "refused", code: "gone" },
    ];
    for (const frame of server) {
      expect(refusalOf(() => encodeServerFrame(frame, PAGES_MINOR - 1))).toBe("unknown_frame");
      expect(decodeServerFrame(encodeServerFrame(frame, PAGES_MINOR))).toEqual({ ok: true, frame });
    }
    const older = { role: "client", minor: PAGES_MINOR - 1 } as const;
    const newer = { role: "client", minor: PAGES_MINOR } as const;
    const client = [
      { type: "pages_list", requestId: "list-1" },
      { type: "page_get", requestId: "get-1", page: pageId },
      { type: "page_edit", opId: "op-1", store: "store-a", page: pageId, version: 2, article: "Ana." },
      { type: "page_remove", opId: "op-1", store: "store-a", page: pageId, version: 2 },
    ] as const;
    for (const frame of client) {
      expect(receiveClientFrame("open", encodeClientFrame(frame), older)).toMatchObject({ ok: false, code: "unknown_frame", close: false });
      expect(receiveClientFrame("open", encodeClientFrame(frame), newer)).toMatchObject({ ok: true, frame });
    }
  });

  // Rule 194: the largest article in its frame, both ways, at its widest; and past rule 1's limit only these two frames, on a connection
  // that takes them.
  test("fits the largest article in a page_edit and a page_article at its widest, and refuses a byte more", () => {
    const articles = {
      // every byte a control character, which JSON writes as a six-byte escape: the widest an article's frame can be
      escapes: "\u0001".repeat(MAX_ARTICLE_BYTES),
      quotes: '"'.repeat(MAX_ARTICLE_BYTES),
      twoBytes: "\u00e9".repeat(MAX_ARTICLE_BYTES / 2),
      threeBytes: "\u4e2d".repeat(Math.floor(MAX_ARTICLE_BYTES / 3)),
      fourBytes: "\u{1F994}".repeat(MAX_ARTICLE_BYTES / 4),
    };
    const sizes: Record<string, number> = {};
    for (const [name, text] of Object.entries(articles)) {
      expect(utf8Length(text)).toBeGreaterThan(MAX_ARTICLE_BYTES - 3);
      expect(utf8Length(text)).toBeLessThanOrEqual(MAX_ARTICLE_BYTES);
      const edit = encodeClientFrame({
        type: "page_edit",
        opId: longestId,
        store: longestId,
        subject: { name: widestName, kind: longestKind },
        version: 0,
        article: text,
      });
      const answer: PageArticleFrame = {
        type: "page_article",
        opId: longestId,
        ...whole,
        store: longestId,
        address: longestAddress,
        title: widestTitle,
        article: text,
        version: Number.MAX_SAFE_INTEGER,
        at: Number.MAX_SAFE_INTEGER,
        pins: Number.MAX_SAFE_INTEGER,
        conflicts: Number.MAX_SAFE_INTEGER,
      };
      const read = encodeServerFrame(answer);
      sizes[name] = Math.max(utf8Length(edit), utf8Length(read));
      expect(utf8Length(read)).toBeLessThanOrEqual(MAX_PAGE_FRAME_BYTES);
      expect(decodeServerFrame(read)).toEqual({ ok: true, frame: answer });
      expect(receiveClientFrame("open", edit, { role: "client", minor: PAGES_MINOR })).toMatchObject({ ok: true, frame: { type: "page_edit", article: text } });
      // one byte more than the store keeps is no article either way
      const over = `${text}${"a".repeat(MAX_ARTICLE_BYTES - utf8Length(text) + 1)}`;
      expect(refusalOf(() => encodeServerFrame({ ...answer, article: over }))).toBe("invalid_frame");
      expect(refusalOf(() => encodeClientFrame({ type: "page_edit", opId: "op-1", store: "store-a", page: pageId, version: 1, article: over }))).toBe(
        "invalid_frame",
      );
    }
    // measured: 786805 bytes for the escapes, past rule 1's 131072 for every one of them, the four-byte text included
    expect(sizes.escapes).toBeGreaterThan(MAX_ARTICLE_BYTES * 6);
    expect(sizes.escapes).toBeLessThan(MAX_PAGE_FRAME_BYTES - 200_000);
    for (const size of Object.values(sizes)) {
      expect(size).toBeGreaterThan(MAX_FRAME_BYTES);
    }
  });

  test("takes a frame past rule 1's limit only when it carries an article, on a connection that takes it, up to its own limit", () => {
    const newer = { role: "client", minor: PAGES_MINOR } as const;
    const edit = encodeClientFrame({ type: "page_edit", opId: "op-1", store: "store-a", page: pageId, version: 1, article: "Ana." });
    // white space between tokens is allowed (rule 2): the same frame, padded to the limit and a byte past it
    const padded = (body: string, bytes: number) => `${body.slice(0, -1)}${" ".repeat(bytes - utf8Length(body))}}`;
    expect(receiveClientFrame("open", padded(edit, MAX_PAGE_FRAME_BYTES), newer)).toMatchObject({ ok: true, frame: { type: "page_edit" } });
    expect(receiveClientFrame("open", padded(edit, MAX_PAGE_FRAME_BYTES + 1), newer)).toMatchObject({ ok: false, code: "frame_too_large" });
    // on a connection of the minor before, the same frame past rule 1's limit is too large, as anything that long always was
    expect(receiveClientFrame("open", padded(edit, MAX_FRAME_BYTES + 1), { role: "client", minor: PAGES_MINOR - 1 })).toMatchObject({
      ok: false,
      code: "frame_too_large",
    });
    // any other frame past rule 1's limit, a page's other frames among them, is too large, valid or not
    const others = [
      encodeClientFrame({ type: "note_add", opId: "op-1", text: "Likes oat milk" }),
      encodeClientFrame({ type: "page_remove", opId: "op-1", store: "store-a", page: pageId, version: 1 }),
      encodeClientFrame({ type: "page_get", requestId: "get-1", page: pageId }),
    ];
    for (const text of others) {
      expect(receiveClientFrame("open", padded(text, MAX_FRAME_BYTES), newer)).toMatchObject({ ok: true });
      expect(receiveClientFrame("open", padded(text, MAX_FRAME_BYTES + 1), newer)).toMatchObject({ ok: false, code: "frame_too_large" });
    }
    expect(receiveClientFrame("open", `${"[".repeat(10)}${" ".repeat(MAX_FRAME_BYTES)}`, newer)).toMatchObject({ ok: false, code: "frame_too_large" });
    expect(receiveClientFrame("open", padded(edit.replace('"v":1', '"v":2'), MAX_FRAME_BYTES + 1), newer)).toMatchObject({
      ok: false,
      code: "frame_too_large",
    });
    // a server's article past rule 1's limit reads; any other server frame that long doesn't
    const answer = encodeServerFrame({ type: "page_article", requestId: "get-1", ...whole });
    expect(decodeServerFrame(padded(answer, MAX_FRAME_BYTES + 1))).toMatchObject({ ok: true, frame: { type: "page_article" } });
    expect(decodeServerFrame(padded(answer, MAX_PAGE_FRAME_BYTES + 1))).toMatchObject({ ok: false, code: "frame_too_large" });
    // every other server frame of a page's past rule 1's limit is too large, however valid
    const serverOthers = [
      encodeServerFrame({ type: "page", ...line }),
      encodeServerFrame({ type: "pages", store: "store-a", count: 1, changed: AT }),
      encodeServerFrame({ type: "pages_page", requestId: "list-1", pages: [line], more: false, store: "store-a" }),
      encodeServerFrame({ type: "page_result", opId: "op-1", outcome: "done", page: pageId, version: 3 }),
    ];
    for (const text of serverOthers) {
      expect(decodeServerFrame(padded(text, MAX_FRAME_BYTES))).toMatchObject({ ok: true });
      expect(decodeServerFrame(padded(text, MAX_FRAME_BYTES + 1))).toMatchObject({ ok: false, code: "frame_too_large" });
    }
    // each of the two goes long only the way it travels: a page_article to the server, or a page_edit to a client, is too large
    expect(receiveClientFrame("open", padded(answer, MAX_FRAME_BYTES + 1), newer)).toMatchObject({ ok: false, code: "frame_too_large" });
    expect(decodeServerFrame(padded(edit, MAX_FRAME_BYTES + 1))).toMatchObject({ ok: false, code: "frame_too_large" });
    expect([...ARTICLE_FRAME_TYPES].sort()).toEqual(["page_article", "page_edit"]);
    // and an encoder refuses to write any other frame past rule 1's limit, as before
    expect(refusalOf(() => encodeServerFrame({ type: "pages_page", requestId: longestId, pages: [], more: false, store: longestId }))).toBeUndefined();
  });

  test("lets a feed_media run to 262144 bytes to a client of a minor that has it, and no other frame, and encodes the largest picture", () => {
    // biome-ignore lint/security/noSecrets: an id, which only looks random.
    const id = "01J9Z3K8M0Q5R7S2T4V6W8X0P1";
    const newer = { role: "client", minor: PAGES_MINOR } as const;
    const padded = (body: string, bytes: number) => `${body.slice(0, -1)}${" ".repeat(bytes - utf8Length(body))}}`;
    const frame = { type: "feed_media" as const, id, mime: "image/webp" as const, data: "A".repeat(MAX_FEED_MEDIA_TEXT) };
    const text = encodeServerFrame(frame);
    expect(utf8Length(text)).toBeLessThanOrEqual(MAX_FEED_MEDIA_FRAME_BYTES);
    expect(utf8Length(text)).toBeGreaterThan(MAX_FRAME_BYTES);
    expect(decodeServerFrame(text)).toEqual({ ok: true, frame });
    expect(decodeServerFrame(padded(text, MAX_FEED_MEDIA_FRAME_BYTES))).toMatchObject({ ok: true });
    expect(decodeServerFrame(padded(text, MAX_FEED_MEDIA_FRAME_BYTES + 1))).toMatchObject({ ok: false, code: "frame_too_large" });
    // one character more than the largest picture is not a picture
    expect(refusalOf(() => encodeServerFrame({ ...frame, data: `${frame.data}A` }))).toBe("invalid_frame");
    // it goes long only to a client: to the server it is unknown, and a frame of any other type is still held to rule 1's limit
    const gone = encodeServerFrame({ type: "feed_media", id, gone: true });
    expect(receiveClientFrame("open", padded(gone, MAX_FRAME_BYTES + 1), newer)).toMatchObject({ ok: false, code: "frame_too_large" });
    expect(frameLimit("feed_media")).toBe(MAX_FEED_MEDIA_FRAME_BYTES);
    expect(frameLimit("page_article")).toBe(MAX_PAGE_FRAME_BYTES);
    expect(frameLimit("feed_post")).toBe(MAX_FRAME_BYTES);
    // a connection before the minor that has it refuses to write it
    expect(refusalOf(() => encodeServerFrame({ type: "feed_media", id, gone: true }, FEED_VISUALS_MINOR - 1))).toBe("unknown_frame");
  });

  test("fits the longest list of pages within rule 1's limit, by its count alone", () => {
    const widestLine = (index: number) => ({
      page: `${index}`.padStart(22, "A"),
      address: longestAddress,
      title: widestTitle,
      version: Number.MAX_SAFE_INTEGER,
      by: "import" as const,
      at: Number.MAX_SAFE_INTEGER - index,
      size: MAX_ARTICLE_BYTES,
      importance: 100,
      importanceBy: "you" as const,
    });
    const pages = Array.from({ length: MAX_PAGE_LINES }, (_, index) => widestLine(index));
    const text = encodeServerFrame({ type: "pages_page", requestId: longestId, pages, more: true, store: longestId });
    // measured: about 25 KB, a fifth of the frame
    expect(utf8Length(text)).toBeLessThan(MAX_FRAME_BYTES / 4);
    expect(utf8Length(encodeServerFrame({ type: "page", ...widestLine(0) }))).toBeLessThan(1024);
  });
});

describe("the sticker book", () => {
  const AtTime = Date.UTC(2026, 10, 1, 12, 0, 0);
  const book: StickersFrame = { type: "stickers", earned: [{ id: "hello-named", at: AtTime, seen: false }], offered: ["hello-named"], introduced: false };

  test("its four frame types are 1.19's, which no older connection sends or gets", () => {
    for (const type of ["stickers", "sticker_result", "stickers_seen", "sticker_claim"]) {
      expect(typeMinors.get(type)).toBe(STICKERS_MINOR);
    }
    expect(decodeServerFrame(encodeServerFrame(book, STICKERS_MINOR))).toEqual({ ok: true, frame: book });
    expect(() => encodeServerFrame(book, STICKERS_MINOR - 1)).toThrow(FrameError);
    expect(() => encodeServerFrame({ type: "sticker_result", opId: "op-1", outcome: "done" }, STICKERS_MINOR - 1)).toThrow(FrameError);
    const claim = encodeClientFrame({ type: "sticker_claim", opId: "op-1", id: "hello-kept-words" });
    expect(receiveClientFrame("open", claim, { role: "client", minor: STICKERS_MINOR })).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", claim, { role: "client", minor: STICKERS_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
  });

  test("a hello's zone is taken whatever it names, and only refused past its length or as text a frame can't carry", () => {
    for (const zone of ["Europe/London", "Mars/Olympus Mons", "not a zone!"]) {
      const wire = encodeClientFrame({ type: "hello", minor: STICKERS_MINOR, afterSeq: 0, zone });
      expect(receiveClientFrame("hello", wire, { role: "client", minor: STICKERS_MINOR })).toMatchObject({ ok: true, phase: "open", frame: { zone } });
    }
    expect(() => encodeClientFrame({ type: "hello", minor: STICKERS_MINOR, afterSeq: 0, zone: "Z".repeat(65) })).toThrow(FrameError);
    expect(() => encodeClientFrame({ type: "hello", minor: STICKERS_MINOR, afterSeq: 0, zone: "Europe/\uD800" })).toThrow(FrameError);
  });

  test("the widest book fits its frame: every sticker earned with the longest id and look, and every id offered", () => {
    const longest = (n: number) => `a${String(n).padStart(3, "0")}${"b".repeat(MAX_STICKER_ID - 4)}`;
    const look = "L".repeat(64);
    const fullest: StickersFrame = {
      type: "stickers",
      earned: Array.from({ length: MAX_STICKERS_EARNED }, (_, n) => ({
        id: longest(n),
        at: Number.MAX_SAFE_INTEGER,
        seen: false,
        quiet: true as const,
        species: look,
        bot: look,
      })),
      offered: Array.from({ length: MAX_STICKERS_OFFERED }, (_, n) => longest(n)),
      introduced: true,
    };
    const text = encodeServerFrame(fullest);
    // measured: about 55 KB, two fifths of the frame
    expect(utf8Length(text)).toBeLessThan(MAX_FRAME_BYTES / 2);
  });
});

describe("the to-do list", () => {
  const at = Date.UTC(2026, 10, 1, 12, 0, 0);
  const list: TodosFrame = {
    type: "todos",
    items: [
      { id: "t-aaaaaaaaaa", starter: "connect", addedAt: at, state: "todo" },
      { id: "t-bbbbbbbbbb", starter: "connect-email", parent: "t-aaaaaaaaaa", addedAt: at, state: "done", doneAt: at, by: "fact" },
    ],
    order: ["t:t-aaaaaaaaaa", "r:routine-1"],
    offered: ["connect", "connect-email"],
  };

  test("its three frame types are 1.27's, which no older connection sends or gets", () => {
    for (const type of ["todos", "todo_result", "todo_op"]) {
      expect(typeMinors.get(type)).toBe(TODOS_MINOR);
    }
    expect(decodeServerFrame(encodeServerFrame(list, TODOS_MINOR))).toEqual({ ok: true, frame: list });
    expect(() => encodeServerFrame(list, TODOS_MINOR - 1)).toThrow(FrameError);
    expect(() => encodeServerFrame({ type: "todo_result", opId: "op-1", outcome: "done" }, TODOS_MINOR - 1)).toThrow(FrameError);
    const set = encodeClientFrame({ type: "todo_op", opId: "op-1", op: "set", id: "t-aaaaaaaaaa", done: true, via: "hand" });
    expect(receiveClientFrame("open", set, { role: "client", minor: TODOS_MINOR })).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", set, { role: "client", minor: TODOS_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
  });

  test("a browser's companion connection may tick a to-do, since nothing it opens reaches an account", () => {
    const set = encodeClientFrame({ type: "todo_op", opId: "op-1", op: "set", id: "t-aaaaaaaaaa", done: false, via: "hand" });
    expect(receiveClientFrame("open", set, { role: "companion", minor: TODOS_MINOR })).toMatchObject({ ok: true, frame: { type: "todo_op" } });
  });

  test("an op is a set with its item, state and way, or an order with its keys, and nothing mixed", () => {
    const set = { type: "todo_op", opId: "op-1", op: "set", id: "t-aaaaaaaaaa", done: true, via: "chat" } as const;
    expect(() => encodeClientFrame(set)).not.toThrow();
    const bad: object[] = [
      { ...set, via: undefined },
      { ...set, id: undefined },
      { ...set, done: undefined },
      { ...set, keys: [] },
      { ...set, via: "voice" },
      { ...set, id: "t-short" },
      { type: "todo_op", opId: "op-1", op: "order" },
      { type: "todo_op", opId: "op-1", op: "order", keys: ["t:t-aaaaaaaaaa"], id: "t-aaaaaaaaaa" },
      { type: "todo_op", opId: "op-1", op: "order", keys: ["t:t-aaaaaaaaaa", "t:t-aaaaaaaaaa"] },
      { type: "todo_op", opId: "op-1", op: "order", keys: ["x:t-aaaaaaaaaa"] },
      { type: "todo_op", opId: "op-1", op: "toggle", id: "t-aaaaaaaaaa" },
    ];
    for (const frame of bad) {
      expect(decodeClientFrame(JSON.stringify({ v: 1, ...frame }))).toEqual({ ok: false, code: "invalid_frame" });
    }
    const most = Array.from({ length: MAX_TODO_ORDER }, (_, n) => `r:routine-${n}`);
    expect(() => encodeClientFrame({ type: "todo_op", opId: "op-1", op: "order", keys: most })).not.toThrow();
    expect(() => encodeClientFrame({ type: "todo_op", opId: "op-1", op: "order", keys: [...most, "r:one-more"] })).toThrow(FrameError);
  });

  test("a list is items that stand alone or under one parent that is none's child, each a starter or a title and done with its when and how", () => {
    const item = list.items[0];
    const bad: object[] = [
      { ...list, items: [item, item] },
      { ...list, items: [{ ...list.items[1], parent: "t-cccccccccc" }] },
      { ...list, items: [{ ...list.items[1], parent: "t-bbbbbbbbbb" }] },
      { ...list, items: [{ ...list.items[0], parent: "t-aaaaaaaaaa" }] },
      { ...list, items: [{ ...item, title: "Both" }] },
      { ...list, items: [{ ...item, starter: undefined }] },
      { ...list, items: [{ ...item, state: "done" }] },
      { ...list, items: [{ ...item, doneAt: at, by: "hand" }] },
      { ...list, items: [{ ...list.items[1], by: undefined }] },
      { ...list, items: [{ ...item, title: "x\ny", starter: undefined }] },
      { ...list, order: ["t:t-aaaaaaaaaa", "t:t-aaaaaaaaaa"] },
      { ...list, offered: ["connect", "connect"] },
    ];
    for (const frame of bad) {
      expect(decodeServerFrame(JSON.stringify({ v: 1, ...frame }))).toEqual({ ok: false, code: "invalid_frame" });
    }
    const titled = { id: "t-dddddddddd", title: "Water the plants", addedAt: at, state: "todo" } as const;
    expect(decodeServerFrame(encodeServerFrame({ ...list, items: [...list.items, titled] }))).toMatchObject({ ok: true });
  });

  test("renaming a to-do is 1.46's: a rename op and an item's name, whole frames either way below it (rules 611 to 613)", () => {
    const rename = { type: "todo_op", opId: "op-1", op: "rename", id: "t-aaaaaaaaaa", name: "Call the bank" } as const;
    expect(frameMinor(rename)).toBe(TODO_NAME_MINOR);
    const order = { type: "todo_op", opId: "op-1", op: "order", keys: [] } as const;
    expect(frameMinor(order)).toBe(TODOS_MINOR);
    const wire = encodeClientFrame(rename);
    expect(receiveClientFrame("open", wire, { role: "client", minor: TODO_NAME_MINOR })).toMatchObject({ ok: true, frame: rename });
    // A member the connection's minor doesn't define, as `send`'s attachments are (rule 558): the frame is known and its members are not.
    expect(receiveClientFrame("open", wire, { role: "client", minor: TODO_NAME_MINOR - 1 })).toEqual({ ok: false, code: "invalid_frame", close: false });
    expect(receiveClientFrame("open", wire, { role: "client", minor: TODOS_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
    // A tick and an order stay as they were for a connection of 27 or more.
    const set = encodeClientFrame({ type: "todo_op", opId: "op-2", op: "set", id: "t-aaaaaaaaaa", done: true, via: "hand" });
    expect(receiveClientFrame("open", set, { role: "client", minor: TODO_NAME_MINOR - 1 })).toMatchObject({ ok: true });
    // No name takes the name back.
    expect(() => encodeClientFrame({ type: "todo_op", opId: "op-3", op: "rename", id: "t-aaaaaaaaaa" })).not.toThrow();
    const bad: object[] = [
      { ...rename, id: undefined },
      { ...rename, name: "" },
      { ...rename, name: " padded " },
      { ...rename, name: "two\nlines" },
      { ...rename, name: "x".repeat(MAX_TODO_TITLE + 1) },
      { ...rename, done: true },
      { ...rename, via: "hand" },
      { ...rename, keys: [] },
      { type: "todo_op", opId: "op-1", op: "set", id: "t-aaaaaaaaaa", done: true, via: "hand", name: "Nope" },
      { type: "todo_op", opId: "op-1", op: "order", keys: [], name: "Nope" },
    ];
    for (const frame of bad) {
      expect(decodeClientFrame(JSON.stringify({ v: 1, ...frame }))).toEqual({ ok: false, code: "invalid_frame" });
    }
    expect(() => encodeClientFrame({ ...rename, name: "x".repeat(MAX_TODO_TITLE) })).not.toThrow();
  });

  test("an item carries the person's name on a starter or a title, and a connection below 46 reads the list without any (rules 611 and 613)", () => {
    const named: TodosFrame = {
      ...list,
      items: [
        { ...list.items[0], name: "Wire up email" } as TodosFrame["items"][number],
        { id: "t-dddddddddd", title: "Water the plants", name: "Plants", addedAt: at, state: "todo" },
      ],
    };
    expect(decodeServerFrame(encodeServerFrame(named, TODO_NAME_MINOR))).toEqual({ ok: true, frame: named });
    const old = decodeServerFrame(encodeServerFrame(named, TODO_NAME_MINOR - 1));
    expect(old).toEqual({
      ok: true,
      frame: { ...named, items: [{ ...list.items[0] }, { id: "t-dddddddddd", title: "Water the plants", addedAt: at, state: "todo" }] },
    });
    expect(forMinor(named, TODO_NAME_MINOR - 1)).toEqual((old as { frame: ServerFrame }).frame);
    // A list with no name is the same frame, not a copy.
    expect(forMinor(list, TODO_NAME_MINOR - 1)).toBe(list);
    expect(forMinor(named, TODO_NAME_MINOR)).toBe(named);
    const bad: object[] = [
      { ...named, items: [{ ...named.items[0], name: "" }] },
      { ...named, items: [{ ...named.items[0], name: " padded" }] },
      { ...named, items: [{ ...named.items[0], name: "x\ny" }] },
      { ...named, items: [{ ...named.items[0], name: "x".repeat(MAX_TODO_TITLE + 1) }] },
    ];
    for (const frame of bad) {
      expect(decodeServerFrame(JSON.stringify({ v: 1, ...frame }))).toEqual({ ok: false, code: "invalid_frame" });
    }
  });

  test("200 starters, each with the longest name of the widest characters and the longest starter id, fit their frame (rule 611)", () => {
    const base32 = (n: number) => `t-${[...n.toString(8).padStart(10, "0")].map((digit) => "abcdefgh"[Number(digit)]).join("")}`;
    const items = Array.from({ length: MAX_TODO_ITEMS }, (_, n) => ({
      id: base32(n),
      starter: `s${String(n).padStart(3, "0")}${"b".repeat(MAX_STARTER_ID - 4)}`,
      name: "\u3042".repeat(MAX_TODO_TITLE),
      ...(n >= 100 ? { parent: base32(n - 100) } : {}),
      addedAt: Number.MAX_SAFE_INTEGER,
      state: "done" as const,
      doneAt: Number.MAX_SAFE_INTEGER,
      by: "already" as const,
    }));
    const widestList: TodosFrame = { type: "todos", items, order: [], offered: [] };
    expect(utf8Length(encodeServerFrame(widestList))).toBeLessThan(MAX_FRAME_BYTES);
  });

  test("a result has a code exactly when it was refused", () => {
    expect(() => encodeServerFrame({ type: "todo_result", opId: "op-1", outcome: "refused", code: "unknown" })).not.toThrow();
    expect(() => encodeServerFrame({ type: "todo_result", opId: "op-1", outcome: "refused" })).toThrow(FrameError);
    expect(() => encodeServerFrame({ type: "todo_result", opId: "op-1", outcome: "done", code: "busy" })).toThrow(FrameError);
  });

  test("the widest list fits its frame: 200 items with the longest titles, 400 order keys and every starter offered", () => {
    // Distinct ids spelled with letters alone, which base32 allows.
    const base32 = (n: number) => `t-${[...n.toString(8).padStart(10, "0")].map((digit) => "abcdefgh"[Number(digit)]).join("")}`;
    // A parent's children can't have children, so the widest list is 200 titled items, half of them under a parent.
    const items = Array.from({ length: MAX_TODO_ITEMS }, (_, n) => ({
      id: base32(n),
      title: "\u3042".repeat(MAX_TODO_TITLE),
      ...(n >= 100 ? { parent: base32(n - 100) } : {}),
      addedAt: Number.MAX_SAFE_INTEGER,
      state: "done" as const,
      doneAt: Number.MAX_SAFE_INTEGER,
      by: "already" as const,
    }));
    const fullest: TodosFrame = {
      type: "todos",
      items,
      order: Array.from({ length: MAX_TODO_ORDER }, (_, n) => `r:${"R".repeat(60)}${String(n).padStart(4, "0")}`),
      offered: Array.from({ length: MAX_STARTERS_OFFERED }, (_, n) => `a${String(n).padStart(3, "0")}${"b".repeat(MAX_STICKER_ID - 4)}`),
    };
    const text = encodeServerFrame(fullest);
    // measured: 127494 bytes with every title at 120 three-byte characters, against 131072
    expect(utf8Length(text)).toBeLessThan(MAX_FRAME_BYTES);
  });
});

describe("a browser's companion connection and the device list", () => {
  const grant = "G".repeat(43);
  const device = "D".repeat(22);
  const companion = encodeClientFrame({ type: "companion", grant: "Z".repeat(5462), proof: "P".repeat(2731) });
  const challenge = "C".repeat(43);

  test("its five frame types and a welcome's challenge are 1.20's, which no older connection sends or gets", () => {
    for (const type of ["companion", "companion_refused", "companion_end", "devices", "device_removed"]) {
      expect(typeMinors.get(type)).toBe(COMPANION_MINOR);
    }
    const welcome: ServerFrame = { type: "welcome", minor: COMPANION_MINOR, serverMinor: COMPANION_MINOR, challenge };
    expect(frameMinor(welcome)).toBe(COMPANION_MINOR);
    expect(decodeServerFrame(encodeServerFrame(welcome, COMPANION_MINOR))).toEqual({ ok: true, frame: welcome });
    expect(() => encodeServerFrame({ ...welcome, minor: STICKERS_MINOR }, STICKERS_MINOR)).toThrow(FrameError);
    // Before the proof nothing of the transcript, not even its position; after it, the position and no challenge (rules 250 and 251).
    expect(() => encodeServerFrame({ ...welcome, latestSeq: 3 })).toThrow(FrameError);
    expect(() => encodeServerFrame({ type: "welcome", minor: COMPANION_MINOR, serverMinor: COMPANION_MINOR })).toThrow(FrameError);
    expect(() => encodeServerFrame({ type: "companion_end", reason: "ended" }, STICKERS_MINOR)).toThrow(FrameError);
    expect(receiveClientFrame("companion", companion, { role: "companion", minor: STICKERS_MINOR })).toEqual({ ok: false, code: "unknown_frame", close: true });
  });

  test("a companion's connection opens in three phases, and any refusal before it is open closes it", () => {
    const hello = (minor: number) => encodeClientFrame({ type: "hello", minor, afterSeq: 3 });
    const role = { role: "companion", minor: PROTOCOL_MINOR } as const;
    expect(receiveClientFrame("hello", hello(COMPANION_MINOR), role)).toMatchObject({ ok: true, phase: "companion" });
    expect(receiveClientFrame("hello", hello(STICKERS_MINOR), role)).toEqual({ ok: false, code: "invalid_frame", close: true });
    const send = encodeClientFrame({ type: "send", clientMessageId: "msg-1", text: "Hi" });
    expect(receiveClientFrame("companion", send, role)).toEqual({ ok: false, code: "hello_required", clientMessageId: "msg-1", close: true });
    expect(receiveClientFrame("companion", hello(COMPANION_MINOR), role)).toEqual({ ok: false, code: "hello_repeated", close: true });
    expect(receiveClientFrame("companion", PING_WIRE, role)).toMatchObject({ ok: true, phase: "companion" });
    expect(receiveClientFrame("companion", companion, role)).toMatchObject({ ok: true, phase: "open", frame: { type: "companion" } });
    expect(receiveClientFrame("open", companion, role)).toEqual({ ok: false, code: "hello_repeated", close: false });
    expect(receiveClientFrame("open", send, role)).toMatchObject({ ok: true, phase: "open" });
  });

  test("an open companion's connection refuses what only a full device sends, before reading its members, and stays open", () => {
    expect([...DEVICE_ONLY_TYPES].sort()).toEqual([
      "activity_list",
      "app_activity_list",
      "app_call",
      "app_clear",
      "app_files_keep",
      "app_grant",
      "app_routine",
      "app_secret_clear",
      "app_secret_set",
      "approve",
      "artifact_delete",
      "artifact_keep",
      "audit_event",
      "autonomy_set",
      "builtin_skill_set",
      "bundle_get",
      "bundle_remove",
      "call_delete",
      "call_settings_set",
      "client_log_list",
      "connector_permissions",
      "contacts_get",
      "contacts_set",
      "custom_connect",
      "custom_probe",
      "delete_message",
      "disconnect_account",
      "dream_answer",
      "envelope_set",
      "file_copy",
      "file_delete",
      "items_delete",
      "items_restore",
      "items_trash",
      "know_how_forget",
      "know_how_get",
      "language_set",
      "library_thumb_put",
      "model_key_check",
      "model_link_cancel",
      "model_link_give",
      "model_link_start",
      "model_set",
      "page_importance",
      "pages_rebuild",
      "pay_answer",
      "pay_approve",
      "pay_decline",
      "pay_failed",
      "peer_items_get",
      "peer_send",
      "picture_get",
      "picture_put",
      "picture_remove",
      "place_set",
      "pod_login_drop",
      "pod_login_get",
      "pod_login_put",
      "preapproval_renew",
      "preapproval_set",
      "remote_grant_set",
      "remote_move",
      "remote_peer_allow",
      "request_act",
      "request_evidence_get",
      "requests_get",
      "revise",
      "routine_intent",
      "routine_set",
      "session",
      "signin_answer",
      "signin_clear",
      "signin_decline",
      "signin_hold",
      "signin_mail",
      "source_delete",
      "source_forget",
      "source_import",
      "task_intent",
      "trash_empty",
      "vault_answer",
      "voice_clone_delete",
      "voice_clone_put",
      "voice_clone_restore",
    ]);
    for (const type of DEVICE_ONLY_TYPES) {
      // A type is unknown below the minor that added it (rule 75), which rule 7 checks before a companion's.
      const minor = Math.max(COMPANION_MINOR, typeMinors.get(type) ?? 0);
      const wire = JSON.stringify({ v: 1, type, clientMessageId: "msg-2" });
      expect(receiveClientFrame("open", wire, { role: "companion", minor })).toEqual({
        ok: false,
        code: "device_required",
        clientMessageId: "msg-2",
        close: false,
      });
      expect(receiveClientFrame("open", wire, { role: "client", minor })).toMatchObject({ ok: false, code: "invalid_frame" });
    }
  });

  test("a companion's remote_peer_allow is refused device_required, with or without remote_any_client, since a companion holds no passkey", () => {
    const frame = JSON.stringify({ v: 1, type: "remote_peer_allow", requestId: "rq-1", hostId: "host-1", confirm: "passkey" });
    for (const caps of [new Set<string>(), new Set(["remote_any_client", "remote_peer_allow"])]) {
      expect(receiveClientFrame("open", frame, { role: "companion", minor: CODEC_MINOR, caps })).toMatchObject({ ok: false, code: "device_required" });
    }
  });

  // Capability `remote_any_client` (rules 253 and 844): every Remote request a full device sends a browser's companion sends too, on a connection whose welcome named it.
  test("a companion's connection takes every acting Remote request where it said remote_any_client, and refuses each before its members without it (rules 253 and 844)", () => {
    expect([...REMOTE_ANY_CLIENT_TYPES].sort()).toEqual([
      "remote_attach_stage",
      "remote_file",
      "remote_file_find",
      "remote_folder_open",
      "remote_interrupt",
      "remote_models",
      "remote_picture",
      "remote_send",
      "remote_setup",
      "remote_start",
    ]);
    const caps = new Set(["remote_any_client"]);
    for (const type of REMOTE_ANY_CLIENT_TYPES) {
      const minor = Math.max(COMPANION_MINOR, typeMinors.get(type) ?? 0);
      const bare = JSON.stringify({ v: 1, type, clientMessageId: "msg-2" });
      if (type === "remote_attach_stage") {
        // a capability frame of its own: its rows are in remote-attach-stage.test.ts
        continue;
      }
      // without the capability: refused as a full device's word, before the members are read, and the connection stays open
      expect(receiveClientFrame("open", bare, { role: "companion", minor }), type).toEqual({
        ok: false,
        code: "device_required",
        clientMessageId: "msg-2",
        close: false,
      });
      expect(
        receiveClientFrame("open", bare, { role: "companion", minor, caps: new Set(["remote_companion_files"]) }),
        `${type} with the no-op name`,
      ).toMatchObject({
        ok: false,
        code: "device_required",
      });
      // with it: past the gate, so the members are read as a full device's are
      expect(receiveClientFrame("open", bare, { role: "companion", minor, caps }), `${type} with the capability`).toMatchObject({
        ok: false,
        code: "invalid_frame",
      });
      expect(receiveClientFrame("open", bare, { role: "client", minor }), `${type} on a full device`).toMatchObject({ ok: false, code: "invalid_frame" });
    }
    // the words themselves, whole: taken from a companion with the capability, refused without
    const words = JSON.stringify({
      v: 1,
      type: "remote_send",
      requestId: "rq-1",
      hostId: "host-1",
      session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f",
      text: "Run the tests.",
    });
    expect(receiveClientFrame("open", words, { role: "companion", minor: CODEC_MINOR, caps })).toMatchObject({
      ok: true,
      frame: { type: "remote_send", text: "Run the tests." },
    });
    expect(receiveClientFrame("open", words, { role: "companion", minor: CODEC_MINOR })).toEqual({ ok: false, code: "device_required", close: false });
    // the list, the read and the folders were always a companion's
    for (const type of ["remote_list", "remote_read", "remote_folders"]) {
      expect(REMOTE_ANY_CLIENT_TYPES.has(type)).toBe(false);
      expect(DEVICE_ONLY_TYPES.has(type)).toBe(false);
    }
  });

  // Capability `pod_apps_any_client` (rules 1087 to 1090, lab only): a browser's companion opens, grants, calls and keys pod apps as a full device does; a schedule stays a device's.
  test("a companion's connection takes the eight pod-app frames where it said pod_apps_any_client, refuses them without it, and refuses app_routine either way", () => {
    expect([...POD_ANY_CLIENT_TYPES].sort()).toEqual([
      "app_activity_list",
      "app_call",
      "app_grant",
      "app_secret_clear",
      "app_secret_set",
      "builtin_skill_set",
      "bundle_get",
      "bundle_remove",
    ]);
    const caps = new Set(["pod_apps_any_client"]);
    for (const type of POD_ANY_CLIENT_TYPES) {
      const minor = Math.max(COMPANION_MINOR, typeMinors.get(type) ?? 0);
      const bare = JSON.stringify({ v: 1, type });
      expect(receiveClientFrame("open", bare, { role: "companion", minor }), type).toEqual({ ok: false, code: "device_required", close: false });
      expect(receiveClientFrame("open", bare, { role: "companion", minor, caps: new Set(["pod_bundles"]) }), `${type} with another name`).toMatchObject({
        ok: false,
        code: "device_required",
      });
      // with it: past the gate, so the members are read as a full device's are
      expect(receiveClientFrame("open", bare, { role: "companion", minor, caps }), `${type} with the capability`).toMatchObject({
        ok: false,
        code: "invalid_frame",
      });
    }
    const get = JSON.stringify({ v: 1, type: "bundle_get", id: "usage" });
    expect(receiveClientFrame("open", get, { role: "companion", minor: PROTOCOL_MINOR, caps: new Set(["pod_bundles", "pod_apps_any_client"]) })).toMatchObject({
      ok: true,
      frame: { type: "bundle_get", id: "usage" },
    });
    expect(receiveClientFrame("open", get, { role: "companion", minor: PROTOCOL_MINOR, caps: new Set(["pod_bundles"]) })).toEqual({
      ok: false,
      code: "device_required",
      close: false,
    });
    // a schedule is signed with a presence key: refused with the capability too
    const routine = JSON.stringify({ v: 1, type: "app_routine" });
    expect(POD_ANY_CLIENT_TYPES.has("app_routine")).toBe(false);
    expect(receiveClientFrame("open", routine, { role: "companion", minor: CODEC_MINOR, caps })).toEqual({ ok: false, code: "device_required", close: false });
    expect(receiveClientFrame("open", routine, { role: "companion", minor: CODEC_MINOR })).toEqual({ ok: false, code: "device_required", close: false });
  });

  test("a companion connects an account from minor 226, for the web alone, and still removes none, changes no permissions and pre-approves nothing (rules 1039 and 1040)", () => {
    const connect = (members: object = {}) =>
      JSON.stringify({ v: 1, type: "connect_account", connectId: "connect-1", provider: "gmail", level: "read", return: "web", ...members });
    const onCompanion = { role: "companion", minor: COMPANION_CONNECT_MINOR } as const;
    expect(receiveClientFrame("open", connect(), onCompanion)).toMatchObject({ ok: true, frame: { type: "connect_account", return: "web" } });
    // a phone's return is a full device's: a browser's flow comes back to the web, whatever the frame says
    expect(receiveClientFrame("open", connect({ return: "native" }), onCompanion)).toEqual({ ok: false, code: "invalid_frame", close: false });
    // below the minor that added it, it stays a device's
    expect(receiveClientFrame("open", connect(), { role: "companion", minor: COMPANION_CONNECT_MINOR - 1 })).toEqual({
      ok: false,
      code: "device_required",
      close: false,
    });
    // a full device sends either return, as ever
    expect(receiveClientFrame("open", connect({ return: "native" }), { role: "client", minor: COMPANION_CONNECT_MINOR })).toMatchObject({ ok: true });
    for (const type of ["disconnect_account", "connector_permissions", "preapproval_set", "preapproval_renew"]) {
      const wire = JSON.stringify({ v: 1, type, clientMessageId: "msg-3" });
      expect(receiveClientFrame("open", wire, onCompanion)).toEqual({ ok: false, code: "device_required", clientMessageId: "msg-3", close: false });
    }
  });

  test("connect_cancel stops a connection from minor 226, for a companion and a full device alike, and below it is a companion's device_required and a device's unknown frame (rule 1042)", () => {
    const cancel = (members: object = {}) => JSON.stringify({ v: 1, type: "connect_cancel", connectId: "connect-1", ...members });
    for (const role of ["companion", "client"] as const) {
      expect(receiveClientFrame("open", cancel(), { role, minor: COMPANION_CONNECT_MINOR })).toMatchObject({
        ok: true,
        frame: { type: "connect_cancel", connectId: "connect-1" },
      });
    }
    expect(receiveClientFrame("open", cancel(), { role: "companion", minor: COMPANION_CONNECT_MINOR - 1 })).toMatchObject({ ok: false });
    expect(receiveClientFrame("open", cancel(), { role: "client", minor: COMPANION_CONNECT_MINOR - 1 })).toMatchObject({ ok: false });
    // it names its connection and nothing else
    expect(receiveClientFrame("open", cancel({ connectId: undefined }), { role: "client", minor: COMPANION_CONNECT_MINOR })).toMatchObject({
      ok: false,
      code: "invalid_frame",
    });
    expect(receiveClientFrame("open", cancel({ level: "act" }), { role: "client", minor: COMPANION_CONNECT_MINOR })).toMatchObject({
      ok: false,
      code: "invalid_frame",
    });
  });

  test("connections_held carries ids and what is kept in the clear, and nothing a record seals; it is told from minor 226", () => {
    const held: ConnectionsHeldFrame = {
      type: "connections_held",
      listed: true,
      connections: [{ id: "conn-1", connector: "gmail", backend: "composio", lapsed: false }, { id: "conn-2" }],
    };
    expect(decodeServerFrame(encodeServerFrame(held))).toMatchObject({ ok: true, frame: held });
    expect(frameMinor(held)).toBe(COMPANION_CONNECT_MINOR);
    expect(() => encodeServerFrame(held, COMPANION_CONNECT_MINOR - 1)).toThrow(FrameError);
    // a label, a level or a token is no member of it
    for (const member of [{ label: "a@example.com" }, { level: "act" }, { token: "t" }]) {
      expect(() => encodeServerFrame({ ...held, connections: [{ id: "conn-1", ...member }] } as never)).toThrow(FrameError);
    }
    expect(() => encodeServerFrame({ ...held, connections: [{ id: "conn-1" }, { id: "conn-1" }] })).toThrow(FrameError);
  });

  test("a companion's connection takes no mark off a fact and sets no importance, but takes the rest of an edit and a mark put on, and forgets no source", () => {
    const edit = (members: object) => JSON.stringify({ v: 1, type: "note_edit", opId: "op-1", store: "store-a", note: 7, version: 2, ...members });
    const onCompanion = { role: "companion", minor: SOURCES_MINOR } as const;
    for (const members of [{ sensitive: false }, { importance: 90 }, { text: "x", sensitive: false }]) {
      expect(receiveClientFrame("open", edit(members), onCompanion)).toEqual({ ok: false, code: "device_required", close: false });
      expect(receiveClientFrame("open", edit(members), { role: "client", minor: SOURCES_MINOR })).toMatchObject({ ok: true });
    }
    for (const members of [{ sensitive: true }, { faded: true }, { text: "x" }]) {
      expect(receiveClientFrame("open", edit(members), onCompanion)).toMatchObject({ ok: true });
    }
    const forget = JSON.stringify({ v: 1, type: "source_forget", opId: "op-2", store: "store-a", source: "AAECAwQFBgcICQoLDA0ODw", facts: 3 });
    expect(receiveClientFrame("open", forget, onCompanion)).toEqual({ ok: false, code: "device_required", close: false });
    expect(receiveClientFrame("open", forget, { role: "client", minor: SOURCES_MINOR })).toMatchObject({ ok: true });
  });

  test("a client's or a host's connection takes no companion frame", () => {
    expect(receiveClientFrame("hello", companion, { role: "client", minor: COMPANION_MINOR })).toEqual({ ok: false, code: "unknown_frame", close: true });
    expect(receiveClientFrame("open", companion, { role: "client", minor: COMPANION_MINOR })).toEqual({ ok: false, code: "unknown_frame", close: false });
    expect(receiveClientFrame("host_hello", companion, { role: "host", minor: COMPANION_MINOR })).toEqual({ ok: false, code: "unknown_frame", close: true });
    expect(decodeClientFrame(companion)).toMatchObject({ ok: true, frame: { type: "companion" } });
  });

  test("the widest device list fits its frame: every device seen, and every login ended", () => {
    const fullest: DevicesFrame = {
      type: "devices",
      devices: Array.from({ length: MAX_LISTED_DEVICES }, (_, n) => ({ device: `${n}`.padStart(22, "D"), seen: Number.MAX_SAFE_INTEGER })),
      logins: Array.from({ length: MAX_LISTED_LOGINS }, (_, n) => ({
        grant: `${n}`.padStart(43, "G"),
        device,
        exp: Number.MAX_SAFE_INTEGER,
        first: Number.MAX_SAFE_INTEGER,
        last: Number.MAX_SAFE_INTEGER,
        open: 0,
        ended: Number.MAX_SAFE_INTEGER,
        reason: "removed" as const,
      })),
    };
    // measured: about 17 KB, an eighth of the frame
    expect(utf8Length(encodeServerFrame(fullest))).toBeLessThan(MAX_FRAME_BYTES / 4);
    const login = { grant, device, exp: AT, first: AT, open: 1 };
    expect(() => encodeServerFrame({ type: "devices", devices: [], logins: [{ ...login, last: AT }] })).toThrow(FrameError);
    expect(() => encodeServerFrame({ type: "devices", devices: [], logins: [{ ...login, ended: AT }] })).toThrow(FrameError);
    expect(() => encodeServerFrame({ type: "devices", devices: [{ device }, { device }], logins: [] })).toThrow(FrameError);
  });
});

describe("watching a browser task (rules 337 to 346)", () => {
  const relay = { urls: ["turns:turn.example.com:443?transport=tcp"], username: "u", credential: "c" };
  const offer: ViewOfferFrame = {
    type: "view_offer",
    requestId: "req-1",
    runId: "run-1",
    view: "view-1",
    session: "s".repeat(43),
    expires: AT,
    ice: [relay],
    iceExpires: AT,
  };

  test("is below the server's minor, which the codec reads and writes", () => {
    expect(BROWSER_VIEW_MINOR).toBeLessThan(PROTOCOL_MINOR);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(PROTOCOL_MINOR);
    for (const type of ["view_open", "view_control", "view_close", "view_offer", "view_refused", "view_end"]) {
      expect(typeMinors.get(type), type).toBe(BROWSER_VIEW_MINOR);
    }
    expect(decodeClientFrame(encodeClientFrame({ type: "view_open", requestId: "req-1", runId: "run-1" }))).toMatchObject({ ok: true });
    expect(() => encodeServerFrame(offer, BROWSER_VIEW_MINOR - 1)).toThrow(FrameError);
    expect(decodeServerFrame(encodeServerFrame(offer, BROWSER_VIEW_MINOR))).toEqual({ ok: true, frame: offer });
  });

  test("an older connection gets a browser task as a task, without a hand-over or control", () => {
    const start: ServerFrame = { type: "run_start", runId: "run-1", title: "Filling the cart", at: AT, kind: "browser" };
    expect(forMinor(start, BROWSER_VIEW_MINOR)).toEqual(start);
    expect(forMinor(start, BROWSER_VIEW_MINOR - 1)).toEqual({ ...start, kind: "task" });
    expect(forMinor(start, RUN_PROGRESS_MINOR - 1)).toEqual({ type: "run_start", runId: "run-1", title: "Filling the cart", at: AT });
    const held: ServerFrame = { type: "run_update", runId: "run-1", state: "waiting", control: "person" };
    expect(forMinor(held, BROWSER_VIEW_MINOR - 1)).toEqual({ type: "run_update", runId: "run-1", state: "waiting" });
    expect(() => encodeServerFrame({ ...held, state: "running" }, BROWSER_VIEW_MINOR)).toThrow(FrameError);
  });

  test("the host a browser task runs on goes only to a connection of the sealed view's minor, and is the id of a grant (rule 766)", () => {
    expect(SEALED_VIEW_MINOR).toBeLessThanOrEqual(PROTOCOL_MINOR);
    const update: ServerFrame = { type: "run_update", runId: "run-1", state: "running", label: "On example.com", site: "example.com", hostId: "grant-1" };
    expect(decodeServerFrame(encodeServerFrame(update, SEALED_VIEW_MINOR))).toEqual({ ok: true, frame: update });
    expect(forMinor(update, SEALED_VIEW_MINOR - 1)).toEqual({
      type: "run_update",
      runId: "run-1",
      state: "running",
      label: "On example.com",
      site: "example.com",
    });
    expect(forMinor(update, SEALED_VIEW_MINOR)).toEqual(update);
    expect(() => encodeServerFrame({ ...update, hostId: "" })).toThrow(FrameError);
  });

  test("the place a browser task is in goes only to a connection of the run place minor, and a cloud task has no host (rule 766)", () => {
    expect(RUN_PLACE_MINOR).toBeLessThanOrEqual(PROTOCOL_MINOR);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(RUN_PLACE_MINOR);
    const chrome: ServerFrame = { type: "run_update", runId: "run-1", state: "waiting", handover: true, place: "chrome", hostId: "grant-1" };
    expect(decodeServerFrame(encodeServerFrame(chrome, RUN_PLACE_MINOR))).toEqual({ ok: true, frame: chrome });
    // a connection below it reads the host alone, as it always did
    expect(forMinor(chrome, RUN_PLACE_MINOR - 1)).toEqual({ type: "run_update", runId: "run-1", state: "waiting", handover: true, hostId: "grant-1" });
    expect(forMinor(chrome, RUN_PLACE_MINOR)).toEqual(chrome);
    // their Chrome with no host known is still their Chrome, and the cloud's browser names none
    const unnamed: ServerFrame = { type: "run_update", runId: "run-1", state: "running", place: "chrome" };
    expect(decodeServerFrame(encodeServerFrame(unnamed, RUN_PLACE_MINOR))).toEqual({ ok: true, frame: unnamed });
    const cloud: ServerFrame = { type: "run_update", runId: "run-1", state: "running", place: "cloud" };
    expect(decodeServerFrame(encodeServerFrame(cloud, RUN_PLACE_MINOR))).toEqual({ ok: true, frame: cloud });
    expect(forMinor(cloud, RUN_PLACE_MINOR - 1)).toEqual({ type: "run_update", runId: "run-1", state: "running" });
    expect(() => encodeServerFrame({ ...cloud, hostId: "grant-1" }, RUN_PLACE_MINOR)).toThrow(FrameError);
    expect(() => encodeServerFrame({ ...cloud, place: "elsewhere" } as unknown as ServerFrame, RUN_PLACE_MINOR)).toThrow(FrameError);
  });

  test("a window view of the cloud box carries pictures and no relay, and is never sealed (change box_window_view)", () => {
    const pictures: ServerFrame = { ...offer, ice: [], pictures: true };
    const speech = { minor: PROTOCOL_MINOR, caps: new Set(["box_window_view"]) };
    expect(decodeServerFrame(encodeServerFrame(pictures, speech))).toEqual({ ok: true, frame: pictures });
    // a connection that does not speak it is never sent one: it has no older form
    expect(() => encodeServerFrame(pictures)).toThrow(FrameError);
    expect(decodeServerFrame(encodeServerFrame(offer))).toEqual({ ok: true, frame: offer });
    expect(() => encodeServerFrame({ ...offer, pictures: true }, speech)).toThrow(FrameError);
    expect(() => encodeServerFrame({ ...pictures, sealed: true }, speech)).toThrow(FrameError);
    expect(() => encodeServerFrame({ ...offer, ice: [] }, speech)).toThrow(FrameError);
  });

  test("a sealed offer carries the Chrome's signed grant only to a connection of the grant's minor, and only with a sealed view (rule 766)", () => {
    const sealed: ServerFrame = { ...offer, ice: [], sealed: true };
    const granted: ServerFrame = { ...sealed, hands: "AQIDBAUGBwg" };
    expect(frameMinor(granted)).toBe(VIEW_HANDS_MINOR);
    expect(frameMinor(sealed)).toBeLessThan(VIEW_HANDS_MINOR);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(VIEW_HANDS_MINOR);
    expect(decodeServerFrame(encodeServerFrame(granted, VIEW_HANDS_MINOR))).toEqual({ ok: true, frame: granted });
    // An older connection is sent the offer as it was; a codec asked to write the grant for it refuses.
    expect(forMinor(granted, VIEW_HANDS_MINOR - 1)).toEqual(sealed);
    expect(forMinor(granted, VIEW_HANDS_MINOR)).toEqual(granted);
    expect(() => encodeServerFrame(granted, VIEW_HANDS_MINOR - 1)).toThrow(FrameError);
    // A grant with a relay's offer, or text that is no base64url, is no frame.
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...offer, hands: "AQIDBAUGBwg" }))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...granted, hands: "not a grant!" }))).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  test("a browser task's site goes to a connection of the site's minor, and its label says it to an older one", () => {
    expect(RUN_SITE_MINOR).toBeLessThan(PROTOCOL_MINOR);
    const working: ServerFrame = { type: "run_update", runId: "run-1", state: "running", label: "On example.com", site: "example.com" };
    expect(decodeServerFrame(encodeServerFrame(working, RUN_SITE_MINOR))).toEqual({ ok: true, frame: working });
    expect(forMinor(working, RUN_SITE_MINOR - 1)).toEqual({ type: "run_update", runId: "run-1", state: "running", label: "On example.com" });
    const asking: ServerFrame = { type: "run_update", runId: "run-1", state: "waiting", handover: true, site: "example.com" };
    expect(forMinor(asking, RUN_SITE_MINOR)).toEqual(asking);
    expect(forMinor(asking, BROWSER_VIEW_MINOR)).toEqual({ type: "run_update", runId: "run-1", state: "waiting", handover: true });
    expect(() => encodeServerFrame({ ...working, site: "example.com/cart" })).toThrow(FrameError);
    expect(isSiteName("example.com")).toBe(true);
    expect(isSiteName("[2001:db8::1]")).toBe(false);
    expect(isSiteName(`${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(62)}`)).toBe(false);
  });

  test("an opened browser's open and an end's reason go to a connection of their minor, and an older one gets neither", () => {
    expect(OPEN_BROWSER_MINOR).toBeLessThan(PROTOCOL_MINOR);
    const asking: ServerFrame = { type: "run_update", runId: "run-1", state: "waiting", handover: true, site: "example.com", open: true };
    expect(decodeServerFrame(encodeServerFrame(asking, OPEN_BROWSER_MINOR))).toEqual({ ok: true, frame: asking });
    expect(forMinor(asking, OPEN_BROWSER_MINOR - 1)).toEqual({ type: "run_update", runId: "run-1", state: "waiting", handover: true, site: "example.com" });
    expect(forMinor(asking, BROWSER_VIEW_MINOR)).toEqual({ type: "run_update", runId: "run-1", state: "waiting", handover: true });
    const starting: ServerFrame = { type: "run_update", runId: "run-1", state: "running", open: true };
    expect(decodeServerFrame(encodeServerFrame(starting))).toEqual({ ok: true, frame: starting });
    const closed: ServerFrame = { type: "run_end", runId: "run-1", outcome: "done", at: AT, reason: "unused" };
    expect(decodeServerFrame(encodeServerFrame(closed, OPEN_BROWSER_MINOR))).toEqual({ ok: true, frame: closed });
    expect(forMinor(closed, OPEN_BROWSER_MINOR - 1)).toEqual({ type: "run_end", runId: "run-1", outcome: "done", at: AT });
    expect(decodeServerFrame(JSON.stringify({ v: 1, type: "run_end", runId: "run-1", outcome: "done", at: AT, reason: "later" }))).toMatchObject({ ok: false });
  });

  test("a hand-over that waits on the Vault says so to a connection of its minor, and an older one gets the hand-over as it always was (rule 915)", () => {
    expect(VAULT_HANDOVER_MINOR).toBeLessThanOrEqual(PROTOCOL_MINOR);
    const asking: ServerFrame = { type: "run_update", runId: "run-1", state: "waiting", handover: true, vault: true, site: "example.com" };
    expect(decodeServerFrame(encodeServerFrame(asking, VAULT_HANDOVER_MINOR))).toEqual({ ok: true, frame: asking });
    expect(forMinor(asking, VAULT_HANDOVER_MINOR)).toBe(asking);
    expect(forMinor(asking, VAULT_HANDOVER_MINOR - 1)).toEqual({ type: "run_update", runId: "run-1", state: "waiting", handover: true, site: "example.com" });
    // only a hand-over waits on it, and only while it waits
    expect(() => encodeServerFrame({ type: "run_update", runId: "run-1", state: "waiting", vault: true })).toThrow(FrameError);
    expect(() => encodeServerFrame({ type: "run_update", runId: "run-1", state: "running", handover: true, vault: true })).toThrow(FrameError);
    expect(decodeServerFrame(JSON.stringify({ v: 1, type: "run_update", runId: "run-1", state: "waiting", handover: true, vault: false }))).toMatchObject({
      ok: false,
    });
  });

  test("whether a device can answer the Vault step is sent to a connection that speaks vault_holder, and lowered away for any other (capability vault_holder)", () => {
    const none: ServerFrame = { type: "run_update", runId: "run-1", state: "waiting", handover: true, vault: true, holder: false, site: "example.com" };
    const bare: ServerFrame = { type: "run_update", runId: "run-1", state: "waiting", handover: true, vault: true, site: "example.com" };
    const speaking = { minor: PROTOCOL_MINOR, caps: new Set(["vault_holder"]) };
    expect(decodeServerFrame(encodeServerFrame(none, speaking))).toEqual({ ok: true, frame: none });
    expect(decodeServerFrame(encodeServerFrame({ ...none, holder: true }, speaking))).toEqual({ ok: true, frame: { ...none, holder: true } });
    // a connection that did not say the name, or a bare minor, is sent the update as it always was: it refuses a member it does not know
    expect(decodeServerFrame(encodeServerFrame(none, { minor: PROTOCOL_MINOR, caps: new Set() }))).toEqual({ ok: true, frame: bare });
    expect(decodeServerFrame(encodeServerFrame(none, PROTOCOL_MINOR))).toEqual({ ok: true, frame: bare });
    // only a request for the Vault has it
    expect(() => encodeServerFrame({ type: "run_update", runId: "run-1", state: "waiting", handover: true, holder: false }, speaking)).toThrow(FrameError);
    expect(
      decodeServerFrame(JSON.stringify({ v: 1, type: "run_update", runId: "run-1", state: "waiting", handover: true, vault: true, holder: "no" })),
    ).toMatchObject({
      ok: false,
    });
  });

  test("what the devices said of a Vault step is sent to a connection that speaks signin_hold, lowered away for any other, and a device's word needs the capability and a reason only with needs_you (capability signin_hold)", () => {
    const said: ServerFrame = {
      type: "run_update",
      runId: "run-1",
      state: "waiting",
      handover: true,
      vault: true,
      holder: true,
      hold: { state: "needs_you", why: "not_exact_site" },
      site: "example.com",
    };
    const { hold: _, ...bare } = said as ServerFrame & { hold?: unknown };
    const speaking = { minor: PROTOCOL_MINOR, caps: new Set(["vault_holder", "signin_hold"]) };
    expect(decodeServerFrame(encodeServerFrame(said, speaking))).toEqual({ ok: true, frame: said });
    for (const hold of [{ state: "waiting" }, { state: "answering" }]) {
      expect(decodeServerFrame(encodeServerFrame({ ...said, hold } as ServerFrame, speaking))).toMatchObject({ ok: true });
    }
    expect(decodeServerFrame(encodeServerFrame(said, { minor: PROTOCOL_MINOR, caps: new Set(["vault_holder"]) }))).toEqual({ ok: true, frame: bare });
    expect(decodeServerFrame(encodeServerFrame(said, PROTOCOL_MINOR))).toMatchObject({ ok: true, frame: { vault: true } });
    // a reason with needs_you and only then, from the fixed set, and only on a request for the Vault
    for (const hold of [
      { state: "needs_you" },
      { state: "answering", why: "caps" },
      { state: "needs_you", why: "example.com" },
      { state: "needs_you", why: "caps", site: "x" },
    ]) {
      expect(() => encodeServerFrame({ ...said, hold } as ServerFrame, speaking), JSON.stringify(hold)).toThrow(FrameError);
    }
    expect(() => encodeServerFrame({ type: "run_update", runId: "run-1", state: "waiting", handover: true, hold: { state: "waiting" } }, speaking)).toThrow(
      FrameError,
    );
  });

  test("an open reply's card says who it left off to a connection that speaks card_left_off, and is lowered away for any other, and only an open card has it (capability card_left_off)", () => {
    const card: ServerFrame = {
      type: "card",
      cardId: "card-1",
      kind: "approval",
      state: "open",
      action: "AAAA",
      expires: 1_000,
      leftOff: ["chadsan@example.org"],
    };
    const bare: ServerFrame = { type: "card", cardId: "card-1", kind: "approval", state: "open", action: "AAAA", expires: 1_000 };
    const speaking = { minor: PROTOCOL_MINOR, caps: new Set(["card_left_off"]) };
    expect(decodeServerFrame(encodeServerFrame(card, speaking))).toEqual({ ok: true, frame: card });
    expect(decodeServerFrame(encodeServerFrame(card, { minor: PROTOCOL_MINOR, caps: new Set() }))).toEqual({ ok: true, frame: bare });
    expect(decodeServerFrame(encodeServerFrame(card, PROTOCOL_MINOR))).toEqual({ ok: true, frame: bare });
    expect(() => encodeServerFrame({ ...card, state: "declined" }, speaking)).toThrow(FrameError);
    expect(() => encodeServerFrame({ ...card, leftOff: [] }, speaking)).toThrow(FrameError);
  });

  test("a routine's card that only asks to be signed again says why to a connection that speaks routine_resign, and is lowered away for any other, and only an open card has it (capability routine_resign)", () => {
    const card: ServerFrame = {
      type: "card",
      cardId: "card-1",
      kind: "routine",
      state: "open",
      routine: "r".repeat(22),
      schedule: { tz: "UTC", at: [480], days: [1, 2, 3, 4, 5] },
      scopes: ["core"],
      expires: 1_000,
      resign: { why: "ends", ends: 2_000 },
    };
    const { resign: _, ...bare } = card;
    const speaking = { minor: PROTOCOL_MINOR, caps: new Set(["routine_resign"]) };
    expect(decodeServerFrame(encodeServerFrame(card, speaking))).toEqual({ ok: true, frame: card });
    expect(decodeServerFrame(encodeServerFrame(card, { minor: PROTOCOL_MINOR, caps: new Set() }))).toEqual({ ok: true, frame: bare });
    expect(decodeServerFrame(encodeServerFrame(card, PROTOCOL_MINOR))).toEqual({ ok: true, frame: bare });
    expect(() => encodeServerFrame({ ...card, state: "declined" }, speaking)).toThrow(FrameError);
  });

  test("the widest offer fits its frame", () => {
    // Three labels of 63 characters: 229 characters an address, within the 254 a relay's may hold.
    const relayHost = (n: number) => `${`${n}`.padEnd(63, "a")}.${"b".repeat(63)}.${"c".repeat(63)}.example.com`;
    const widestRelay = { urls: [0, 1, 2, 3].map((n) => `turns:${relayHost(n)}:65535?transport=tcp`), username: "u".repeat(256), credential: "c".repeat(256) };
    const fullest: ViewOfferFrame = {
      ...offer,
      ice: [widestRelay, widestRelay, widestRelay, widestRelay],
      expires: Number.MAX_SAFE_INTEGER,
      iceExpires: Number.MAX_SAFE_INTEGER,
    };
    // measured: about 6 KB
    expect(utf8Length(encodeServerFrame(fullest, BROWSER_VIEW_MINOR))).toBeLessThan(MAX_FRAME_BYTES / 16);
  });

  test("a companion watches from minor 70: below it the view frames are a full device's, and an older connection doesn't know them", () => {
    const open = encodeClientFrame({ type: "view_open", requestId: "req-1", runId: "run-1" });
    expect(receiveClientFrame("open", open, { role: "companion", minor: COMPANION_VIEW_MINOR - 1 })).toEqual({
      ok: false,
      code: "device_required",
      close: false,
    });
    for (const frame of [
      { type: "view_open", requestId: "req-1", runId: "run-1" },
      { type: "view_control", view: "view-1", take: true },
      { type: "view_close", view: "view-1" },
    ] as const) {
      const wire = encodeClientFrame(frame);
      expect(receiveClientFrame("open", wire, { role: "companion", minor: COMPANION_VIEW_MINOR - 1 }), frame.type).toEqual({
        ok: false,
        code: "device_required",
        close: false,
      });
      expect(receiveClientFrame("open", wire, { role: "companion", minor: COMPANION_VIEW_MINOR }), frame.type).toMatchObject({
        ok: true,
        frame: { type: frame.type },
      });
    }
    expect(receiveClientFrame("open", open, { role: "client", minor: BROWSER_VIEW_MINOR })).toMatchObject({ ok: true, frame: { type: "view_open" } });
    expect(receiveClientFrame("open", open, { role: "client", minor: BROWSER_VIEW_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
  });
});
