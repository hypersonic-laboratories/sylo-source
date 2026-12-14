// A phone back from the web billing's page (./returns.ts): the backend's return through the build's scheme, or the person switching back by hand, reads
// the plan again once; nothing else does.
import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../../test-support/file-path.ts";
import { type AppStates, handOff, PhoneReturns } from "./returns.ts";

function app() {
  const listeners = new Set<(state: string) => void>();
  const states: AppStates = {
    addEventListener: (_type, listener) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  };
  const to = (state: string) => {
    for (const listener of listeners) {
      listener(state);
    }
  };
  return { states, to, listening: () => listeners.size };
}

function returns(opened: string | undefined = undefined) {
  let reads = 0;
  const made = new PhoneReturns(() => {
    reads += 1;
  }, opened);
  return { made, reads: () => reads };
}

describe("back through the build's scheme", () => {
  test("reads the plan when the address gains a checkout the screen didn't open with", () => {
    const { made, reads } = returns();
    made.address(undefined);
    expect(reads()).toBe(0);
    made.address("done");
    expect(reads()).toBe(1);
    made.address("done");
    expect(reads()).toBe(1);
    made.address("cancelled");
    expect(reads()).toBe(2);
  });

  test("leaves the address the screen opened at to the screen's own first read", () => {
    const { made, reads } = returns("done");
    made.address("done");
    expect(reads()).toBe(0);
    made.address(undefined);
    made.address("done");
    expect(reads()).toBe(1);
  });
});

describe("the screen's hook", () => {
  // the hook is React wiring Node can't run (react-native's AppState): its source is what is checked
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
  const hook = fs.readFileSync(filePathOf(new URL("./use-web-billing.ts", import.meta.url)), "utf8");

  test("hands every address and, on a phone, the app's state to the screen's returns, and opens through the system's browser", () => {
    expect(hook).toContain("useEffect(() => returns.address(checkout), [returns, checkout]);");
    expect(hook).toContain('useEffect(() => (Platform.OS === "web" ? undefined : returns.listen(AppState)), [returns]);');
    expect(hook).toContain("new PhoneReturns(() => latest.current(), checkout)");
    expect(hook).toContain("open: (url) => handOff(returns, url, openWebBilling)");
  });
});

describe("handing the page out", () => {
  test("reads the plan on the next return once the system took the page, and not when it didn't", async () => {
    const taken = returns();
    const phone = app();
    taken.made.listen(phone.states);
    expect(await handOff(taken.made, "https://checkout.stripe.com/c/pay/cs_test_1", async () => ({ kind: "elsewhere" }))).toEqual({ kind: "elsewhere" });
    phone.to("background");
    phone.to("active");
    expect(taken.reads()).toBe(1);

    const refused = returns();
    const other = app();
    refused.made.listen(other.states);
    expect(await handOff(refused.made, "https://example.com/pay", async () => undefined)).toBeUndefined();
    other.to("background");
    other.to("active");
    expect(refused.reads()).toBe(0);
  });
});

describe("back by hand", () => {
  test("reads once each time the app is in front again after the page went to the browser", () => {
    const { made, reads } = returns();
    const phone = app();
    made.listen(phone.states);
    made.handedOff();
    phone.to("inactive");
    phone.to("background");
    phone.to("active");
    expect(reads()).toBe(1);
    phone.to("active");
    expect(reads()).toBe(1);
    phone.to("background");
    phone.to("active");
    expect(reads()).toBe(2);
  });

  test("reads on the return even when the system never said the app went to the background", () => {
    const { made, reads } = returns();
    const phone = app();
    made.listen(phone.states);
    made.handedOff();
    phone.to("active");
    expect(reads()).toBe(1);
  });

  test("reads nothing for the app's comings and goings before any page went out, or once the screen stopped listening", () => {
    const { made, reads } = returns();
    const phone = app();
    const stop = made.listen(phone.states);
    phone.to("background");
    phone.to("active");
    expect(reads()).toBe(0);
    stop();
    expect(phone.listening()).toBe(0);
    made.handedOff();
    phone.to("background");
    phone.to("active");
    expect(reads()).toBe(0);
  });
});
