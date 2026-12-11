/**
 * Every word a live receipt says, worked out from the receipt as the chat's row carries it (./receipt `NotedReceipt`). Pure: the capsule
 * draws what this returns, and the tests read every sentence it can make.
 *
 *   receiptView(receipt, name)      what the capsule draws: the mark, the title, the note's words, who or what it is about, a line, what
 *                                   can be pressed
 *   filingTitle(filing, about)      what a change of a note's subjects alone did, as its title: "Filed under Ana", "Moved from Ana to Maya"
 *   landedSaid(receipt, name)       what a screen reader is told as a receipt lands on the reply on screen
 *   becameSaid(before, now, name)   and as what became of it changes: removed, changed back, put back, or why not
 *   tellReceipts(told, thread, …)   which of those to say now, for the chat on screen
 *   newTeller(say)                  the chat's mirror's memory of what it has said: it looks each time it draws, and forgets with the chat
 *
 * What these words may claim is the notes' own list (features/mepedia/noted/view.ts has it in full): a forgotten note's words leave your
 * Sylo at once; forgetting one note can be undone for ten minutes, from a device that still has its words. Nothing here says a note is
 * gone everywhere, gone from backups, gone for good, or that it can't come back; and "for ten minutes" is said only at the moment a
 * removal lands, never on a receipt that stays on screen while those minutes pass.
 */
import { plural, t } from "@lingui/core/macro";
import { sensitiveFact } from "../../mepedia/noted/hidden-words";
import type { NotedSubject } from "../../mepedia/noted/source";
import { atStart, heldWords, putBackView, subjectChips, subjectsHeard } from "../../mepedia/noted/view";
import type { NotedAct, NotedReceipt, NotedStanding, ReceiptAct, ReceiptChip, ReceiptMark, ReceiptView } from "./receipt";

/** How much of a note is read out as its receipt lands: the receipt itself reads it whole. */
const SAID_MAX = 160;

function pendingWords(standing: "removing" | "undoing" | "putting"): string {
  return standing === "removing" ? t`Removing…` : standing === "undoing" ? t`Undoing…` : t`Putting back…`;
}

function titleOf(receipt: NotedReceipt, hidden = false): string {
  const { what, standing, filing } = receipt;
  if (standing === "back") return t`Put back`;
  if (standing === "undone") return t`Changed back`;
  if (what === "forgot") return t`Forgot`;
  if (standing === "removed" || standing === "putting") return t`Removed`;
  // the subjects of a hidden note go with its words
  if (what === "changed" && filing !== undefined && !hidden && (standing === "made" || standing === "undoing")) return filingTitle(filing, receipt.about ?? []);
  return what === "added" ? t`Remembered` : t`Changed`;
}

/** Names in a sentence: "Ana", "Ana and Lisbon", "Ana, Lisbon and Alfama". */
function named(subjects: readonly NotedSubject[]): string {
  const names = subjects.map((subject) => subject.name);
  if (names.length <= 1) return names.join("");
  const init = names.slice(0, -1).join(", ");
  const last = names.at(-1) ?? "";
  return t`${init} and ${last}`;
}

/**
 * What a change of a note's subjects alone did, said plainly: who or what it came to be about, and what it was taken off. The subjects
 * it was taken off are named while the words before are held for Undo (`taken` a list), and only counted after (`taken` a number).
 * `about` is who or what the note is about now: a change that only made another subject the main one says which.
 */
export function filingTitle(filing: NonNullable<NotedReceipt["filing"]>, about: readonly NotedSubject[]): string {
  const { added, taken } = filing;
  const takenCount = typeof taken === "number" ? taken : taken.length;
  if (added.length > 0 && takenCount === 0) {
    const to = named(added);
    return t`Filed under ${to}`;
  }
  if (added.length > 0) {
    const to = named(added);
    if (typeof taken === "number") return t`Moved to ${to}`;
    const from = named(taken);
    return t`Moved from ${from} to ${to}`;
  }
  if (takenCount > 0) {
    if (typeof taken !== "number") {
      const off = named(taken);
      return t`Taken off ${off}`;
    }
    if (about.length === 0) return t`Unfiled`;
    return plural(taken, { one: "Taken off a subject", other: "Taken off # subjects" });
  }
  const main = about[0];
  return main === undefined ? t`Changed` : t`Now mainly about ${{ name: main.name }}`;
}

/** Who or what the note is about, as chips: only with its words, at most three, each opening its page where it stands. */
function chipsOf(receipt: NotedReceipt, hidden: boolean, openable: (name: string) => boolean): ReceiptChip[] {
  if (receipt.text === undefined || receipt.about === undefined || hidden) return [];
  const about = receipt.about.slice(0, 3);
  return subjectChips(about).map((chip, i) => {
    const opens = about[i]?.page === true && openable(chip.name);
    return {
      key: chip.key,
      name: chip.name,
      kind: chip.kind,
      main: chip.main,
      opens,
      label: opens
        ? t`Open ${{ name: chip.name }}, ${{ kind: chip.kindWord.toLowerCase() }}`
        : t`${{ name: chip.name }}, ${{ kind: chip.kindWord.toLowerCase() }}`,
      hint: opens ? t`Opens its page in Mepedia.` : "",
    };
  });
}

/** Whether the note is out of your Sylo's notes as this receipt stands. */
function isOut(receipt: NotedReceipt): boolean {
  const { what, standing } = receipt;
  if (standing === "removed" || standing === "putting" || standing === "gone_since") return true;
  return what === "forgot" && standing !== "back";
}

function markOf(receipt: NotedReceipt): ReceiptMark {
  if (isOut(receipt)) return "minus";
  return receipt.what === "changed" && receipt.standing !== "back" ? "pencil" : "plus";
}

/** Why something asked from a receipt wasn't done. */
function failedWords(failed: NonNullable<NotedReceipt["failed"]>, hasText: boolean, canAgain: boolean, name: string): string {
  const Name = atStart(name);
  const { act, why } = failed;
  if (act === "put_back") {
    // the notes' own bar says the same of the same put-back (features/mepedia/noted/PutBackBar): its words, for one note
    if (why === "unknown") return t`Couldn’t confirm it was put back. Mepedia shows what is kept.`;
    if (why === "locked") return t`${Name} is sealed, so nothing was put back.`;
    return putBackView({ count: canAgain ? 1 : 0, until: 0, putting: false, failed: { why, count: 1 } }, name).words;
  }
  const removing = act === "remove";
  switch (why) {
    case "offline":
      return removing ? t`Not connected, so this wasn’t removed.` : t`Not connected, so this wasn’t undone.`;
    case "changed":
      if (removing)
        return hasText ? t`This fact changed since, so it wasn’t removed. It reads as shown now.` : t`This fact changed since, so it wasn’t removed.`;
      return hasText ? t`This fact changed again since, so it wasn’t undone. It reads as shown now.` : t`This fact changed again since, so it wasn’t undone.`;
    case "gone":
      return removing ? t`This fact was forgotten since, so it wasn’t removed.` : t`This fact was forgotten since, so it wasn’t undone.`;
    case "busy":
      return removing
        ? t`${Name} is busy just now, so this wasn’t removed. Try again in a moment.`
        : t`${Name} is busy just now, so this wasn’t undone. Try again in a moment.`;
    case "locked":
      return removing ? t`${Name} is sealed, so this wasn’t removed.` : t`${Name} is sealed, so this wasn’t undone.`;
    case "reread":
      return removing
        ? t`Your facts were read again from ${name}, so this wasn’t removed.`
        : t`Your facts were read again from ${name}, so this wasn’t undone.`;
    case "unknown":
      return removing
        ? t`Couldn’t confirm this was removed. Mepedia shows what is kept.`
        : t`Couldn’t confirm this was undone. Mepedia shows how the fact reads.`;
    default:
      return removing ? t`${Name} didn’t remove this.` : t`${Name} didn’t undo this.`;
  }
}

/** The sentence under the title: why something on its way waits, what became of the last press, or what the note has done since. */
function lineOf(receipt: NotedReceipt, name: string): string | undefined {
  const { standing, held, failed, can } = receipt;
  if (standing === "removing" || standing === "undoing" || standing === "putting") {
    return held === undefined ? undefined : heldWords(held, name, "");
  }
  if (standing === "reread") return t`Your facts were read again from ${name}, so this can’t be taken back from here.`;
  if (failed !== undefined) return failedWords(failed, receipt.text !== undefined, can !== undefined, name);
  if (standing === "changed_since") return t`This fact was changed since.`;
  if (standing === "gone_since") return t`This fact was forgotten since.`;
  // out of the notes, with no words held here for it: said, so nothing reads as a way back that isn't one
  if (isOut(receipt) && can === undefined) return t`It can’t be put back from this device.`;
  return undefined;
}

function actOf(can: NotedAct, name: string): ReceiptAct {
  switch (can) {
    case "remove":
      return {
        key: "remove",
        label: t`Remove`,
        hint: t`${{ atStart: atStart(name) }} forgets this fact. It can be put back for ten minutes, from this device.`,
      };
    case "undo":
      return { key: "undo", label: t`Undo`, hint: t`Changes the fact back to how it read before.` };
    case "put_back":
      return { key: "put_back", label: t`Put back`, hint: t`Ten minutes after a fact is forgotten, this device lets go of its words.` };
  }
}

/**
 * What the capsule draws for a live receipt. A sensitive note's words are hidden (the one wording a hidden fact has, in the capsule and
 * for a screen reader, and no subjects with them) until `shown` says the person showed that note.
 */
/** `openable` says whether a subject has a page to open (the pages list holds it); by default every subject the receipt marks does. */
export function receiptView(receipt: NotedReceipt, name: string, shown = false, openable: (name: string) => boolean = () => true): ReceiptView {
  const { standing, can, sensitive } = receipt;
  const hidden = sensitive !== undefined && receipt.text !== undefined && !shown ? sensitive : undefined;
  const text = hidden === undefined ? receipt.text : undefined;
  const title = titleOf(receipt, hidden !== undefined);
  const line = lineOf(receipt, name);
  const pending = standing === "removing" || standing === "undoing" || standing === "putting" ? pendingWords(standing) : undefined;
  const chips = chipsOf(receipt, hidden !== undefined, openable);
  const about = chips.length === 0 ? undefined : subjectsHeard(receipt.about?.slice(0, 3));
  const words = hidden !== undefined ? `${title}: ${sensitiveFact()}.` : text === undefined ? `${title}.` : `${title}: ${ended(text)}`;
  const said = [words, about, pending, line].filter((part) => part !== undefined);
  // how the subjects show, with no name: how many, which open a page, and whether the title names what a change of them took
  const filed = receipt.filing === undefined ? "" : typeof receipt.filing.taken === "number" ? "counted" : "named";
  return {
    mark: markOf(receipt),
    quiet: isOut(receipt),
    title,
    ...(text === undefined ? {} : { text }),
    ...(hidden === undefined ? {} : { hidden: { note: hidden.note } }),
    ...(line === undefined ? {} : { line }),
    ...(pending === undefined ? {} : { pending }),
    acts: pending === undefined && can !== undefined ? [actOf(can, name)] : [],
    ...(chips.length === 0 ? {} : { chips }),
    label: said.join(" "),
    // nothing of the note itself: only how much of it shows, so a reading kept for the rest holds no word
    reading: [
      standing,
      can ?? "",
      receipt.failed?.act ?? "",
      receipt.failed?.why ?? "",
      receipt.held ?? "",
      hidden === undefined ? (text?.length ?? "") : "hidden",
      chips.map((chip) => (chip.opens ? "o" : "-")).join(""),
      filed,
    ].join("|"),
  };
}

/** `text` as a sentence that ends: a note seldom has a full stop of its own, and what is read out after it shouldn't run into it. */
function ended(text: string): string {
  const trimmed = text.trim();
  return /[.!?…:;]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function short(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, SAID_MAX);
}

/** What a screen reader is told as a receipt lands on the reply on screen. */
export function landedSaid(receipt: NotedReceipt, name: string): string {
  const Name = atStart(name);
  // never read out aloud, shown or not: a sensitive note says only that it is one
  if (receipt.sensitive !== undefined && receipt.text !== undefined) {
    const fact = sensitiveFact().toLowerCase();
    if (receipt.what === "added") return t`${Name} remembered ${fact}.`;
    return receipt.what === "changed" ? t`${Name} changed ${fact}.` : t`${Name} forgot ${fact}.`;
  }
  const words = receipt.text === undefined ? undefined : short(receipt.text);
  switch (receipt.what) {
    case "added":
      return words === undefined ? t`${Name} remembered something.` : t`${Name} remembered: ${words}`;
    case "changed":
      // a change of who or what it is about alone is said as that, as its title says it
      if (words !== undefined && receipt.filing !== undefined) {
        const title = titleOf(receipt);
        return t`${Name} changed who or what a fact is about: ${title}.`;
      }
      return words === undefined ? t`${Name} changed a fact.` : t`${Name} changed a fact. It now reads: ${words}`;
    case "forgot":
      return words === undefined ? t`${Name} forgot a fact.` : t`${Name} forgot a fact: ${words}`;
  }
}

/**
 * What is remembered of a receipt that has been told of: how it stood, and the name for what it said (`ReceiptView.reading`). No word
 * of the note is in it, so what the mirror keeps between looks holds none, whatever becomes of the rows and of the session.
 */
export type Told = { readonly standing: NotedStanding; readonly reading: string };

/**
 * What a screen reader is told as a receipt on screen comes to stand otherwise: what the person just did from it landing, the note
 * changing or going elsewhere, or why a press did nothing. Undefined where nothing new is said (it is on its way, or reads as before).
 * `before` is the receipt as it was, or what was remembered of it.
 */
export function becameSaid(before: NotedReceipt | Told, now: NotedReceipt, name: string): string | undefined {
  const view = receiptView(now, name);
  const was = "reading" in before ? before.reading : receiptView(before, name).reading;
  if (view.reading === was || view.pending !== undefined) return undefined;
  if (now.failed !== undefined || now.standing === "reread" || now.standing === "changed_since" || now.standing === "gone_since") return view.line;
  if (now.standing === before.standing) return undefined;
  switch (now.standing) {
    case "removed":
      // true as it lands: the ten minutes have only just begun
      return now.can === "put_back" ? t`Removed. You can put it back for ten minutes, from this device.` : t`Removed.`;
    case "undone":
      return t`Changed back.`;
    case "back":
      return t`Put back.`;
    default:
      return undefined;
  }
}

/** The receipts a chat showed when last looked at, as remembered, and which chat that was (null: the main one). */
export type ToldReceipts = { thread: string | null; shown: ReadonlyMap<string, Told> };

/**
 * What is said aloud for the receipts the chat on screen shows now, against what was shown at the last look: each one that has landed
 * since, and each that has come to stand otherwise. Nothing is said at the first look at a chat (`told` null, or another chat's): the
 * receipts already there when it comes on screen are read when the person gets to them, not read out all at once.
 */
export function tellReceipts(
  told: ToldReceipts | null,
  thread: string | null,
  shown: ReadonlyMap<string, NotedReceipt>,
  name: string,
): { said: string[]; told: ToldReceipts } {
  const said: string[] = [];
  const before = told !== null && told.thread === thread ? told.shown : null;
  const now = new Map<string, Told>();
  for (const [id, receipt] of shown) {
    now.set(id, { standing: receipt.standing, reading: receiptView(receipt, name).reading });
    if (before === null) continue;
    const was = before.get(id);
    const words = was === undefined ? landedSaid(receipt, name) : becameSaid(was, receipt, name);
    if (words !== undefined) said.push(words);
  }
  return { said, told: { thread, shown: now } };
}

/** What says a receipt aloud for the chat's mirror, and remembers what it has said. */
export type Teller = {
  /** The chat on screen shows these receipts now: says each that landed or came to stand otherwise since the last look at that chat. */
  look(thread: string | null, shown: ReadonlyMap<string, NotedReceipt>, name: string): void;
  /** The chat was let go (another is linked, or the person signed out): nothing of it is remembered, and the next look is a first look. */
  forget(): void;
};

export function newTeller(say: (words: string) => void): Teller {
  let told: ToldReceipts | null = null;
  return {
    look: (thread, shown, name) => {
      const next = tellReceipts(told, thread, shown, name);
      told = next.told;
      for (const words of next.said) say(words);
    },
    forget: () => {
      told = null;
    },
  };
}
