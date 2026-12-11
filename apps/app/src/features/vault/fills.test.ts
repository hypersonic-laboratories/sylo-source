// The per-login switch's words and rules (./fills.ts): the default by level, what Add writes and when, a change written only after the passkey passes.
import { describe, expect, it, vi } from "vitest";

vi.mock("./passkey", () => ({ confirmWithPasskey: async () => "ok" }));
vi.mock("./store", () => ({ useVault: { getState: () => ({ setFills: async () => ({ ok: true }) }) } }));

const { addFills, changeFills, FILLS_CHOICES, fillsTitle, laterLine, lastFills, notChanged, readOnlyLine, resolved } = await import("./fills.ts");
const { askedChoices } = await import("./requests.ts");

describe("where Add's switch starts: the person's last choice, else Ask me first", () => {
  it("is Ask me first with no login, or none that says a choice (imports, logins saved before the switch)", () => {
    expect(lastFills([])).toBe("ask");
    expect(lastFills([{ savedAt: 5 }, { savedAt: 9 }])).toBe("ask");
  });

  it("is the choice of the login saved most recently that says one, whatever order the list is in", () => {
    expect(lastFills([{ savedAt: 1, fills: "ask" }, { savedAt: 3, fills: "own" }, { savedAt: 7 }])).toBe("own");
    expect(
      lastFills([
        { savedAt: 8, fills: "ask" },
        { savedAt: 3, fills: "own" },
      ]),
    ).toBe("ask");
  });

  it("does not follow the account's level: Transcendence alone never starts it on", () => {
    expect(lastFills([{ savedAt: 2 }])).toBe("ask");
  });
});

describe("what a login that says nothing shows", () => {
  it("is `own`: it is answered by itself, at every level", () => {
    expect(resolved(undefined)).toBe("own");
  });

  it("is overruled by the login's own word", () => {
    expect(resolved("ask")).toBe("ask");
    expect(resolved("own")).toBe("own");
  });
});

describe("the words", () => {
  it("one section, two choices, each with its own line, and no line of its own under the heading", () => {
    expect(fillsTitle()).toBe("When your Sylo signs in");
    expect(FILLS_CHOICES).toEqual([
      { id: "ask", title: "Ask me first", line: "Before every sign-in or fill with this login." },
      { id: "own", title: "On its own", line: "Even when your phone is away." },
    ]);
  });

  it("a saved login's page says what changing it later asks for", () => {
    expect(laterLine("Face ID")).toBe("Changing this later asks for Face ID.");
  });

  it("never says agent, assistant, bot or worker, and has no dashes", () => {
    const all = [
      fillsTitle(),
      ...FILLS_CHOICES.flatMap((c) => [c.title, c.line]),
      readOnlyLine(),
      ...(["cancelled", "failed", "unable", "refused"] as const).map(notChanged),
    ];
    for (const words of all) {
      expect(words).not.toMatch(/\b(agent|assistant|bot|worker)\b/i);
      expect(words).not.toMatch(/[–—]/u);
    }
  });
});

describe("a change on a saved login is written only after the passkey passes", () => {
  const rig = (checked: "ok" | "failed" | "cancelled" | "unable", written = true) => {
    const order: string[] = [];
    const deps = {
      confirm: vi.fn(async (_reason: string) => {
        order.push("confirm");
        return checked;
      }),
      write: vi.fn(async (_id: string, _fills: "ask" | "own") => {
        order.push("write");
        return { ok: written };
      }),
    };
    return { order, deps };
  };

  it("confirms, then writes", async () => {
    const { order, deps } = rig("ok");
    expect(await changeFills("id-1", "walmart.com", "own", deps)).toEqual({ ok: true });
    expect(order).toEqual(["confirm", "write"]);
    expect(deps.confirm.mock.calls[0]?.[0]).toBe("Let your Sylo use your walmart.com login on its own");
    expect(deps.write).toHaveBeenCalledWith("id-1", "own");
  });

  it("writes nothing when the check fails, is dismissed, or cannot be made", async () => {
    for (const checked of ["failed", "cancelled", "unable"] as const) {
      const { deps } = rig(checked);
      const changed = await changeFills("id-1", "walmart.com", "ask", deps);
      expect(changed.ok).toBe(false);
      expect(deps.write).not.toHaveBeenCalled();
    }
  });

  it("says so when the Vault could not keep it", async () => {
    const { deps } = rig("ok", false);
    expect(await changeFills("id-1", "walmart.com", "own", deps)).toMatchObject({ ok: false, why: "refused" });
  });
});

describe("what Add writes", () => {
  const confirm = (result: "ok" | "failed" | "cancelled" | "unable") => ({ confirm: vi.fn(async (_reason: string) => result) });
  const input = { choice: "own", canConfirm: true, site: "walmart.com" } as const;

  it("`own` only after the passkey confirms it", async () => {
    const deps = confirm("ok");
    expect(await addFills(input, deps)).toEqual({ ok: true, fills: "own" });
    expect(deps.confirm).toHaveBeenCalledOnce();
    for (const result of ["failed", "cancelled", "unable"] as const) {
      const refused = confirm(result);
      expect(await addFills(input, refused)).toMatchObject({ ok: false });
      expect(refused.confirm).toHaveBeenCalledOnce();
    }
  });

  it("`ask` is written as it is and asks for no check; the safe way needs none", async () => {
    const deps = confirm("failed");
    expect(await addFills({ ...input, choice: "ask" }, deps)).toEqual({ ok: true, fills: "ask" });
    expect(deps.confirm).not.toHaveBeenCalled();
  });

  it("a request's check never covers `own`: it asks in a check that names it, and a failed one saves nothing", async () => {
    const deps = confirm("ok");
    await addFills(input, deps);
    expect(deps.confirm).toHaveBeenCalledWith("Let your Sylo use your walmart.com login on its own");
  });

  it("a request's preselected `own` still reaches addFills: its check on a device that can confirm, `ask` on one that cannot", async () => {
    const chosen = askedChoices({ method: "social", provider: "google", fills: "own" }, undefined, true).fills;
    expect(chosen).toBe("own");
    const deps = confirm("ok");
    expect(await addFills({ ...input, choice: chosen ?? "ask" }, deps)).toEqual({ ok: true, fills: "own" });
    expect(deps.confirm).toHaveBeenCalledOnce();
    const none = confirm("ok");
    expect(await addFills({ ...input, choice: chosen ?? "ask", canConfirm: false }, none)).toEqual({ ok: true, fills: "ask" });
    expect(none.confirm).not.toHaveBeenCalled();
  });

  it("a device that cannot confirm writes `ask`, whatever the choice", async () => {
    for (const canConfirm of [false, undefined] as const) {
      for (const choice of ["own", "ask"] as const) {
        const deps = confirm("ok");
        expect(await addFills({ ...input, choice, canConfirm }, deps)).toEqual({ ok: true, fills: "ask" });
        expect(deps.confirm).not.toHaveBeenCalled();
      }
    }
  });
});
