// The lab Heads-up through the one seam (`composeLook` with `headsUp`): items from mail and calendar only, code's order and cap, the person's own notes never, a let-go item not again.
import { describe, expect, test } from "vitest";
import { afterReplies, afterSend, type Candidate, dueCandidate, EMPTY_HEADS_UP, type HeadsUpState } from "./heads-up.ts";
import type { Reads, Source } from "./look-reads.ts";
import { headsUpWords } from "./proactive-words.ts";
import { composeLook, EMPTY_RAISED, type HeadsUpOptions, localNow, readLook, saidItems } from "./routine-raised.ts";

const NOW = Date.parse("2026-11-16T14:00:00Z");
const H = 60 * 60_000;
const READ = new Map<string, Source>();
const reads: Reads = { get: (id) => READ.get(id), all: () => [...READ.values()] };
const mail = (id: string, from: string, text: string): string => {
  READ.set(id, { id, kind: "mail", text, from, thread: id });
  return id;
};
const iso = (hours: number): string => new Date(NOW + hours * H).toISOString();
const reply = (...items: Record<string, unknown>[]): string => JSON.stringify({ items });
const run = (text: string, state: HeadsUpState = EMPTY_HEADS_UP, due: readonly Candidate[] = []) => {
  const heads: HeadsUpOptions = { state, said: saidItems(text), due, at: NOW };
  return composeLook(readLook(text, false), EMPTY_RAISED, localNow(NOW, "UTC"), reads, [], { changedIsNews: true, changed: [], zone: "UTC", headsUp: heads });
};

describe("the lab Heads-up card", () => {
  test("a time-bound mail is a card with code's buttons, and the model's order is not the card's", () => {
    READ.clear();
    const a = mail("m-a", "Maya <maya@example.com>", "Maya: can you do Saturday? Reply by 6 pm");
    const b = mail("m-b", "billing@power.example", "Power bill $142.18 due");
    const composed = run(
      reply(
        { key: "late", text: "Power bill is due", detail: "$142.18", src: [b], kind: "bill", when: iso(20), act: "pay", amount: "$142.18" },
        { key: "soon", text: "Maya needs a yes for Saturday", src: [a], kind: "waiting", when: iso(2), act: "draft", who: "Maya" },
      ),
    );
    expect(composed.text).toContain("sylo-ui");
    expect(composed.text?.indexOf("Maya needs")).toBeLessThan(composed.text?.indexOf("Power bill") ?? 0);
    expect(composed.text).toContain("Draft a reply to Maya");
    expect(composed.headsUp?.shown.map((each) => each.id)).toEqual(["m-a", "m-b"]);
    expect(composed.headsUp?.push).toBe(true);
  });

  test("a mail with no deadline and no decision is not an item, and stays unmarked", () => {
    READ.clear();
    const a = mail("m-n", "news@example.com", "Our November newsletter");
    const composed = run(reply({ key: "news", text: "Newsletter", src: [a], kind: "other" }));
    expect(composed.text).toBeUndefined();
    expect(composed.told).toEqual([]);
  });

  test("one of the person's own notes is never an item, whatever the model cites", () => {
    READ.clear();
    READ.set("n-1", { id: "n-1", kind: "note", text: "Dentist on Thursday", body: "Dentist on Thursday" });
    const composed = run(reply({ key: "dentist", text: "Dentist on Thursday", src: ["n-1"], kind: "calendar", when: iso(5), decision: true }));
    expect(composed.text).toBeUndefined();
    expect(composed.headsUp?.shown).toEqual([]);
  });

  test("a reminder falling due is an item in the person's own words, with no model call needed", () => {
    READ.clear();
    const due = dueCandidate({ id: "r1", text: "Call the landlord", at: NOW + 2 * H });
    const composed = run("", EMPTY_HEADS_UP, [due]);
    expect(composed.text).toContain("Call the landlord");
    expect(composed.headsUp?.push).toBe(true);
  });

  test("an item let go with Not now is not shown again until it states something new", () => {
    READ.clear();
    const a = mail("m-a", "Maya <maya@example.com>", "Maya: can you do Saturday? Reply by 6 pm");
    const text = reply({ key: "soon", text: "Maya needs a yes for Saturday", src: [a], kind: "waiting", when: iso(2) });
    const first = run(text);
    const shown = first.headsUp?.shown ?? [];
    const sent = afterSend(EMPTY_HEADS_UP, NOW, 7, shown, [], false, headsUpWords(undefined));
    const letGo = afterReplies(sent, [headsUpWords(undefined).laterSent("Maya needs a yes for Saturday")]);
    expect(run(text, letGo).text).toBeUndefined();
  });

  test("however many were sent today, the next goes", () => {
    READ.clear();
    const a = mail("m-a", "Maya <maya@example.com>", "Maya: can you do Saturday? Reply by 6 pm");
    const full: HeadsUpState = { ...EMPTY_HEADS_UP, sent: [NOW - 3 * H, NOW - 2 * H, NOW - H] };
    const composed = run(reply({ key: "soon", text: "Maya needs a yes for Saturday", src: [a], kind: "waiting", when: iso(2) }), full);
    expect(composed.text).toContain("Maya needs a yes for Saturday");
    expect(composed.headsUp?.shown.map((each) => each.id)).toEqual(["m-a"]);
  });

  test("outside the lab's Heads-up, a list is the plain bullet list as before", () => {
    READ.clear();
    const a = mail("m-a", "Maya <maya@example.com>", "Maya: can you do Saturday? Reply by 6 pm");
    const composed = composeLook(
      readLook(reply({ key: "soon", text: "Maya needs a yes", src: [a] }), false),
      EMPTY_RAISED,
      localNow(NOW, "UTC"),
      reads,
      [],
      {},
    );
    expect(composed.text).toBe("Maya needs a yes");
    expect(composed.headsUp).toBeUndefined();
  });
});
