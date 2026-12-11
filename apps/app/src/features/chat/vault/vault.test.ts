// The vault request card in Chat (client protocol, rules 819 to 824): the words written on it from what the request carries (./words), and
// which requests the dock shows and for how long (./shelf).
import { VAULT_REQUEST_WAIT_MS, type VaultRequestFrame } from "@sylo/protocol/client/vault-requests";
import { describe, expect, test } from "vitest";

import { LEVEL } from "../../onboarding/autonomy/copy";
import { autoOpenStep, autoOpens, JUST_ASKED_MS, RECEIPT_MS, VaultRequestShelf } from "./shelf";
import { vaultAsk, vaultOutcome } from "./words";

const AT = Date.UTC(2026, 9, 23, 9, 41, 0);

const request = (more: Partial<VaultRequestFrame> = {}): VaultRequestFrame => ({
  type: "vault_request",
  requestId: "AAAAAAAAAAAAAAAA",
  state: "open",
  ask: { what: "login", op: "add", site: "netflix.com", username: "ana@example.com" },
  expires: AT + 5 * 60_000,
  ...more,
});

const ask = (frame: VaultRequestFrame, more: Partial<Parameters<typeof vaultAsk>[0]> = {}) =>
  vaultAsk({ request: frame, past: false, name: "maple", now: AT, onYes: () => undefined, onNotNow: () => undefined, ...more });

describe("the words on a vault request card", () => {
  test("a login to save names the site and the username, and says the person types the password", () => {
    const a = ask(request());
    expect(a.title).toBe("Maple wants to save your netflix.com login");
    expect(a.rows).toEqual([{ label: "Username", value: "ana@example.com" }]);
    expect(a.reason).toContain("You type the password yourself");
    expect(a.answers?.commit).toBe("Open");
    expect(a.receipts.done.text).toBe("Saved your netflix.com login.");
  });

  test("a login your Sylo is making says so, asks the person to confirm it is them, and carries no form", () => {
    const frame = request({ ask: { what: "login", op: "make", site: "example.com", username: "ana@example.com" } });
    const a = ask(frame);
    expect(a.title).toBe("Maple is making an account at example.com");
    expect(a.reason).toBe("Confirm it’s you to save its login in your Vault.");
    expect(a.answers?.commit).toBe("Confirm");
    expect(a.answers?.commitHint).toBe("Asks that it is you first.");
    expect(a.receipts.done.text).toBe("Saved your example.com login.");
    // a device with no check says where to approve it, in plain words
    const unable = ask(frame, { answered: "unable" });
    expect(unable.problem).toBe("Approve on your phone.");
    expect(unable.receipts.unable.text).toBe("Approve on your phone.");
    expect(JSON.stringify(a)).not.toMatch(/\bAI\b|agent|assistant|bot\b/iu);
  });

  test("a login to edit says update; without a username there is no row", () => {
    const a = ask(request({ ask: { what: "login", op: "edit", site: "netflix.com" } }));
    expect(a.title).toBe("Maple wants to update your netflix.com login");
    expect(a.rows).toEqual([]);
    expect(a.receipts.done.text).toBe("Updated your netflix.com login.");
  });

  test("a card to add shows its nickname, a card to edit names the card", () => {
    expect(ask(request({ ask: { what: "card", op: "add", name: "Groceries" } })).title).toBe("Maple wants to add a card");
    expect(ask(request({ ask: { what: "card", op: "add", name: "Groceries" } })).rows).toEqual([{ label: "Nickname", value: "Groceries" }]);
    const edit = ask(request({ ask: { what: "card", op: "edit", name: "Work Visa" } }));
    expect(edit.title).toBe("Maple wants to update your Work Visa");
    expect(edit.rows).toEqual([]);
    expect(edit.reason).toContain("You type the card yourself");
  });

  test("a level says what it means in the autonomy page's words, and asks Change it", () => {
    const a = ask(request({ ask: { what: "autonomy", level: "conservative" } }));
    expect(a.title).toBe("Maple wants to change how much it does on its own");
    expect(a.rows).toEqual([{ label: "Change to", value: "Conservative" }]);
    expect(a.reason).toBe(LEVEL.conservative.meaning);
    expect(a.answers?.commit).toBe("Change it");
    expect(a.receipts.done.text).toBe("Changed to Conservative.");
  });

  test("a level names the one it changes from, while it waits", () => {
    const level = request({ ask: { what: "autonomy", level: "conservative" } });
    expect(ask(level, { current: "proactive" }).rows).toEqual([
      { label: "Now", value: LEVEL.proactive.title },
      { label: "Change to", value: LEVEL.conservative.title },
    ]);
    expect(ask(level, { current: "conservative" }).rows).toEqual([{ label: "Change to", value: LEVEL.conservative.title }]);
    expect(ask({ ...level, state: "done" }, { current: "proactive" }).rows).toEqual([]);
  });

  test("on a device that can't confirm it with a passkey, it waits for another device, and says what to do about it", () => {
    const waiting = ask(request(), { answered: "unable", os: "android" });
    expect(waiting.outcome).toBeNull();
    expect(waiting.problem).toBe("This device can’t confirm it’s you. Set a screen lock in Settings and ask again, or use another device.");
    expect(waiting.answers?.yesOff).toBe(true);
    const ended = ask(request({ state: "closed" }), { answered: "unable", os: "ios" });
    expect(ended.outcome).toBe("unable");
    expect(ended.receipts.unable.text).toBe(
      "This device can’t confirm it’s you, so nothing was changed. Set a passcode in Settings and ask again, or use another device.",
    );
    expect(ended.receipts.unable.mark).toBe("lock");
  });

  test("no word on the card says model, agent, assistant or bot, or promises what isn't kept", () => {
    const frames = [request(), request({ ask: { what: "card", op: "add", name: "Groceries" } }), request({ ask: { what: "autonomy", level: "conservative" } })];
    for (const frame of frames) {
      for (const os of ["ios", "android", "web"] as const) {
        const a = ask(frame, { os, answered: "unable" });
        const all = [a.title, a.reason, a.until, a.problem, a.label, ...Object.values(a.receipts).map((r) => r.text), ...a.rows.map((r) => r.value)].join(" ");
        expect(all).not.toMatch(/\b(model|agent|assistant|bot)\b/i);
        expect(a.until).toMatch(/If you don’t answer, nothing changes\.$/);
      }
    }
  });

  test("text that would turn around is taken out", () => {
    const a = ask(request({ ask: { what: "login", op: "add", site: "netflix.com", username: "ana‮@example.com" } }));
    expect(a.rows[0]?.value).toBe("ana@example.com");
  });

  test("the yes is off once its time has passed, and Not now still answers", () => {
    const a = ask(request(), { past: true });
    expect(a.answers?.yesOff).toBe(true);
    expect(a.problem).toBe("Its time has passed.");
  });

  test("the card reads the same whether or not the Vault holds a login for the site", () => {
    // the words come from the request alone: the plan, not the card, decides which form opens
    const add = ask(request({ ask: { what: "login", op: "add", site: "netflix.com" } }));
    expect(add.title).toBe("Maple wants to save your netflix.com login");
    expect(add.label).not.toMatch(/already|held|exists/i);
  });

  test("outcomes: waiting, on its way, ended, and an answer that came too late", () => {
    const open = request();
    expect(vaultOutcome(open, undefined)).toBeNull();
    expect(vaultOutcome(open, "done")).toBe("changing");
    expect(vaultOutcome(open, "declined")).toBe("declining");
    expect(vaultOutcome({ ...open, state: "done" }, undefined)).toBe("done");
    expect(vaultOutcome({ ...open, state: "declined" }, "declined")).toBe("declined");
    expect(vaultOutcome({ ...open, state: "expired" }, undefined)).toBe("expired");
    expect(vaultOutcome({ ...open, state: "expired" }, "done")).toBe("late");
    expect(vaultOutcome({ ...open, state: "closed" }, undefined)).toBe("closed");
  });
});

describe("the vault request shelf", () => {
  test("holds the open requests, not fresh, and adds one that opens while up, fresh", () => {
    const shelf = new VaultRequestShelf(new Map([["AAAAAAAAAAAAAAAA", request()]]));
    shelf.heard(request({ requestId: "BBBBBBBBBBBBBBBB" }), AT);
    expect(shelf.list(AT).map((c) => [c.request.requestId, c.fresh])).toEqual([
      ["AAAAAAAAAAAAAAAA", false],
      ["BBBBBBBBBBBBBBBB", true],
    ]);
  });

  test("answers once: a second press finds none, and an ended request takes none", () => {
    const shelf = new VaultRequestShelf(new Map([["AAAAAAAAAAAAAAAA", request()]]));
    expect(shelf.answerable("AAAAAAAAAAAAAAAA")).toBe(true);
    shelf.answered("AAAAAAAAAAAAAAAA", "declined");
    expect(shelf.answerable("AAAAAAAAAAAAAAAA")).toBe(false);
    shelf.answered("AAAAAAAAAAAAAAAA", "done");
    expect(shelf.list(AT)[0]?.answered).toBe("declined");
    const other = new VaultRequestShelf(new Map([["AAAAAAAAAAAAAAAA", request()]]));
    other.heard(request({ state: "expired" }), AT);
    expect(other.answerable("AAAAAAAAAAAAAAAA")).toBe(false);
    expect(other.answerable("nothing")).toBe(false);
  });

  test("an ended request stays as its receipt for a few seconds, then leaves; one never shown is not shown", () => {
    const shelf = new VaultRequestShelf(new Map([["AAAAAAAAAAAAAAAA", request()]]));
    shelf.heard(request({ state: "done" }), AT);
    shelf.heard(request({ requestId: "CCCCCCCCCCCCCCCC", state: "declined" }), AT);
    expect(shelf.list(AT + 1000).map((c) => [c.request.requestId, c.request.state])).toEqual([["AAAAAAAAAAAAAAAA", "done"]]);
    expect(shelf.nextLeaving()).toBe(AT + RECEIPT_MS);
    expect(shelf.list(AT + RECEIPT_MS)).toEqual([]);
  });

  test("a request the chat's list misses stays open until your Sylo says it closed (or its time passes), and a failed check is said on the card until the next try", () => {
    const shelf = new VaultRequestShelf(new Map([["AAAAAAAAAAAAAAAA", request()]]));
    shelf.failed("AAAAAAAAAAAAAAAA", "Couldn’t check that it’s you. Try again.");
    expect(shelf.list(AT)[0]?.problem).toBe("Couldn’t check that it’s you. Try again.");
    shelf.failed("AAAAAAAAAAAAAAAA", undefined);
    expect(shelf.list(AT)[0]?.problem).toBeUndefined();
    // a list that blinks (a connection starting over) is no ending: no "stopped asking" that then comes back
    expect(shelf.sync(new Map(), AT)).toBe(false);
    expect(shelf.list(AT)[0]?.request.state).toBe("open");
    // your Sylo's word ends it
    shelf.heard({ ...request(), state: "closed" }, AT);
    expect(shelf.list(AT)[0]?.request.state).toBe("closed");
  });
});

describe("a request that opens its form by itself", () => {
  const blank = request({ ask: { what: "login", op: "add" } });
  const card = request({ ask: { what: "card", op: "add" } });
  const level = request({ ask: { what: "autonomy", level: "conservative" } as VaultRequestFrame["ask"] });
  const justAsked = (more: Partial<VaultRequestFrame> = {}) => request({ expires: AT + VAULT_REQUEST_WAIT_MS - 2000, ...more });

  test("a login or a card just asked for, with the app in front, opens at once", () => {
    expect(autoOpens(justAsked({ ask: blank.ask }), AT, true)).toBe(true);
    expect(autoOpens(justAsked({ ask: card.ask }), AT, true)).toBe(true);
    expect(autoOpens(justAsked(), AT, true)).toBe(true);
  });

  test("not with the app behind, not for an old request, not for a level, not once it ended", () => {
    expect(autoOpens(justAsked(), AT, false)).toBe(false);
    expect(autoOpens(justAsked(), AT + JUST_ASKED_MS + 1000, true)).toBe(false);
    expect(autoOpens(justAsked({ ask: level.ask }), AT, true)).toBe(false);
    expect(autoOpens(justAsked({ state: "done" }), AT, true)).toBe(false);
  });

  test("rule 821: a device that can't confirm opens nothing, one that doesn't know yet probes first, one that can opens", () => {
    expect(autoOpenStep(justAsked(), AT, true, false)).toBe("wait");
    expect(autoOpenStep(justAsked(), AT, true, undefined)).toBe("probe");
    expect(autoOpenStep(justAsked(), AT, true, true)).toBe("open");
  });

  test("a request that doesn't open by itself waits, whatever the device can confirm", () => {
    for (const confirms of [true, false, undefined]) {
      expect(autoOpenStep(justAsked(), AT, false, confirms)).toBe("wait");
      expect(autoOpenStep(justAsked({ ask: level.ask }), AT, true, confirms)).toBe("wait");
      expect(autoOpenStep(justAsked({ state: "done" }), AT, true, confirms)).toBe("wait");
    }
  });

  test("a login asked for with no site reads as a plain 'save a login'", () => {
    const a = ask(blank);
    expect(a.title).toBe("Maple wants to save a login");
    expect(a.rows ?? []).toEqual([]);
  });

  describe("a request for the person's details", () => {
    const details = (fields: Extract<VaultRequestFrame["ask"], { what: "details" }>["fields"]) => request({ ask: { what: "details", fields } });

    test("travel details are named as such, with one row listing what is asked", () => {
      const a = ask(details(["name", "dob", "ktn"]));
      expect(a.title).toBe("Maple needs your travel details");
      expect(a.rows).toEqual([{ label: "Needs", value: "Legal name, Date of birth, Known Traveler Number" }]);
      expect(a.reason).toBe("You fill these in yourself. They are saved in your Personal Info.");
      expect(a.answers?.commit).toBe("Fill in");
      expect(a.answers?.act).toBe("Open the form to fill in your details");
      expect(a.receipts.done.text).toBe("Saved your details.");
    });

    test("each of gender, ktn, redress and passport makes it travel; the rest alone does not", () => {
      for (const field of ["gender", "ktn", "redress", "passport"] as const)
        expect(ask(details(["name", field])).title).toBe("Maple needs your travel details");
      expect(ask(details(["name", "dob", "phone", "email", "address"])).title).toBe("Maple needs your details");
    });

    test("asks for no value and says nothing of the Vault or of a model reading them", () => {
      const a = ask(details(["name", "passport"]));
      expect(`${a.title} ${a.reason} ${a.label}`).not.toMatch(/agent|assistant|bot|model/i);
      expect(a.rows).toHaveLength(1);
    });

    test("opens on the first try, and ends in the same receipts as any request", () => {
      const open = details(["ktn"]);
      expect(vaultOutcome(open, undefined)).toBeNull();
      expect(ask({ ...open, state: "declined" }).outcome).toBe("declined");
      expect(ask({ ...open, state: "done" }, { answered: "done" }).outcome).toBe("done");
      expect(autoOpens({ ...open, expires: AT + VAULT_REQUEST_WAIT_MS }, AT, true)).toBe(true);
    });
  });
});
