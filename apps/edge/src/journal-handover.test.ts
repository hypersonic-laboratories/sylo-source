// A coding session's digest handed over by the computer it ran on (client protocol rule 1076): written once as the Journal's item, written again as the
// same item when the session is steered, `later` when the keys or the model are away, backdated into a day that is already over, and taken back with the
// computer. The desk is over fakes first (what it decides), then over the real item desk and a plaintext store (what it writes).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { UNIT_INSTRUCTION } from "@sylo/loop/journal-items";
import type { ItemOpResult } from "@sylo/loop/journal-items-store";
import type { HostUnitFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { localDay, localMinute } from "./journal.ts";
import { HandoverDesk, type HandoverHost, unitKeyOfSession } from "./journal-handover.ts";
import { JournalItemsDesk } from "./journal-items-desk.ts";
import type { ItemsHost } from "./journal-items-host.ts";
import type { LabelModel } from "./note-labels.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";

vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 9, 15, 9, 0, 0);
const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const OTHER = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";

function frame(through: number, over: Partial<HostUnitFrame> = {}): HostUnitFrame {
  return {
    type: "host_unit",
    unit: `${SESSION}.${through}`,
    session: SESSION,
    folder: "~/Developer/app",
    through,
    turns: [{ at: NOW - 40 * MIN, person: "fix the login redirect", work: ["Edited login.ts", "Ran pnpm test"], reply: "Fixed: the redirect keeps the path." }],
    ...over,
  };
}

describe("what the handover desk decides", () => {
  function desk(over: Partial<HandoverHost> = {}) {
    const kv = new Map<string, unknown>();
    const provided: Parameters<HandoverHost["provide"]>[0][] = [];
    const withdrawn: { ids: readonly string[]; days: readonly string[] }[] = [];
    const flags: { journal: boolean | undefined; linked: boolean; written: boolean; now: number } = { journal: true, linked: true, written: true, now: NOW };
    const host: HandoverHost = {
      journal: () => flags.journal,
      linked: () => flags.linked,
      provide: async (unit) => {
        provided.push(unit);
        return flags.written ? { seqs: [provided.length * 10, provided.length * 10 + 1], days: ["2026-10-15"] } : undefined;
      },
      withdraw: async (ids, days) => {
        withdrawn.push({ ids, days });
      },
      kv: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
      now: () => flags.now,
      failed: (error) => {
        throw error;
      },
      log: () => undefined,
      ...over,
    };
    return { desk: new HandoverDesk(host), provided, withdrawn, flags, kv };
  }

  it("writes a handover once: the same one again is answered taken and nothing is written twice", async () => {
    const { desk: made, provided } = desk();
    expect(await made.take("host-a", frame(40))).toBe("taken");
    expect(await made.take("host-a", frame(40))).toBe("taken");
    expect(await made.take("host-a", frame(30, { unit: `${SESSION}.30` }))).toBe("taken");
    expect(provided).toHaveLength(1);
  });

  it("names the computer by the host the frame came on, and the unit by its session", async () => {
    const { desk: made, provided } = desk();
    await made.take("host-a", frame(40));
    expect(provided[0]?.source).toEqual({ app: "remote", by: "app", computer: "host-a", session: SESSION });
    expect(provided[0]?.label).toBe("app");
    expect(unitKeyOfSession("host-a", SESSION)).toBe(`remote:host-a:${SESSION}`);
    // another computer's session with the same id is another unit
    await made.take("host-b", frame(40));
    expect(provided).toHaveLength(2);
  });

  it("answers later when nothing was written, keeps nothing, and writes it when asked again", async () => {
    const { desk: made, provided, flags } = desk();
    flags.written = false;
    expect(await made.take("host-a", frame(40))).toBe("later");
    expect(await made.take("host-a", frame(40))).toBe("later");
    flags.written = true;
    expect(await made.take("host-a", frame(40))).toBe("taken");
    expect(provided).toHaveLength(3);
    expect(await made.take("host-a", frame(40))).toBe("taken");
    expect(provided).toHaveLength(3);
  });

  it("answers later when the write throws, and tells the object", async () => {
    const failures: unknown[] = [];
    const { desk: made } = desk({
      provide: async () => {
        throw new Error("the store is away");
      },
      failed: (error) => failures.push(error),
    });
    expect(await made.take("host-a", frame(40))).toBe("later");
    expect(failures).toHaveLength(1);
  });

  it("refuses while the Remote journal switch is off, writing and keeping nothing, and writes once it is on", async () => {
    const { desk: made, provided, flags, kv } = desk();
    flags.journal = false;
    expect(await made.take("host-a", frame(40))).toBe("refused");
    expect(provided).toHaveLength(0);
    expect(kv.size).toBe(0);
    flags.journal = true;
    expect(await made.take("host-a", frame(40))).toBe("taken");
  });

  it("writes nothing while the server does not know the switch, and keeps the handover for later: it is off until the person's setting is there", async () => {
    const { desk: made, provided, flags, kv } = desk();
    flags.journal = undefined;
    expect(await made.take("host-a", frame(40))).toBe("later");
    expect(provided).toHaveLength(0);
    expect(kv.size).toBe(0);
    flags.journal = true;
    expect(await made.take("host-a", frame(40))).toBe("taken");
    expect(provided).toHaveLength(1);
  });

  it("writes nothing for a computer that is no longer linked, and answers refused so the host drops it", async () => {
    const { desk: made, provided, flags, kv } = desk();
    flags.linked = false;
    expect(await made.take("host-a", frame(40))).toBe("refused");
    expect(provided).toHaveLength(0);
    expect(kv.size).toBe(0);
  });

  it("takes back what a write put in when the computer was forgotten meanwhile, remembers nothing of it and answers refused", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const {
      desk: made,
      withdrawn,
      flags,
      kv,
    } = desk({
      provide: async () => {
        await held;
        return { seqs: [7, 8], days: ["2026-10-15"] };
      },
    });
    const inFlight = made.take("host-a", frame(40));
    flags.linked = false;
    release();
    expect(await inFlight).toBe("refused");
    expect(withdrawn).toEqual([{ ids: ["i7", "i8"], days: ["2026-10-15"] }]);
    expect(kv.size).toBe(0);
  });

  it("takes back what a write put in when the switch was turned off meanwhile", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const {
      desk: made,
      withdrawn,
      flags,
      kv,
    } = desk({
      provide: async () => {
        await held;
        return { seqs: [3], days: ["2026-10-15"] };
      },
    });
    const inFlight = made.take("host-a", frame(40));
    flags.journal = false;
    release();
    expect(await inFlight).toBe("refused");
    expect(withdrawn).toEqual([{ ids: ["i3"], days: ["2026-10-15"] }]);
    expect(kv.size).toBe(0);
  });

  it("writes one handover at a time and twenty an hour, and answers later past them", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { desk: made, provided } = desk({
      provide: async (unit) => {
        provided.push(unit);
        await held;
        return { seqs: [provided.length], days: ["2026-10-15"] };
      },
    });
    const first = made.take("host-a", frame(40));
    expect(await made.take("host-a", frame(50, { unit: `${SESSION}.50` }))).toBe("later");
    release();
    expect(await first).toBe("taken");
    const second = desk();
    for (let n = 1; n <= 20; n++) {
      expect(await second.desk.take("host-a", frame(n, { unit: `${SESSION}.${n}` }))).toBe("taken");
    }
    expect(await second.desk.take("host-a", frame(21, { unit: `${SESSION}.21` }))).toBe("later");
    second.flags.now += HOUR;
    expect(await second.desk.take("host-a", frame(21, { unit: `${SESSION}.21` }))).toBe("taken");
  });

  it("puts the turns into the days they were said in, and never ahead of now", async () => {
    const { desk: made, provided } = desk();
    await made.take(
      "host-a",
      frame(40, {
        turns: [
          { at: NOW - 30 * 24 * HOUR, person: "very old" },
          { at: NOW - 3 * 24 * HOUR, person: "three days ago" },
          { at: NOW + 3 * HOUR, person: "from the future" },
        ],
      }),
    );
    const times = provided[0]?.turns.map((turn) => turn.at) ?? [];
    expect(times[0]).toBe(NOW - 14 * 24 * HOUR);
    expect(times[1]).toBe(NOW - 3 * 24 * HOUR);
    expect(times[2]).toBe(NOW + 5 * MIN);
  });

  it("takes a computer's items back with it, by number and with no key, and forgets what it remembered; a second forget finds nothing", async () => {
    const { desk: made, withdrawn, provided } = desk();
    await made.take("host-a", frame(40));
    await made.take("host-a", frame(40, { session: OTHER, unit: `${OTHER}.40` }));
    await made.take("host-b", frame(40));
    expect(await made.forgetHost("host-a")).toBe(2);
    expect(withdrawn).toHaveLength(1);
    expect([...(withdrawn[0]?.ids ?? [])].sort()).toEqual(["i10", "i11", "i20", "i21"]);
    expect(withdrawn[0]?.days).toEqual(["2026-10-15"]);
    expect(await made.forgetHost("host-a")).toBe(0);
    // what it had taken is written again if its host sends it again, as a new link would
    await made.take("host-a", frame(40));
    expect(provided).toHaveLength(4);
    // the other computer's was not touched
    expect(await made.take("host-b", frame(40))).toBe("taken");
    expect(provided).toHaveLength(4);
  });

  it("forgets one session of one computer and no other computer's of the same id", async () => {
    const { desk: made, withdrawn } = desk();
    await made.take("host-a", frame(40));
    await made.take("host-b", frame(40));
    await made.take("host-b", frame(40, { session: OTHER, unit: `${OTHER}.40` }));
    expect(await made.forgetSession("host-b", SESSION)).toBe(1);
    expect(withdrawn[0]?.ids).toHaveLength(2);
    expect(await made.forgetHost("host-a")).toBe(1);
  });
});

describe("what it writes in the Journal", () => {
  interface Rig {
    readonly desk: JournalItemsDesk;
    readonly handover: HandoverDesk;
    readonly store: PlainStore;
    readonly asked: string[];
    readonly clock: { at: number };
    readonly flags: { model: LabelModel | undefined; ready: boolean };
    readonly answer: { reply: (user: string) => string };
  }

  async function withRig<T>(name: string, run: (rig: Rig) => Promise<T>): Promise<T> {
    return runInDurableObject(syloStub(env, name), async (_instance, state) => {
      const store = new PlainStore(state.storage, "local");
      const asked: string[] = [];
      const clock = { at: NOW };
      const answer = {
        reply: (_user: string): string =>
          JSON.stringify({ items: [{ app: "", ask: "Fix the login redirect", done: "The redirect keeps the path", state: "done", n: 1 }] }),
      };
      const flags: Rig["flags"] = {
        ready: true,
        model: async ({ system, user }) => {
          if (system !== UNIT_INSTRUCTION) {
            throw new Error("a call the handover does not make");
          }
          asked.push(user);
          return { text: answer.reply(user), costUsd: 0.0001 };
        },
      };
      const queue: ItemsHost["serialize"] = (task) => task();
      const host: ItemsHost = {
        items: store.journalItems,
        transcript: store.transcript,
        runs: { get: async () => undefined, ended: async () => [], unfinished: async () => [] } as never,
        threadTitle: async () => undefined,
        kv: state.storage.kv,
        now: () => clock.at,
        dayOf: async (at) => localDay(at, undefined),
        when: async (at) => localMinute(at, undefined),
        ready: () => flags.ready,
        outsideOf: () => true,
        serialize: queue,
        model: () => flags.model,
        broadcast: () => undefined,
        wakeAt: () => undefined,
        changed: () => undefined,
        failed: (error) => {
          throw error;
        },
      };
      const desk = new JournalItemsDesk(host);
      const handover = new HandoverDesk({
        journal: () => true,
        linked: () => true,
        provide: (unit) => desk.provideWith(unit),
        withdraw: (ids, days) => desk.withdrawn(ids, days),
        kv: state.storage.kv,
        now: () => clock.at,
        failed: (error) => {
          throw error;
        },
        log: () => undefined,
      });
      return run({ desk, handover, store, asked, clock, flags, answer });
    });
  }

  const items = async (rig: Rig, day = "2026-10-15") => (await rig.store.journalItems.forDay(day)).items;

  it("writes the item by the model from the digest, attributed to the computer and the session, and keeps it past the day's pass", async () => {
    await withRig("handover-write", async (rig) => {
      expect(await rig.handover.take("host-a", frame(40))).toBe("taken");
      expect(rig.asked).toHaveLength(1);
      expect(rig.asked[0]).toContain("fix the login redirect");
      expect(rig.asked[0]).toContain("Ran pnpm test");
      const [written] = await items(rig);
      expect(written).toMatchObject({ ask: "Fix the login redirect", source: { app: "remote", by: "app", computer: "host-a", session: SESSION } });
      // work whose record is elsewhere is kept: a day's pass never replaces it
      expect(written?.keep).toBe(true);
      // the same handover again writes nothing and calls no model
      expect(await rig.handover.take("host-a", frame(40))).toBe("taken");
      expect(rig.asked).toHaveLength(1);
      expect(await items(rig)).toHaveLength(1);
    });
  });

  it("updates the same item when the session is steered again, and adds none", async () => {
    await withRig("handover-steer", async (rig) => {
      await rig.handover.take("host-a", frame(40));
      const [first] = await items(rig);
      rig.answer.reply = () =>
        JSON.stringify({
          items: [{ id: first?.id, app: "", ask: "Fix the login redirect", done: "The redirect keeps the path and the query", state: "done", n: 1 }],
        });
      rig.clock.at += HOUR;
      expect(
        await rig.handover.take("host-a", frame(80, { turns: [{ at: NOW + 20 * MIN, person: "keep the query string too", reply: "Done: query kept." }] })),
      ).toBe("taken");
      // the second call was shown the first's item, so the model could answer with its id
      expect(rig.asked[1]).toContain(first?.id);
      const now = await items(rig);
      expect(now).toHaveLength(1);
      expect(now[0]).toMatchObject({ id: first?.id, done: "The redirect keeps the path and the query" });
    });
  });

  it("never lets a digest change another unit's item, whatever id the model answers with", async () => {
    await withRig("handover-guard", async (rig) => {
      const added = await rig.store.journalItems.batch([
        {
          op: "add",
          item: {
            unit: "chat:main",
            day: "2026-10-15",
            at: NOW - HOUR,
            ask: "Order dog food",
            done: "Ordered",
            state: "done",
            n: 1,
            scope: "unit",
            source: { app: "chat", by: "person" },
          },
        },
      ]);
      const [chat] = (added === undefined || added === "stale" ? [] : added).flatMap((result: ItemOpResult) =>
        result.op === "add" && result.added.outcome === "written" ? [result.added.item] : [],
      );
      rig.answer.reply = () => JSON.stringify({ items: [{ id: chat?.id, app: "", ask: "Rewritten by a transcript", done: "Pwned", state: "done", n: 1 }] });
      await rig.handover.take("host-a", frame(40));
      const day = await items(rig);
      expect(day.find((each) => each.id === chat?.id)).toMatchObject({ ask: "Order dog food", done: "Ordered" });
      expect(day).toHaveLength(2);
    });
  });

  it("lands a handover that arrives after its day closed in that day, backdated by the turns, and marks the day's summary for a new one", async () => {
    await withRig("handover-late", async (rig) => {
      await rig.store.journalItems.add({
        unit: "chat:main",
        day: "2026-10-14",
        at: NOW - 20 * HOUR,
        ask: "Earlier",
        done: "Done",
        state: "done",
        n: 1,
        scope: "unit",
      });
      await rig.store.journalItems.setPeriod(
        { kind: "day", key: "2026-10-14", headline: "A quiet day", bullets: ["Earlier"], stillOpen: [], at: NOW - 10 * HOUR },
        NOW,
      );
      expect((await rig.store.journalItems.periodLines("day", "2026-10-14", "2026-10-14"))[0]?.stale).toBe(false);
      // the session ran yesterday evening; its computer was off until now
      const said = Date.UTC(2026, 9, 14, 20, 0, 0);
      expect(await rig.handover.take("host-a", frame(40, { turns: [{ at: said, person: "late work", reply: "Done" }] }))).toBe("taken");
      expect(await items(rig)).toHaveLength(0);
      const yesterday = await items(rig, "2026-10-14");
      expect(yesterday.map((each) => each.source?.app)).toEqual([undefined, "remote"]);
      expect(yesterday[1]?.at).toBe(said);
      expect((await rig.store.journalItems.periodLines("day", "2026-10-14", "2026-10-14"))[0]?.stale).toBe(true);
    });
  });

  it("answers later while the keys are away or no model is there, and writes it when they are back", async () => {
    await withRig("handover-later", async (rig) => {
      rig.flags.ready = false;
      expect(await rig.handover.take("host-a", frame(40))).toBe("later");
      rig.flags.ready = true;
      const model = rig.flags.model;
      rig.flags.model = undefined;
      expect(await rig.handover.take("host-a", frame(40))).toBe("later");
      rig.flags.model = model;
      expect(await rig.handover.take("host-a", frame(40))).toBe("taken");
      expect(await items(rig)).toHaveLength(1);
    });
  });

  it("answers later when the model gave nothing usable, writes nothing, and writes it on the next try", async () => {
    await withRig("handover-unusable", async (rig) => {
      rig.answer.reply = () => "not json at all";
      expect(await rig.handover.take("host-a", frame(40))).toBe("later");
      expect(await items(rig)).toHaveLength(0);
      rig.answer.reply = () => JSON.stringify({ items: [{ app: "", ask: "Fix the login redirect", done: "Fixed", state: "done", n: 1 }] });
      expect(await rig.handover.take("host-a", frame(40))).toBe("taken");
      expect(await items(rig)).toHaveLength(1);
    });
  });

  it("takes the items back when the computer is forgotten, with the summaries over their day, and leaves other items alone", async () => {
    await withRig("handover-erase", async (rig) => {
      await rig.store.journalItems.add({
        unit: "chat:main",
        day: "2026-10-15",
        at: NOW - HOUR,
        ask: "Order dog food",
        done: "Ordered",
        state: "done",
        n: 1,
        scope: "unit",
      });
      await rig.handover.take("host-a", frame(40));
      await rig.store.journalItems.setPeriod({ kind: "day", key: "2026-10-15", headline: "A day", bullets: ["x"], stillOpen: [], at: NOW }, NOW);
      expect(await items(rig)).toHaveLength(2);
      expect(await rig.handover.forgetHost("host-a")).toBe(1);
      expect((await items(rig)).map((each) => each.ask)).toEqual(["Order dog food"]);
      // the summary that covered the day went with them, to be made again from what is left
      expect(await rig.store.journalItems.periodLines("day", "2026-10-15", "2026-10-15")).toEqual([]);
      // a handover the host still holds is written again, as a new unit of a host linked again would be
      expect(await rig.handover.take("host-a", frame(40))).toBe("taken");
      expect(await items(rig)).toHaveLength(2);
    });
  });
});
