// The Plan screen's billing (../use-billing.ts) while a transaction arrives on its own (a renewal, an approved Ask to Buy): the process's inbox posts
// it, and the open screen draws the state the backend answered. The hook is run with a few lines of React's hooks standing in for a renderer.
import type { BillingState, OpenBillingState } from "@sylo/protocol/api/billing";
import { afterEach, describe, expect, it, vi } from "vitest";

const react = vi.hoisted(() => {
  const state = { slots: [] as unknown[], cursor: 0, dirty: false, effects: [] as { deps: readonly unknown[] | undefined; cleanup: unknown }[] };
  const queued: (() => void)[] = [];
  const same = (a: readonly unknown[] | undefined, b: readonly unknown[] | undefined) =>
    a !== undefined && b !== undefined && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));
  return {
    state,
    queued,
    useRef: <T>(init: T) => {
      const at = state.cursor++;
      if (!(at in state.slots)) {
        state.slots[at] = { current: init };
      }
      return state.slots[at] as { current: T };
    },
    useState: <T>(init: T) => {
      const at = state.cursor++;
      if (!(at in state.slots)) {
        state.slots[at] = init;
      }
      const set = (next: T) => {
        if (!Object.is(next, state.slots[at])) {
          state.slots[at] = next;
          state.dirty = true;
        }
      };
      return [state.slots[at] as T, set] as const;
    },
    useCallback: <T>(fn: T, deps: readonly unknown[]) => {
      const at = state.cursor++;
      const held = state.slots[at] as { fn: T; deps: readonly unknown[] } | undefined;
      if (held !== undefined && same(held.deps, deps)) {
        return held.fn;
      }
      state.slots[at] = { fn, deps };
      return fn;
    },
    useEffect: (fn: () => unknown, deps?: readonly unknown[]) => {
      const at = state.cursor++;
      const held = state.effects[at];
      if (held !== undefined && same(held.deps, deps)) {
        return;
      }
      queued.push(() => {
        if (typeof held?.cleanup === "function") {
          held.cleanup();
        }
        state.effects[at] = { deps, cleanup: fn() };
      });
    },
  };
});

vi.mock("react", async (original) => {
  const real = await original<typeof import("react")>();
  const hooks = { useRef: react.useRef, useState: react.useState, useCallback: react.useCallback, useEffect: react.useEffect };
  return { ...real, ...hooks, default: { ...real, ...hooks } };
});

import type { BillingApi } from "../billing-api.ts";
import type { AppleOutcome, BillingResult } from "../billing-client.ts";
import { fakeTransaction } from "../purchases/fake.ts";
import { useBilling } from "../use-billing.ts";
import { appleInbox } from "./live.ts";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const stateOf = (plan: OpenBillingState["plan"]): OpenBillingState => ({
  open: true,
  plan,
  offers: { plus_month: null, pro_month: null },
  subscription: null,
  code: null,
  sources: { web: false, apple: true },
  apple: { token: A },
});

function accountApi(read: () => Promise<BillingResult<BillingState>>, posted: () => Promise<AppleOutcome>): BillingApi {
  const never = () => Promise.resolve({ ok: false, problem: "unexpected" } as const);
  return {
    state: read,
    stateFromApple: read,
    checkout: never,
    portal: never,
    holdCode: never,
    dropCode: never,
    appleBegin: never,
    appleTransaction: posted,
  };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) {
    await Promise.resolve();
  }
}

/** Renders the hook, and again whenever a state it holds changes, running its effects after each render. */
function mount(api: BillingApi) {
  let out!: ReturnType<typeof useBilling>;
  const render = () => {
    do {
      react.state.cursor = 0;
      react.state.dirty = false;
      // biome-ignore lint/correctness/useHookAtTopLevel: the stand-in renderer calls the hook once per pass, by design
      out = useBilling(api);
      for (const run of react.queued.splice(0)) {
        run();
      }
    } while (react.state.dirty);
  };
  render();
  return {
    render,
    get current() {
      render();
      return out;
    },
    unmount: () => {
      for (const effect of react.state.effects) {
        if (typeof effect?.cleanup === "function") {
          effect.cleanup();
        }
      }
    },
  };
}

const leaves: (() => void)[] = [];
afterEach(() => {
  for (const leave of leaves.splice(0)) {
    leave();
  }
  react.state.slots = [];
  react.state.effects = [];
});

describe("the Plan screen while the App Store hands over a transaction", () => {
  it("draws the state the backend answered a renewal with, as the inbox posts it", async () => {
    const api = accountApi(
      async () => ({ ok: true, value: stateOf("free") }),
      async () => ({ kind: "accepted", state: stateOf("pro") }),
    );
    leaves.push(appleInbox.attach(api));
    const screen = mount(api);
    await settle();
    expect(screen.current.billing).toEqual({ kind: "open", state: stateOf("free") });
    await appleInbox.add(fakeTransaction({ id: "renewal", productId: "im.sylo.app.pro.monthly", accountToken: A }));
    expect(screen.current.billing).toEqual({ kind: "open", state: stateOf("pro") });
    screen.unmount();
  });

  it("draws a flow's state at once, and drops a read in flight that lands after it", async () => {
    let answer: (result: BillingResult<BillingState>) => void = () => undefined;
    const api = accountApi(
      () => new Promise((resolve) => (answer = resolve)),
      async () => ({ kind: "retry", problem: "network" }),
    );
    const screen = mount(api);
    screen.current.show(stateOf("plus"));
    expect(screen.current.billing).toEqual({ kind: "open", state: stateOf("plus") });
    answer({ ok: true, value: stateOf("free") });
    await settle();
    expect(screen.current.billing).toEqual({ kind: "open", state: stateOf("plus") });
    screen.unmount();
  });
});
