import type { ObservedNode } from "@sylo/protocol/box/observation";
import { describe, expect, it } from "vitest";
import { heldVerdict } from "./browser-tasks.ts";
import { cardFormOf, holdsCardForm, NO_CARD_FORM } from "./card-form.ts";

/** The nodes of a look: a line is its indent in spaces, a role, a name when it has one. A cross-origin processor frame's fields stand in place among the page's, deeper than the frame. */
function nodesOf(...lines: string[]): ObservedNode[] {
  return lines.map((line) => {
    const rest = line.trimStart();
    const [, role = "text"] = rest.split(" ");
    const open = rest.indexOf('"');
    const name = open < 0 ? undefined : rest.slice(open + 1, rest.indexOf('"', open + 1));
    return { depth: (line.length - rest.length) / 2, role: role as ObservedNode["role"], ...(name === undefined ? {} : { name }), states: [] };
  });
}

const STRIPE_ELEMENTS = nodesOf(
  '  e1 heading "Pay Example" [level 1]',
  '  e2 textbox "Email"',
  '    e3 textbox "Card number"',
  '    e4 textbox "Expiration date MM / YY"',
  '    e5 textbox "Security code"',
  '  e6 button "Pay $20.00"',
);

describe("a card form read from the nodes of a look", () => {
  it("finds the fields a processor's frame stands among the page's", () => {
    expect(holdsCardForm(STRIPE_ELEMENTS)).toBe(true);
  });

  it.each([
    ["Card information", ['  e1 text "Card information"', '    e2 textbox "Number"', '    e3 textbox "MM / YY"']],
    ["Payment details", ['  e1 group "Payment details"', "    e2 textbox", '    e3 textbox "Name on card"']],
    ["a CVV alone, as a saved card asks it", ['  e1 textbox "CVV"', '  e2 button "Pay"']],
    ["a name that is only an expiry", ['  e1 textbox "Expiry date"']],
    // biome-ignore lint/security/noSecrets: Korean words for a field's label, not a secret.
    ["a Korean card form", ['  e1 textbox "카드번호"', '  e2 textbox "유효기간 (MM/YY)"', '  e3 textbox "보안 코드"']],
    ["a Korean card number spaced", ['  e1 textbox "카드 번호 입력"']],
  ])("finds %s", (_name, lines) => {
    expect(holdsCardForm(nodesOf(...lines))).toBe(true);
  });

  it.each([
    ["a saved-card checkout with no card field", ['  e1 heading "Order summary"', '  e2 radio "Visa ending 4242"', '  e3 button "Pay now"']],
    ["a cancel page", ['  e1 button "Cancel plan"', '  e2 textbox "Reason"']],
    ["a sign-in code step", ['  e1 textbox "Security code sent to your email"', '  e2 button "Verify"']],
    // biome-ignore lint/security/noSecrets: Korean words for a field's label, not a secret.
    ["a Korean sign-in code step", ['  e1 textbox "보안코드를 이메일로 보냈습니다"', '  e2 button "인증"']],
    ["a Korean shipping form", ['  e1 textbox "받는 분"', '  e2 textbox "주소"', '  e3 textbox "휴대폰 번호"']],
  ])("does not find one on %s", (_name, lines) => {
    expect(cardFormOf(nodesOf(...lines)).card).toBe(false);
  });

  it("keeps an unnamed field as a maybe, which holds a press read as paying only", () => {
    const form = cardFormOf(nodesOf("  e1 textbox", '  e2 button "Pay"'));
    expect(form).toEqual({ card: false, maybe: true });
    expect(cardFormOf(nodesOf('  e1 button "Pay"'))).toEqual(NO_CARD_FORM);
  });
});

describe("the press verdict", () => {
  const verdict = (read: Parameters<typeof heldVerdict>[0], page = cardFormOf(STRIPE_ELEMENTS)) => heldVerdict(read, page);

  it("holds a press that pays on a card form, and one the judge could not read (a failed judge call holds)", () => {
    expect(verdict("pays")).toBe("pays");
    expect(verdict(undefined)).toBe("pays");
  });

  it("holds a press the judge read as a send on a card form, toward `sylo browser pay`", () => {
    expect(verdict("other")).toBe("pays");
    expect(verdict("asked")).toBe("pays");
  });

  it("lets a press go on a saved-card checkout whatever the judge reads", () => {
    expect(verdict("pays", NO_CARD_FORM)).toBe("asked");
    expect(verdict(undefined, NO_CARD_FORM)).toBe("asked");
    expect(verdict("other", NO_CARD_FORM)).toBe("asked");
  });

  it("lets a press the judge reads as not paying go, even on a card form's page", () => {
    expect(verdict("none")).toBe("asked");
  });

  it("keeps a press read as paying on a page with an unnamed field, and lets the others go", () => {
    expect(verdict("pays", { card: false, maybe: true })).toBe("pays");
    expect(verdict("none", { card: false, maybe: true })).toBe("asked");
    expect(verdict(undefined, { card: false, maybe: true })).toBe("asked");
  });

  it("lets a press go that sends to someone their words did not name, and one that does what they asked", () => {
    for (const read of ["none", "asked", "other", undefined] as const) {
      expect(verdict(read, NO_CARD_FORM)).toBe("asked");
    }
  });
});
