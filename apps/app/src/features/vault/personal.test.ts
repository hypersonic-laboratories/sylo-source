// The personal details form (./personal): which details each field is, the prefill from the book, the changes a save sends, the checks before it,
// and the order of the save itself (the device's check first, every write, and only then the answer).
import { applyDetailChange, type Detail, type DetailChange } from "@sylo/protocol/client/details";
import { vaultDetailsFields } from "@sylo/protocol/client/vault-requests";
import { describe, expect, it } from "vitest";

import { sampleId } from "../settings/details/sample";
import {
  BLANK_FORM,
  changesFor,
  checkForm,
  fieldsFromParam,
  fieldsInWords,
  fieldsParam,
  formatDate,
  hasAnything,
  isTravel,
  personalCheck,
  prefill,
  savedCount,
  savePersonal,
  splitName,
} from "./personal";

let n = 0;
const detail = (type: Detail["type"], value: string, more: Partial<Detail> = {}): Detail => {
  n += 1;
  return { id: sampleId(n), type, value, at: 1, ...more };
};
const BOOK: Detail[] = [
  detail("name", "Ana", { label: "Legal first name" }),
  detail("name", "Maria", { label: "Legal middle name" }),
  detail("name", "Example", { label: "Legal last name" }),
  detail("birthday", "1990-03-14", { primary: true }),
  detail("other", "TT000000", { label: "Known Traveler Number" }),
  detail("other", "Female", { label: "Gender (as on ID)" }),
  detail("id", "000000000", { label: "Passport", country: "United Kingdom", expires: "2031-06" }),
  detail("phone", "+44 7700 900456", { label: "Work" }),
  detail("phone", "+44 7700 900123", { label: "Mobile", primary: true }),
  detail("email", "ana@example.com", { primary: true }),
  detail("address", "10 Example Street, London", { label: "Home" }),
];

describe("which fields are asked", () => {
  it("lists them in the form's order, in plain words", () => {
    expect(fieldsInWords(["ktn", "name", "dob"])).toBe("Legal name, Date of birth, Known Traveler Number");
  });

  it("calls any of gender, ktn, redress and passport travel", () => {
    expect(isTravel(["name", "ktn"])).toBe(true);
    expect(isTravel(["name", "dob", "phone", "email", "address"])).toBe(false);
  });

  it("carries the fields as a route param and back, and opens all nine for none", () => {
    expect(fieldsParam(["ktn", "name"])).toBe("name,ktn");
    expect(fieldsFromParam("name,ktn")).toEqual(["name", "ktn"]);
    expect(fieldsFromParam("ktn,nonsense,ktn")).toEqual(["ktn"]);
    expect(fieldsFromParam(undefined)).toEqual([...vaultDetailsFields]);
    expect(fieldsFromParam("nonsense")).toEqual([...vaultDetailsFields]);
  });
});

describe("prefilling from the book", () => {
  it("reads each field from the detail with its label", () => {
    expect(prefill(BOOK)).toEqual({
      first: "Ana",
      middle: "Maria",
      last: "Example",
      dob: "1990-03-14",
      gender: "Female",
      ktn: "TT000000",
      redress: "",
      passport: "000000000",
      passportCountry: "United Kingdom",
      passportExpires: "2031-06",
      phone: "+44 7700 900123",
      email: "ana@example.com",
      address: "10 Example Street, London",
    });
  });

  it("is blank for an empty book", () => {
    expect(prefill([])).toEqual(BLANK_FORM);
  });

  it("splits one name labelled Legal into first, middle and last", () => {
    expect(prefill([detail("name", "Ana Maria Example", { label: "Legal" })])).toMatchObject({ first: "Ana", middle: "Maria", last: "Example" });
    expect(splitName("Ana  Maria   Luisa Example")).toEqual({ first: "Ana", middle: "Maria Luisa", last: "Example" });
    expect(splitName("Ana")).toEqual({ first: "Ana", middle: "", last: "" });
    expect(splitName("  ")).toEqual({ first: "", middle: "", last: "" });
  });

  it("prefers the three parts to a single name", () => {
    expect(prefill([detail("name", "Someone Else", { label: "Legal" }), detail("name", "Ana", { label: "Legal first name" })])).toMatchObject({
      first: "Ana",
      last: "",
    });
  });

  it("takes the primary phone, and the first of a type when none is marked", () => {
    expect(prefill([detail("phone", "111"), detail("phone", "222", { primary: true })]).phone).toBe("222");
    expect(prefill([detail("email", "a@example.com"), detail("email", "b@example.com")]).email).toBe("a@example.com");
  });

  it("counts the fields kept, a passport by its number", () => {
    expect(savedCount([])).toBe(0);
    expect(savedCount(BOOK)).toBe(8);
    expect(savedCount([detail("id", "x", { label: "Example Air" })])).toBe(0);
  });
});

describe("a detail kept for someone they book for is never the person's own", () => {
  const MIA = "p-miaaaaaaaa";
  const hers: Detail[] = [
    detail("id", "P7654321", { label: "Passport", country: "United States", expires: "2029-04", for: MIA, primary: true }),
    detail("birthday", "2016-04-02", { for: MIA, primary: true }),
    detail("phone", "+1 555 0100", { for: MIA, primary: true }),
    detail("name", "Mia", { label: "Legal first name", for: MIA }),
  ];

  it("fills nothing of the person's form from a list that holds only someone else's", () => {
    const form = prefill(hers);
    expect(form.passport).toBe("");
    expect(form.dob).toBe("");
    expect(form.phone).toBe("");
    expect(form.first).toBe("");
  });

  it("removes and replaces nothing of theirs when the person clears or edits their own, and leaves another's details alone", () => {
    const cleared = { ...prefill(hers), passport: "", dob: "" };
    expect(changesFor(hers, cleared, [...vaultDetailsFields])).toEqual([]);
    const typed = { ...prefill(hers), passport: "X1234567", passportCountry: "United Kingdom" };
    const changes = changesFor(hers, typed, ["passport"]);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ op: "put" });
    expect(changes[0]).not.toHaveProperty("id");
  });

  it("reads the person's own passport when both are kept", () => {
    expect(prefill([...hers, ...BOOK]).passport).toBe("000000000");
  });
});

describe("the checks before a save", () => {
  const form = { ...BLANK_FORM };

  it("accepts boxes left empty", () => {
    expect(checkForm(form, [...vaultDetailsFields])).toEqual({});
  });

  it("asks for a first and a last name once any part is typed", () => {
    expect(checkForm({ ...form, first: "Ana" }, ["name"])).toEqual({ last: "Type your last name as it is on your ID." });
    expect(checkForm({ ...form, middle: "Maria" }, ["name"])).toMatchObject({ first: expect.any(String), last: expect.any(String) });
  });

  it("checks the shape of a date, a phone and an email", () => {
    expect(checkForm({ ...form, dob: "1990-13-40" }, ["dob"]).dob).toBe("Type the date as 1990-03-14.");
    expect(checkForm({ ...form, dob: "1990-03-14" }, ["dob"])).toEqual({});
    expect(checkForm({ ...form, phone: "abc" }, ["phone"]).phone).toContain("phone number");
    expect(checkForm({ ...form, email: "nope" }, ["email"]).email).toContain("email address");
  });

  it("needs a passport number once its country or expiry is typed, and checks the expiry", () => {
    expect(checkForm({ ...form, passportCountry: "France" }, ["passport"]).passport).toBe("Type the passport number.");
    expect(checkForm({ ...form, passport: "1", passportExpires: "2031-06" }, ["passport"])).toEqual({});
    expect(checkForm({ ...form, passport: "1", passportExpires: "soon" }, ["passport"]).passportExpires).toContain("year, a month or a date");
  });

  it("refuses a card number given as a Known Traveler Number", () => {
    expect(checkForm({ ...form, ktn: "4242 4242 4242 4242" }, ["ktn"]).ktn).toContain("card number");
  });

  it("checks only the fields asked", () => {
    expect(checkForm({ ...form, email: "nope" }, ["name"])).toEqual({});
  });

  it("tells whether anything asked is filled in", () => {
    expect(hasAnything(form, ["name", "ktn"])).toBe(false);
    expect(hasAnything({ ...form, ktn: "TT1" }, ["name", "ktn"])).toBe(true);
    expect(hasAnything({ ...form, ktn: "TT1" }, ["name"])).toBe(false);
  });

  it("groups a date as it is typed", () => {
    expect(formatDate("1990")).toBe("1990");
    expect(formatDate("19900314")).toBe("1990-03-14");
    expect(formatDate("1990-0")).toBe("1990-0");
    expect(formatDate("1990-")).toBe("1990-");
    expect(formatDate("1990-03-14999")).toBe("1990-03-14");
    expect(formatDate("--03-14")).toBe("--03-14");
  });
});

describe("the changes a save sends", () => {
  it("sends nothing for a form that is the book", () => {
    expect(changesFor(BOOK, prefill(BOOK), [...vaultDetailsFields])).toEqual([]);
  });

  it("sends only what changed, naming the detail it replaces and keeping its label", () => {
    const form = { ...prefill(BOOK), ktn: "TT111111", email: "ana@example.org" };
    const email = BOOK.find((each) => each.type === "email") as Detail;
    const ktn = BOOK.find((each) => each.label === "Known Traveler Number") as Detail;
    expect(changesFor(BOOK, form, [...vaultDetailsFields])).toEqual([
      { op: "put", id: ktn.id, detail: { type: "other", value: "TT111111", label: "Known Traveler Number" } },
      { op: "put", id: email.id, detail: { type: "email", value: "ana@example.org" } },
    ]);
  });

  it("sends nothing for a field that was not asked", () => {
    const form = { ...prefill(BOOK), ktn: "TT111111", email: "ana@example.org" };
    expect(changesFor(BOOK, form, ["email"])).toHaveLength(1);
    expect(changesFor(BOOK, form, ["dob"])).toEqual([]);
  });

  it("puts a new detail, with its label, for a field the book lacks", () => {
    const form = { ...BLANK_FORM, redress: "1234567", ktn: " TT1 " };
    expect(changesFor([], form, ["ktn", "redress"])).toEqual([
      { op: "put", detail: { type: "other", value: "TT1", label: "Known Traveler Number" } },
      { op: "put", detail: { type: "other", value: "1234567", label: "Redress number" } },
    ]);
  });

  it("puts a passport with its country and expiry, and a changed expiry alone", () => {
    const passport = BOOK.find((each) => each.label === "Passport") as Detail;
    expect(changesFor(BOOK, { ...prefill(BOOK), passportExpires: "2032" }, ["passport"])).toEqual([
      { op: "put", id: passport.id, detail: { type: "id", value: "000000000", label: "Passport", country: "United Kingdom", expires: "2032" } },
    ]);
    expect(changesFor([], { ...BLANK_FORM, passport: "X1", passportCountry: "France" }, ["passport"])).toEqual([
      { op: "put", detail: { type: "id", value: "X1", label: "Passport", country: "France" } },
    ]);
  });

  it("removes a detail whose box was cleared", () => {
    const ktn = BOOK.find((each) => each.label === "Known Traveler Number") as Detail;
    expect(changesFor(BOOK, { ...prefill(BOOK), ktn: " " }, ["ktn"])).toEqual([{ op: "remove", id: ktn.id }]);
  });

  it("saves a single Legal name as three parts and takes the old name away, but only when the name changed", () => {
    const legal = detail("name", "Ana Maria Example", { label: "Legal" });
    expect(changesFor([legal], prefill([legal]), ["name"])).toEqual([]);
    const changes = changesFor([legal], { ...prefill([legal]), last: "Sample" }, ["name"]);
    expect(changes).toEqual([
      { op: "put", detail: { type: "name", value: "Ana", label: "Legal first name" } },
      { op: "put", detail: { type: "name", value: "Maria", label: "Legal middle name" } },
      { op: "put", detail: { type: "name", value: "Sample", label: "Legal last name" } },
      { op: "remove", id: legal.id },
    ]);
  });

  it("applies cleanly to a book with the protocol's own rules", () => {
    let list: readonly Detail[] = [];
    let at = 0;
    const form = {
      ...BLANK_FORM,
      first: "Ana",
      last: "Example",
      dob: "1990-03-14",
      ktn: "TT1",
      passport: "P1",
      passportExpires: "2031",
      phone: "+44 7700 900123",
    };
    for (const change of changesFor(list, form, [...vaultDetailsFields])) {
      const outcome = applyDetailChange(list, change, 10, () => sampleId(200 + at++));
      expect(outcome.ok).toBe(true);
      if (outcome.ok) list = outcome.list;
    }
    expect(prefill(list)).toMatchObject({
      first: "Ana",
      last: "Example",
      dob: "1990-03-14",
      ktn: "TT1",
      passport: "P1",
      passportExpires: "2031",
      phone: "+44 7700 900123",
    });
    expect(changesFor(list, prefill(list), [...vaultDetailsFields])).toEqual([]);
  });
});

describe("the save flow", () => {
  const put = (value: string): DetailChange => ({ op: "put", detail: { type: "other", value, label: "Known Traveler Number" } });

  it("checks the person first, writes each change in turn, and answers only after the last", async () => {
    const log: string[] = [];
    const outcome = await savePersonal({
      changes: [put("a"), put("b")],
      check: async () => {
        log.push("check");
        return "ok";
      },
      write: async (change) => {
        log.push(`write ${change.op === "put" ? change.detail.value : change.op}`);
        return { ok: true };
      },
      done: () => log.push("done"),
    });
    expect(outcome).toEqual({ kind: "saved", written: 2 });
    expect(log).toEqual(["check", "write a", "write b", "done"]);
  });

  it("writes nothing and answers nothing when the check does not pass", async () => {
    for (const result of ["failed", "cancelled", "unable"] as const) {
      const log: string[] = [];
      const outcome = await savePersonal({
        changes: [put("a")],
        check: async () => result,
        write: async () => {
          log.push("write");
          return { ok: true };
        },
        done: () => log.push("done"),
      });
      expect(outcome).toEqual({ kind: "checked", result });
      expect(log).toEqual([]);
    }
  });

  it("stops at the first write that fails and answers nothing", async () => {
    const log: string[] = [];
    const outcome = await savePersonal({
      changes: [put("a"), put("b"), put("c")],
      check: async () => "ok",
      write: async (change) => {
        const value = change.op === "put" ? change.detail.value : "";
        log.push(value);
        return value === "b" ? { ok: false, failure: "Couldn’t save that. Try again in a moment." } : { ok: true };
      },
      done: () => log.push("done"),
    });
    expect(outcome).toEqual({ kind: "failed", failure: "Couldn’t save that. Try again in a moment.", written: 1 });
    expect(log).toEqual(["a", "b"]);
  });

  it("answers done for a save with nothing to write, once the person is checked", async () => {
    const log: string[] = [];
    await savePersonal({ changes: [], check: async () => "ok", write: async () => ({ ok: true }), done: () => log.push("done") });
    expect(log).toEqual(["done"]);
  });
});

describe("the device's check before a Personal Info save", () => {
  it("passes with no passkey prompt", async () => {
    expect(await personalCheck()).toBe("ok");
  });
});
