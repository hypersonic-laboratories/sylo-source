import { personNameProblem } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";
import { asksYourName, callMeLabel, cleanName, cleanPersonName, fieldWithHeardName, MAX_PERSON_NAME, meetLabel, shortName } from "./names";

describe("what the person would like to be called", () => {
  it("greets them by the name as typed, cleaned, and says nothing of one before it's typed", () => {
    expect(meetLabel("  Hamed  ")).toBe("Nice to meet you, Hamed");
    expect(meetLabel("Mary   Ann")).toBe("Nice to meet you, Mary Ann");
    expect(meetLabel("   ")).toBe("Nice to meet you");
  });

  it("holds room for a given name and a family name or two, as your Sylo keeps it", () => {
    expect(MAX_PERSON_NAME).toBe(40);
    expect(cleanName("Maria Fernanda González Rodríguez").length).toBeLessThanOrEqual(MAX_PERSON_NAME);
  });

  it("takes out what your Sylo would refuse, so a pasted name is never silently left unsent", () => {
    // a bidirectional override, a zero-width space, a byte order mark, a tag character, a soft hyphen, a lone surrogate
    for (const raw of ["Ha\u202Emed", "Ha\u200Bmed", "\uFEFFHamed", "Ham\u{E0041}ed", "Ha\u00ADmed", "Hamed\uD83D"]) {
      expect(cleanPersonName(raw)).toBe("Hamed");
    }
    // a line or paragraph separator, or a tab, is a space between words
    expect(cleanPersonName("Mary\u2028Ann")).toBe("Mary Ann");
    expect(cleanPersonName("Mary\tAnn")).toBe("Mary Ann");
    // the joiners a name is written with stay, and it is composed: é is one character, as the person sees it
    expect(cleanPersonName("محمد\u200Cرضا")).toBe("محمد\u200Cرضا");
    expect(cleanPersonName("Rene\u0301")).toBe("René");
    for (const raw of ["Ha\u202Emed", "Mary\u2028Ann", "Hamed\uD83D", "  Ana  "]) {
      expect(personNameProblem(cleanPersonName(raw))).toBeUndefined();
    }
    // a meeting says the cleaned name
    expect(meetLabel("Ha\u202Emed")).toBe("Nice to meet you, Hamed");
  });

  it("greets a long name by its first word, so the button's one line never runs past its edges", () => {
    expect(meetLabel("Maria Fernanda González Rodríguez")).toBe("Nice to meet you, Maria");
    expect(meetLabel("Mary Ann Smith")).toBe("Nice to meet you, Mary Ann Smith");
    // one word too long to fit: the greeting alone
    expect(meetLabel("Bartholomewsonnington-Smythe")).toBe("Nice to meet you");
    expect(shortName("Ana")).toBe("Ana");
    expect(shortName("")).toBeUndefined();
  });
});

describe("Make it yours on one page", () => {
  it("asks what to call the person only while no name for them is known", () => {
    expect(asksYourName(undefined)).toBe(true);
    expect(asksYourName(null)).toBe(true);
    expect(asksYourName("   ")).toBe(true);
    expect(asksYourName("\u200B")).toBe(true);
    expect(asksYourName("Hamed")).toBe(false);
  });

  it("names the consequence: Call me and the name as it will be, Sylo while empty, Continue for a name too long for the button", () => {
    expect(callMeLabel("Juno")).toBe("Call me Juno");
    expect(callMeLabel("  Maple   Leaf ")).toBe("Call me Maple Leaf");
    expect(callMeLabel("")).toBe("Call me Sylo");
    expect(callMeLabel("Professor Wigglesworth")).toBe("Continue");
  });
});

describe("a name heard after the step opened", () => {
  const open = { value: "", touched: false, fixed: false };

  it("fills the untouched empty field, and the button then greets by it", () => {
    const value = fieldWithHeardName(open, "Mira");
    expect(value).toBe("Mira");
    expect(meetLabel(value)).toBe("Nice to meet you, Mira");
  });

  it("never replaces a name typed first, nor a field that held a name or is held for a dev state", () => {
    expect(fieldWithHeardName({ value: "Ana", touched: true, fixed: false }, "Mira")).toBe("Ana");
    expect(fieldWithHeardName({ value: "Ana", touched: false, fixed: false }, "Mira")).toBe("Ana");
    expect(fieldWithHeardName({ value: "", touched: true, fixed: false }, "Mira")).toBe("");
    expect(fieldWithHeardName({ value: "", touched: false, fixed: true }, "Mira")).toBe("");
    expect(fieldWithHeardName(open, "   ")).toBe("");
  });
});
