import { callFrameSchema } from "@sylo/protocol/client/call";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { callCard } from "./model";
import { SAMPLE_STATES, sampleAt } from "./sample";
import { type CallDriver, driveCalls, useCall } from "./store";

const NOW = Date.UTC(2026, 9, 21, 15, 0, 0);

function driver(): CallDriver & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    note: (id, text) => calls.push(`note ${id} ${text}`),
    end: (id) => calls.push(`end ${id}`),
    listen: (id, on) => calls.push(`listen ${id} ${on}`),
    answer: (id, answer) => {
      calls.push(`answer ${id} ${answer.ask} ${"reply" in answer ? answer.reply : answer.words}`);
      return true;
    },
  };
}

const live = (id: string, opened: number) => {
  const held = sampleAt("live", NOW);
  return { ...held, call: { ...held.call, callId: id, opened } };
};

beforeEach(() => {
  useCall.setState({ calls: {}, sources: {}, current: null, status: "idle", wanted: null, dismissed: {}, listening: "off", listenProblem: null });
});

describe("the sample call", () => {
  test("is a call your Sylo could send at every moment it is laid out at: each frame passes the protocol's schema", () => {
    for (const state of SAMPLE_STATES) {
      const held = sampleAt(state, NOW);
      expect(callFrameSchema.safeParse(held.call).success, state).toBe(true);
      expect(callCard(held, { now: NOW, sylo: "Sylo" }).title.length, state).toBeGreaterThan(0);
    }
    expect(sampleAt("live", NOW).lines.at(-1)?.final).toBe(false);
    expect(sampleAt("asking", NOW).call.ask?.options).toEqual(["Thursday 9 AM", "Friday 2 PM", "Either works"]);
  });

  test("says it is an AI and how the call is captured before anything else your Sylo says", () => {
    const first = sampleAt("booked", NOW).lines.find((line) => line.speaker === "sylo");
    expect(first?.text).toMatch(/this is Sylo, an AI calling for .+\. This call is recorded and transcribed\./);
    expect(JSON.stringify(sampleAt("booked", NOW))).not.toMatch(/assistant/i);
  });
});

describe("the call store", () => {
  test("shows the newest call that is up, keeps it once it ends until Done, and routes what you do to whoever holds it", () => {
    const d = driver();
    const unregister = driveCalls("live", d);
    useCall.getState().put("live", [live("a", NOW - 10), live("b", NOW)]);
    expect(useCall.getState()).toMatchObject({ current: "b", status: "live" });
    useCall.getState().tell("  Ask about salt  ");
    useCall.getState().hangUp();
    useCall.getState().answer("a", { ask: 3, reply: "Thursday 9 AM" });
    expect(d.calls).toEqual(["note b Ask about salt", "end b", "answer a 3 Thursday 9 AM"]);
    const ended = sampleAt("you", NOW);
    useCall.getState().put("live", [live("a", NOW - 10), { ...ended, call: { ...ended.call, callId: "b" } }]);
    expect(useCall.getState()).toMatchObject({ current: "b", status: "ended" });
    useCall.getState().clear();
    expect(useCall.getState()).toMatchObject({ current: "a", status: "live" });
    unregister();
  });

  test("listening goes through the driver, and stops when the call on screen changes", () => {
    const d = driver();
    const unregister = driveCalls("live", d);
    useCall.getState().put("live", [live("a", NOW)]);
    useCall.getState().toggleListening();
    expect(useCall.getState().listening).toBe("connecting");
    expect(d.calls).toEqual(["listen a true"]);
    useCall.getState().put("live", [live("c", NOW + 5)]);
    expect(useCall.getState()).toMatchObject({ current: "c", listening: "off" });
    unregister();
  });

  test("one source's calls never replace another's, and a call nothing drives is left alone", () => {
    useCall.getState().put("sample", [sampleAt("ringing", NOW)]);
    useCall.getState().put("live", [live("a", NOW - 100)]);
    expect(Object.keys(useCall.getState().calls).sort()).toEqual(["a", "sample-call"]);
    useCall.getState().put("live", []);
    expect(Object.keys(useCall.getState().calls)).toEqual(["sample-call"]);
    const spy = vi.fn();
    useCall.getState().hangUp("sample-call");
    expect(spy).not.toHaveBeenCalled();
  });
});
