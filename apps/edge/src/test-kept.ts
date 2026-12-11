// For tests that write notes through the desk as a turn or a task does: what such work adds or rewrites is a fact `keepFact` kept, so the add carries one
// made from the same words (resting on no message), as the object's note keeper hands it. Any write that already carries a Kept, or is not a turn's or a task's, is left as it is.
import { type Kept, keepFact } from "@sylo/loop/keep";
import type { NotesDesk, NoteWork } from "./notes.ts";

type Announcing = ReturnType<NotesDesk["announcing"]>;

/**
 * The fact the keeper keeps of `text`: resting on the message `seq` of the person's when the work has one, else on none. `said` is that message's own words
 * where the test knows them: the keeper then quotes the sentence of them that holds the most of the fact, as it does for a model's add; else the fact's own words stand in.
 */
export const kept = (text: string, seq?: number, said?: string): Kept => {
  const made = (words: string) =>
    seq === undefined
      ? keepFact({ text }, [], { leaveOut: [], live: [], noMessage: true })
      : keepFact({ text }, [{ seq, words, theirs: true }], { leaveOut: [], live: [] });
  // A fact the message's own words do not ground (a test adds what its message never said) rests on the fact's own words, as the rig always did.
  const result = said === undefined ? made(text) : ([made(said), made(text)].find((each) => "kept" in each) ?? made(said));
  if (!("kept" in result)) {
    throw new Error(`the test fact was not kept: ${result.refused}`);
  }
  return result.kept;
};

const byWork = (work: NoteWork): boolean => work.cause === "turn" || work.cause === "run";

type Writes = { readonly add: (...args: never[]) => unknown; readonly edit: (...args: never[]) => unknown };
type Said = (seq: number) => Promise<string | undefined>;

/** A turn's or a task's writes through `notes`, each handed the Kept the keeper makes of its words (a `step`'s `inner` is the same two writes). */
function keptWrites<T extends Writes>(notes: T, seq: number | undefined, said: Said | undefined): T {
  const madeOf = async (text: string): Promise<Kept> => {
    // A message the test makes unreadable (its `said` throws) is a read the desk reports itself: the keeper's fact then rests on the fact's own words.
    const words = seq === undefined || said === undefined ? undefined : await Promise.resolve(said(seq)).catch(() => undefined);
    return kept(text, seq, words);
  };
  return new Proxy(notes, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (key === "add" && typeof value === "function") {
        // The words the keeper wrote are the words the command adds (it tidies a "Note:" lead or a double space), as the desk compares them to the Kept's.
        return async (text: string, at: number, origin?: { readonly kept?: unknown }) => {
          if (origin?.kept !== undefined) {
            return Reflect.apply(value, target, [text, at, origin]);
          }
          const made = await madeOf(text);
          return Reflect.apply(value, target, [made.text, at, { outside: false, ...origin, kept: made }]);
        };
      }
      if (key === "edit" && typeof value === "function") {
        return async (id: number, version: number, change: { readonly text?: string; readonly kept?: unknown }, at: number, by: unknown) => {
          if (change.text === undefined || change.kept !== undefined) {
            return Reflect.apply(value, target, [id, version, change, at, by]);
          }
          const made = await madeOf(change.text);
          return Reflect.apply(value, target, [id, version, { ...change, text: made.text, kept: made }, at, by]);
        };
      }
      if (key === "step" && typeof value === "function") {
        return (task: (inner: Writes) => Promise<unknown>) => Reflect.apply(value, target, [(inner: Writes) => task(keptWrites(inner, seq, said))]);
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/**
 * The desk's `announcing`, so that a turn's or a task's add and rewrite carry the Kept that the keeper makes of their words. `beside`: the work's adds
 * stand beside a note of the same words (`addsBeside`), for a test that adds one fact from several works to read what each says of it. `said`: the words of the
 * person's message at a seq, for a work that has none of its own (`NoteWork.said`).
 */
export function keptByKeeper(desk: NotesDesk, options: { readonly beside?: true; readonly said?: Said } = {}): NotesDesk {
  const announcing = desk.announcing.bind(desk);
  desk.announcing = (work: NoteWork): Announcing => {
    const notes = announcing(options.beside === true ? { ...work, addsBeside: true } : work);
    return byWork(work) ? keptWrites(notes, work.seq?.(), work.said ?? options.said) : notes;
  };
  return desk;
}
