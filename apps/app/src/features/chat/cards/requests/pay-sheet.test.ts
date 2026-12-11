// The pay sheet's decisions (pay-sheet.ts): which card pays and whether the person chooses, when Pay can be pressed, the code that lives only in the
// sheet's hand, what the sheet shows as a payment moves on, and the words each way it ends in.
import { beforeEach, describe, expect, it } from "vitest";

import type { BrowserTask } from "../../../../core/browser/tasks";
import type { PayCard, PayPhase } from "../../../../core/vault/pay-core";
import type { RequestAnswer, VaultCard } from "../../../../mock/cards/types";
import { browserTaskRows, payAnswer } from "../../browser/live/items";
import { payPlacer } from "../../browser/live/pays";
import {
  BUSY_LIMIT_MS,
  backCloses,
  canDismiss,
  choiceOf,
  cleanCode,
  closesItself,
  codeReady,
  EMPTY,
  isBusy,
  KEYBOARD_CEILING_MS,
  keyboardPlan,
  LINK_AWAY_LINE,
  leave,
  outcomeOf,
  PAID_FADE_MS,
  PAID_SHOWN_MS,
  PRESENT_EVERY_MS,
  paidClosePlan,
  payable,
  payReady,
  paySheet,
  press,
  raiseAgain,
  repeatLine,
  type SheetEnv,
  settle,
  typed,
  usePaySheet,
  wantsSheet,
  watchBusy,
  watchPresented,
  words,
} from "./pay-sheet";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

const AT = Date.UTC(2026, 10, 1, 12, 0, 0);

const visa: VaultCard = { id: "card-1", brand: "Visa", last4: "4242", expires: "08/31", nickname: "Travel" };
const mastercard: VaultCard = { id: "card-2", brand: "Mastercard", last4: "5100", expires: "03/30", nickname: "Work" };

const pay = (change: Partial<PayCard> = {}): PayCard => ({
  requestId: "pay-1",
  runId: "run-1",
  phase: "open",
  site: "shop.example.com",
  merchant: "example.com",
  amount: 4599,
  amountFrom: "processor",
  currency: "USD",
  expires: AT + 600_000,
  cards: [{ id: "card-1", brand: "visa", last4: "4242", month: 8, year: 2031, name: "Ana Lopez", title: "Travel", at: AT }],
  asked: 1,
  link: "up",
  ...change,
});

const FRONT: SheetEnv = { active: true, keyboard: "settled" };

beforeEach(() => usePaySheet.setState({ deferred: [], shown: undefined, up: undefined }));

describe("which card pays", () => {
  it("is the only card, with no step of its own to choose it", () => {
    const choice = choiceOf([visa], undefined);
    expect(choice).toEqual({ step: "one", card: visa });
    // a stale choice from an earlier request changes nothing
    expect(choiceOf([visa], "card-9")).toEqual({ step: "one", card: visa });
  });

  it("is a choice between two or more cards, none chosen at first", () => {
    expect(choiceOf([visa, mastercard], undefined)).toEqual({ step: "pick", cards: [visa, mastercard] });
    expect(choiceOf([visa, mastercard], "card-2")).toEqual({ step: "pick", cards: [visa, mastercard], chosen: mastercard });
    expect(choiceOf([visa, mastercard], "gone")).toEqual({ step: "pick", cards: [visa, mastercard] });
  });

  it("is nothing when the store offers none", () => {
    expect(choiceOf([], undefined)).toEqual({ step: "none" });
  });
});

describe("the security code", () => {
  it("takes digits only, at most four", () => {
    expect(cleanCode("1a2 3-4 5")).toBe("1234");
    expect(typed(EMPTY, "12ab")).toEqual({ code: "12" });
  });

  it("is ready at 3 or 4 digits, and not before", () => {
    expect(["", "1", "12"].map(codeReady)).toEqual([false, false, false]);
    expect(["123", "1234"].map(codeReady)).toEqual([true, true]);
  });

  it("keeps Pay down until a card is chosen and 3 or 4 digits are typed", () => {
    const one = choiceOf([visa], undefined);
    expect(payReady(one, typed(EMPTY, "12"))).toBe(false);
    expect(payReady(one, typed(EMPTY, "123"))).toBe(true);
    const two = choiceOf([visa, mastercard], undefined);
    expect(payReady(two, typed(EMPTY, "123"))).toBe(false);
    expect(payReady(choiceOf([visa, mastercard], "card-2"), typed(EMPTY, "1234"))).toBe(true);
    expect(payReady(choiceOf([], undefined), typed(EMPTY, "123"))).toBe(false);
  });

  it("goes on once at Pay, with the card that pays, and the entry is empty in the same press", () => {
    const sent: [string, string][] = [];
    const entry = typed(EMPTY, "9876");
    const after = press(choiceOf([visa], undefined), entry, (card, code) => sent.push([card, code]));
    expect(sent).toEqual([["card-1", "9876"]]);
    expect(after).toEqual({ code: "" });
    // a second press has nothing to hand on
    press(choiceOf([visa], undefined), after, (card, code) => sent.push([card, code]));
    expect(sent).toHaveLength(1);
  });

  it("pays with the card chosen among several", () => {
    const sent: [string, string][] = [];
    press(choiceOf([visa, mastercard], "card-2"), typed(EMPTY, "123"), (card, code) => sent.push([card, code]));
    expect(sent).toEqual([["card-2", "123"]]);
  });

  it("goes nowhere before it is ready, and the entry stays as typed", () => {
    const sent: string[] = [];
    const entry = typed(EMPTY, "12");
    expect(press(choiceOf([visa], undefined), entry, (_card, code) => sent.push(code))).toBe(entry);
    expect(press(choiceOf([visa, mastercard], undefined), typed(EMPTY, "123"), (_card, code) => sent.push(code))).toEqual({ code: "123" });
    expect(sent).toEqual([]);
  });

  it("is empty when the sheet closes or the app leaves the foreground", () => {
    expect(leave()).toEqual({ code: "" });
    expect(leave()).toBe(EMPTY);
  });

  it("is in no state that outlives the sheet: not the sheet's memory, the chat's rows or a source that stores", () => {
    const code = "7391";
    const entry = typed(EMPTY, code);
    paySheet.review("pay-1");
    press(choiceOf([visa], undefined), entry, () => undefined);
    const task: BrowserTask = { runId: "run-1", title: "Buying", startedAt: AT, state: "running", visits: [], labels: [], asks: [] };
    const placed = payPlacer(() => AT + 1).place([pay()], [task], { "pay-1": "card-1" });
    const rows = browserTaskRows([task], null, undefined, placed);
    expect(JSON.stringify([usePaySheet.getState(), rows, payAnswer(pay({ phase: "paid", picked: "card-1" }), AT)])).not.toContain(code);
    // and no code is typed into a string any of them could carry: the sheet's modules touch no storage, log or chat record
    for (const file of ["PaySheet.tsx", "pay-sheet.ts", "PayRowCard.tsx"]) {
      const source = fs.readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      expect(source, file).not.toMatch(/console\.|mmkv|AsyncStorage|SecureStore|localStorage|sessionStorage|useChat\b|persist\(/);
    }
    // the one thing the sheet logs is the content-free timing line (rule 1001): its event, ids, counts and milliseconds, never what was typed
    const sheet = fs.readFileSync(new URL("./PaySheet.tsx", import.meta.url), "utf8");
    const logged = sheet.match(/sheetLog\([^;]*;/g) ?? [];
    expect(logged.length).toBeGreaterThan(0);
    for (const call of logged) {
      expect(call).toMatch(/^sheetLog\(\{\s*step: /);
      expect(call).not.toMatch(/entry|code|digits|cvc|number/i);
    }
  });
});

describe("what the sheet shows", () => {
  const deferred = (...ids: [string, number][]) => ids.map(([requestId, asked]) => ({ requestId, asked }));

  it("opens for a payment waiting on the person with a card to pay with", () => {
    expect(wantsSheet([pay()], [], undefined, FRONT)).toEqual({ request: pay(), view: "ask" });
  });

  it("does not open for a payment this phone can't pay with a card, or that has no card", () => {
    expect(payable(pay({ withheld: "stopped", cards: [] }))).toBe(false);
    expect(wantsSheet([pay({ withheld: "no_cards", cards: [] })], [], undefined, FRONT)).toBeUndefined();
    expect(wantsSheet([pay({ cards: [] })], [], undefined, FRONT)).toBeUndefined();
  });

  it("stays put when the person swiped it down, and comes back when the row asks for it", () => {
    paySheet.defer("pay-1", 1);
    expect(wantsSheet([pay()], usePaySheet.getState().deferred, undefined, FRONT)).toBeUndefined();
    paySheet.review("pay-1");
    const { deferred: now, shown } = usePaySheet.getState();
    expect(shown).toBe("pay-1");
    expect(now).toEqual([]);
    expect(wantsSheet([pay()], now, shown, FRONT)).toEqual({ request: pay(), view: "ask" });
  });

  // pay-diag-7, defect 1: a put-away request never came back, though the task asked again at the same checkout (k2).
  it("comes back by itself when the server's count of asks moves past the one the person put it away at", () => {
    paySheet.defer("pay-1", 1);
    const held = usePaySheet.getState().deferred;
    expect(held).toEqual([{ requestId: "pay-1", asked: 1 }]);
    expect(wantsSheet([pay({ asked: 1 })], held, undefined, FRONT)).toBeUndefined();
    expect(wantsSheet([pay({ asked: 2 })], held, undefined, FRONT)?.request.requestId).toBe("pay-1");
    // put away again at the new count, it stays away until the next one
    paySheet.defer("pay-1", 2);
    expect(wantsSheet([pay({ asked: 2 })], usePaySheet.getState().deferred, undefined, FRONT)).toBeUndefined();
    expect(wantsSheet([pay({ asked: 3 })], usePaySheet.getState().deferred, undefined, FRONT)?.request.requestId).toBe("pay-1");
  });

  it("opens the next waiting payment when the first is put away", () => {
    const next = pay({ requestId: "pay-2" });
    expect(wantsSheet([pay(), next], deferred(["pay-1", 1]), undefined, FRONT)?.request.requestId).toBe("pay-2");
  });

  it("stays on a payment being made, busy, until it is decided", () => {
    for (const phase of ["checking", "sent", "approved", "paying"] as const) {
      expect(isBusy(phase)).toBe(true);
      expect(wantsSheet([pay({ phase })], [], "pay-1", FRONT)).toEqual({ request: pay({ phase }), view: "ask" });
    }
    expect(isBusy("open")).toBe(false);
  });

  it("turns into how the payment ended when it ends with the sheet open, for every way it ends", () => {
    const ended: PayPhase[] = ["paid", "submitted", "refused", "handed", "failed", "declined", "taken", "ended", "expired", "stopped", "elsewhere", "gone"];
    for (const phase of ended) {
      expect(wantsSheet([pay({ phase, cards: [] })], [], "pay-1", FRONT), phase).toEqual({ request: pay({ phase, cards: [] }), view: "end" });
      // and closes for good once the person has said Done
      expect(wantsSheet([pay({ phase, cards: [] })], deferred(["pay-1", 1]), "pay-1", FRONT), phase).toBeUndefined();
    }
  });

  it("opens nothing for a payment that ended without the sheet ever being on it", () => {
    expect(wantsSheet([pay({ phase: "paid", cards: [] })], [], undefined, FRONT)).toBeUndefined();
    expect(wantsSheet([pay({ phase: "expired", cards: [] })], [], undefined, FRONT)).toBeUndefined();
  });

  it("closes when this device lets go of the payment", () => {
    expect(wantsSheet([], [], "pay-1", FRONT)).toBeUndefined();
  });

  it("forgets the payments put away that this device no longer holds", () => {
    paySheet.defer("old", 1);
    paySheet.defer("pay-1", 1);
    paySheet.keep(new Set(["pay-1"]));
    expect(usePaySheet.getState().deferred).toEqual([{ requestId: "pay-1", asked: 1 }]);
  });

  // The sheet is derived from the request on every change: the app being in front and the keyboard settled are inputs, not one-shot events.
  it("waits for the app to be in front and the keyboard to be down before it asks for a new sheet, and asks again as each changes", () => {
    expect(wantsSheet([pay()], [], undefined, { active: false, keyboard: "settled" })).toBeUndefined();
    expect(wantsSheet([pay()], [], undefined, { active: true, keyboard: "moving" })).toBeUndefined();
    expect(wantsSheet([pay()], [], undefined, { active: false, keyboard: "moving" })).toBeUndefined();
    expect(wantsSheet([pay()], [], undefined, FRONT)?.request.requestId).toBe("pay-1");
    // a sheet already on show is never taken down by the environment: a fingerprint prompt makes the app inactive for a moment
    expect(wantsSheet([pay({ phase: "checking" })], [], "pay-1", { active: false, keyboard: "moving" })?.request.requestId).toBe("pay-1");
  });

  it("asks for the link being away to be shown, and keeps Pay down while it is", () => {
    const choice = choiceOf(visa ? [visa] : [], undefined);
    expect(payReady(choice, typed(EMPTY, "123"), "up")).toBe(true);
    expect(payReady(choice, typed(EMPTY, "123"), "away")).toBe(false);
    expect(LINK_AWAY_LINE()).toMatch(/Chrome/);
    expect(LINK_AWAY_LINE()).not.toMatch(/agent|assistant|bot|—/i);
    // the sheet stays up for a request whose link went away while it was on show
    expect(wantsSheet([pay({ link: "away" })], [], "pay-1", FRONT)?.request.link).toBe("away");
  });
});

describe("the words a payment ends in", () => {
  const spoken = words({ site: "shop.example.com", amount: "$45.99", card: "Visa ···· 4242" });
  const answer = (change: Partial<PayCard>): RequestAnswer | undefined => payAnswer(pay(change), AT);

  it("says plainly that nothing was paid wherever nothing was", () => {
    for (const phase of ["declined", "expired", "stopped", "ended", "gone", "handed", "taken"] as const) {
      const how = outcomeOf(answer({ phase }));
      expect(how, phase).not.toBeNull();
      expect(spoken[how ?? "ended"].text, phase).toMatch(/Nothing was paid/);
    }
  });

  it("names the amount and the card when it paid, and that the code was erased", () => {
    expect(outcomeOf(answer({ phase: "paid" }))).toBe("done");
    expect(outcomeOf(payAnswer(pay({ phase: "paid" }), AT, "card-1"))).toBe("done");
    expect(spoken.done.text).toBe("Paid $45.99 with Visa ···· 4242. Your code was erased.");
    expect(words({ site: "shop.example.com", amount: "$45.99" }).done.text).toBe("Paid $45.99. Your code was erased.");
  });

  it("is null while the payment waits or is being made", () => {
    expect(outcomeOf(answer({ phase: "open" }))).toBeNull();
    expect(outcomeOf(answer({ phase: "paying" }))).toBeNull();
  });

  it("reads the way a payment that did not simply pay ended", () => {
    expect(outcomeOf(answer({ phase: "failed" }))).toBe("failed");
    expect(outcomeOf(answer({ phase: "refused" }))).toBe("refused");
    expect(outcomeOf(answer({ phase: "submitted", amountFrom: "page" }))).toBe("submitted");
    expect(outcomeOf(answer({ phase: "elsewhere" }))).toBe("elsewhere");
  });

  it("uses no em dash and none of the words the product never calls itself", () => {
    for (const each of Object.values(spoken)) expect(each.text).not.toMatch(/—|\b(agent|assistant|bot)\b/i);
  });
});

describe("a payment being made does not hold the sheet for ever", () => {
  /** A timer by hand: `fire` runs what was set for `ms` when it has not been cancelled. */
  const clock = () => {
    const set: { ms: number; run: () => void; live: boolean }[] = [];
    return {
      later: (ms: number, run: () => void) => {
        const timer = { ms, run, live: true };
        set.push(timer);
        return () => {
          timer.live = false;
        };
      },
      set,
      fire: () => {
        for (const timer of set) if (timer.live) timer.run();
      },
    };
  };

  it("keeps the sheet while the payment is being made, and lets it go once that has taken the limit", () => {
    expect(canDismiss(true, false)).toBe(false);
    expect(canDismiss(true, true)).toBe(true);
    expect(canDismiss(false, false)).toBe(true);
  });

  it("calls the payment stuck once, after the limit, and only while it is being made", () => {
    const stuck: string[] = [];
    const time = clock();
    watchBusy(true, () => stuck.push("stuck"), time.later);
    expect(time.set.map((each) => each.ms)).toEqual([BUSY_LIMIT_MS]);
    time.fire();
    expect(stuck).toEqual(["stuck"]);
    watchBusy(false, () => stuck.push("never"), time.later);
    expect(time.set).toHaveLength(1);
  });

  it("starts no clock when the payment moves on first", () => {
    const stuck: string[] = [];
    const time = clock();
    watchBusy(true, () => stuck.push("stuck"), time.later)();
    time.fire();
    expect(stuck).toEqual([]);
  });

  it("bounds the wait to a minute or two, never open-ended", () => {
    expect(BUSY_LIMIT_MS).toBeGreaterThanOrEqual(30_000);
    expect(BUSY_LIMIT_MS).toBeLessThanOrEqual(120_000);
  });
});

describe("the typed code when the sheet moves on", () => {
  it("is gone when the view turns to how the payment ended, and kept while it asks", () => {
    const entry = typed(EMPTY, "4321");
    expect(settle("ask", entry)).toBe(entry);
    expect(settle("end", entry)).toBe(EMPTY);
    expect(JSON.stringify(settle("end", entry))).not.toContain("4321");
  });
});

describe("the sheet once the payment is paid", () => {
  // The chat already shows its own Paid card, so the sheet shows "Paid" briefly and goes by itself; every other ending keeps its Done, because
  // the person has to read that nothing was paid.
  it("closes by itself after a short moment, only when the payment paid", () => {
    expect(closesItself("paid")).toBe(PAID_SHOWN_MS);
    const others: readonly PayPhase[] = [
      "open",
      "checking",
      "sent",
      "approved",
      "paying",
      "submitted",
      "refused",
      "handed",
      "failed",
      "declined",
      "taken",
      "ended",
      "expired",
      "stopped",
      "elsewhere",
      "gone",
    ];
    for (const phase of others) {
      expect(closesItself(phase)).toBeUndefined();
    }
  });

  it("holds Paid long enough to read and not long enough to be in the way", () => {
    expect(PAID_SHOWN_MS).toBeGreaterThanOrEqual(900);
    expect(PAID_SHOWN_MS).toBeLessThanOrEqual(2000);
  });

  // pay-diag-7, defect 2: "Paid" stayed 2.2 to 4.4 s because its close was a JS timer and a re-render in the busiest second of the reply stream. The close is
  // one sequence on the UI thread, started in the same commit that draws "Paid".
  it("plans the close as one sequence of 1200 ms then a 150 ms fade, only for a payment that paid", () => {
    expect(paidClosePlan("paid")).toEqual({ delay: 1200, fade: 150 });
    expect(PAID_FADE_MS).toBe(150);
    const plan = paidClosePlan("paid");
    // (what the person sees is this plus the screen's own lag, about 1.5 s: owner-pay-7 measured 1.6 to 2.4 s from 1650)
    expect((plan?.delay ?? 0) + (plan?.fade ?? 0)).toBe(1350);
    expect(paidClosePlan("submitted")).toBeUndefined();
    expect(paidClosePlan("open")).toBeUndefined();
  });

  it("is wired into the sheet's ending view on the UI thread: the sheet hands the sequence to its Modal, and no JS timer is in its path", () => {
    const sheet = fs.readFileSync(new URL("./PaySheet.tsx", import.meta.url), "utf8");
    expect(sheet).toMatch(/paidClosePlan\(/);
    expect(sheet).toMatch(/closeIn=\{/);
    const detail = fs.readFileSync(new URL("../../../../ui/DetailSheet.tsx", import.meta.url), "utf8");
    expect(detail).toMatch(/withDelay\(/);
    expect(detail).toMatch(/scheduleOnRN\(/);
    // the end view's close is not a setTimeout any more
    const ending = sheet.slice(sheet.indexOf("paidClosePlan("), sheet.indexOf("const submit"));
    expect(ending).not.toMatch(/setTimeout\(/);
    expect(sheet).not.toMatch(/closesItself\(/);
  });
});

// owner-pay-5, defect 3 and pay-diag-7, defect 1: a purchase waiting on the person showed its card in the chat and no sheet for 100 s (the person was typing,
// the keyboard up). A sheet that should be up is asked for for as long as it should be: no cap on tries, and every change of what it depends on asks again.
describe("a payment waiting on the person always comes up", () => {
  const repeating = () => {
    const pending: { ms: number; run: () => void }[] = [];
    return {
      pending,
      every: (ms: number, run: () => void) => {
        const timer = { ms, run };
        pending.push(timer);
        return () => void pending.splice(pending.indexOf(timer), 1);
      },
    };
  };

  it("asks again every moment for as long as the sheet that should be up has not said it is, with no cap on tries", () => {
    const t = repeating();
    const late: number[] = [];
    watchPresented((n) => late.push(n), t.every);
    expect(t.pending.map((each) => each.ms)).toEqual([PRESENT_EVERY_MS]);
    for (let at = 0; at < 25; at += 1) {
      t.pending[0]?.run();
    }
    expect(late).toHaveLength(25);
    expect(late.at(-1)).toBe(25);
    expect(raiseAgain(false, true)).toBe(true);
    // one that said it is on screen, or that should not be up, is left alone
    expect(raiseAgain(true, true)).toBe(false);
    expect(raiseAgain(false, false)).toBe(false);
  });

  it("ends the watch when the sheet came up or went", () => {
    const t = repeating();
    const cancel = watchPresented(() => undefined, t.every);
    cancel();
    expect(t.pending).toEqual([]);
  });

  it("remembers which payment's sheet is on screen, and forgets it when the sheet goes", () => {
    paySheet.presented("pay-1");
    expect(usePaySheet.getState().up).toBe("pay-1");
    paySheet.presented("pay-2");
    expect(usePaySheet.getState().up).toBe("pay-2");
    paySheet.hidden("pay-1");
    expect(usePaySheet.getState().up).toBe("pay-2");
    paySheet.hidden("pay-2");
    expect(usePaySheet.getState().up).toBeUndefined();
  });

  // pay-diag-7: the sheet slid up under a typing finger and the next tap, on its backdrop, put the request away for good. pay-fix-8: the Back key did the same
  // (owner-pay-7: a stray Back put a live request away and only "Review and pay" brought it back).
  it("is put away by a deliberate gesture only: a touch on the backdrop and the Back key do nothing to a payment that waits", () => {
    expect(backCloses("ask")).toBe(false);
    expect(backCloses("end")).toBe(true);
    // (the web's Escape is nobody's mistaken key: it closes the sheet as it always did)
    expect(backCloses("ask", true)).toBe(true);
    const wired = fs.readFileSync(new URL("./PaySheet.tsx", import.meta.url), "utf8");
    expect(wired).toMatch(/backCloses\(showing\.view, Platform\.OS === "web"\)/);
    expect(wired).not.toMatch(/backDismisses|strayDismissal/);
    const sheet = wired;
    expect(sheet).toMatch(/backdropDismisses=\{false\}/);
    const detail = fs.readFileSync(new URL("../../../../ui/DetailSheet.tsx", import.meta.url), "utf8");
    expect(detail).toMatch(/backdropDismisses = true/);
    expect(detail).toMatch(/onPress=\{backdropDismisses \? onDismiss : undefined\}/);
    expect(detail).toMatch(/onRequestClose=\{onBack \?\? onDismiss\}/);
  });

  // Keyboard first: the sheet never opens over a moving IME, so the Modal reads a settled keyboard height.
  it("dismisses a keyboard that is up before the sheet opens, waits for it to hide, and never longer than the ceiling", () => {
    expect(keyboardPlan(true, true)).toEqual({ dismiss: true, ceilingMs: KEYBOARD_CEILING_MS });
    expect(KEYBOARD_CEILING_MS).toBe(400);
    expect(keyboardPlan(false, true)).toEqual({ dismiss: false, ceilingMs: undefined });
    expect(keyboardPlan(true, false)).toEqual({ dismiss: false, ceilingMs: undefined });
  });

  // pay-fix-8: the timing of the sheet is read from the client log, hop by hop: the request reaching the phone, the sheet wanted, the keyboard let go, the Modal on screen,
  // and "Paid" as the UI thread saw it.
  it("logs each hop of the sheet's timing, and how long Paid really stood by the UI thread's clock", () => {
    const source = fs.readFileSync(new URL("./PaySheet.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/step: "kb_dismiss"/);
    expect(source).toMatch(/step: "kb_settled"/);
    expect(source).toMatch(/recv_ms: paySheetClock\.since\(wantingId\)/);
    expect(source).toMatch(/native_ms:/);
    expect(source).toMatch(/ui_ms:/);
    expect(source).toMatch(/onFading=/);
    const core = fs.readFileSync(new URL("../../../../core/vault/pay-core.ts", import.meta.url), "utf8");
    expect(core).toMatch(/step: "received"/);
    const detail = fs.readFileSync(new URL("../../../../ui/DetailSheet.tsx", import.meta.url), "utf8");
    expect(detail).toMatch(/scheduleOnRN\(finish, Date\.now\(\)\)/);
    expect(detail).toMatch(/scheduleOnRN\(began, Date\.now\(\)\)/);
  });

  it("is wired in: the host re-asks on the app coming forward, the keyboard hiding and a steady interval, and the sheet says when it is on screen and when it went", () => {
    const source = fs.readFileSync(new URL("./PaySheet.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/watchPresented\(/);
    expect(source).toMatch(/wantsSheet\(/);
    expect(source).toMatch(/keyboardDidHide/);
    expect(source).toMatch(/Keyboard\.dismiss\(\)/);
    expect(source).toMatch(/AppState\.addEventListener/);
    expect(source).toMatch(/onShow=\{onShow\}/);
    expect(source).toMatch(/paySheet\.hidden\(/);
    expect(source).not.toMatch(/PRESENT_TRIES/);
    expect(fs.readFileSync(new URL("../../../../ui/DetailSheet.tsx", import.meta.url), "utf8")).toMatch(/onShow=\{onShow\}/);
  });

  // The client log is the next round's timing oracle: content-free lines for the sheet's whole life.
  it("writes a content-free pay.sheet line for the sheet's life: wanted, shown, deferred, undeferred, closed", () => {
    const source = fs.readFileSync(new URL("./PaySheet.tsx", import.meta.url), "utf8") + fs.readFileSync(new URL("./pay-sheet.ts", import.meta.url), "utf8");
    for (const step of ["wanted", "shown", "deferred", "undeferred", "closed", "paid_close"]) {
      expect(source, step).toContain(`"${step}"`);
    }
    expect(source).toMatch(/sheetLog\(\{/);
    const log = fs.readFileSync(new URL("../../../../core/diagnostics/app-log.ts", import.meta.url), "utf8");
    expect(log).toMatch(/"pay\.sheet": "info"/);
  });
});

// owner-pay-5, D5: "Paid" stayed up 2.4 to 4.6 s for a 1.5 s note: the clock started once the reader had been asked about, across the bridge. Now the close is on the
// UI thread from the commit that draws "Paid", and a reader that is on takes it back by holding it.
describe("the Paid clock", () => {
  it("starts with the words on screen, and the reader's answer only holds it", () => {
    const source = fs.readFileSync(new URL("./PaySheet.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/closeIn=\{paidClose\}/);
    expect(source).toMatch(/holdClose=\{reading\}/);
    expect(source).toMatch(/isScreenReaderEnabled/);
    const detail = fs.readFileSync(new URL("../../../../ui/DetailSheet.tsx", import.meta.url), "utf8");
    expect(detail).toMatch(/cancelAnimation\(/);
  });
});

// owner-pay-8: the same purchase asked for again. The server holds a repeat back unless the person asked for another; when one is asked for, it marks the request,
// and the sheet and the row in the chat say it is a second payment, and when the first was.
describe("a second payment for a purchase already paid", () => {
  const FIRST = new Date(2026, 10, 3, 10, 49).getTime();
  const LATER = new Date(2026, 10, 3, 11, 20).getTime();

  it("says when the first one was and that this is a second payment", () => {
    expect(repeatLine(pay({ repeat: FIRST }), LATER, "en-US")).toBe("You ordered this at 10:49 AM. This is a second payment.");
  });

  it("says yesterday for a purchase of the day before", () => {
    const tomorrow = new Date(2026, 10, 4, 9, 0).getTime();
    expect(repeatLine(pay({ repeat: FIRST }), tomorrow, "en-US")).toBe("You ordered this yesterday at 10:49 AM. This is a second payment.");
  });

  it("says nothing for a payment that repeats none", () => {
    expect(repeatLine(pay(), LATER, "en-US")).toBeUndefined();
  });

  it("uses no em dash and none of the words the product never calls itself", () => {
    const line = repeatLine(pay({ repeat: FIRST }), LATER, "en-US") ?? "";
    expect(line).not.toMatch(/\u2014|\bagent\b|\bassistant\b|\bbot\b/i);
  });

  it("is shown on the sheet and on the row in the chat, from the one line", () => {
    for (const file of ["./PaySheet.tsx", "./PayRowCard.tsx"]) {
      expect(fs.readFileSync(new URL(file, import.meta.url), "utf8")).toMatch(/source\.repeat \? <Note[^>]*text=\{source\.repeat\}/);
    }
  });
});
