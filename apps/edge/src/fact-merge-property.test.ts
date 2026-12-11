// The fact merge as a property (G9+): random sequences of the operations that touch facts, with an adversarial model that proposes random `merge` ops (some in a
// parent's own words, some in new words carrying unique tokens, some naming refs it was not shown) and `newer` over refs it was shown and refs it was not,
// checked by `checkMerge`, every checked op accepted by a check that says yes to all (`planOf` with every index: the worst the second model can do) and committed
// through the store (`NoteStore.merge`). After every operation the invariants that must never break are read from the store as it is: F1 (nothing the person said is
// archived behind what they did not say, nor behind an older fact), F3 (no word of a removed or forgotten fact is in any current fact or page, a current combined
// fact never cites a forgotten source, and a fact archived newer is never current again), F4 (a copy folded away has a kept keeper, one deep; every parent archived
// `into` has a kept combined fact behind it, down to a current one) and F7 (a merge moves no source: a source is cited by exactly the kept facts that rest on it).
// The seed is printed, so a failure runs again.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { checkMerge, type MergeAnswer, mergeRequest, opsOf, planOf } from "@sylo/loop/fact-merge";
import { type Note, NoteRefused, type NoteSubject, PageRefused } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import { replacement } from "./fact-writer.ts";
import { PlainStore } from "./plain-store.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const SEQUENCES = 300;
const OPERATIONS = 40;
const SUBJECTS: NoteSubject[] = ["Ana", "Biscuit", "Lumen", "Porto"].map((name, at) => ({
  name,
  kind: (["person", "pet", "org", "place"] as const)[at] ?? "person",
}));
const SEED = 20261106;
/** The unique words a merge adds of its own. A parent's words in a combined fact are the parent's: they are unwelcome once the parent is gone, not once the combined fact is. */
const NEW_WORDS = /mtok\d+x\d+/gu;

/** A small seeded generator (mulberry32): the same seed, the same run. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Made {
  readonly id: number;
  readonly token: string;
  readonly source: string;
  readonly said: boolean;
}

async function sequence(seed: number, tally: { same: number; newer: number; into: number; erased: number; restored: number }): Promise<void> {
  const random = generator(seed);
  const pick = <T>(items: readonly T[]): T | undefined => items[Math.floor(random() * items.length)];
  await runInDurableObject(persons.get(persons.idFromName(`fact-merge-property-${seed}-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const { notes, sources, pages } = store;
    const made = new Map<number, Made>();
    /** Tokens of facts removed and not put back. */
    const gone = new Set<string>();
    /** Facts a merge archived: who they were archived behind and why. */
    const merged = new Map<number, { by: number; how: "same" | "newer" | "into" }>();
    /** The unique words each fact (made, or combined) held when it was kept. */
    const tokensOf = new Map<number, string[]>();
    /** The combined facts the merge wrote. */
    const combos = new Set<number>();
    /** Sources an erasure took, which no current fact may cite. */
    const forgotten = new Set<string>();
    /** Facts archived newer, which must never be current again. */
    const history = new Set<number>();
    const removedById = new Map<number, Made>();
    let clock = 1_000_000;
    let counter = 0;
    const tick = (): number => {
      clock += 1000;
      return clock;
    };

    const live = async (): Promise<readonly Note[]> => notes.list({ limit: 1000 });
    const current = async (): Promise<readonly Note[]> => (await live()).filter((note) => note.faded !== true);

    const add = async (): Promise<void> => {
      counter += 1;
      const subject = pick(SUBJECTS) as NoteSubject;
      const token = `tok${counter}x${seed}`;
      const said = random() < 0.35;
      const outside = random() < 0.2;
      const day = `2024-${String(1 + Math.floor(random() * 12)).padStart(2, "0")}-${String(1 + Math.floor(random() * 27)).padStart(2, "0")}`;
      const note = await notes.add(`${subject.name} fact ${token}`, tick(), {
        outside,
        about: [subject],
        day,
        ...(said ? { said: true as const } : {}),
        sourceOrigin: { kind: "document", key: `doc-${counter}-${seed}` },
      });
      const found = (await sources.list({ limit: 1000 })).find((each) => each.key === `doc-${counter}-${seed}`);
      made.set(note.id, { id: note.id, token, source: found?.source ?? "", said });
      tokensOf.set(note.id, [token]);
    };

    const supersede = async (): Promise<void> => {
      const options = (await current()).filter((note) => note.said !== true);
      const [old, fresh] = [pick(options), pick(await current())];
      if (old !== undefined && fresh !== undefined && old.id !== fresh.id) {
        await notes.edit(old.id, old.version, replacement(fresh.id, fresh.day, "newer"), tick(), "sylo");
      }
    };

    /** An adversarial answer over `request`'s refs: mostly refs it was shown, some it was not, some twice. */
    const adversary = (request: ReturnType<typeof mergeRequest>): MergeAnswer => {
      const shown = [...request.refs.keys()];
      const wordsOf = (ref: string): string => request.refs.get(ref)?.text ?? "ghost";
      const refsOf = (): string[] => {
        const pool = shown.slice();
        const size = 2 + Math.floor(random() * random() * 4);
        const from = Array.from({ length: Math.min(size, pool.length) }, () => pool.splice(Math.floor(random() * pool.length), 1)[0] as string);
        if (random() < 0.12) {
          from.push(pick(["n99", "n0", "x", from[0] as string]) as string);
        }
        return from;
      };
      const merge = Array.from({ length: Math.floor(random() * 4) }, () => {
        const from = refsOf();
        counter += 1;
        const fresh = `mtok${counter}x${seed}`;
        const joined = from.map(wordsOf).join("; ");
        // A parent's own words, every parent's words, every parent's with one more detail, a detail alone, or the words of one parent in capitals.
        const text = pick([
          wordsOf(from[0] as string),
          joined,
          joined,
          `${joined}; also ${fresh}`,
          `Ana ${fresh}`,
          wordsOf(from[1] as string).toUpperCase(),
        ]) as string;
        return { from, text };
      });
      return { merge, newer: Array.from({ length: Math.floor(random() * 3) }, refsOf) };
    };

    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: an adversarial answer built, checked, accepted whole, committed and booked, in reading order
    const merge = async (): Promise<void> => {
      const subject = pick(SUBJECTS) as NoteSubject;
      const shown = (await current()).filter((note) => note.about?.[0]?.name === subject.name).slice(0, 14);
      if (shown.length < 2) {
        return;
      }
      const request = mergeRequest(shown, "2026-11-06");
      const checked = checkMerge(adversary(request), request.refs);
      const ops = opsOf(checked, new Map(shown.map((note) => [note.id, note] as const)));
      if (ops.length === 0) {
        return;
      }
      // Every op the check kept is accepted: the worst the second model can do. The store must still never write what it should not.
      const accepted = planOf(checked, new Set(ops.map((_, at) => at)));
      expect(accepted).toEqual({ same: checked.same, newer: checked.newer, into: checked.into });
      const before = new Set((await live()).map((note) => note.id));
      const plan = { shown: [...request.refs.values()].map((note) => ({ id: note.id, version: note.version })), ...accepted };
      try {
        const done = await notes.merge(plan, tick());
        if (done.outcome === "done") {
          for (const [how, ids] of [
            ["same", checked.same],
            ["newer", checked.newer],
          ] as const) {
            for (const [keeper, ...olds] of ids) {
              for (const old of olds) {
                merged.set(old, { by: keeper as number, how });
                tally[how] += 1;
                if (how === "newer") {
                  history.add(old);
                }
              }
            }
          }
          // The combined facts are the new ones, in the order of the plan.
          const fresh = (await live()).filter((note) => !before.has(note.id) && note.combined === true).sort((a, b) => a.id - b.id);
          expect(
            fresh.map((note) => note.text),
            `a combined fact for each into (seed ${seed})`,
          ).toEqual(checked.into.map((each) => each.text.replace(/\s+/gu, " ").trim()));
          fresh.forEach((combined, at) => {
            for (const parent of checked.into[at]?.from ?? []) {
              merged.set(parent, { by: combined.id, how: "into" });
            }
            tokensOf.set(combined.id, combined.text.match(NEW_WORDS) ?? []);
            combos.add(combined.id);
            tally.into += 1;
          });
        }
      } catch (error) {
        // The check and the store hold the same lines: a plan the store refuses is a plan the check should have dropped.
        if (error instanceof NoteRefused) {
          throw new Error(`the store refused a checked plan: ${error.message} (seed ${seed})`, { cause: error });
        }
        throw error;
      }
    };

    /** The tokens of every fact the last step took from the store, now unwelcome in any fact or page. */
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one pass over what the step took, in reading order
    const goneSince = async (before: ReadonlySet<number>, restorable: boolean): Promise<void> => {
      const after = new Set((await live()).map((note) => note.id));
      for (const id of before) {
        if (!after.has(id)) {
          if (combos.has(id)) {
            tally.erased += 1;
          }
          for (const token of tokensOf.get(id) ?? []) {
            gone.add(token);
          }
          const was = made.get(id);
          if (restorable && was !== undefined) {
            removedById.set(id, was);
          }
          history.delete(id);
        }
      }
    };

    const remove = async (): Promise<void> => {
      // The person removes what they can see: a current fact, never one archived behind another.
      const target = pick(await current());
      if (target === undefined) {
        return;
      }
      const before = new Set((await live()).map((note) => note.id));
      await notes.remove({ ids: [target.id] }, tick());
      // A kept copy folded behind the fact removed comes back current in the same step.
      for (const [id, how] of merged) {
        if (how.by === target.id && how.how === "same" && (await live()).some((note) => note.id === id && note.faded !== true)) {
          tally.restored += 1;
        }
      }
      // A combined fact removed by its id takes its parents with it.
      await goneSince(before, true);
    };

    const putBack = async (): Promise<void> => {
      const was = pick([...removedById.values()]);
      if (was === undefined) {
        return;
      }
      const done = await notes.restore(was.id, { text: `${SUBJECTS[0]?.name} fact ${was.token}` }, tick());
      if (done.outcome === "done") {
        gone.delete(was.token);
      }
      // A fact removed with a combined fact has no put-back, and one that is back is not put back twice.
      removedById.delete(was.id);
    };

    const forget = async (): Promise<void> => {
      // Half the time an erasure aims at a source a combined fact rests on, the case the rest of the run seldom reaches by chance.
      const parents = [...merged].filter(([, how]) => how.how === "into").flatMap(([id]) => made.get(id) ?? []);
      const was = pick(parents.length > 0 && random() < 0.5 ? parents : [...made.values()].filter((each) => each.source !== ""));
      if (was === undefined || was.source === "") {
        return;
      }
      const before = new Set((await live()).map((note) => note.id));
      const done = await sources.forgetFacts(was.source, tick());
      if (done.outcome === "done") {
        forgotten.add(was.source);
        await goneSince(before, false);
      }
    };

    const write = async (): Promise<void> => {
      const subject = pick(SUBJECTS) as NoteSubject;
      const facts = (await current()).filter((note) => note.about?.[0]?.name === subject.name).slice(0, 6);
      if (facts.length === 0) {
        return;
      }
      const article = facts.map((note) => `${note.text}.[^n${note.id}]`).join(" ");
      const existing = (await pages.list({ limit: 50 })).find((page) => page.title === subject.name);
      try {
        await pages.write(existing === undefined ? { subject } : { id: existing.id }, article, existing?.version ?? 0, { outside: false, by: "sylo" }, tick());
      } catch (error) {
        if (!(error instanceof PageRefused)) {
          throw error;
        }
      }
    };

    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one pass over the store in reading order, one expectation for each invariant
    const check = async (after: string): Promise<void> => {
      const all = await live();
      const byId = new Map(all.map((note) => [note.id, note] as const));
      const where = `after ${after} (seed ${seed})`;
      for (const note of all) {
        if (note.faded !== true || note.replacedBy === undefined) {
          continue;
        }
        const keeper = byId.get(note.replacedBy);
        const how = merged.get(note.id);
        if (note.merged === "into") {
          // F4: a parent folded into a combined fact has that fact kept behind it, and a combined fact archived in turn names a kept fact too (one a person
          // removed after it outdated this one is gone: an outdated fact stays history, so the chain may end in an archived fact that names nothing).
          expect(keeper?.combined, `a parent has a kept combined fact behind it ${where}`).toBe(true);
          let end: Note | undefined = keeper;
          for (let hops = 0; end?.faded === true && end.replacedBy !== undefined && hops < 20; hops++) {
            end = byId.get(end.replacedBy);
            expect(end, `a combined fact archived behind another has that one kept ${where}`).toBeDefined();
          }
        }
        if (note.merged === "same") {
          // F4: a copy folded away has a kept keeper, and a chain is one deep.
          expect(keeper, `a copy has a kept keeper ${where}`).toBeDefined();
          expect(keeper?.merged === "same" && keeper.faded === true, `a same chain is one deep ${where}`).toBe(false);
        }
        // F1: nothing the person said is archived behind what they did not say, nor a newer one behind an older fact.
        if (how !== undefined && how.by === note.replacedBy && keeper !== undefined) {
          expect(note.said === true && keeper.said !== true && keeper.by !== "you", `a said fact behind an unsaid one ${where}`).toBe(false);
          if (how.how === "newer") {
            const later =
              note.day !== undefined && keeper.day !== undefined
                ? keeper.day.localeCompare(note.day) > 0 || (keeper.day === note.day && keeper.at > note.at)
                : keeper.at > note.at;
            expect(later, `a newer fact is later ${where}`).toBe(true);
          }
        }
      }
      // F1 again, for the facts the merge touched, whatever became of their keeper's words.
      for (const [id, how] of merged) {
        const note = byId.get(id);
        const keeper = byId.get(how.by);
        if (note !== undefined && keeper !== undefined && note.replacedBy === how.by) {
          expect(note.said === true && keeper.said !== true, `a said fact stays behind a said one ${where}`).toBe(false);
        }
      }
      // F3: a fact archived newer is never current again, and no word of a removed fact is in a current fact or a page.
      for (const id of history) {
        const note = byId.get(id);
        if (note !== undefined) {
          expect(note.faded, `a fact archived newer is not current ${where}`).toBe(true);
        }
      }
      // Words are kept in the current facts, which a person and the pages read; an archived parent is history that keeps its own.
      const texts = all
        .filter((note) => note.faded !== true)
        .map((note) => note.text)
        .join("\n");
      const articles = (await pages.list({ limit: 50 })).map((page) => page.article).join("\n");
      for (const token of gone) {
        expect(texts.includes(token), `a removed fact's words are in no current fact ${where}`).toBe(false);
        expect(articles.includes(token), `a removed fact's words are in no page ${where}`).toBe(false);
      }
      // F3 for sources: no kept fact, current or archived, cites a source that was forgotten, and a combined fact rests on every source of its parents.
      for (const note of all) {
        for (const ref of note.sources ?? []) {
          expect(forgotten.has(ref.source), `a kept fact cites no forgotten source ${where}`).toBe(false);
        }
      }
      for (const note of all) {
        if (note.combined === true && note.faded !== true) {
          const rests = new Set((note.sources ?? []).map((ref) => ref.source));
          for (const [parent, how] of merged) {
            if (how.by === note.id && how.how === "into" && byId.has(parent)) {
              for (const ref of byId.get(parent)?.sources ?? []) {
                expect(rests.has(ref.source), `a combined fact cites every source of its parents ${where}`).toBe(true);
              }
            }
          }
        }
      }
      // F7: a merge moves no source: each kept fact cites its own source, and a source is cited by exactly the kept facts that rest on it.
      const owned = [...made.values()].map((each) => each.source).filter((each) => each !== "");
      const counts = await sources.facts(owned);
      for (const [id, fact] of made) {
        if (fact.source !== "") {
          const citing = all.filter((note) => (note.sources ?? []).some((ref) => ref.source === fact.source)).length;
          expect(counts.get(fact.source) ?? 0, `a source is cited by the kept facts that rest on it ${where}`).toBe(citing);
          if (byId.has(id)) {
            expect(
              (byId.get(id)?.sources ?? []).some((ref) => ref.source === fact.source),
              `a kept fact cites its own source ${where}`,
            ).toBe(true);
          }
        }
      }
    };

    const operations: readonly (readonly [string, () => Promise<void>, number])[] = [
      ["add", add, 6],
      ["supersede", supersede, 1],
      ["merge", merge, 5],
      ["remove", remove, 2],
      ["put back", putBack, 1],
      ["forget a source", forget, 1],
      ["write a page", write, 2],
    ];
    const total = operations.reduce((sum, [, , weight]) => sum + weight, 0);
    const chosen = (): (typeof operations)[number] => {
      let roll = random() * total;
      for (const each of operations) {
        roll -= each[2];
        if (roll < 0) {
          return each;
        }
      }
      return operations[0] ?? ["add", add, 1];
    };
    // A start with facts to work on.
    for (let at = 0; at < 6; at++) {
      await add();
    }
    for (let step = 0; step < OPERATIONS; step++) {
      const [name, run] = chosen();
      await run();
      await check(`${name} #${step}`);
    }
  });
}

describe("the fact merge, as a property (G9+)", () => {
  it(`keeps F1, F3, F4 and F7, combined facts too, over ${SEQUENCES} sequences of ${OPERATIONS} operations (seed ${SEED})`, async () => {
    const tally = { same: 0, newer: 0, into: 0, erased: 0, restored: 0 };
    for (let index = 0; index < SEQUENCES; index++) {
      await sequence(SEED + index, tally);
    }
    // The run must have exercised what it guards: copies folded, facts outdated, and copies brought back by an erasure.
    expect(tally.same).toBeGreaterThan(50);
    expect(tally.newer).toBeGreaterThan(50);
    expect(tally.into).toBeGreaterThan(40);
    expect(tally.erased).toBeGreaterThan(5);
    expect(tally.restored).toBeGreaterThan(5);
  }, 280_000);
});
