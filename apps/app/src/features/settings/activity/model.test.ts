// The Activity log's words: every event a plain first-person sentence, grouped by day, paged without doubles, and a refusal a state.
import { auditActions, auditActors, auditKinds, auditOutcomes } from "@sylo/protocol/client/audit";
import { describe, expect, it } from "vitest";

import { dayAt } from "../../things/time";

import {
  ACTIVITY_WORDS,
  type ActivityEntry,
  type AuditEvent,
  activityDays,
  activityDetail,
  deviceWords,
  mergePage,
  oldestSeq,
  PROBLEM_WORDS,
  problemOf,
  sentence,
} from "./model";
import { sampleActivity, samplePage } from "./sample";

/** Times and dates use no-break spaces between their parts. */
const plain = (text: string): string => text.replace(/\s/g, " ");
const AT = new Date(2026, 9, 20, 9, 41).getTime();
const event = (more: Partial<AuditEvent> = {}): AuditEvent => ({ at: AT, actor: "person", action: "vault.add", ...more });
const entry = (seq: number, more: Partial<AuditEvent> = {}): ActivityEntry => ({ seq, event: event({ at: AT - seq * 1000, ...more }) });

describe("an event's sentence", () => {
  it("says the examples plainly", () => {
    expect(sentence(event({ kind: "login", site: "example.com" }))).toBe("You added a login for example.com");
    expect(sentence(event({ action: "vault.edit", kind: "login", site: "example.com" }))).toBe("You changed a login for example.com");
    expect(sentence(event({ action: "vault.delete", kind: "login" }))).toBe("You removed a login");
    expect(sentence(event({ actor: "sylo", action: "vault.use", kind: "login", site: "example.com" }))).toBe("Your Sylo signed in to example.com");
    expect(sentence(event({ action: "autonomy.set", level: "proactive" }))).toBe("You set autonomy to Proactive");
    expect(sentence(event({ actor: "sylo", action: "sylo.edit", kind: "note" }))).toBe("Your Sylo changed a note");
    expect(sentence(event({ actor: "sylo", action: "sylo.edit", kind: "page" }))).toBe("Your Sylo changed a page");
  });

  it("says a declined or failed one, and who tried", () => {
    expect(sentence(event({ actor: "sylo", action: "vault.use", kind: "login", site: "example.com", outcome: "refused" }))).toBe(
      "Your Sylo tried to sign in to example.com, and it was declined",
    );
    expect(sentence(event({ action: "vault.delete", kind: "card", outcome: "failed" }))).toBe("You tried to remove a card, but it didn’t work");
  });

  it("gives every action by every actor and outcome, with and without a kind, a site and a level, a sentence in the app's voice", () => {
    let n = 0;
    for (const actor of auditActors)
      for (const action of auditActions)
        for (const outcome of [undefined, ...auditOutcomes])
          for (const kind of [undefined, ...auditKinds])
            for (const site of [undefined, "example.com"])
              for (const level of action === "autonomy.set" ? [undefined, "conservative" as const] : [undefined]) {
                const text = sentence(
                  event({ actor, action, ...(outcome ? { outcome } : {}), ...(kind ? { kind } : {}), ...(site ? { site } : {}), ...(level ? { level } : {}) }),
                );
                n += 1;
                expect(text.startsWith(actor === "person" ? "You " : "Your Sylo ")).toBe(true);
                expect(text).not.toMatch(/\b(agent|assistant|bot|audit|undefined|null)\b/i);
                expect(text).not.toMatch(/lg_|nt_|cd_|\[|\{/);
                if (outcome === "refused") expect(text).toContain("tried to");
                if (outcome === "refused") expect(text).toContain("declined");
                if (outcome === "failed") expect(text).toContain("didn’t work");
              }
    expect(n).toBeGreaterThan(1000);
  });

  it("names a card by kind and site, never by an id", () => {
    const text = sentence(event({ actor: "sylo", action: "vault.use", kind: "card", site: "shop.example", item: "cd_17ab" }));
    expect(text).toBe("Your Sylo used a card at shop.example");
    expect(text).not.toContain("cd_17ab");
  });
});

describe("the list by day", () => {
  it("gathers newest first under Today, Yesterday and then the date", () => {
    const now = AT;
    const days = activityDays(
      [
        { seq: 5, event: event({ at: now - 60_000 }) },
        { seq: 4, event: event({ at: now - 120_000 }) },
        { seq: 3, event: event({ at: dayAt(now, -1, 18) }) },
        { seq: 2, event: event({ at: dayAt(now, -3, 9) }) },
        { seq: 1, event: event({ at: dayAt(now, -3, 8) }) },
      ],
      now,
    );
    expect(days.map((d) => plain(d.title))).toEqual(["Today", "Yesterday", "Sat, Oct 17"]);
    expect(days.map((d) => d.rows.map((r) => r.seq))).toEqual([[5, 4], [3], [2, 1]]);
    expect(plain(days[1]?.rows[0]?.time ?? "")).toBe("6:00 PM");
  });

  it("holds the sample as fourteen events over three days, each action once, one declined and one that failed", () => {
    const all = sampleActivity(AT);
    expect(all).toHaveLength(14);
    expect(all.map((e) => e.seq)).toEqual([14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(all.every((e, i) => i === 0 || e.event.at <= (all[i - 1]?.event.at ?? 0))).toBe(true);
    expect(all.every((e) => e.event.at <= AT)).toBe(true);
    expect(
      activityDays(all, AT)
        .map((d) => d.title)
        .slice(0, 2),
    ).toEqual(["Today", "Yesterday"]);
    expect(activityDays(all, AT)).toHaveLength(3);
    for (const action of auditActions) expect(all.some((e) => e.event.action === action)).toBe(true);
    expect(new Set(all.map((e) => e.event.actor))).toEqual(new Set(["person", "sylo"]));
    expect(all.filter((e) => e.event.outcome === "refused")).toHaveLength(1);
    expect(all.filter((e) => e.event.outcome === "failed")).toHaveLength(1);
  });
});

describe("paging", () => {
  it("merges a page below what is held, newest first, once each", () => {
    const held = { entries: [entry(9), entry(8), entry(7)], more: true };
    const merged = mergePage(held, { events: [entry(7), entry(6), entry(5)], more: true });
    expect(merged.entries.map((e) => e.seq)).toEqual([9, 8, 7, 6, 5]);
    expect(merged.more).toBe(true);
    expect(mergePage(merged, { events: [entry(4)], more: false })).toMatchObject({ more: false });
    expect(oldestSeq(merged.entries)).toBe(5);
    expect(oldestSeq([])).toBeUndefined();
  });

  it("puts a newer page above and keeps what is older, with its own word on whether more remains", () => {
    const held = { entries: [entry(5), entry(4), entry(3)], more: false };
    const merged = mergePage(held, { events: [entry(7), entry(6), entry(5)], more: true });
    expect(merged.entries.map((e) => e.seq)).toEqual([7, 6, 5, 4, 3]);
    expect(merged.more).toBe(false);
    expect(mergePage({ entries: [entry(5)], more: true }, { events: [entry(7), entry(6)], more: true }).more).toBe(true);
    expect(mergePage({ entries: [], more: false }, { events: [], more: false })).toEqual({ entries: [], more: false });
  });

  it("pages the sample as the Sylo pages it", () => {
    const all = sampleActivity(AT);
    const first = samplePage(all, undefined, 8);
    expect(first.events.map((e) => e.seq)).toEqual([14, 13, 12, 11, 10, 9, 8, 7]);
    expect(first.more).toBe(true);
    const second = samplePage(all, 7, 8);
    expect(second.events.map((e) => e.seq)).toEqual([6, 5, 4, 3, 2, 1]);
    expect(second.more).toBe(false);
  });
});

describe("a refusal", () => {
  it("becomes the state the screen draws", () => {
    expect(problemOf({ outcome: "refused", code: "no_keys" })).toBe("sealed");
    expect(problemOf({ outcome: "refused", code: "busy" })).toBe("busy");
    expect(problemOf({ outcome: "refused", code: "unavailable" })).toBe("unavailable");
    expect(problemOf({ outcome: "refused", code: "something_later" })).toBe("unavailable");
    expect(problemOf({ outcome: "refused" })).toBe("unavailable");
    expect(problemOf({ outcome: "offline" })).toBe("offline");
    expect(problemOf({ outcome: "unsupported" })).toBe("unsupported");
  });

  it("says each state in its own words, Try again where it can help", () => {
    expect(PROBLEM_WORDS.sealed.line).toBe("It stays locked until you unlock your Sylo on your phone. Then try again.");
    expect(PROBLEM_WORDS.unsupported.again).toBe(false);
    expect(PROBLEM_WORDS.busy.again).toBe(true);
    for (const words of Object.values(PROBLEM_WORDS)) expect(`${words.title} ${words.line}`).not.toMatch(/\b(agent|assistant|bot|audit)\b/i);
  });
});

describe("the detail", () => {
  it("shows what was done, who, when, the result, and what it touched", () => {
    const detail = activityDetail(
      event({ actor: "sylo", action: "vault.use", kind: "login", site: "example.com", item: "lg_8f2a", device: "d7f3a9c14b2e", outcome: "refused" }),
      AT,
    );
    expect(detail.title).toBe("Your Sylo tried to sign in to example.com, and it was declined");
    expect(detail.problem).toBe(true);
    expect(plain(detail.when)).toBe("Today, 9:41 AM");
    expect(Object.fromEntries(detail.lines.map((l) => [l.label, l.value]))).toEqual({
      Who: "Your Sylo",
      When: expect.stringMatching(/^[A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}, \d{4} at 9:41\sAM$/),
      Result: "Declined",
      Kind: "Login",
      Site: "example.com",
      Device: "Another device",
    });
    expect(JSON.stringify(detail)).not.toContain("lg_8f2a");
  });

  it("leaves out what the event does not hold", () => {
    const detail = activityDetail(event({ action: "autonomy.set", level: "transcendence" }), AT);
    expect(detail.lines.map((l) => l.label)).toEqual(["Who", "When", "Result", "Autonomy"]);
    expect(detail.problem).toBe(false);
  });

  it("names the device in plain words, never by its id", () => {
    const known = [
      { id: "d7f3a9c14b2e", name: "iPhone 17 Pro", isThis: true },
      { id: "9be0c5a2f811", name: "MacBook Air", isThis: false },
      { id: "nameless", name: " ", isThis: false },
    ];
    expect(deviceWords("d7f3a9c14b2e", known)).toBe("This device");
    expect(deviceWords("9be0c5a2f811", known)).toBe("MacBook Air");
    expect(deviceWords("nameless", known)).toBe("Another device");
    expect(deviceWords("unlisted0000", known)).toBe("Another device");
    expect(deviceWords("unlisted0000", [])).toBe("Another device");
    const device = (id: string) => activityDetail(event({ action: "autonomy.set", level: "proactive", device: id }), AT, known).lines.at(-1);
    expect(device("d7f3a9c14b2e")).toEqual({ label: "Device", value: "This device" });
    expect(device("9be0c5a2f811")).toEqual({ label: "Device", value: "MacBook Air" });
    expect(JSON.stringify(device("unlisted0000"))).not.toContain("unlisted");
  });

  it("keeps the log's words calm and true", () => {
    expect(ACTIVITY_WORDS.note).not.toMatch(/only you|sealed|keys/i);
    expect(`${PROBLEM_WORDS.sealed.title} ${PROBLEM_WORDS.sealed.line}`).not.toMatch(/sealed/i);
  });
});
