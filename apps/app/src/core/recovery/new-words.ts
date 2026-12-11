// New words made in Settings while an Emergency Kit may be saved on this phone: what to ask about it, and saving them in the order that keeps the
// account's words and the saved Kit from drifting apart: the account first, then the Kit. The words go nowhere but the store (kit.keep) and the
// account (shown.save).
import type { KitPresence } from "./kit-store.ts";
import type { Recovery, SaveProblem, ShownWords } from "./recovery.ts";

/**
 * What the phone can say about a saved Kit: "saved" (one is there and can be replaced: ask whether the new words replace it), "none" (nothing to
 * ask: no Kit, or no store here), "unknown" (the store could not be read: not an answer, and not a reason to write a Kit the person may never have
 * chosen), or "unbacked" (a Kit may be there but this phone can no longer back one up, so the new words cannot replace it).
 */
export type KitQuestion = "none" | "saved" | "unknown" | "unbacked";

/** What happens to the saved Kit once the account has the new words: nothing, replaced by them, removed (said no), or removed whether one is there or not. */
export type KitChoice = "untouched" | "replace" | "remove" | "purge";

/**
 * What became of the Kit saved on this phone once the account had the new words: untouched, replaced (it holds the new words), removed (the
 * person said no; its old words stopped working), swept (the store couldn't be read, so any saved Kit was removed), or, with `Failed`, the store
 * would not do it: the Kit, if there is one, still holds the old words, which no longer work.
 */
export type KitOutcome = "untouched" | "replaced" | "removed" | "swept" | "replaceFailed" | "removeFailed" | "sweepFailed";

/** Saved: the account has the new words, and `kit` says what happened to the saved Kit. Not saved: the account's, and the Kit was left alone. */
export type NewWordsResult = { readonly ok: true; readonly kit: KitOutcome } | { readonly ok: false; readonly problem: SaveProblem };

/** Whether to ask "replace the saved Emergency Kit with these words": only where one is saved on this phone and these words can go there. */
export async function kitQuestion(recovery: Recovery | undefined, shown: ShownWords): Promise<KitQuestion> {
  const kit = recovery?.kit;
  if (shown.keep === undefined || kit === undefined) {
    return "none";
  }
  // a phone with no store to keep a Kit in (no Google Play services) has none saved, and nothing here to ask or remove
  const available = await kit.availability().catch((): "none" => "none");
  if (available === "none") {
    return "none";
  }
  const presence = await kit.presence().catch((): KitPresence => "unknown");
  if (presence === "none") {
    return "none";
  }
  if (available === "local") {
    return "unbacked";
  }
  return presence;
}

/** What the answers to the question mean for the saved Kit: asked and said yes, asked and said no, or not asked and any saved Kit removed. */
export function choiceFor(question: KitQuestion, replaces: boolean): KitChoice {
  switch (question) {
    case "none":
      return "untouched";
    case "saved":
      return replaces ? "replace" : "remove";
    case "unknown":
    case "unbacked":
      return "purge";
  }
}

/**
 * Saves new words: to the account first, so the Kit never holds words it may not have taken (a save that fails on the network, or is refused,
 * leaves the saved Kit as it was). Then the saved Kit: replaced with the new words when the person said so, removed when they said no (its old
 * words stop working and would only fail as out of date at sign-in), and removed unasked only where the store couldn't say whether one is there.
 */
export async function saveNewWords(recovery: Recovery | undefined, shown: ShownWords, choice: KitChoice): Promise<NewWordsResult> {
  const saved = await shown.save();
  if (!saved.ok) {
    return saved;
  }
  const kit = recovery?.kit;
  if (choice === "untouched" || kit === undefined) {
    return { ok: true, kit: "untouched" };
  }
  if (choice === "replace" && shown.keep !== undefined) {
    const kept = await shown.keep().catch(() => ({ ok: false }) as const);
    return { ok: true, kit: kept.ok ? "replaced" : "replaceFailed" };
  }
  const removed = await kit.remove().catch(() => false);
  if (choice === "purge") {
    return { ok: true, kit: removed ? "swept" : "sweepFailed" };
  }
  return { ok: true, kit: removed ? "removed" : "removeFailed" };
}
