// The lab Heads-up's decisions: silence with nothing new, ranking and the cap of three, the push rule, "Not now" (which never mutes a sender) and the words.
import { describe, expect, test } from "vitest";
import {
  afterQuiet,
  afterReplies,
  afterSend,
  type Candidate,
  EMPTY_HEADS_UP,
  hasDelta,
  headsUpText,
  held,
  itemsOf,
  pushes,
  qualifies,
  rank,
  saidOf,
  select,
} from "./heads-up.ts";
import { headsUpWords } from "./proactive-words.ts";

const NOW = Date.parse("2026-11-16T14:00:00Z");
const H = 60 * 60_000;

const item = (over: Partial<Candidate> = {}): Candidate => ({
  id: "m1",
  kind: "waiting",
  source: "email",
  title: "Maya needs a yes for Saturday",
  decision: false,
  act: "draft",
  facts: ["sat"],
  ...over,
});

describe("whether a run happens", () => {
  test("nothing new means no run: no mail, no event, nothing due, nothing waiting", () => {
    expect(hasDelta({ mail: 0, events: 0, due: 0 })).toBe(false);
  });
  test("any one new thing, or an item left waiting, or a probe that could not answer, is a run", () => {
    expect(hasDelta({ mail: 1, events: 0, due: 0 })).toBe(true);
    expect(hasDelta({ mail: 0, events: 1, due: 0 })).toBe(true);
    expect(hasDelta({ mail: 0, events: 0, due: 1 })).toBe(true);
    expect(hasDelta({ mail: 0, events: 0, due: 0 }, [item()])).toBe(true);
    expect(hasDelta(undefined)).toBe(true);
  });
});

describe("what counts as an item", () => {
  test("time-bound within 48 h, or in need of a decision", () => {
    expect(qualifies(item({ when: NOW + 5 * H }), NOW)).toBe(true);
    expect(qualifies(item({ when: NOW + 60 * H }), NOW)).toBe(false);
    expect(qualifies(item({ decision: true }), NOW)).toBe(true);
    expect(qualifies(item(), NOW)).toBe(false);
  });
});

describe("ranking and the cap of three", () => {
  const four = [
    item({ id: "a", when: NOW + 9 * H }),
    item({ id: "b", when: NOW + 2 * H, kind: "calendar" }),
    item({ id: "c", when: NOW + 2 * H, kind: "bill" }),
    item({ id: "d" }),
  ];
  test("soonest deadline first, then by kind, an item with no time last", () => {
    expect(rank(four).map((each) => each.id)).toEqual(["c", "b", "a", "d"]);
  });
  test("three are shown and the rest wait, none twice", () => {
    const { shown, rest } = select([...four, item({ id: "a" })]);
    expect(shown.map((each) => each.id)).toEqual(["c", "b", "a"]);
    expect(rest.map((each) => each.id)).toEqual(["d"]);
  });
});

describe("no day's cap and the fold", () => {
  test("every heads-up reaches the chat, however many came before in the day, and the rest wait in pending", () => {
    let state = EMPTY_HEADS_UP;
    const words = headsUpWords("en");
    for (let n = 0; n < 6; n += 1) {
      state = afterSend(state, NOW + n * 2 * H, n + 1, [item({ id: `s${n}` })], [], false, words);
    }
    expect(state.sent).toHaveLength(6);
    state = afterQuiet(state, NOW + 13 * H, [item({ id: "late" })]);
    expect(state.pending.map((each) => each.id)).toEqual(["late"]);
    expect(hasDelta({ mail: 0, events: 0, due: 0 }, state.pending)).toBe(true);
  });
});

describe("the push rule", () => {
  test("pushes when the lead is due within 3 h or needs an answer today; otherwise lands quietly", () => {
    expect(pushes(item({ when: NOW + 2 * H }), NOW)).toBe(true);
    expect(pushes(item({ when: NOW + 6 * H }), NOW)).toBe(false);
    expect(pushes(item({ decision: true }), NOW)).toBe(true);
    expect(pushes(item(), NOW)).toBe(false);
    expect(pushes(undefined, NOW)).toBe(false);
  });
  test("no number of pushes earlier in the day stops the next one", () => {
    expect(pushes(item({ when: NOW + H }), NOW)).toBe(true);
  });
});

describe("Not now", () => {
  const words = headsUpWords("en");
  const shown = (id: string) => item({ id, sender: "telnyx@example.com", facts: ["$40"] });
  test("the item does not come back unless something about it changes", () => {
    let state = afterSend(EMPTY_HEADS_UP, NOW, 7, [shown("t1")], [], false, words);
    state = afterReplies(state, ["something else"]);
    expect(held(state, shown("t1"))).toBe(false);
    state = afterReplies(state, [words.laterSent("Maya needs a yes for Saturday")]);
    expect(held(state, shown("t1"))).toBe(true);
    expect(held(state, { ...shown("t1"), facts: ["$40", "final notice"] })).toBe(false);
  });
  test("no number of Not nows for one sender mutes the sender: only the item it let go stays gone", () => {
    let state = EMPTY_HEADS_UP;
    for (const id of ["t1", "t2", "t3", "t4"]) {
      state = afterSend(state, NOW, 1, [shown(id)], [], false, words);
      state = afterReplies(state, [words.laterSent("Maya needs a yes for Saturday")]);
    }
    expect(held(state, { id: "fresh", facts: ["x"] })).toBe(false);
  });
});

describe("what the model says is checked", () => {
  test("asking for another time is offered only for a thing that has a time to move", () => {
    // A service's notice and a thing to do have no time another side could move: the card offers a reminder.
    expect(saidOf({ kind: "other", act: "ask", who: "Neon" })?.act).toBe("remind");
    expect(saidOf({ kind: "waiting", act: "ask", who: "Array" })?.act).toBe("remind");
    expect(saidOf({ kind: "package", act: "ask" })?.act).toBe("remind");
    for (const kind of ["calendar", "booking", "travel"]) {
      expect(saidOf({ kind, act: "ask", who: "Dana" })?.act).toBe("ask");
    }
  });

  test("paying is offered only for a bill or a thing with an amount", () => {
    expect(saidOf({ kind: "other", act: "pay" })?.act).toBe("remind");
    expect(saidOf({ kind: "other", act: "pay", amount: "$20" })?.act).toBe("pay");
    expect(saidOf({ kind: "bill", act: "pay" })?.act).toBe("pay");
    expect(saidOf({ kind: "other", act: "draft", who: "Dana" })?.act).toBe("draft");
    expect(saidOf({ kind: "booking", act: "keep" })?.act).toBe("keep");
  });

  test("an unknown kind is other, an unknown act is a reminder, a bad time is none, control characters are dropped", () => {
    expect(saidOf({ kind: "zzz", act: "launch", when: "soon", who: "a\nb" })).toEqual({ kind: "other", act: "remind", decision: false });
    expect(saidOf({ kind: "bill", act: "pay", when: "2026-11-17T09:00:00Z", amount: "$142.18", decision: true })).toEqual({
      kind: "bill",
      act: "pay",
      when: Date.parse("2026-11-17T09:00:00Z"),
      decision: true,
      amount: "$142.18",
    });
    expect(saidOf("text")).toBeUndefined();
  });
});

describe("the card's words follow the person's language", () => {
  const bill = item({ id: "b", kind: "bill", title: "PG&E", act: "pay", amount: "$142.18", when: NOW + 5 * H });
  test("English", () => {
    const [card] = itemsOf([bill], NOW, "UTC", "en");
    expect(card?.act.label).toBe("Pay $142.18");
    expect(card?.later.label).toBe("Not now");
    expect(card?.time).toBe("by 7:00 PM");
  });
  test("Korean in 해요체 and Spanish in tú", () => {
    const [ko] = itemsOf([{ ...bill, act: "remind", at: "8시" }], NOW, "Asia/Seoul", "ko");
    expect(ko?.act.label).toBe("8시에 알려줘요");
    expect(ko?.later.label).toBe("나중에");
    expect(ko?.time).toMatch(/까지$/u);
    const [es] = itemsOf([{ ...bill, act: "remind", at: "8 pm" }], NOW, "America/Mexico_City", "es-MX");
    expect(es?.act.label).toBe("Recuérdamelo a las 8 pm");
    expect(es?.later.label).toBe("Ahora no");
  });
  test("a long name in an act is cut to the label's limit, in every language", () => {
    const who = "A".repeat(40);
    for (const language of ["en", "ko", "es-MX"]) {
      const [card] = itemsOf([{ ...bill, act: "draft", who }], NOW, "UTC", language);
      expect(card?.act.label.length).toBeLessThanOrEqual(60);
    }
  });
  test("the message is the card's block", () => {
    expect(headsUpText(itemsOf([bill], NOW, "UTC", "en"))).toContain("HeadsUp([[");
  });
});
