import { describe, expect, test } from "vitest";
import type { Offered } from "./command.ts";
import { contactsNote } from "./contacts-note.ts";

const offering = (...actions: string[]): Offered => ({ actions: new Set(actions), hubApps: [] });

describe("contactsNote", () => {
  test("names `sylo details add` only where the line has it", () => {
    expect(contactsNote(offering("details list", "details add"))).toContain("(sylo details add keeps someone)");
    expect(contactsNote(offering("details list"))).not.toContain("details add");
    expect(contactsNote(undefined)).not.toContain("details add");
  });

  test("says where a linked Mac's contacts are only where the line has them, and never that none are connected", () => {
    expect(contactsNote(offering("details list", "mac contacts-find"))).toContain("sylo mac contacts-find reads");
    expect(contactsNote(offering("details list", "details add"))).not.toContain("contacts-find");
    expect(contactsNote(offering("details list"))).toContain("never tell them contacts are not connected");
  });
});
