// "Use your own server" (./flow.ts): the address goes to the core as typed (trimmed, in lower case), every outcome is the core's, and the
// person pins only a server they were shown and confirmed.
import { describe, expect, it, vi } from "vitest";
import type { FetchFn } from "@/core/device/enroll";
import type { ProofVerdict, ProvenPin } from "@/core/server/core";
import { askProof, type ProofOutcome } from "@/core/server/proof";
import { fakeCore, fakeServer, passing, SAMPLE_PIN, SAMPLE_SERVER } from "@/core/server/test-rig";
import { asTyped, leaveStopOf, openingView, ServerFlow, type ServerFlowDeps } from "./flow";

function flowOf(verdict?: Parameters<typeof fakeCore>[0], deps: Partial<ServerFlowDeps> = {}) {
  const core = fakeCore(verdict);
  const server = fakeServer();
  const choose = vi.fn(async (_proven: ProvenPin) => undefined);
  const change = vi.fn(async (_proven: ProvenPin) => undefined);
  const leave = vi.fn(async () => undefined);
  const leaveAnyway = vi.fn(async () => undefined);
  const close = vi.fn();
  const flow = new ServerFlow({
    environment: "production",
    core: async () => core,
    ask: (input) => import("@/core/server/proof").then(({ askProof }) => askProof({ ...input, fetch: server.fetch })),
    choose,
    change,
    leave,
    leaveAnyway,
    close,
    ...deps,
  });
  return { flow, core, server, choose, change, leave, leaveAnyway, close };
}

describe("the address the person types", () => {
  it("goes to the core trimmed and in lower case, and nothing else is done to it", () => {
    expect(asTyped("  Sylo.Example.com ")).toBe("sylo.example.com");
  });

  it("refused by the core says so under the field, and nothing is asked of any server", async () => {
    const { flow, server } = flowOf();
    flow.type("not an address");
    await flow.submit();
    expect(flow.view).toMatchObject({ step: "address", line: { kind: "invalid" } });
    expect(server.seen).toEqual([]);
  });
});

describe("checking a server", () => {
  it("shows the server the core passed, and pins it only when the person uses it", async () => {
    const { flow, choose } = flowOf();
    flow.type("https://sylo.example.com");
    await flow.submit();
    expect(flow.view).toEqual({ step: "check", server: SAMPLE_SERVER, busy: false });
    expect(choose).not.toHaveBeenCalled();
    await flow.use();
    expect(choose).toHaveBeenCalledTimes(1);
    expect(choose.mock.calls[0]?.[0].pin).toEqual({ ...SAMPLE_PIN, env: "production" });
  });

  it("says this address showed another server before, when the last one left here had another fingerprint", async () => {
    const { flow } = flowOf(undefined, { left: { origin: SAMPLE_PIN.origin, fingerprint: "ABCDE-FGHJK-MNPQR-STUVW" } });
    flow.type("https://sylo.example.com");
    await flow.submit();
    expect(flow.view).toMatchObject({ step: "check", before: { fingerprint: "ABCDE-FGHJK-MNPQR-STUVW" } });
  });

  it("puts each failure in the field's line", async () => {
    const cases = [
      [() => ({ ok: false, code: "wrong_env" }) as const, "other_apps"],
      [() => ({ ok: false, code: "unknown_critical_extension" }) as const, "newer_app"],
      [() => ({ ok: false, code: "bad_signature" }) as const, "not_a_server"],
      [() => passing({ ...SAMPLE_SERVER, apiVersion: "9.0" }), "newer_app"],
    ] as const;
    for (const [verdict, problem] of cases) {
      const { flow } = flowOf(verdict);
      flow.type("https://sylo.example.com");
      await flow.submit();
      expect(flow.view).toMatchObject({ step: "address", line: { kind: "problem", problem } });
    }
  });

  it("says a busy server is busy, keeping the address as typed, and shows no server to use", async () => {
    const ask = vi.fn(async () => ({ ok: false, code: "busy", waitMs: 30_000 }) as const);
    const { flow, choose } = flowOf(undefined, { ask });
    flow.type("https://Sylo.Example.com ");
    await flow.submit();
    expect(flow.view).toEqual({ step: "address", text: "https://Sylo.Example.com ", checking: false, line: { kind: "problem", problem: "busy" } });
    expect(choose).not.toHaveBeenCalled();
    // Continue again asks again, once per press: nothing asks on its own
    await flow.submit();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("says when this device's core can't check a server", async () => {
    const { flow } = flowOf(undefined, { core: async () => undefined });
    flow.type("https://sylo.example.com");
    await flow.submit();
    expect(flow.view).toMatchObject({ step: "address", line: { kind: "problem", problem: "no_core" } });
  });
});

describe("an install already pinned", () => {
  it("changes to the same server at a new address with no new fingerprint to compare", async () => {
    const { flow, change } = flowOf(() => passing({ ...SAMPLE_SERVER, origin: "https://192.0.2.5" }), { pin: { ...SAMPLE_PIN, env: "production" } });
    flow.type("https://192.0.2.5");
    await flow.submit();
    expect(change).toHaveBeenCalledTimes(1);
  });

  it("stops when another key answers: the pinned fingerprint, nothing sent, and only Try again or Leave this server", async () => {
    const { flow, leave } = flowOf(() => ({ ok: false, code: "server_changed" }), { pin: { ...SAMPLE_PIN, env: "production" } });
    flow.type("https://sylo.example.com");
    await flow.submit();
    expect(flow.view).toEqual({ step: "changed", origin: "https://sylo.example.com", pinned: SAMPLE_PIN.fingerprint, busy: false });
    await flow.leaveServer();
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it("on a new address that answers busy, says so and changes nothing: the pin stays where it is", async () => {
    const { flow, change } = flowOf(undefined, {
      pin: { ...SAMPLE_PIN, env: "production" },
      ask: async () => ({ ok: false, code: "busy", waitMs: 10_000 }),
    });
    flow.type("https://192.0.2.5");
    await flow.submit();
    expect(flow.view).toMatchObject({ step: "address", text: "https://192.0.2.5", line: { kind: "problem", problem: "busy" } });
    expect(change).not.toHaveBeenCalled();
  });

  it("keeps the stop screen when Try again meets a busy server, which says nothing of its key, and says so; the next answer decides", async () => {
    const answers: ProofOutcome[] = [
      { ok: false, code: "server_changed", fingerprint: "ABCDE-FGHJK-MNPQR-STUVW" },
      { ok: false, code: "busy", waitMs: 30_000 },
      { ok: false, code: "busy", waitMs: 30_000 },
      { ok: false, code: "server_changed" },
    ];
    const rotation = Object.assign(new Error("a device keeps a rotation"), { code: "rotation_kept" });
    const leave = vi.fn(() => Promise.reject(rotation));
    const { flow, change, choose } = flowOf(undefined, {
      pin: { ...SAMPLE_PIN, env: "production" },
      ask: async () => answers.shift() ?? { ok: false, code: "unreachable" },
      leave,
      stopped: () => ({ anyway: true, stake: "new_words" }),
    });
    flow.type("https://sylo.example.com");
    await flow.submit();
    await flow.leaveServer();
    const stop = flow.view;
    expect(stop).toMatchObject({ step: "changed", shown: "ABCDE-FGHJK-MNPQR-STUVW", stopped: "rotation", anyway: true });
    await flow.again();
    // the same stop, its other fingerprint and its stopped leave included, with the busy line under it: Try again and Leave stay offered
    expect(flow.view).toEqual({ ...stop, tried: "busy" });
    await flow.again();
    expect(flow.view).toEqual({ ...stop, tried: "busy" });
    flow.askLeaveAnyway();
    expect(flow.view.step).toBe("leave-anyway");
    flow.cancelLeaveAnyway();
    await flow.again();
    expect(flow.view).toEqual({ step: "changed", origin: "https://sylo.example.com", pinned: SAMPLE_PIN.fingerprint, busy: false });
    expect(change).not.toHaveBeenCalled();
    expect(choose).not.toHaveBeenCalled();
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it("keeps the stop screen when Try again reaches nothing, whatever kept it from the server, and says it can't reach the address", async () => {
    const failures: readonly (readonly [string, FetchFn])[] = [
      ["no network on the phone", () => Promise.reject(new TypeError("Network request failed"))],
      ["a timeout", () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError"))],
      ["a TLS failure", () => Promise.reject(new TypeError("fetch failed", { cause: new Error("certificate has expired") }))],
      [
        "an answer from another origin",
        async () => {
          const answer = Response.json({ proof: "p" });
          Object.defineProperty(answer, "url", { value: "https://elsewhere.example.com/.well-known/sylo-server" });
          return answer;
        },
      ],
    ];
    for (const [cause, failing] of failures) {
      const network: { fetch: FetchFn } = { fetch: fakeServer().fetch };
      const { flow, change } = flowOf(() => ({ ok: false, code: "server_changed", fingerprint: "ABCDE-FGHJK-MNPQR-STUVW" }), {
        pin: { ...SAMPLE_PIN, env: "production" },
        ask: (input) => askProof({ ...input, fetch: network.fetch }),
      });
      flow.type("https://sylo.example.com");
      await flow.submit();
      const stop = flow.view;
      network.fetch = failing;
      await flow.again();
      expect(flow.view, cause).toEqual({ ...stop, tried: "unreachable" });
      expect(change).not.toHaveBeenCalled();
    }
  });

  it("takes today's path from Try again for every other answer: no server goes to the address field, a pass changes, another key stops afresh", async () => {
    const verdict: { now: ProofVerdict } = { now: { ok: false, code: "server_changed" } };
    const network: { fetch: FetchFn } = { fetch: fakeServer().fetch };
    const { flow, change } = flowOf(() => verdict.now, {
      pin: { ...SAMPLE_PIN, env: "production" },
      ask: (input) => askProof({ ...input, fetch: network.fetch }),
    });
    flow.type("https://sylo.example.com");
    await flow.submit();
    network.fetch = async () => new Response("<html></html>", { status: 404 });
    await flow.again();
    expect(flow.view).toMatchObject({ step: "address", line: { kind: "problem", problem: "not_a_server" } });
    network.fetch = fakeServer().fetch;
    await flow.submit();
    expect(flow.view).toEqual({ step: "changed", origin: "https://sylo.example.com", pinned: SAMPLE_PIN.fingerprint, busy: false });
    verdict.now = passing();
    await flow.again();
    expect(change).toHaveBeenCalledTimes(1);
  });

  it("lets go of a busy Try again's line once the screen moves on: a leave says only its own reason, and so does its Cancel", async () => {
    const answers: ProofOutcome[] = [
      { ok: false, code: "server_changed" },
      { ok: false, code: "busy", waitMs: 30_000 },
    ];
    const rotation = Object.assign(new Error("a device keeps a rotation"), { code: "rotation_kept" });
    const leaving: { done?: () => void } = {};
    const leave = vi.fn(() => new Promise<void>((_resolve, reject) => (leaving.done = () => reject(rotation))));
    const { flow } = flowOf(undefined, {
      pin: { ...SAMPLE_PIN, env: "production" },
      ask: async () => answers.shift() ?? { ok: false, code: "unreachable" },
      leave,
      stopped: () => ({ anyway: true, stake: "new_words" }),
    });
    flow.type("https://sylo.example.com");
    await flow.submit();
    await flow.again();
    expect(flow.view).toMatchObject({ step: "changed", tried: "busy" });
    const left = flow.leaveServer();
    expect(flow.view).toMatchObject({ step: "changed", busy: true });
    expect(flow.view).not.toHaveProperty("tried");
    leaving.done?.();
    await left;
    expect(flow.view).toEqual({
      step: "changed",
      origin: "https://sylo.example.com",
      pinned: SAMPLE_PIN.fingerprint,
      busy: false,
      stopped: "rotation",
      anyway: true,
      stake: "new_words",
    });
    // a busy line met again after the stop, then Leave anyway and its Cancel: back to the stop, without the old line
    answers.push({ ok: false, code: "busy", waitMs: 30_000 });
    await flow.again();
    expect(flow.view).toMatchObject({ step: "changed", stopped: "rotation", tried: "busy" });
    flow.askLeaveAnyway();
    flow.cancelLeaveAnyway();
    expect(flow.view).toMatchObject({ step: "changed", stopped: "rotation", anyway: true });
    expect(flow.view).not.toHaveProperty("tried");
  });

  it("says why a leave stopped, and keeps the screen: a rotation not seen through, or anything else", async () => {
    const rotation = Object.assign(new Error("a device keeps a rotation"), { code: "rotation_kept" });
    for (const [error, stopped] of [
      [rotation, "rotation"],
      [new Error("the store refused"), "failed"],
    ] as const) {
      const leave = vi.fn(() => Promise.reject(error));
      const { flow } = flowOf(() => ({ ok: false, code: "server_changed" }), { pin: { ...SAMPLE_PIN, env: "production" }, leave });
      flow.type("https://sylo.example.com");
      await flow.submit();
      await flow.leaveServer();
      expect(flow.view).toEqual({ step: "changed", origin: "https://sylo.example.com", pinned: SAMPLE_PIN.fingerprint, busy: false, stopped });
    }
  });

  it("reads a stopped leave by the device's code alone", () => {
    expect(leaveStopOf(Object.assign(new Error("x"), { code: "rotation_kept" }))).toBe("rotation");
    expect(leaveStopOf(new Error("rotation_kept"))).toBe("failed");
    expect(leaveStopOf(undefined)).toBe("failed");
  });

  it("shows the other key's fingerprint only when the core reported one with its refusal", async () => {
    const other = "ABCDE-FGHJK-MNPQR-STUVW";
    const { flow } = flowOf(() => ({ ok: false, code: "server_changed", fingerprint: other }), { pin: { ...SAMPLE_PIN, env: "production" } });
    flow.type("https://sylo.example.com");
    await flow.submit();
    expect(flow.view).toEqual({ step: "changed", origin: "https://sylo.example.com", pinned: SAMPLE_PIN.fingerprint, shown: other, busy: false });
  });
});

describe("leaving anyway", () => {
  const rotation = Object.assign(new Error("a device keeps a rotation"), { code: "rotation_kept" });

  /** The stop screen, where a leave just stopped on a rotation this phone hadn't seen through. */
  async function stopped(leaveAnyway?: () => Promise<void>, said = { anyway: true, stake: "new_words" as const }) {
    const made = flowOf(() => ({ ok: false, code: "server_changed" }), {
      pin: { ...SAMPLE_PIN, env: "production" },
      leave: () => Promise.reject(rotation),
      stopped: () => said,
      ...(leaveAnyway === undefined ? {} : { leaveAnyway }),
    });
    made.flow.type("https://sylo.example.com");
    await made.flow.submit();
    await made.flow.leaveServer();
    return made;
  }

  it("is offered only where a leave stopped, and asks first: nothing is done until it is confirmed", async () => {
    const plain = flowOf(() => ({ ok: false, code: "server_changed" }), { pin: { ...SAMPLE_PIN, env: "production" } });
    plain.flow.type("https://sylo.example.com");
    await plain.flow.submit();
    plain.flow.askLeaveAnyway();
    expect(plain.flow.view.step).toBe("changed");
    await plain.flow.leaveAnyway();
    expect(plain.leaveAnyway).not.toHaveBeenCalled();

    const { flow, leaveAnyway } = await stopped();
    flow.askLeaveAnyway();
    expect(flow.view).toEqual({ step: "leave-anyway", origin: "https://sylo.example.com", why: "rotation", stake: "new_words", busy: false });
    expect(leaveAnyway).not.toHaveBeenCalled();
  });

  it("is not offered where the owner doesn't offer it for the stop: a passing failure is tried again first", async () => {
    const { flow, leaveAnyway } = await stopped(undefined, { anyway: false, stake: "none" } as never);
    expect(flow.view).toMatchObject({ step: "changed", stopped: "rotation", stake: "none" });
    expect(flow.view).not.toHaveProperty("anyway");
    flow.askLeaveAnyway();
    expect(flow.view.step).toBe("changed");
    await flow.leaveAnyway();
    expect(leaveAnyway).not.toHaveBeenCalled();
  });

  it("leaves anyway once, on the confirmation's own press: another press, while it runs or after, does nothing", async () => {
    const { flow, leaveAnyway } = await stopped();
    flow.askLeaveAnyway();
    void flow.leaveAnyway();
    await flow.leaveAnyway();
    await flow.leaveAnyway();
    expect(leaveAnyway).toHaveBeenCalledTimes(1);
  });

  it("says when it couldn't finish, and keeps the confirmation to try again", async () => {
    const { flow } = await stopped(() => Promise.reject(new Error("the store stopped")));
    flow.askLeaveAnyway();
    await flow.leaveAnyway();
    expect(flow.view).toEqual({ step: "leave-anyway", origin: "https://sylo.example.com", why: "rotation", stake: "new_words", busy: false, failed: true });
    // a try again shows no stale failure while it runs
    void flow.leaveAnyway();
    expect(flow.view).toEqual({ step: "leave-anyway", origin: "https://sylo.example.com", why: "rotation", stake: "new_words", busy: true });
  });

  it("goes back to the stopped leave on Cancel, or out of a screen opened on the confirmation itself", async () => {
    const { flow, close } = await stopped();
    const before = flow.view;
    flow.askLeaveAnyway();
    flow.cancelLeaveAnyway();
    expect(flow.view).toEqual(before);
    expect(close).not.toHaveBeenCalled();
    const opened = flowOf(undefined, { pin: { ...SAMPLE_PIN, env: "production" } });
    const onIt = new ServerFlow(
      {
        environment: "production",
        core: async () => undefined,
        choose: async () => undefined,
        change: async () => undefined,
        leave: async () => undefined,
        leaveAnyway: opened.leaveAnyway,
        close: opened.close,
      },
      { step: "leave-anyway", origin: "https://sylo.example.com", why: "failed", stake: "none", busy: false },
    );
    onIt.cancelLeaveAnyway();
    expect(opened.close).toHaveBeenCalledTimes(1);
    expect(opened.leaveAnyway).not.toHaveBeenCalled();
  });
});

describe("leaving from the sign-in screen's label in the desktop window", () => {
  const rotation = Object.assign(new Error("a device keeps a rotation"), { code: "rotation_kept" });
  const ORIGIN = "https://sylo.example.com";

  /** The server screen opened on its leave step, as the window's label opens it. */
  function onLeave(deps: Partial<ServerFlowDeps> = {}) {
    const made = flowOf(undefined, { pin: { ...SAMPLE_PIN, env: "production" }, ...deps });
    const flow = new ServerFlow(
      {
        environment: "production",
        core: async () => undefined,
        choose: made.choose,
        change: made.change,
        leave: deps.leave ?? made.leave,
        leaveAnyway: made.leaveAnyway,
        close: made.close,
        ...(deps.stopped === undefined ? {} : { stopped: deps.stopped }),
      },
      { step: "leave", origin: ORIGIN, busy: false },
    );
    return { ...made, flow };
  }

  // Breaks if the window's Leave leaves nothing, or leaves twice
  it("leaves on its Leave, once, whatever else is pressed while it runs", async () => {
    const { flow, leave, close } = onLeave();
    void flow.confirmLeave();
    expect(flow.view).toEqual({ step: "leave", origin: ORIGIN, busy: true });
    flow.cancelLeave();
    await flow.confirmLeave();
    expect(leave).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
  });

  it("leaves nothing on Cancel: back where the person came from", () => {
    const { flow, leave, close } = onLeave();
    flow.cancelLeave();
    expect(close).toHaveBeenCalledTimes(1);
    expect(leave).not.toHaveBeenCalled();
  });

  // Breaks if a stopped leave says nothing in the window, as the system's alert after it said on a phone
  it("says why a leave stopped, offers Leave anyway only where the owner does, and comes back to it from that confirmation's Cancel", async () => {
    const { flow, leaveAnyway } = onLeave({ leave: () => Promise.reject(rotation), stopped: () => ({ anyway: true, stake: "new_words" }) });
    await flow.confirmLeave();
    const stopped = { step: "leave", origin: ORIGIN, busy: false, stopped: "rotation", anyway: true, stake: "new_words" };
    expect(flow.view).toEqual(stopped);
    flow.askLeaveAnyway();
    expect(flow.view).toEqual({ step: "leave-anyway", origin: ORIGIN, why: "rotation", stake: "new_words", busy: false });
    expect(leaveAnyway).not.toHaveBeenCalled();
    flow.cancelLeaveAnyway();
    expect(flow.view).toEqual(stopped);
    flow.askLeaveAnyway();
    await flow.leaveAnyway();
    expect(leaveAnyway).toHaveBeenCalledTimes(1);

    const once = onLeave({ leave: () => Promise.reject(new Error("the store refused")), stopped: () => ({ anyway: false, stake: "none" }) });
    await once.flow.confirmLeave();
    expect(once.flow.view).toEqual({ step: "leave", origin: ORIGIN, busy: false, stopped: "failed", stake: "none" });
    once.flow.askLeaveAnyway();
    expect(once.flow.view.step).toBe("leave");
  });

  it("tries the leave again from its own Leave, showing no stale reason while it runs", async () => {
    let refuse = true;
    const leave = vi.fn(() => (refuse ? Promise.reject(new Error("the store refused")) : Promise.resolve()));
    const { flow } = onLeave({ leave, stopped: () => ({ anyway: false, stake: "none" }) });
    await flow.confirmLeave();
    refuse = false;
    void flow.confirmLeave();
    expect(flow.view).toEqual({ step: "leave", origin: ORIGIN, busy: true });
    expect(leave).toHaveBeenCalledTimes(2);
  });
});

describe("the view the server screen opens on", () => {
  const pin = { ...SAMPLE_PIN, env: "production" as const };
  const SHOWN = "ABCDE-FGHJK-MNPQR-STUVW";

  // Breaks if the desktop window's Leave opens the address field: the label's press would ask for a server to choose, not whether to leave this one
  it("is the leave step for the desktop window's Leave on a pinned install, and nothing else is", () => {
    expect(openingView("leave", pin)).toEqual({ step: "leave", origin: pin.origin, busy: false });
    for (const opening of ["entry", "change", "stop", "leave-anyway"] as const) {
      expect(openingView(opening, pin)?.step).not.toBe("leave");
    }
  });

  it("is the stop screen and Leave anyway's confirmation as they were opened, and the address field for the entry and Change", () => {
    expect(openingView("stop", pin, { shown: SHOWN })).toEqual({ step: "changed", origin: pin.origin, pinned: pin.fingerprint, busy: false, shown: SHOWN });
    expect(openingView("stop", pin)).toEqual({ step: "changed", origin: pin.origin, pinned: pin.fingerprint, busy: false });
    expect(openingView("leave-anyway", pin, { stopped: { code: "rotation_kept", stake: "new_words" } })).toEqual({
      step: "leave-anyway",
      origin: pin.origin,
      why: "rotation",
      stake: "new_words",
      busy: false,
    });
    expect(openingView("leave-anyway", pin)).toEqual({ step: "leave-anyway", origin: pin.origin, why: "failed", stake: "unknown", busy: false });
    expect(openingView("entry", pin)).toBeUndefined();
    expect(openingView("change", pin)).toBeUndefined();
  });

  it("is the address field for every opening on an install with no pin", () => {
    for (const opening of ["entry", "change", "stop", "leave-anyway", "leave"] as const) {
      expect(openingView(opening, undefined)).toBeUndefined();
    }
  });
});
