/**
 * Dev states for a signed-in build's receipts (`/chat?state=<name>`, the sample-data build only): the designed capsule on changes shaped
 * as your Sylo's real ones, without signing in. A pretend session stands in for the live one: src/core's real chat store over a socket
 * that never touches the network, linked exactly as a session links it (the chat's link, the notes' and the receipts'), so every word,
 * press and frame goes through the code a signed-in person's does. The pretend Sylo on the far end (./pretend-chat, on the notes'
 * stand-in) writes the conversation and changes notes in its turns the way the real one does.
 *
 *   noted            one reply in which your Sylo remembered something about the new job: Remove, and its subject's chip
 *   noted-changed    one in which it corrected a note about Dr Osei: Undo
 *   noted-forgot     one in which it forgot a note about Ana: Put back. Ana's page went with it, so her chip opens nothing
 *   noted-forgot-shared  one in which it forgot the Lisbon trip's note with the list read (as after a look at Mepedia): the trip's chip
 *                    opens its page, which another note still makes; Lisbon's and Alfama's, which the forgetting emptied, open nothing
 *   noted-filed      one in which it filed a note under Dr Osei: "Filed under Dr Osei", Undo
 *   noted-refiled    one in which it moved a note from Ana to Ana Silva: "Moved from Ana to Ana Silva", Undo
 *   noted-five       five changes in one reply, one of them a long note of several lines (Show all), with their subjects
 *   noted-sensitive  one in which it remembered a sensitive fact: "A sensitive fact" and Show, under the same Remove; Show reads the words
 *   noted-alone      a turn that noted something and wrote nothing: the receipt on a row of its own
 *   noted-slow       every answer takes a while: Removing…, Undoing…, Putting back…
 *   noted-silent     nothing pressed is ever answered: "still waiting", and nothing is said to have happened
 *   noted-refuses    your Sylo turns every change down for now
 *   noted-moved      the note changes at your Sylo just before what was pressed arrives
 *   noted-offline    the connection drops for good a moment after the conversation shows
 *   noted-quiet      "Say when it remembers something" is off: of five changes in one reply, the two it remembered are not shown
 *   noted-replayed   the conversation as a second device, or this one after a reload, finds it: cards your Sylo left in earlier turns, told again
 *                    in the sync (rules 860 to 866), one still as it was, one changed since, one forgotten since, one for a fact your Sylo
 *                    forgot, and a page card, current and gone
 *   noted-page       a reply in which your Sylo wrote Ana Souza's page, and changed Casa Lume's where your words held twice: Open, and
 *                    Remove this article (the pages' receipts, ./page-receipts)
 *   details          a reply in which your Sylo kept an email and a passport with the details' protocol (minor 86): "Saved to Personal Info · Email" and
 *                    "· Passport" under it, each opening that detail in Personal Info (the details' receipts, ./detail-receipts)
 *   todos            a reply in which a to-do was added and a reminder set, each with a card under the reply the server wrote ("Added to To Do · Oat milk");
 *                    anything you write next has the whole list drawn as a card (./todo-receipts)
 *   todos-replayed   the conversation as a device that was away finds it: the cards of three earlier turns told again in the sync, one as it was (no count), one
 *                    ticked off since, one gone
 *
 * In every one the conversation goes on as you write: "forget …" has your Sylo forget the newest note it keeps, "change it to …" (or
 * "actually …") correct it, and anything else is remembered as written. Mepedia stands on the same pretend session, so its list and
 * its put-back bar can be read beside the receipts, and so does What Sylo keeps (/mepedia/keeping), whose switches this conversation
 * follows: with "Remember new things" off the pretend Sylo says so and notes nothing. `globalThis.__syloReceiptsDev` (dev) holds the pretend Sylo, to make it note,
 * correct or forget something from the console, and `asked()`, the notes frames the app has sent. Nothing here runs outside the
 * sample-data build, which no shipped app is (api/config.ts), or beside a real session.
 *
 * Its notes say who or what they are about (../../mepedia/noted/dev-notes `devFiled`), and it speaks the minor that carries subjects, so
 * every receipt shows its note's chips; a chip opens that subject's page on the live globe, which stands on the same pretend session.
 */
import { DETAILS_MINOR } from "@sylo/protocol/client/details";
import { NOTE_SUBJECTS_MINOR, type NoteSubject, PAGE_RECEIPTS_MINOR, SOURCES_MINOR } from "@sylo/protocol/client/frames";
import { RECEIPTS_MINOR } from "@sylo/protocol/client/receipts";
import { MOCK } from "@/api";
import { ChatStore } from "@/core/chat/store";
import { linkKeeping } from "@/features/mepedia/keeping/live-link";
import { anaArticle, devFiled, writtenNotes } from "@/features/mepedia/noted/dev-notes";
import { linkNotes, liveMepedia, liveNoted } from "@/features/mepedia/noted/live-link";
import { PretendSylo } from "@/features/mepedia/noted/pretend";
import { setDevSource } from "@/features/mepedia/noted/use-noted";
import { PretendPages } from "@/features/mepedia/pages/pretend-pages";
import { useSession } from "@/session/session";

import { sampleDetails, sampleId } from "../../settings/details/sample";
import { linkChat } from "../link";
import { linkDetailReceipts } from "./detail-receipts-link";
import { linkReceipts } from "./live-link";
import { linkPageReceipts } from "./page-receipts-link";
import { PretendChat } from "./pretend-chat";
import { linkTodoReceipts } from "./todo-receipts-link";

export const RECEIPTS_DEV_STATES = [
  "noted",
  "noted-changed",
  "noted-forgot",
  "noted-forgot-shared",
  "noted-filed",
  "noted-refiled",
  "noted-five",
  "noted-sensitive",
  "noted-alone",
  "noted-slow",
  "noted-silent",
  "noted-refuses",
  "noted-moved",
  "noted-offline",
  "noted-quiet",
  "noted-page",
  "noted-replayed",
  "details",
  "todos",
  "todos-replayed",
] as const;
export type ReceiptsDevState = (typeof RECEIPTS_DEV_STATES)[number];

const LONG =
  "For the Lisbon trip:\n  flights are booked for the 3rd, out of Porto in the morning\n  the flat is in Alfama, check-in after 3 PM, keys from the café next door\n  still to do: travel insurance, and a table for Saturday night somewhere that takes a pushchair";

/** Who or what the conversation's new notes are about. */
const JOB: NoteSubject[] = [{ name: "New job", kind: "work" }];
const TRIP: NoteSubject[] = [
  { name: "Lisbon trip", kind: "event" },
  { name: "Lisbon", kind: "place" },
  { name: "Alfama", kind: "place" },
];

/**
 * The six notes the pretend Sylo starts with, newest first (ids 6 to 1: the aisle seat, Dr Osei, Ana's birthday, penicillin, the Lisbon
 * trip, Fridays at home), saying who or what they are about; the aisle seat is about the Lisbon trip too, so that trip's page outlives
 * the forgetting of its own note.
 */
function startingNotes() {
  const notes = devFiled().slice(0, 6);
  const [aisle, ...rest] = notes;
  return aisle === undefined ? notes : [{ ...aisle, about: [{ name: "Lisbon trip", kind: "event" as const }] }, ...rest];
}

let standing = false;

/**
 * Stands the pretend session up for `state`, once per load of the page. Nothing happens outside the sample-data build, or with a real
 * chat, or for a name that isn't a state.
 */
export function standInReceipts(state: string): void {
  if (!__DEV__ || !MOCK || standing || useSession.getState().chat !== undefined) return;
  const which = RECEIPTS_DEV_STATES.find((each) => each === state);
  if (which === undefined) return;
  standing = true;
  const sylo = new PretendSylo({
    now: () => Date.now(),
    notes: which === "noted-page" ? writtenNotes() : startingNotes(),
    minor:
      which === "noted-replayed"
        ? RECEIPTS_MINOR
        : which === "details"
          ? DETAILS_MINOR
          : which === "todos" || which === "todos-replayed"
            ? RECEIPTS_MINOR
            : which === "noted-page"
              ? PAGE_RECEIPTS_MINOR
              : which === "noted-sensitive"
                ? SOURCES_MINOR
                : NOTE_SUBJECTS_MINOR,
    after: which === "noted-slow" ? 1800 : 250,
    ...(which === "noted-quiet" ? { keeping: { say: false } } : {}),
  });
  const talk = new PretendChat(sylo, () => Date.now());
  // the pages your Sylo writes, on the same pretend session: Casa Lume's page there already, for the turn to change
  const pages =
    which === "noted-page"
      ? new PretendPages(sylo, {
          now: () => Date.now(),
          after: 250,
          pages: [
            { subject: { name: "Casa Lume", kind: "place" }, article: (notes) => `Casa Lume takes bookings by phone only.[^n${notes.about("Casa Lume")[0]}]` },
          ],
        })
      : undefined;
  if (which === "noted-silent") sylo.mute = (frame) => frame.type !== "notes_list";
  if (which === "noted-refuses") sylo.refuse = (frame) => (frame.type === "notes_list" ? undefined : "busy");
  if (which === "noted-moved") {
    // the note changes at your Sylo just before what was asked of it arrives, once for each note, and this device isn't told
    const touched = new Set<number>();
    sylo.refuse = (frame) => {
      const named = frame.type === "note_edit" ? frame.note : frame.type === "notes_remove" ? frame.notes?.[0]?.note : undefined;
      if (named !== undefined && !touched.has(named)) {
        touched.add(named);
        const now = sylo.notes.find((note) => note.note === named);
        if (now !== undefined) sylo.correctsUntold(named, `${now.text} (as changed on another device)`);
      }
      return undefined;
    };
  }
  let opens = 0;
  const chat = new ChatStore({
    url: "wss://stand-in.invalid/connect",
    token: () => Promise.resolve("stand-in"),
    socket: () => {
      const nth = opens++;
      const socket = sylo.socket();
      const opensAtAll = which !== "noted-offline" || nth === 0;
      // after the store has taken it: a connection opens a moment later, as a real one does (one that never opens fails every time)
      setTimeout(() => (opensAtAll ? socket.open() : socket.drop()), nth === 0 ? 30 : 300);
      if (which === "noted-offline" && nth === 0) setTimeout(() => socket.drop(), 4000);
      if (nth === 0) setTimeout(() => begin(which, sylo, talk, pages), 400);
      return socket;
    },
  });
  // what the person writes next is answered: forgotten, corrected, or remembered
  talk.onSaid = (text) => answer(text, sylo, talk, which === "details", which === "todos");
  (globalThis as { __syloReceiptsDev?: unknown }).__syloReceiptsDev = { sylo, talk, pages, asked: () => sylo.asked };
  // as a session links them (session/SessionBridge.tsx), in its order
  linkChat(chat, "stand-in");
  linkNotes(chat);
  linkKeeping(chat);
  linkReceipts(chat);
  linkPageReceipts(chat);
  linkDetailReceipts(chat);
  linkTodoReceipts(chat);
  setDevSource(which, liveMepedia);
  // the list read, as after a look at Mepedia: what tells a forgotten note's receipt which of its subjects' pages still stand
  if (which === "noted-forgot-shared") liveNoted.subscribe(() => undefined);
  chat.start();
}

/** One turn: your Sylo thinks, takes a step in which it changes notes, writes its reply a few words at a time, and rests. */
function play(sylo: PretendSylo, talk: PretendChat, reply: string, during: () => void, pace = 1): void {
  talk.thinks();
  const wait = (ms: number, run: () => void) => setTimeout(run, ms * pace);
  wait(500, () => {
    const step = talk.step("Looking at what I’ve noted");
    wait(500, () => {
      during();
      talk.stepDone(step, "Looked at what I’ve noted");
      if (reply === "") {
        talk.rests();
        return;
      }
      const words = reply.split(" ");
      let id: string | undefined;
      words.forEach((word, i) => {
        wait(120 + i * 45, () => {
          id = talk.writes(i === 0 ? word : ` ${word}`, id);
        });
      });
      wait(160 + words.length * 45, () => {
        if (id !== undefined) talk.lands(id, reply);
        talk.rests();
      });
    });
  });
}

/** The conversation each state opens on: what the person asked, and the turn that answers. */
function begin(state: ReceiptsDevState, sylo: PretendSylo, talk: PretendChat, pages?: PretendPages): void {
  switch (state) {
    case "details": {
      talk.personSaid("My email is ana@example.com, and my passport is 000000000, expiring in June 2031.");
      play(sylo, talk, "Got it.", () => keepDetails(sylo, talk, [0, 7]));
      return;
    }
    case "noted-page": {
      const about = (name: string) => sylo.notes.filter((note) => note.about?.some((subject) => subject.name === name)).map((note) => note.note);
      talk.personSaid("Write up what you know about Ana, and Casa Lume’s back room.");
      play(sylo, talk, "Done: Ana has a page now, and Casa Lume’s says where she likes to sit. Two of your own lines there stayed as you wrote them.", () => {
        pages?.syloWrites({ name: "Ana Souza", kind: "person" }, anaArticle({ about, unfiled: () => [] }), talk.where());
        const casa = about("Casa Lume");
        pages?.syloWrites(
          { name: "Casa Lume", kind: "place" },
          `Casa Lume takes bookings by phone only.[^n${casa[1] ?? casa[0]}] Ana likes its back room.[^n${casa[0]}]`,
          talk.where(),
          2,
        );
      });
      return;
    }
    case "noted-replayed":
      replayed(sylo, talk);
      return;
    case "todos":
      talk.personSaid("Add oat milk to my list, and remind me to call mum tomorrow.");
      play(sylo, talk, "Done. Oat milk is on your list, and I’ll remind you about mum tomorrow.", () => todoCards(sylo, talk, "made"));
      return;
    case "todos-replayed":
      todosReplayed(sylo, talk);
      return;
    case "noted-changed":
      talk.personSaid("The dentist moved: it’s Dr Osei on Station Road now.");
      play(sylo, talk, "Updated. I’ve changed the fact about your dentist.", () =>
        sylo.syloCorrects(5, "The dentist is Dr Osei, on Station Road. Appointments are easiest on Tuesday mornings.", talk.where()),
      );
      return;
    case "noted-forgot":
      talk.personSaid("Forget the fact about Ana’s birthday. I had it wrong.");
      play(sylo, talk, "Done. I’ve forgotten that.", () => sylo.syloForgets(4, talk.where()));
      return;
    case "noted-forgot-shared":
      talk.personSaid("Forget the Lisbon trip’s plans. We’re not staying in Alfama after all.");
      play(sylo, talk, "Done. I’ve forgotten that.", () => sylo.syloForgets(2, talk.where()));
      return;
    case "noted-filed":
      talk.personSaid("Dr Osei should know about the penicillin.");
      play(sylo, talk, "Filed. That fact is under Dr Osei now.", () => sylo.syloFiles(3, [{ name: "Dr Osei", kind: "person" }], talk.where()));
      return;
    case "noted-refiled":
      talk.personSaid("The birthday is Ana Silva’s, my cousin, not the other Ana.");
      play(sylo, talk, "Moved. That fact is about Ana Silva now.", () => sylo.syloFiles(4, [{ name: "Ana Silva", kind: "person" }], talk.where()));
      return;
    case "noted-five":
    case "noted-quiet":
      talk.personSaid("A few things changed. Here’s all of it.");
      play(sylo, talk, "Got all of that: two new facts, the trip in one place, one corrected and one forgotten.", () => {
        sylo.syloNotes("Starts the new job on 2 November", "Work", talk.where(), JOB);
        sylo.syloNotes(LONG, "Travel", talk.where(), TRIP);
        sylo.syloCorrects(5, "The dentist is Dr Osei, on Station Road.", talk.where());
        sylo.syloForgets(1, talk.where());
        sylo.syloNotes("Would rather be reminded in the evening", undefined, talk.where());
      });
      return;
    case "noted-sensitive":
      talk.personSaid("I’m allergic to penicillin. Keep that private.");
      play(sylo, talk, "Noted, and I’ve kept it private.", () =>
        sylo.syloNotes("Dan is allergic to penicillin", "Health", talk.where(), [{ name: "Dan", kind: "person" }], true),
      );
      return;
    case "noted-alone":
      talk.personSaid("I like the aisle seat, by the way.");
      play(sylo, talk, "", () => sylo.syloNotes("Prefers the aisle seat on short flights too", "Travel", talk.where()));
      return;
    default:
      talk.personSaid("Remember that I start the new job on 2 November.");
      play(sylo, talk, "Noted. I’ll keep that in mind.", () => sylo.syloNotes("Starts the new job on 2 November", "Work", talk.where(), JOB));
  }
}

/** The sample details the pretend Sylo keeps in a turn, by their place in the sample list: the list after each, and the receipt of the change. */
function keepDetails(sylo: PretendSylo, talk: PretendChat, which: readonly number[]): void {
  const all = sampleDetails(Date.now());
  const kept: typeof all = [];
  for (const index of which) {
    const detail = all[index];
    if (detail === undefined) continue;
    kept.push(detail);
    sylo.syloDetails([...kept], { change: "kept", id: sampleId(index), type: detail.type }, talk.where());
  }
}

/** What the person writes next, answered: "forget …", "change it to …" or "actually …", or remembered as written. */
let asked = 0;
function answer(text: string, sylo: PretendSylo, talk: PretendChat, details = false, todos = false): void {
  const newest = sylo.notes[0];
  const said = text.trim();
  const changed = /^(?:change it to|actually,?)\s+(.+)$/i.exec(said)?.[1];
  const remembers = sylo.keeping.setting?.remember ?? false;
  if (todos) {
    play(sylo, talk, "That’s everything on it.", () => todoCards(sylo, talk, "listed"));
  } else if (details) {
    // the details' state: whatever they write, the next sample detail is kept in the turn and the reply says nothing of saving
    const next = [4, 2, 8][asked++ % 3] ?? 4;
    play(sylo, talk, "Got it.", () => keepDetails(sylo, talk, [next]));
  } else if (/^forget\b/i.test(said) && newest !== undefined) {
    play(sylo, talk, "Done. I’ve forgotten that.", () => sylo.syloForgets(newest.note, talk.where()));
  } else if (changed !== undefined && newest !== undefined) {
    play(sylo, talk, "Updated.", () => sylo.syloCorrects(newest.note, changed, talk.where()));
  } else if (!remembers) {
    // as the real one is held to it: with remembering off, or a setting it can't read, it adds no note and says so
    play(sylo, talk, "I didn’t note that: “Remember new things” is off in your settings.", () => undefined);
  } else {
    play(sylo, talk, "Noted.", () => sylo.syloNotes(said.replace(/^remember (?:that )?/i, ""), undefined, talk.where()));
  }
}

const TODO_ITEM = "t-abcdefg234";
const TODO_ITEM_2 = "t-bcdefgh234";
const TODO_REMINDER = "m-abcdefg234";

/** What the server writes under a to-do reply: the cards of the changes it committed in that turn, or the list it showed. */
function todoCards(sylo: PretendSylo, talk: PretendChat, which: "made" | "listed"): void {
  const where = talk.where();
  const at = Date.now();
  const base = {
    type: "receipt" as const,
    at,
    turn: where.turn ?? "turn-0",
    standing: "current" as const,
    ...(where.seq === undefined ? {} : { seq: where.seq }),
  };
  if (which === "made") {
    sylo.say({ ...base, kind: "todo", target: TODO_ITEM, change: "added", shown: { title: "Oat milk", count: 3 } });
    sylo.say({
      ...base,
      kind: "reminder",
      target: TODO_REMINDER,
      change: "set",
      shown: { title: "Call mum", at: at + 20 * 3_600_000, zone: "Europe/Lisbon", count: 4 },
    });
    return;
  }
  const rows = [
    { kind: "reminder" as const, id: TODO_REMINDER, title: "Call mum", at: at + 20 * 3_600_000, zone: "Europe/Lisbon" },
    { kind: "item" as const, id: TODO_ITEM, title: "Oat milk" },
    { kind: "item" as const, id: TODO_ITEM_2, title: "Book the dentist" },
    { kind: "first-step" as const, id: "name-your-sylo", title: "Name your Sylo" },
  ];
  sylo.say({ ...base, kind: "todo", target: "list", change: "listed", shown: { count: rows.length, rows } });
}

/** Three earlier turns' cards, told again in a sync: with no count, and as the items stand now. */
function todosReplayed(sylo: PretendSylo, talk: PretendChat): void {
  const at = Date.now();
  const earlier = (ask: string, reply: string): { seq: number; turn: string } => {
    const seq = talk.personSaid(ask);
    talk.thinks();
    const turn = talk.where().turn ?? "turn-0";
    talk.lands(talk.writes(reply), reply);
    talk.rests();
    return { seq, turn };
  };
  const milk = earlier("Add oat milk to my list.", "Added.");
  const dentist = earlier("Add book the dentist.", "Added.");
  const taxes = earlier("Add do my taxes.", "Added.");
  setTimeout(() => {
    const said = (frame: Parameters<NonNullable<ReturnType<typeof sylo.socket>["say"]>>[0]) => sylo.latest?.say(frame);
    const card = (turn: { seq: number; turn: string }, target: string, standing: "current" | "changed" | "gone", title?: string) =>
      said({
        type: "receipt",
        kind: "todo",
        target,
        change: "added",
        at: at - 3_600_000,
        turn: turn.turn,
        seq: turn.seq,
        standing,
        ...(title === undefined ? {} : { shown: { title } }),
      });
    card(milk, TODO_ITEM, "current", "Oat milk");
    card(dentist, TODO_ITEM_2, "changed");
    card(taxes, "t-cdefghi234", "gone");
  }, 600);
}

const REPLAYED_PAGE = "AAECAwQFBgcICQoLDA0ODw";
const REPLAYED_GONE_PAGE = "BAECAwQFBgcICQoLDA0ODw";

/**
 * The conversation a device finds when it joins or reloads: five earlier turns, each with its reply whole and no note heard being made, and then
 * the sync's `receipt` for each card those turns left (rules 860 to 866), as the Durable Object tells them, oldest first.
 */
function replayed(sylo: PretendSylo, talk: PretendChat): void {
  const at = Date.now();
  const earlier = (ask: string, reply: string): { seq: number; turn: string } => {
    const seq = talk.personSaid(ask);
    talk.thinks();
    const turn = talk.where().turn ?? "turn-0";
    talk.lands(talk.writes(reply), reply);
    talk.rests();
    return { seq, turn };
  };
  const job = earlier("I always take the aisle seat on a long flight.", "Noted. I’ll keep that in mind.");
  const dentist = earlier("The dentist moved: it’s Dr Osei on Station Road now.", "Updated. I’ve changed the fact about your dentist.");
  const birthday = earlier("Forget the fact about Ana’s birthday. I had it wrong.", "Done. I’ve forgotten that.");
  const gym = earlier("Remember my gym locker is 214.", "Noted.");
  const pages = earlier("Write up what you know about Ana, and the old flat.", "Done: Ana has a page now, and the old flat’s is gone from your pages.");
  const said = (frame: Parameters<NonNullable<ReturnType<typeof sylo.socket>["say"]>>[0]) => sylo.latest?.say(frame);
  const note = (id: number) => sylo.notes.find((each) => each.note === id);
  const shown = (id: number, text: string) => ({
    note: id,
    version: 1,
    at: at - 3_600_000,
    by: "sylo" as const,
    text,
    ...(note(id)?.about === undefined ? {} : { about: note(id)?.about }),
  });
  const line = (page: string, title: string, version: number) => ({
    page,
    address: `person/${title.toLowerCase().replace(/\W+/g, "-")}`,
    title,
    version,
    by: "sylo" as const,
    at: at - 3_600_000,
    size: 240,
  });
  setTimeout(() => {
    said({
      type: "receipt",
      kind: "note",
      target: "6",
      change: "added",
      version: 1,
      at: at - 7_200_000,
      turn: job.turn,
      seq: job.seq,
      standing: "current",
      shown: shown(6, note(6)?.text ?? ""),
    });
    said({
      type: "receipt",
      kind: "note",
      target: "5",
      change: "changed",
      version: 2,
      at: at - 6_000_000,
      turn: dentist.turn,
      seq: dentist.seq,
      standing: "changed",
    });
    said({
      type: "receipt",
      kind: "note",
      target: "4",
      change: "forgot",
      version: 2,
      at: at - 5_000_000,
      turn: birthday.turn,
      seq: birthday.seq,
      standing: "current",
    });
    said({ type: "receipt", kind: "note", target: "8", change: "added", version: 1, at: at - 4_000_000, turn: gym.turn, seq: gym.seq, standing: "gone" });
    said({
      type: "receipt",
      kind: "page",
      target: REPLAYED_PAGE,
      change: "made",
      version: 1,
      at: at - 3_000_000,
      turn: pages.turn,
      seq: pages.seq,
      standing: "current",
      shown: line(REPLAYED_PAGE, "Ana Souza", 1),
    });
    said({
      type: "receipt",
      kind: "page",
      target: REPLAYED_GONE_PAGE,
      change: "made",
      version: 1,
      at: at - 3_000_000,
      turn: pages.turn,
      seq: pages.seq,
      standing: "gone",
    });
  }, 600);
}
