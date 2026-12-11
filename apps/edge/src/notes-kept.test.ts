// The one boundary of lab's memory: a note a turn, a task or the chat sweep adds is a fact `keepFact` kept, or the desk refuses it; an import is no such writer.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { NoteNotKept } from "@sylo/cli/context";
import { keepFact } from "@sylo/loop/keep";
import { NoteRefused } from "@sylo/loop/store";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it, vi } from "vitest";
import { NotesDesk, type NotesHost, type NoteWork } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

// A Kept the brand does not hold, to prove the desk's own voice check: only `keepFact` makes a real one, and it never makes this.
const forged = vi.hoisted(() => new WeakSet<object>());
vi.mock("@sylo/loop/keep", async (original) => {
  const real = await original<typeof import("@sylo/loop/keep")>();
  return { ...real, isKept: (value: unknown): boolean => (typeof value === "object" && value !== null && forged.has(value)) || real.isKept(value) };
});

const NOW = Date.UTC(2026, 10, 10, 12);
const logged: [string, Record<string, unknown>][] = [];

async function setUp<T>(
  name: string,
  requiresKept: boolean,
  body: (desk: NotesDesk) => Promise<T>,
  personName?: string,
  lab: { readonly leaveOut?: readonly string[] } = {},
): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const host: NotesHost = {
      storage: state.storage,
      notes: new PlainStore(state.storage, "local").notes,
      keeping: async () =>
        lab.leaveOut === undefined
          ? { state: "default" }
          : { state: "set", keeping: { remember: true, say: true, leaveOut: lab.leaveOut, at: NOW, version: 1 } },
      now: () => NOW,
      ready: () => true,
      broadcast: () => undefined,
      sendTo: () => undefined,
      rekey: () => undefined,
      serialize: (task) => task(),
      changed: () => undefined,
      failed: (error) => {
        throw error;
      },
      keepAlive: () => undefined,
      log: (event, fields) => {
        logged.push([event, fields ?? {}]);
      },
      requiresKept: () => requiresKept,
      ...(personName === undefined ? {} : { personName: () => personName }),
    };
    return body(new NotesDesk(host));
  });
}

const workOf = (cause: NoteWork["cause"], keptOnly = false): NoteWork => ({
  source: () => LEGACY_SOURCE,
  outside: () => false,
  thread: () => undefined,
  cause,
  ...(keptOnly ? { keptOnly: true as const } : {}),
  ...(cause === "turn" ? { turn: "t-1" } : {}),
  ...(cause === "run" ? { runId: "run-1" } : {}),
});

const words = "My gym locker is A4";
const made = keepFact({ text: "Mira's gym locker is A4.", quote: words }, [{ seq: 1, words, theirs: true }], { leaveOut: [], personName: "Mira", live: [] });
if (!("kept" in made)) {
  throw new Error("the fixture fact must be kept");
}

describe("the notes desk's one boundary (lab)", () => {
  it("refuses a turn's, a task's and the chat sweep's add that no keepFact made, and says so without its words", async () => {
    await setUp("kept-refuses", true, async (desk) => {
      for (const work of [workOf("turn"), workOf("run"), workOf("sweep", true)]) {
        await expect(desk.announcing(work).add("Mira's gym locker is A4.", NOW, { outside: false })).rejects.toBeInstanceOf(NoteRefused);
      }
      // A value built by hand with the right fields is no more a kept fact than none.
      await expect(desk.announcing(workOf("turn")).add("Mira's gym locker is A4.", NOW, { outside: false, kept: { ...made.kept } })).rejects.toBeInstanceOf(
        NoteRefused,
      );
    });
    expect(logged.filter(([event]) => event === "note.unkept").length).toBe(4);
    expect(JSON.stringify(logged)).not.toContain("locker");
  });

  it("refuses a kept brand carried beside other words than the ones it kept", async () => {
    await setUp("kept-text", true, async (desk) => {
      await expect(desk.announcing(workOf("turn")).add("Mira's gym locker is Z9.", NOW, { outside: false, kept: made.kept })).rejects.toBeInstanceOf(
        NoteRefused,
      );
    });
  });

  it("keeps the fact keepFact made, and takes an import as it was", async () => {
    await setUp(
      "kept-passes",
      true,
      async (desk) => {
        const note = await desk.announcing(workOf("turn")).add(made.kept.text, NOW, { outside: false, kept: made.kept });
        expect(note.text).toBe("Mira's gym locker is A4.");
        await desk.announcing(workOf("import")).add("An imported line about the Rome trip", NOW, { outside: true });
      },
      "Mira",
    );
  });

  it("reads a fact kept with the token as the person's name, or as the person while none is held, at the note desk", async () => {
    const withToken = keepFact({ text: "{user} is vegetarian", quote: "I'm vegetarian" }, [{ seq: 1, words: "I'm vegetarian", theirs: true }], {
      leaveOut: [],
      live: [],
    });
    if (!("kept" in withToken)) {
      throw new Error("the fixture fact must be kept");
    }
    expect(withToken.kept.text).toBe("{user} is vegetarian");
    await setUp(
      "kept-token-named",
      true,
      async (desk) => {
        const note = await desk.announcing(workOf("turn")).add(withToken.kept.text, NOW, { outside: false, kept: withToken.kept });
        expect(note.text).toBe("Mira is vegetarian");
      },
      "Mira",
    );
    await setUp("kept-token-unnamed", true, async (desk) => {
      const note = await desk.announcing(workOf("turn")).add(withToken.kept.text, NOW, { outside: false, kept: withToken.kept });
      expect(note.text).toBe("The person is vegetarian");
    });
  });
});

describe("the notes desk with no gates (lab)", () => {
  it("keeps a fact that speaks as the person, as keepFact kept it", async () => {
    const said = { ...made.kept, text: "I am vegetarian." };
    forged.add(said);
    await setUp(
      "free-unvoiced",
      true,
      async (desk) => {
        const note = await desk.announcing(workOf("turn")).add(said.text, NOW, { outside: false, kept: said as typeof made.kept });
        expect(note.text).toBe("I am vegetarian.");
      },
      "Mira",
    );
  });

  it("changes a note's words for a turn with no Kept and for a task, as the model wrote them", async () => {
    const fixed = "Mira's gym locker is B12.";
    await setUp(
      "free-change",
      true,
      async (desk) => {
        const note = await desk.announcing(workOf("turn")).add(made.kept.text, NOW, { outside: false, kept: made.kept });
        const turn = await desk.announcing(workOf("turn")).edit(note.id, note.version, { text: fixed }, NOW, "sylo");
        expect(turn).toMatchObject({ outcome: "done", note: { id: note.id, text: fixed } });
        const task = await desk.announcing(workOf("run")).edit(note.id, note.version + 1, { text: "Mira's gym locker is C3." }, NOW, "sylo");
        expect(task).toMatchObject({ outcome: "done", note: { id: note.id, text: "Mira's gym locker is C3." } });
      },
      "Mira",
    );
  });

  it("still never writes a card, bank or passport number, or a topic the person leaves out, into a note's words", async () => {
    await setUp(
      "free-change-floor",
      true,
      async (desk) => {
        const note = await desk.announcing(workOf("turn")).add(made.kept.text, NOW, { outside: false, kept: made.kept });
        for (const [text, why] of [
          ["Mira's card is 4111 1111 1111 1111.", "card"],
          ["Mira's passport number is X1234567.", "card"],
          ["Mira's gym locker is next to the football pitch.", "left_out"],
        ] as const) {
          await expect(desk.announcing(workOf("turn")).edit(note.id, note.version, { text }, NOW, "sylo")).rejects.toBeInstanceOf(NoteNotKept);
          await expect(desk.announcing(workOf("turn")).edit(note.id, note.version, { text }, NOW, "sylo")).rejects.toHaveProperty("why", why);
        }
        expect((await desk.announcing(workOf("turn")).list({ limit: 5, offset: 0 })).at(0)?.text).toBe("Mira's gym locker is A4.");
      },
      "Mira",
      { leaveOut: ["football"] },
    );
    expect(JSON.stringify(logged)).not.toMatch(/4111|X1234567|football/u);
  });
});
