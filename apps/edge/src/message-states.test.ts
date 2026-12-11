// The keeper of what became of the person's messages (client protocol, rules 1012 to 1014): Delivered and Read only go up, the object keeps the latest 64
// as numbers, a new connection is told them, and a turn's messages are Read at its first model call and not before.

import { OUTCOME_SEQ } from "@sylo/loop/turns";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { MAX_MESSAGE_STATES, MESSAGE_STATE_MINOR } from "@sylo/protocol/client/message-states";
import { describe, expect, it } from "vitest";
import { MessageStates } from "./message-states.ts";

function keeper(stored: unknown = undefined, broken: { storage?: boolean; send?: boolean } = {}) {
  const kept = new Map<string, unknown>(stored === undefined ? [] : [["messageStates", stored]]);
  const frames: ServerFrame[] = [];
  const logs: [string, Record<string, unknown> | undefined][] = [];
  const failures: unknown[] = [];
  let now = 1_000;
  const states = new MessageStates(
    {
      get: (key) => kept.get(key),
      put: (key, value) => {
        if (broken.storage) {
          throw new Error("storage");
        }
        kept.set(key, value);
      },
    },
    {
      broadcast: (frame) => {
        if (broken.send) {
          throw new Error("send");
        }
        frames.push(frame);
      },
      now: () => now,
      log: ((event: string, fields?: Record<string, unknown>) => void logs.push([event, fields])) as never,
      failed: (error) => void failures.push(error),
    },
  );
  return { states, kept, frames, logs, failures, tick: (ms: number) => (now += ms) };
}

const stateOf = (frame: ServerFrame | undefined) => (frame?.type === "message_state" ? `${frame.state}:${frame.seqs.join(",")}` : undefined);

describe("what the object keeps of the messages' states", () => {
  it("tells Delivered once, and a repeat tells nothing", () => {
    const { states, frames } = keeper();
    states.delivered(4);
    states.delivered(4);
    expect(frames.map(stateOf)).toEqual(["delivered:4"]);
  });

  it("goes up to Read and never back: a late Delivered after Read tells nothing", () => {
    const { states, frames } = keeper();
    states.delivered(4);
    states.read([4]);
    states.delivered(4);
    states.read([4]);
    expect(frames.map(stateOf)).toEqual(["delivered:4", "read:4"]);
  });

  it("tells Read for a message it never told Delivered, as a call's answer is both at once", () => {
    const { states, frames } = keeper();
    states.read([9]);
    expect(frames.map(stateOf)).toEqual(["read:9"]);
  });

  it("tells several messages in one frame, in order, none twice", () => {
    const { states, frames } = keeper();
    states.read([6, 5, 5]);
    expect(frames.map(stateOf)).toEqual(["read:5,6"]);
  });

  it("is never told of what is no message of the person's: a seq of the loop's own inputs, or a nonsense one", () => {
    const { states, frames } = keeper();
    states.delivered(2 ** 40 + 3);
    states.read([0, -1, 1.5, Number.NaN, 2 ** 41]);
    expect(frames).toEqual([]);
  });

  it("keeps only the latest 64, as numbers and a letter each", () => {
    const { states, kept } = keeper();
    for (let seq = 1; seq <= MAX_MESSAGE_STATES + 6; seq++) {
      states.delivered(seq);
    }
    const stored = kept.get("messageStates") as [number, string][];
    expect(stored).toHaveLength(MAX_MESSAGE_STATES);
    expect(stored[0]).toEqual([7, "d"]);
    expect(stored.at(-1)).toEqual([MAX_MESSAGE_STATES + 6, "d"]);
    expect(JSON.stringify(stored)).toMatch(/^\[\[\d+,"[dr]"\]/);
  });

  it("splits a flood of more than 64 into frames of at most 64", () => {
    const { states, frames } = keeper();
    states.read(Array.from({ length: 70 }, (_, i) => i + 1));
    expect(frames.map((frame) => (frame.type === "message_state" ? frame.seqs.length : 0))).toEqual([64, 6]);
  });

  it("tells a new connection the latest: Delivered for those not Read, Read for those Read, none below minor 170", () => {
    const { states } = keeper();
    states.delivered(1);
    states.delivered(2);
    states.read([1]);
    expect(states.syncFrames(MESSAGE_STATE_MINOR).map(stateOf)).toEqual(["delivered:2", "read:1"]);
    expect(states.syncFrames(MESSAGE_STATE_MINOR - 1)).toEqual([]);
  });

  it("tells nothing when it keeps nothing", () => {
    expect(keeper().states.syncFrames(MESSAGE_STATE_MINOR)).toEqual([]);
  });

  it("still knows them after a restart, and takes nonsense in its storage for nothing", () => {
    const { kept } = keeper();
    expect(
      keeper([
        [3, "r"],
        [4, "d"],
      ])
        .states.syncFrames(MESSAGE_STATE_MINOR)
        .map(stateOf),
    ).toEqual(["delivered:4", "read:3"]);
    expect(kept.size).toBe(0);
    expect(keeper("garbage").states.syncFrames(MESSAGE_STATE_MINOR)).toEqual([]);
    expect(
      keeper([[1, "x"], ["a", "d"], null, [2, "d"]])
        .states.syncFrames(MESSAGE_STATE_MINOR)
        .map(stateOf),
    ).toEqual(["delivered:2"]);
  });

  it("drops one bad entry of its storage and keeps the rest, so the sync still tells them", () => {
    const stored = [
      [5, "d"],
      [5, "d"],
      [Number.NaN, "r"],
      [1.5, "d"],
      [0, "d"],
      [-3, "r"],
      [OUTCOME_SEQ, "r"],
      [2, "r"],
      [2, "d"],
      [9, "d"],
    ];
    const frames = keeper(stored).states.syncFrames(MESSAGE_STATE_MINOR);
    expect(frames.map(stateOf)).toEqual(["delivered:5,9", "read:2"]);
  });

  it("counts the loop's own boundary, not a copy of it", () => {
    const { states, frames } = keeper();
    states.delivered(OUTCOME_SEQ - 1);
    states.delivered(OUTCOME_SEQ);
    expect(frames.map(stateOf)).toEqual([`delivered:${OUTCOME_SEQ - 1}`]);
  });
});

describe("when a turn's messages are Read", () => {
  it("at its first model call, not when the turn begins", () => {
    const { states, frames } = keeper();
    states.delivered(3);
    const model = states.modelBuilt();
    states.begins([3]);
    expect(frames.map(stateOf)).toEqual(["delivered:3"]);
    states.called(model);
    expect(frames.map(stateOf)).toEqual(["delivered:3", "read:3"]);
    states.called(model);
    expect(frames).toHaveLength(2);
  });

  it("a turn cut off before its first call leaves the messages for the next turn's call", () => {
    const { states, frames } = keeper();
    states.delivered(3);
    const model = states.modelBuilt();
    states.begins([3]);
    states.begins([3, 4]);
    states.called(model);
    expect(frames.map(stateOf)).toEqual(["delivered:3", "read:3,4"]);
  });

  it("the loop's own inputs a turn begins on are no message of the person's", () => {
    const { states, frames } = keeper();
    const model = states.modelBuilt();
    states.begins([2 ** 40 + 1]);
    states.called(model);
    expect(frames).toEqual([]);
  });

  it("a turn that never made a call leaves nothing for the next turn's model: no model started on it", () => {
    const { states, frames } = keeper();
    states.delivered(3);
    states.modelBuilt();
    states.begins([3]);
    // the launch failed before any call; the next turn (a follow-up, with no messages of its own) builds its model and calls it
    const next = states.modelBuilt();
    states.called(next);
    expect(frames.map(stateOf)).toEqual(["delivered:3"]);
  });

  it("a call of an older model function is no call of the turn that staged the messages", () => {
    const { states, frames } = keeper();
    const older = states.modelBuilt();
    const newer = states.modelBuilt();
    states.begins([5]);
    states.called(older);
    expect(frames).toEqual([]);
    states.called(newer);
    expect(frames.map(stateOf)).toEqual(["read:5"]);
  });
});

describe("what a turn takes off the queue", () => {
  it("is Read only once the model has begun to answer: a turn that ended before it leaves the messages Delivered", () => {
    const { states, frames } = keeper();
    states.delivered(4);
    const model = states.modelBuilt();
    states.taken([4]);
    expect(frames.map(stateOf)).toEqual(["delivered:4"]);
    states.called(model);
    states.taken([4]);
    expect(frames.map(stateOf)).toEqual(["delivered:4", "read:4"]);
  });

  it("is not Read by an earlier model's answer: a new model starts unanswered", () => {
    const { states, frames } = keeper();
    states.delivered(4);
    states.called(states.modelBuilt());
    states.modelBuilt();
    states.taken([4]);
    expect(frames.map(stateOf)).toEqual(["delivered:4"]);
  });
});

describe("a failure of its own", () => {
  it("is reported and never thrown into the loop or the admit that called it", () => {
    const { states, failures } = keeper(undefined, { storage: true, send: true });
    expect(() => {
      states.delivered(1);
      states.read([1]);
    }).not.toThrow();
    expect(failures).toHaveLength(4);
  });

  it("still holds the state in memory when its storage fails, so the sync tells it", () => {
    const { states } = keeper(undefined, { storage: true });
    states.delivered(1);
    expect(states.syncFrames(MESSAGE_STATE_MINOR).map(stateOf)).toEqual(["delivered:1"]);
  });
});

describe("the log", () => {
  it("holds the state and the number raised and the milliseconds since the ack, never a seq or a word", () => {
    const { states, logs, tick } = keeper();
    states.delivered(5);
    tick(250);
    states.read([5]);
    expect(logs).toEqual([
      ["message.state", { state: "delivered", count: 1, ms: 0 }],
      ["message.state", { state: "read", count: 1, ms: 250 }],
    ]);
  });

  it("writes one line for a raise of several messages, with the longest wait", () => {
    const { states, logs, tick } = keeper();
    states.delivered(1);
    tick(100);
    states.delivered(2);
    tick(50);
    logs.length = 0;
    states.read([1, 2, 3]);
    expect(logs).toEqual([["message.state", { state: "read", count: 3, ms: 150 }]]);
  });
});
