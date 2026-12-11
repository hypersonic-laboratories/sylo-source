// The Keys step's flow on a stand-in of src/core's report: it plays what the report says and asks nothing of it. Explain, the forge and the
// receipt; the forge waiting on a device still enrolling; a failure in the core's own words with the core's retry only where the core
// retries; a device kept from before this launch going straight to its receipt; and going on, once.
import { describe, expect, it } from "vitest";

import { setupLine } from "../../../core/auth/setup-words";
import type { Custody } from "../../../core/device/app-device";
import type { DeviceMaking } from "../../../core/device/making";
import { failureLine, KeysFlow, type KeysKept, type KeysSource, retries, truthOf } from "./flow";

const ENCLAVE: Custody = { keys: { kind: "platform", level: "secure-enclave" }, approvals: "biometric", movable: false };
const MADE: DeviceMaking = { kind: "made", how: "start", custody: ENCLAVE, at: 5, tookMs: 600, keysMs: 300 };
const MAKING: DeviceMaking = { kind: "making", how: "start", since: 1 };

/** A stand-in report: what it says, the custody the app last saw, and every call the flow makes of it. */
function report(making: DeviceMaking, custody?: Custody) {
  const calls: string[] = [];
  const listeners = new Set<() => void>();
  let now = making;
  const source: KeysSource = {
    making: () => {
      calls.push("making");
      return now;
    },
    custody: () => {
      calls.push("custody");
      return custody;
    },
    watch: (listener) => {
      calls.push("watch");
      listeners.add(listener);
      return () => {
        calls.push("unwatch");
        listeners.delete(listener);
      };
    },
    retry: () => {
      calls.push("retry");
      return true;
    },
  };
  return {
    source,
    calls,
    say(next: DeviceMaking) {
      now = next;
      for (const listener of listeners) listener();
    },
    get listening() {
      return listeners.size;
    },
  };
}

function flowOn(making: DeviceMaking, custody?: Custody) {
  const r = report(making, custody);
  let left = 0;
  const flow = new KeysFlow(r.source, () => {
    left += 1;
  });
  flow.start();
  return { r, flow, left: () => left };
}

describe("the Keys step", () => {
  it("explains, forges and gives its receipt for a device made as the person signed in", () => {
    const { flow, left } = flowOn(MADE);
    expect(flow.view).toMatchObject({ phase: "explain", truth: { kind: "made", how: "start", fresh: true, custody: ENCLAVE, keysMs: 300 } });
    // the receipt never comes before the forge has played
    flow.fused();
    expect(flow.view.phase).toBe("explain");
    flow.goOn();
    expect(left()).toBe(0);
    flow.go();
    expect(flow.view.phase).toBe("forge");
    flow.fused();
    expect(flow.view.phase).toBe("done");
    flow.goOn();
    flow.goOn();
    expect(left()).toBe(1);
  });

  it("waits at the forge on a device still enrolling, and fuses only once the report says made", () => {
    const { r, flow } = flowOn(MAKING);
    flow.go();
    expect(flow.view).toMatchObject({ phase: "forge", truth: { kind: "making" } });
    flow.fused();
    expect(flow.view.phase).toBe("forge");
    flow.goOn();
    expect(flow.view.phase).toBe("forge");
    r.say(MADE);
    expect(flow.view.truth).toMatchObject({ kind: "made", fresh: true });
    flow.fused();
    expect(flow.view.phase).toBe("done");
  });

  it("shows a failure at the forge in the core's own words, with Continue, and the core's retry only where the core retries", () => {
    const lock = flowOn({ kind: "failed", how: "start", failure: { ok: false, problem: "no_device", code: "no_check" }, at: 1 });
    expect(lock.flow.view).toMatchObject({ phase: "forge", truth: { kind: "failed", line: setupLine("no_screen_lock"), canRetry: false } });
    expect(lock.flow.retry()).toBe(false);
    expect(lock.r.calls).not.toContain("retry");
    lock.flow.goOn();
    expect(lock.left()).toBe(1);

    const network = flowOn({ kind: "failed", how: "start", failure: { ok: false, problem: "network" }, at: 1 });
    expect(network.flow.view.truth).toMatchObject({ kind: "failed", canRetry: true });
    expect(network.flow.retry()).toBe(true);
    expect(network.r.calls.filter((c) => c === "retry")).toHaveLength(1);
    // the core tries again: under way, then made, and the forge plays it
    network.r.say(MAKING);
    expect(network.flow.view).toMatchObject({ phase: "forge", truth: { kind: "making" } });
    network.r.say(MADE);
    network.flow.fused();
    expect(network.flow.view.phase).toBe("done");
  });

  it("opens at the forge on a failure before it starts hearing (the screen's first frame reads it, and never plays the explainer's lift-off)", () => {
    const failed = report({ kind: "failed", how: "start", failure: { ok: false, problem: "network" }, at: 1 });
    expect(new KeysFlow(failed.source, () => {}).view.phase).toBe("forge");
    const unknown = report({ kind: "none" }, ENCLAVE);
    expect(new KeysFlow(unknown.source, () => {}).view.phase).toBe("forge");
    const kept = report({ kind: "none" }, ENCLAVE);
    expect(new KeysFlow({ ...kept.source, kept: () => ({ at: 2, how: "start" }) }, () => {}).view.phase).toBe("done");
  });

  it("moves to the forge when the enrolment fails while the explainer is up: its claims aren't true of a failure", () => {
    const { r, flow } = flowOn(MAKING);
    expect(flow.view.phase).toBe("explain");
    r.say({ kind: "failed", how: "start", failure: { ok: false, problem: "network" }, at: 2 });
    expect(flow.view).toMatchObject({ phase: "forge", truth: { kind: "failed", canRetry: true } });
  });

  it("goes straight to the receipt for a device kept from before this launch (a quit at Keys), replaying nothing", () => {
    const r = report({ kind: "none" }, ENCLAVE);
    const flow = new KeysFlow({ ...r.source, kept: () => ({ at: 4, how: "start" }) }, () => {});
    flow.start();
    expect(flow.view).toMatchObject({ phase: "done", truth: { kind: "made", fresh: false, custody: ENCLAVE, at: 4 } });
  });

  it("reads a device found on the account after the screen opened (the relaunch's standing known late) as its receipt, and isn't ready before", () => {
    let onAccount = false;
    const r = report({ kind: "none" }, ENCLAVE);
    const source: KeysSource = { ...r.source, onAccount: () => onAccount };
    const flow = new KeysFlow(source, () => {});
    flow.start();
    expect(flow.view).toMatchObject({ phase: "forge", truth: { kind: "failed", line: null } });
    onAccount = true;
    flow.start();
    expect(flow.view).toMatchObject({ phase: "done", truth: { kind: "made", fresh: false } });
  });

  it("keeps the receipt once given, whatever the report says after", () => {
    const { r, flow } = flowOn(MADE);
    flow.go();
    flow.fused();
    r.say({ kind: "failed", how: "start", failure: { ok: false, problem: "network" }, at: 9 });
    expect(flow.view.phase).toBe("done");
  });

  it("only reads the report: no retry unless asked on a failure the core retries, and stops hearing once it left", () => {
    const { r, flow } = flowOn(MAKING);
    flow.go();
    r.say(MADE);
    flow.fused();
    flow.retry();
    flow.goOn();
    expect(new Set(r.calls)).toEqual(new Set(["making", "custody", "watch", "unwatch"]));
    expect(r.listening).toBe(0);
    // started again after it left: it hears nothing more
    flow.start();
    expect(r.listening).toBe(0);
  });

  it("hears the report once however often it's started (React's double mount), and again after a leave and remount", () => {
    const { r, flow } = flowOn(MAKING);
    flow.start();
    flow.start();
    expect(r.listening).toBe(1);
    flow.leave();
    expect(r.listening).toBe(0);
    flow.start();
    expect(r.listening).toBe(1);
  });
});

describe("what this device kept, when the report says nothing in this run", () => {
  /** A stand-in report silent in this run (a relaunch), with the record this device kept and whether the session found it on the account. */
  function silent(kept: KeysKept | null, options: { custody?: Custody; onAccount?: boolean; canRetry?: boolean } = {}) {
    const r = report({ kind: "none" }, options.custody);
    let onAccount = options.onAccount ?? false;
    const source: KeysSource = { ...r.source, kept: () => kept, onAccount: () => onAccount, canRetry: () => options.canRetry ?? true };
    let left = 0;
    const flow = new KeysFlow(source, () => {
      left += 1;
    });
    flow.start();
    return {
      r,
      flow,
      left: () => left,
      found() {
        onAccount = true;
        flow.start();
      },
    };
  }

  it("reopens a device that joined on the join's receipt, never a first device's (no Kit is next there)", () => {
    const { flow } = silent({ at: 5, how: "join" }, { custody: ENCLAVE, onAccount: true });
    expect(flow.view).toMatchObject({ phase: "done", truth: { kind: "made", how: "join", fresh: false, at: 5 } });
  });

  it("reopens a device made before this launch on its receipt, with the day it was kept, even before its custody is read", () => {
    const { flow } = silent({ at: 7, how: "start" });
    expect(flow.view).toMatchObject({ phase: "done", truth: { kind: "made", how: "start", fresh: false, at: 7, custody: undefined } });
  });

  it("fills a kept receipt's custody in once the device is read, and changes nothing else", () => {
    let custody: Custody | undefined;
    const r = report({ kind: "none" });
    const source: KeysSource = { ...r.source, custody: () => custody, kept: () => ({ at: 7, how: "start" }), onAccount: () => true };
    const flow = new KeysFlow(source, () => {});
    flow.start();
    expect(flow.view.truth).toMatchObject({ kind: "made", custody: undefined });
    custody = ENCLAVE;
    flow.start();
    expect(flow.view).toMatchObject({ phase: "done", truth: { kind: "made", custody: ENCLAVE, at: 7 } });
  });

  it("never claims a device is made from its custody alone: a failure kept from an earlier run, off the account, isn't ready, and Continue goes on", () => {
    // the app sees a device's custody as soon as it opens it, whether or not its enrolment ever landed
    const { flow, left } = silent({ at: null, how: "start" }, { custody: ENCLAVE });
    expect(flow.view).toMatchObject({ phase: "forge", truth: { kind: "failed", line: null, canRetry: true } });
    flow.goOn();
    expect(left()).toBe(1);
  });

  it("turns a not-ready step into the receipt once the session finds the device on the account (the record lost in the crash window)", () => {
    const s = silent({ at: null, how: "start" }, { custody: ENCLAVE });
    expect(s.flow.view.truth.kind).toBe("failed");
    s.found();
    expect(s.flow.view).toMatchObject({ phase: "done", truth: { kind: "made", fresh: false, custody: ENCLAVE } });
  });

  it("is never left without a way on: every state but the enrolment under way has Continue, at the forge and the receipt", () => {
    const states: DeviceMaking[] = [
      MADE,
      { kind: "none" },
      { kind: "failed", how: "start", failure: { ok: false, problem: "network" }, at: 1 },
      { kind: "failed", how: "start", failure: { ok: false, problem: "no_device", code: "no_check" }, at: 1 },
    ];
    for (const making of states) {
      for (const kept of [null, { at: null, how: "start" } as const, { at: 3, how: "join" } as const]) {
        const r = report(making);
        let left = 0;
        const flow = new KeysFlow({ ...r.source, kept: () => kept, onAccount: () => false }, () => {
          left += 1;
        });
        flow.start();
        flow.go();
        flow.fused();
        flow.goOn();
        expect(left, `${making.kind} with ${JSON.stringify(kept)}`).toBe(1);
      }
    }
  });
});

describe("Try again", () => {
  const NETWORK: DeviceMaking = { kind: "failed", how: "start", failure: { ok: false, problem: "network" }, at: 1 };

  it("is never offered where there is nothing to ask (no chat yet): no dead button", () => {
    const r = report(NETWORK);
    const flow = new KeysFlow({ ...r.source, canRetry: () => false }, () => {});
    flow.start();
    expect(flow.view.truth).toMatchObject({ kind: "failed", canRetry: false });
    expect(flow.retry()).toBe(false);
    expect(r.calls).not.toContain("retry");
  });

  it("asks the core once per failure told, however often it's pressed, and again once the core tells another", () => {
    const { r, flow } = flowOn(NETWORK);
    expect(flow.retry()).toBe(true);
    expect(flow.retry()).toBe(false);
    expect(flow.view).toMatchObject({ retried: true });
    expect(r.calls.filter((c) => c === "retry")).toHaveLength(1);
    r.say(MAKING);
    r.say({ ...NETWORK, at: 2 });
    expect(flow.view).toMatchObject({ retried: false, truth: { kind: "failed", canRetry: true } });
    expect(flow.retry()).toBe(true);
    expect(r.calls.filter((c) => c === "retry")).toHaveLength(2);
  });
});

describe("a failure's words", () => {
  it("are the chat's own for each enrolment failure, and only network-shaped ones are retried", () => {
    expect(failureLine({ ok: false, problem: "no_device", code: "no_check" })).toBe(setupLine("no_screen_lock"));
    expect(failureLine({ ok: false, problem: "no_device", code: "keys:presence:ERR" })).toBe(setupLine("no_keys"));
    for (const step of ["background", "presence", "vault"]) {
      expect(failureLine({ ok: false, problem: "no_device", code: `keys:${step}:ERR_NO_SECURE_HARDWARE` })).toBe(setupLine("no_secure_hardware"));
    }
    expect(setupLine("no_secure_hardware")).toBe("This phone can't keep Sylo's keys in secure hardware. Sylo needs a phone with Android 12 or later.");
    expect(failureLine({ ok: false, problem: "identity_mismatch" })).toBe(setupLine("sign_in_again"));
    expect(failureLine({ ok: false, problem: "account_exists" })).toBe(setupLine("no_account"));
    for (const problem of ["network", "refused", "account_taken"] as const) {
      expect(failureLine({ ok: false, problem })).toBe("Can't reach your Sylo right now. Trying again.");
      expect(retries({ ok: false, problem })).toBe(true);
    }
    for (const failure of [
      { ok: false, problem: "no_device", code: "no_check" },
      { ok: false, problem: "identity_mismatch" },
    ] as const) {
      expect(retries(failure)).toBe(false);
    }
  });

  it("reads the report's states as the step does", () => {
    expect(truthOf({ kind: "none" }, undefined)).toEqual({ kind: "failed", line: null, canRetry: true });
    expect(truthOf({ kind: "none" }, ENCLAVE)).toMatchObject({ kind: "failed", line: null });
    expect(truthOf({ kind: "none" }, ENCLAVE, { onAccount: true })).toMatchObject({ kind: "made", how: "start", fresh: false });
    expect(truthOf(MAKING, ENCLAVE)).toEqual({ kind: "making" });
    // a made device with no custody of its own read takes the one the app last saw
    expect(truthOf({ ...MADE, custody: undefined } as DeviceMaking, ENCLAVE)).toMatchObject({ kind: "made", custody: ENCLAVE });
  });
});
