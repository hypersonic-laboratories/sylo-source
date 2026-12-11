// The confirm card's lifecycle and the gate (client protocol, rules 228 to 231; commands spec, rules 72 to 75), on their own: a card shown,
// answered once, expired, withdrawn; the gate letting an action through, asking about it, or refusing it; a level read as conservative
// when it can't be read. End to end in the Durable Object: autonomy.test.ts.
import { declinedError, expiredError, tooLongError } from "@sylo/cli/autonomy";
import type { Autonomy, AutonomyRead, AutonomySet, AutonomyStore } from "@sylo/loop/store";
import { type AutonomyActs, CONFIRM_WAIT_MS, type ConfirmCardFrame, confirmCardFrameSchema, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AutonomyDesk, autonomyGate, type ConfirmAsk, ConfirmDesk, type ConfirmEnd, promptAutonomy, routineStart } from "./autonomy.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

afterEach(() => {
  vi.useRealTimers();
});

/** Two connections: one whose `hello.client` carries the mark of Transcendence acting first, and one that does not. */
const MARKED = {} as WebSocket;
const PLAIN = {} as WebSocket;

const NOTE: ConfirmAsk = { what: "command", command: "note add", flags: { text: "Dentist on Friday" } };

function desk(clock = { now: 1_000_000 }) {
  const told: ServerFrame[] = [];
  const shown: { readonly socket: WebSocket; readonly frame: ServerFrame }[] = [];
  let changes = 0;
  const confirms = new ConfirmDesk({
    now: () => clock.now,
    broadcast: (frame) => told.push(frame),
    sendTo: (to, frame) => shown.push({ socket: to, frame }),
    changed: () => {
      changes += 1;
    },
    log: () => undefined,
  });
  return { confirms, told, shown, clock, changes: () => changes };
}

const socket = {} as WebSocket;

function cards(frames: readonly ServerFrame[]): ConfirmCardFrame[] {
  return frames.flatMap((frame) => (frame.type === "confirm_card" ? [frame] : []));
}

describe("a confirm card", () => {
  it("is shown open on every connection, then as the person's yes, once, and the work goes ahead", async () => {
    const { confirms, told, changes } = desk();
    const asked = confirms.ask(NOTE, Number.MAX_SAFE_INTEGER);
    const [open] = cards(told);
    expect(open).toMatchObject({ type: "confirm_card", state: "open", what: "command", command: "note add", flags: { text: "Dentist on Friday" } });
    expect(open?.expires).toBe(1_000_000 + CONFIRM_WAIT_MS);
    expect(confirmCardFrameSchema.safeParse(open).success).toBe(true);
    expect(confirms.openCount).toBe(1);
    // The sync shows the card exactly as it opened.
    expect(confirms.syncFrames()).toEqual([open]);
    expect(confirms.answer(socket, { type: "confirm_answer", cardId: open?.cardId ?? "", yes: true })).toBe("taken");
    expect(await asked).toBe("confirmed");
    expect(cards(told).map((card) => card.state)).toEqual(["open", "confirmed"]);
    expect(cards(told)[1]).toEqual({ ...open, state: "confirmed" });
    expect(confirms.openCount).toBe(0);
    expect(changes()).toBe(2);
  });

  it("takes the first answer only: a second, from any device, changes nothing and is shown the card as it ended", async () => {
    const { confirms, told, shown } = desk();
    const asked = confirms.ask(NOTE, Number.MAX_SAFE_INTEGER);
    const cardId = cards(told)[0]?.cardId ?? "";
    expect(confirms.answer(socket, { type: "confirm_answer", cardId, yes: false })).toBe("taken");
    expect(confirms.answer(socket, { type: "confirm_answer", cardId, yes: true })).toBe("dropped");
    expect(await asked).toBe("declined");
    expect(cards(told).map((card) => card.state)).toEqual(["open", "declined"]);
    expect(shown.map(({ frame }) => frame)).toEqual([{ ...cards(told)[0], state: "declined" }]);
    // One naming no card it ever held is refused.
    expect(confirms.answer(socket, { type: "confirm_answer", cardId: "never", yes: true })).toBe("unknown_card");
  });

  it("remembers the newest 64 settled cards to show a late answer, and forgets older ones", async () => {
    const { confirms, told } = desk();
    for (let index = 0; index < 65; index++) {
      void confirms.ask(NOTE, Number.MAX_SAFE_INTEGER);
      const open = cards(told).at(-1);
      confirms.answer(socket, { type: "confirm_answer", cardId: open?.cardId ?? "", yes: true });
    }
    const opened = cards(told).filter((card) => card.state === "open");
    expect(confirms.answer(socket, { type: "confirm_answer", cardId: opened[0]?.cardId ?? "", yes: true })).toBe("unknown_card");
    expect(confirms.answer(socket, { type: "confirm_answer", cardId: opened[1]?.cardId ?? "", yes: true })).toBe("dropped");
  });

  it("expires after three minutes at most, with no answer, and the work doesn't go ahead", async () => {
    vi.useFakeTimers();
    const { confirms, told } = desk();
    const asked = confirms.ask(NOTE, Number.MAX_SAFE_INTEGER);
    await vi.advanceTimersByTimeAsync(CONFIRM_WAIT_MS - 1);
    expect(confirms.openCount).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await asked).toBe("expired");
    expect(cards(told).map((card) => card.state)).toEqual(["open", "expired"]);
  });

  it("expires sooner when the work may wait less, as a routine's occurrence at the end of its window", async () => {
    vi.useFakeTimers();
    const { confirms, told } = desk();
    const asked = confirms.ask({ what: "routine", routine: "AAAAAAAAAAAAAAAAAAAAAA" }, 1_000_000 + 10_000);
    expect(cards(told)[0]?.expires).toBe(1_010_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await asked).toBe("expired");
  });

  it("drops an answer that comes after its time, shows the device the card expired, and doesn't go ahead", async () => {
    const { confirms, told, shown, clock } = desk();
    const asked = confirms.ask(NOTE, Number.MAX_SAFE_INTEGER);
    const cardId = cards(told)[0]?.cardId ?? "";
    clock.now += CONFIRM_WAIT_MS;
    expect(confirms.answer(socket, { type: "confirm_answer", cardId, yes: true })).toBe("dropped");
    expect(await asked).toBe("expired");
    expect(shown.map(({ frame }) => frame)).toEqual([{ ...cards(told)[0], state: "expired" }]);
  });

  it("is withdrawn when the call that waits is stopped, and the wait rejects with why", async () => {
    const { confirms, told } = desk();
    const stop = new AbortController();
    const asked = confirms.ask(NOTE, Number.MAX_SAFE_INTEGER, stop.signal);
    stop.abort(new Error("stopped by the person"));
    await expect(asked).rejects.toThrow("stopped by the person");
    expect(cards(told).map((card) => card.state)).toEqual(["open", "closed"]);
    expect(confirms.openCount).toBe(0);
  });

  it("opens none for a call already stopped", async () => {
    const { confirms, told } = desk();
    const stop = new AbortController();
    stop.abort(new Error("stopped"));
    await expect(confirms.ask(NOTE, Number.MAX_SAFE_INTEGER, stop.signal)).rejects.toThrow("stopped");
    expect(told).toEqual([]);
  });

  it("is withdrawn with the run that asked, or the thread being erased, and only those", async () => {
    const { confirms, told } = desk();
    const ofRun = confirms.ask({ ...NOTE, runId: "run-1" }, Number.MAX_SAFE_INTEGER);
    const ofThread = confirms.ask({ ...NOTE, thread: "thread-1" }, Number.MAX_SAFE_INTEGER);
    const other = confirms.ask({ ...NOTE, runId: "run-2", thread: "thread-2" }, Number.MAX_SAFE_INTEGER);
    confirms.closeRun("run-1");
    confirms.closeThread("thread-1");
    expect(await ofRun).toBe("closed");
    expect(await ofThread).toBe("closed");
    expect(confirms.openCount).toBe(1);
    const left = cards(told).find((card) => card.runId === "run-2");
    confirms.answer(socket, { type: "confirm_answer", cardId: left?.cardId ?? "", yes: true });
    expect(await other).toBe("confirmed");
  });

  it("is withdrawn when the routine whose occurrence waits is paused, stopped or forgotten, and only that routine's", async () => {
    const { confirms, told } = desk();
    const ofRoutine = confirms.ask({ what: "routine", routine: "AAAAAAAAAAAAAAAAAAAAAA" }, Number.MAX_SAFE_INTEGER);
    const ofOther = confirms.ask({ what: "routine", routine: "BBBBBBBBBBBBBBBBBBBBBB" }, Number.MAX_SAFE_INTEGER);
    const ofCommand = confirms.ask(NOTE, Number.MAX_SAFE_INTEGER);
    confirms.closeRoutine("AAAAAAAAAAAAAAAAAAAAAA");
    expect(await ofRoutine).toBe("closed");
    expect(confirms.openCount).toBe(2);
    expect(cards(told).map((card) => [card.state, card.what === "routine" ? card.routine : card.command])).toEqual([
      ["open", "AAAAAAAAAAAAAAAAAAAAAA"],
      ["open", "BBBBBBBBBBBBBBBBBBBBBB"],
      ["open", "note add"],
      ["closed", "AAAAAAAAAAAAAAAAAAAAAA"],
    ]);
    for (const card of cards(told)
      .filter((each) => each.state === "open")
      .slice(1)) {
      confirms.answer(socket, { type: "confirm_answer", cardId: card.cardId, yes: true });
    }
    expect(await ofOther).toBe("confirmed");
    expect(await ofCommand).toBe("confirmed");
  });

  it("gives every card an id of its own", () => {
    const { confirms, told } = desk();
    for (let index = 0; index < 20; index++) {
      void confirms.ask(NOTE, Number.MAX_SAFE_INTEGER);
    }
    expect(new Set(cards(told).map((card) => card.cardId)).size).toBe(20);
  });
});

/** A gate over a level read as `acts`, whose cards end as `end`, recording what it asked. */
function gateOver(acts: "conservative" | "proactive", end: ConfirmEnd = "confirmed") {
  const asked: ConfirmAsk[] = [];
  const gate = autonomyGate(
    { acts: async () => acts },
    {
      ask: async (ask) => {
        asked.push(ask);
        return end;
      },
    },
    { runId: "run-1", thread: () => "thread-1" },
    () => 0,
  );
  return { gate, asked };
}

const signal = new AbortController().signal;
const write = { namespace: "note", action: "add", gate: "write", flags: { text: "Dentist", pinned: undefined } } as const;

describe("the gate", () => {
  it("lets every action through at proactive, asking nothing", async () => {
    const { gate, asked } = gateOver("proactive");
    for (const call of [write, { ...write, gate: "read" as const }, { ...write, gate: "consequential" as const }]) {
      expect(await gate(call, signal)).toBeUndefined();
    }
    expect(asked).toEqual([]);
  });

  it("at conservative, asks about a write action with its flags, its run and its thread, and lets it through on a yes", async () => {
    const { gate, asked } = gateOver("conservative");
    expect(await gate(write, signal)).toBeUndefined();
    expect(asked).toEqual([{ what: "command", command: "note add", flags: { text: "Dentist" }, runId: "run-1", thread: "thread-1" }]);
  });

  it("at conservative, asks nothing about a read or a consequential action, or rule 74's four", async () => {
    const { gate, asked } = gateOver("conservative", "declined");
    expect(await gate({ ...write, gate: "read" }, signal)).toBeUndefined();
    expect(await gate({ ...write, namespace: "mail", action: "send", gate: "consequential" }, signal)).toBeUndefined();
    for (const [namespace, action] of [
      ["chat", "react"],
      ["task", "ask"],
      ["schedule", "create"],
      ["schedule", "update"],
    ] as const) {
      expect(await gate({ ...write, namespace, action }, signal)).toBeUndefined();
    }
    expect(asked).toEqual([]);
  });

  it("refuses what the person said no to, didn't answer in time, or what was withdrawn", async () => {
    expect(await gateOver("conservative", "declined").gate(write, signal)).toEqual(declinedError("note add"));
    expect(await gateOver("conservative", "expired").gate(write, signal)).toEqual(expiredError("note add"));
    expect(await gateOver("conservative", "closed").gate(write, signal)).toEqual(expiredError("note add"));
  });

  it("tells its caller it is about to wait on the person before the card opens, and only then", async () => {
    const steps: string[] = [];
    const gate = autonomyGate(
      { acts: async () => "conservative" },
      {
        ask: async () => {
          steps.push("card");
          return "confirmed";
        },
      },
      { thread: () => undefined },
      () => 0,
    );
    const asking = async (): Promise<void> => {
      steps.push("asking");
    };
    expect(await gate(write, signal, asking)).toBeUndefined();
    expect(steps).toEqual(["asking", "card"]);
    // An action that doesn't ask, and every action at proactive, says nothing of waiting.
    steps.length = 0;
    await gate({ ...write, gate: "read" }, signal, asking);
    await gateOver("proactive").gate(write, signal, asking);
    await gateOver("conservative").gate({ ...write, flags: { text: "x".repeat(20_001) } }, signal, asking);
    expect(steps).toEqual([]);
  });

  it("opens no card for flags a card can't carry, and refuses the action", async () => {
    const { gate, asked } = gateOver("conservative");
    expect(await gate({ ...write, flags: { text: "x".repeat(20_001) } }, signal)).toEqual(tooLongError("note add"));
    expect(asked).toEqual([]);
  });

  it("reads the level at each action, so a change applies from the next one", async () => {
    let acts: "conservative" | "proactive" = "proactive";
    const asked: ConfirmAsk[] = [];
    const gate = autonomyGate(
      { acts: async () => acts },
      {
        ask: async (ask) => {
          asked.push(ask);
          return "confirmed";
        },
      },
      { thread: () => undefined },
      () => 0,
    );
    await gate(write, signal);
    acts = "conservative";
    await gate(write, signal);
    acts = "proactive";
    await gate(write, signal);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toEqual({ what: "command", command: "note add", flags: { text: "Dentist" } });
  });
});

/** A store that answers `read`, or fails as `fails` says. */
/** A store answering `read`, and `clear` for what it kept in the clear of the level acted at (conservative, unless given). */
function storeOf(read: AutonomyRead | Error, clear: () => AutonomyActs = () => "conservative"): AutonomyStore {
  return {
    actsWithoutKeys: clear,
    get: async () => {
      if (read instanceof Error) {
        throw read;
      }
      return read;
    },
    set: async (): Promise<AutonomySet> => {
      throw new Error("not here");
    },
  };
}

function autonomyDesk(store: AutonomyStore, chosenFirst: { store: string; version: number } | undefined = undefined) {
  const failed: unknown[] = [];
  return {
    failed,
    desk: new AutonomyDesk({
      autonomy: store,
      actsFirst: { get: () => chosenFirst, put: () => undefined },
      carriesMark: (conn) => conn === MARKED,
      envelopeInForce: () => false,
      marker: () => "store-a",
      now: () => 0,
      ready: () => true,
      broadcast: () => undefined,
      sendTo: () => undefined,
      rekey: () => undefined,
      changed: () => undefined,
      failed: (error) => failed.push(error),
      log: () => undefined,
    }),
  };
}

describe("the level alone deciding acting first (no wording mark)", () => {
  const held = (level: "transcendence" | "proactive" | "conservative") => storeOf({ state: "set", autonomy: { level, at: 1, version: 1 } });

  it("transcends at Transcendence with no record of the choice, and the marked frame says it acts first", async () => {
    const alone = autonomyDesk(held("transcendence"));
    expect(await alone.desk.transcends()).toBe(true);
    const plain = await alone.desk.syncFrame();
    expect(alone.desk.markedSyncFrames(MARKED)).toEqual([{ ...plain, actsFirst: true }]);
    expect(alone.desk.markedFrame()).toEqual({ ...plain, actsFirst: true });
  });

  it("still records the person's own choice of Transcendence from a marked connection, and none from an unmarked one", async () => {
    for (const [from, carries] of [
      [MARKED, true],
      [PLAIN, false],
    ] as const) {
      const kept: { store: string; version: number }[] = [];
      let at: Autonomy = { level: "proactive", at: 1, version: 1 };
      const choosing = new AutonomyDesk({
        autonomy: {
          actsWithoutKeys: () => "proactive",
          get: async () => ({ state: "set", autonomy: at }),
          set: async () => {
            at = { level: "transcendence", at: 2, version: 2 };
            return { outcome: "done", changed: true, autonomy: at };
          },
        },
        actsFirst: { get: () => kept.at(-1), put: (chosen) => void kept.push(chosen) },
        carriesMark: (conn) => conn === MARKED,
        envelopeInForce: () => false,
        marker: () => "store-a",
        now: () => 0,
        ready: () => true,
        broadcast: () => undefined,
        sendTo: () => undefined,
        rekey: () => undefined,
        changed: () => undefined,
        failed: (error) => {
          throw error;
        },
        log: () => undefined,
      });
      await choosing.set(from, { type: "autonomy_set", opId: "op-1", level: "transcendence", version: 1, store: "store-a" });
      expect(kept).toEqual(carries ? [{ store: "store-a", version: 2 }] : []);
      // the level alone acts first either way
      expect(await choosing.transcends()).toBe(true);
    }
  });
});

describe("a routine's occurrence (commands spec, rule 75)", () => {
  it("starts at once at proactive, asking nothing", async () => {
    const asked: ConfirmAsk[] = [];
    const ask = async (each: ConfirmAsk): Promise<ConfirmEnd> => {
      asked.push(each);
      return "declined";
    };
    const start = await routineStart({ acts: async () => "proactive" }, { ask }, "AAAAAAAAAAAAAAAAAAAAAA", 5);
    expect(start).toBe("go");
    expect(asked).toEqual([]);
  });

  it.for([
    ["confirmed", "go"],
    ["declined", "declined"],
    ["expired", "expired"],
    ["closed", "closed"],
  ] as const)("at conservative asks with a card naming the routine, waiting no later than its window: %s is %s", async ([end, start]) => {
    const asked: { readonly ask: ConfirmAsk; readonly until: number }[] = [];
    const answer = await routineStart(
      { acts: async () => "conservative" },
      {
        ask: async (ask, until) => {
          asked.push({ ask, until });
          return end;
        },
      },
      "AAAAAAAAAAAAAAAAAAAAAA",
      5000,
    );
    expect(answer).toBe(start);
    expect(asked).toEqual([{ ask: { what: "routine", routine: "AAAAAAAAAAAAAAAAAAAAAA" }, until: 5000 }]);
  });
});

describe("a set without keys (client protocol, rule 225)", () => {
  it("is answered no_keys, keeps nothing, and asks the devices for a session after the answer", async () => {
    const said: string[] = [];
    let wrote = false;
    const autonomy = new AutonomyDesk({
      autonomy: {
        actsWithoutKeys: () => "proactive",
        get: async () => ({ state: "default" }),
        set: async () => {
          wrote = true;
          throw new Error("not here");
        },
      },
      marker: () => "store-a",
      now: () => 0,
      ready: () => false,
      broadcast: () => said.push("broadcast"),
      sendTo: (_to, frame) => said.push(JSON.stringify(frame)),
      rekey: () => said.push("rekey"),
      changed: () => undefined,
      failed: () => undefined,
      log: () => undefined,
    });
    await autonomy.set(socket, { type: "autonomy_set", opId: "op-1", level: "conservative", version: 0, store: "store-a" });
    expect(said).toEqual([JSON.stringify({ type: "autonomy_result", opId: "op-1", outcome: "refused", code: "no_keys" }), "rekey"]);
    expect(wrote).toBe(false);
  });
});

describe("a set the store fails", () => {
  it("is answered refused, so the device isn't left waiting, and the failure is reported", async () => {
    const said: string[] = [];
    const failed: unknown[] = [];
    const autonomy = new AutonomyDesk({
      autonomy: {
        actsWithoutKeys: () => "proactive",
        get: async () => ({ state: "default" }),
        set: async () => {
          throw new Error("disk");
        },
      },
      marker: () => "store-a",
      now: () => 0,
      ready: () => true,
      broadcast: () => said.push("broadcast"),
      sendTo: (_to, frame) => said.push(JSON.stringify(frame)),
      rekey: () => said.push("rekey"),
      changed: () => undefined,
      failed: (error) => failed.push(error),
      log: () => undefined,
    });
    await autonomy.set(socket, { type: "autonomy_set", opId: "op-1", level: "conservative", version: 0, store: "store-a" });
    expect(said).toEqual([JSON.stringify({ type: "autonomy_result", opId: "op-1", outcome: "refused", code: "refused" })]);
    expect(failed).toEqual([new Error("disk")]);
  });
});

describe("the level as the gate reads it", () => {
  it("transcends only at the level transcendence, read now, and never for a level it can't read, a store that fails or one without keys", async () => {
    for (const [level, transcends] of [
      ["transcendence", true],
      ["proactive", false],
      ["conservative", false],
    ] as const) {
      expect(await autonomyDesk(storeOf({ state: "set", autonomy: { level, at: 1, version: 1 } })).desk.transcends()).toBe(transcends);
    }
    expect(await autonomyDesk(storeOf({ state: "default" })).desk.transcends()).toBe(false);
    expect(await autonomyDesk(storeOf({ state: "unavailable", version: 3 })).desk.transcends()).toBe(false);
    expect(await autonomyDesk(storeOf(new SealedStoreLocked(), () => "proactive")).desk.transcends()).toBe(false);
    expect(await autonomyDesk(storeOf(new Error("disk"))).desk.transcends()).toBe(false);
  });
});

describe("the level as one prompt line", () => {
  const held = (level: "transcendence" | "proactive" | "conservative") => storeOf({ state: "set", autonomy: { level, at: 1, version: 1 } });
  const deskOf = (store: AutonomyStore) =>
    new AutonomyDesk({
      autonomy: store,
      actsFirst: { get: () => undefined, put: () => undefined },
      carriesMark: () => false,
      envelopeInForce: () => false,
      marker: () => "store-a",
      now: () => 0,
      ready: () => true,
      broadcast: () => undefined,
      sendTo: () => undefined,
      rekey: () => undefined,
      changed: () => undefined,
      failed: () => undefined,
      log: () => undefined,
    });
  const deskWith = (level: "conservative" | "proactive" | "transcendence") => deskOf(held(level));

  it("acts at proactive whatever the level, a store that fails or a store without keys", async () => {
    for (const level of ["conservative", "proactive", "transcendence"] as const) {
      expect(await deskWith(level).acts()).toBe("proactive");
    }
  });

  it("says the person's real level, Transcendence as acting first, in lab", async () => {
    for (const level of ["conservative", "proactive", "transcendence"] as const) {
      const lab = deskWith(level);
      await lab.load();
      expect(lab.prompt()).toEqual({ level });
      expect(lab.prompt(true)).toEqual({ level });
    }
  });

  it("says nothing before a level was read, and its unreadable words when it can't be", async () => {
    expect(deskWith("conservative").prompt()).toBeUndefined();
    const unread = deskOf(storeOf({ state: "unavailable", version: 3 }));
    await unread.load();
    expect(unread.prompt()).toEqual({ unreadable: true });
  });
});

describe("the level in one prompt line", () => {
  it("says the person's real level in one prompt line", () => {
    expect(promptAutonomy({ state: "default" })).toEqual({ level: "proactive" });
    expect(promptAutonomy({ state: "set", autonomy: { level: "transcendence", at: 1, version: 1 } })).toEqual({ level: "transcendence" });
    expect(promptAutonomy({ state: "unavailable", version: 1 })).toEqual({ unreadable: true });
  });
});
