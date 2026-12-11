// The model makes no offer. `--offer` is no flag of `remind add` or `todo add`, in lab or elsewhere, and an add the person's words did not ask for is only refused (`not_asked` in
// lab), with nothing kept for their yes. P2-a. The lab copy never speaks of the person in the third person and has no dash; default mode reads as it always did (P2-d).
import { describe, expect, test } from "vitest";
import type { ReminderBook, TodoBook } from "../context.ts";
import { session } from "./session.fixture.ts";

const refusing = (answer: "not_asked" | "set" = "not_asked"): ReminderBook & { readonly added: unknown[] } => {
  const added: unknown[] = [];
  return {
    added,
    add: async (draft) => {
      if (answer === "not_asked") {
        return { ok: false, reason: "not_asked" };
      }
      added.push(draft);
      return { ok: true, id: "m-abcdefg234", at: draft.at };
    },
    list: async () => [],
    cancel: async () => "cancelled",
  };
};

const todos = (answer: "not_asked" | "added" = "not_asked"): TodoBook & { readonly added: string[] } => {
  const added: string[] = [];
  return {
    added,
    add: async (title: string) => {
      if (answer === "not_asked") {
        return "not_asked";
      }
      added.push(title);
      return "added";
    },
  } as unknown as TodoBook & { readonly added: string[] };
};

const THIRD = /\b(?:they|them|their|theirs)\b/iu;
const DASH = /[–—]/u;
/** A context that would have taken an offer, as lab's once did: nothing may reach it. */
const offering = (made: unknown[]): Record<string, unknown> => ({
  offers: {
    make: (draft: unknown) => {
      made.push(draft);
      return true;
    },
  },
});

describe("P2-a: no offer is made by the model", () => {
  test("`--offer` is an unknown flag of both commands, in lab and in default mode, and sets or adds nothing", async () => {
    const book = refusing("set");
    const list = todos("added");
    const made: unknown[] = [];
    for (const lab of [true, false]) {
      const reminder = session({ reminders: book, zone: "America/Los_Angeles" });
      const todo = session({ todos: list });
      if (lab) {
        // even with a desk that would take an offer, the flag is not there to make one
        Object.assign(reminder.ctx, offering(made));
        Object.assign(todo.ctx, offering(made));
      }
      const remind = await reminder.run('sylo remind add --text "Call Sam" --at 2026-10-07T09:00 --offer');
      const item = await todo.run('sylo todo add --title "Renew passport" --offer');
      for (const out of [remind, item]) {
        expect(out, String(lab)).toMatch(/offer/u);
        expect(out, String(lab)).not.toMatch(/Offered|offered instead/u);
      }
    }
    expect(book.added).toEqual([]);
    expect(list.added).toEqual([]);
    expect(made).toEqual([]);
  });

  test("a lab add the words did not ask for is refused `not_asked` and leaves no offer, whatever the context holds", async () => {
    const made: unknown[] = [];
    const reminder = session({ reminders: refusing(), zone: "UTC" });
    const todo = session({ todos: todos() });
    Object.assign(reminder.ctx, offering(made));
    Object.assign(todo.ctx, offering(made));
    const remind = await reminder.run('sylo remind add --text "Call Sam" --at 2026-10-07T09:00');
    const item = await todo.run('sylo todo add --title "Renew passport"');
    expect(made).toEqual([]);
    for (const out of [remind, item]) {
      expect(out).toContain("not_asked");
      expect(out).not.toContain("Do not offer");
      expect(out).not.toMatch(/offered instead|Offered/u);
      expect(out).not.toMatch(THIRD);
      expect(out).not.toMatch(DASH);
    }
  });
});
