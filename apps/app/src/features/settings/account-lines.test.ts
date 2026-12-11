import { describe, expect, it } from "vitest";

import { type AccountState, emailRow, type KeyFacts, keyRows, PHONE_NOTE, phoneRow } from "./account-lines";

const day = (at: number) => (at === 1 ? "Oct 3" : "?");
const known = (email: string | null, phoneVerified: number | null): AccountState => ({ kind: "known", facts: { email, phoneVerified } });

describe("Settings › Account's sign-in rows", () => {
  it("shows the address, verified", () => {
    expect(emailRow(known("person@mail.example", 1))).toEqual({ title: "Email", detail: "Verified", line: "person@\u200Bmail.example" });
  });

  it("says no address was added for a sign-in that has none, rather than leaving the row out", () => {
    expect(emailRow(known(null, 1))).toEqual({ title: "Email", detail: "Not added" });
  });

  it("shows when the phone was verified, and that it was not", () => {
    expect(phoneRow(known("person@mail.example", 1), day)).toEqual({ title: "Phone number", detail: "Verified Oct 3" });
    expect(phoneRow(known("person@mail.example", null), day)).toEqual({ title: "Phone number", detail: "Not verified" });
  });

  it("says it is checking, then that it can't say, never that something is verified", () => {
    for (const state of [{ kind: "loading" }, { kind: "unavailable" }] as const) {
      const words = state.kind === "loading" ? "Checking…" : "Couldn't check";
      expect(emailRow(state)).toEqual({ title: "Email", detail: words });
      expect(phoneRow(state, day)).toEqual({ title: "Phone number", detail: words });
    }
  });

  it("says the device is signed out, which is why it can't read them, rather than that they are unavailable", () => {
    expect(emailRow({ kind: "unavailable" }, true)).toEqual({ title: "Email", detail: "Signed out" });
    expect(phoneRow({ kind: "unavailable" }, day, true)).toEqual({ title: "Phone number", detail: "Signed out" });
    expect(emailRow({ kind: "loading" }, true).detail).toBe("Checking…");
  });

  it("says plainly that the number is not kept", () => {
    expect(PHONE_NOTE()).toContain("never the number");
  });
});

describe("Settings › Account's key rows", () => {
  const base: KeyFacts = { sample: false, keysMadeAt: null, kitSavedAt: null, keysWhere: undefined };
  const ids = (facts: KeyFacts) => keyRows(facts, day, "On this phone").map((row) => row.id);

  it("shows the prototype's rows for the sample data, saying what is not done yet", () => {
    expect(keyRows({ ...base, sample: true }, day, "On this phone")).toEqual([
      { id: "pod-key", detail: "Not made yet" },
      { id: "passkey", detail: "Not made yet" },
      { id: "kit", detail: "Not saved yet" },
    ]);
  });

  it("leaves out a row that would read Not made yet on a real device, which never ran the prototype", () => {
    expect(ids(base)).toEqual([]);
    expect(ids({ ...base, keysWhere: "secure" })).toEqual(["device-keys"]);
  });

  it("says where a real device's keys are", () => {
    expect(keyRows({ ...base, keysWhere: "secure" }, day, "")).toEqual([{ id: "device-keys", detail: "In secure hardware" }]);
    expect(keyRows({ ...base, keysWhere: "plain" }, day, "")).toEqual([{ id: "device-keys", detail: "In software" }]);
  });

  it("keeps the rows the prototype's own flow stamped, with their dates", () => {
    expect(keyRows({ ...base, keysMadeAt: 1, kitSavedAt: 1 }, day, "On this phone")).toEqual([
      { id: "pod-key", detail: "Made Oct 3" },
      { id: "passkey", detail: "On this phone" },
      { id: "kit", detail: "Saved Oct 3" },
    ]);
  });
});
