// "Use your own server" (./flow.ts): the address goes to the core as typed (trimmed, in lower case), every outcome is the core's, and the
// person pins only a server they were shown and confirmed.
import { describe, expect, it, vi } from "vitest";
import type { ProvenPin } from "@/core/server/core";
import { fakeCore, fakeServer, passing, SAMPLE_PIN, SAMPLE_SERVER } from "@/core/server/test-rig";
import { asTyped, leaveStopOf, ServerFlow, type ServerFlowDeps } from "./flow";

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
