// A hand-over that waits on the Vault, as a browser's web login shows it: nothing asks the person to sign in, so the step is a quiet line. A payment waiting on the
// person's phone and a code only they have are cards. One module decides it for every surface (./vault-step.ts).
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bindVaultSource, CODE_HERE_TEXT, CODE_MISSING_TEXT, type VaultStepInput, vaultStep, vaultStepOf } from "./vault-step";

const step = (over: Partial<VaultStepInput> = {}) => vaultStep({ own: true, label: "Bison", site: "etsy.com", ...over });

describe("a Vault step", () => {
  it("is quiet for every input: no card, no action, whatever this browser is and whoever is connected", () => {
    for (const own of [true, false]) {
      const s = step({ own });
      expect(s.quiet).toBe(true);
      expect(s.reason).toBe("signing-in");
      expect(s.lead).toBe("");
      expect(s.line).toBe(s.text);
    }
  });

  it("says the edge's own words when they are known, else that it is signing in with the saved login", () => {
    expect(step({ said: "Signing in to etsy.com" }).text).toBe("Signing in to etsy.com");
    expect(step({ said: "  " }).text).toBe("Signing in with your saved login on Bison");
    expect(step({ own: false }).text).toBe("Signing in with your saved login");
    expect(step({ label: undefined }).text).toBe("Signing in with your saved login");
  });

  it("never ends being quiet because time passed: there is no window to run out", () => {
    expect(step()).not.toHaveProperty("untilMs");
  });

  it("is a payment's card on the phone when one waits, whatever this browser is", () => {
    expect(step({ payment: true })).toMatchObject({ quiet: false, reason: "pay-on-phone", text: "Approve it in Sylo on your phone." });
  });
});

describe("a code only the person has (codeAsk)", () => {
  it("is a card, whatever this browser is: the site texted it, and they type it here", () => {
    const texted = step({ codeAsk: "texted" });
    expect(texted.quiet).toBe(false);
    expect(texted.reason).toBe("code-here");
    expect(texted.lead).toBe("etsy.com texted a code to your phone.");
    expect(texted.text).toBe(CODE_HERE_TEXT());
  });

  it("says no inbox held it when the look found none, and that they can type it if they have it", () => {
    const missing = step({ codeAsk: "missing" });
    expect(missing.quiet).toBe(false);
    expect(missing.line).toBe(`No code from etsy.com came to your inboxes, spam included. ${CODE_MISSING_TEXT()}`);
  });

  it("is still a payment's card first, and quiet again once the code is no longer asked", () => {
    expect(step({ codeAsk: "texted", payment: true }).reason).toBe("pay-on-phone");
    expect(step().quiet).toBe(true);
  });
});

describe("what the app reads", () => {
  const paying = new Set<string>();
  const source = (companion = true, said?: (run: string) => string | undefined) => ({
    companion: () => companion,
    payWaiting: (run: string) => paying.has(run),
    ...(said === undefined ? {} : { said }),
    onChange: () => () => undefined,
  });
  const request = { id: "handover-run-1-1", vault: true as const, site: { domain: "etsy.com" }, run: "run-1" };

  beforeEach(() => {
    paying.clear();
  });
  afterEach(() => {
    bindVaultSource(undefined);
  });

  it("is no step for a hand-over that waits on no Vault, or on a device that holds a key, or with nothing bound", () => {
    bindVaultSource(source());
    expect(vaultStepOf({ id: "x" })).toBeUndefined();
    bindVaultSource(source(false));
    expect(vaultStepOf(request)).toBeUndefined();
    bindVaultSource(undefined);
    expect(vaultStepOf(request)).toBeUndefined();
  });

  it("is a payment's card for a run with a payment waiting, and the sign-in step once it is gone", () => {
    bindVaultSource(source());
    paying.add("run-1");
    expect(vaultStepOf(request)).toMatchObject({ quiet: false, reason: "pay-on-phone" });
    paying.delete("run-1");
    expect(vaultStepOf(request)).toMatchObject({ quiet: true, reason: "signing-in" });
  });

  it("is never quiet when it is not known which run it is: it may be a payment", () => {
    bindVaultSource(source());
    expect(vaultStepOf({ id: "x", vault: true })?.quiet).toBe(false);
  });

  it("reads the edge's words for the run, and not for another run", () => {
    bindVaultSource(source(true, (run) => (run === "run-1" ? "Signing in to etsy.com" : undefined)));
    expect(vaultStepOf(request)?.text).toBe("Signing in to etsy.com");
    expect(vaultStepOf({ ...request, run: "run-2" })?.text).toBe("Signing in with your saved login");
  });
});
