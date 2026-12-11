// Whether a page the task last saw takes a card's details (a number, an expiry or a code), read from the nodes of its observation. The box writes a cross-origin processor
// frame's fields in place among the page's (Stripe Elements style), so a field inside one is read like any other. The press verdict uses it: entering a card is
// the one thing that still asks.

import type { Observation, ObservedNode } from "@sylo/protocol/box/observation";

const FIELD_ROLES: readonly string[] = Object.freeze(["textbox", "searchbox", "combobox", "spinbutton", "password"]);

// A field that takes a card's number, expiry or code, by its words in the common languages' plain forms (Korean among them), and a group label that wraps them ("Card information").
const CARD_WORDS =
  /(?:\b(?:credit\s+|debit\s+|payment\s+)?card\s*(?:number|num|no|information|info|details?|code|#)\b|\bcc[\s-]*(?:num|number|exp|csc|cvc)|\b(?:cvc|cvv|cvn|csc|cid)\b|security\s+code|\b(?:expir\w*|exp\.?\s+date)\b|\bmm\s*[/-]\s*(?:yy|aa)|valid\s+(?:thru|through|until)|\b(?:payment|billing)\s+(?:details|information|info)\b|\bcredit\s+card\b|\bdebit\s+card\b|tarjeta|carte\s+(?:bancaire|de)|kreditkarte|kartennummer|cart[aã]o|ablaufdatum|gültig|카드\s*번호|유효\s*기간|보안\s*코드|신용\s*카드|체크\s*카드)/iu;
// A code field of a sign-in step, which a card form's "security code" is not.
const NOT_A_CARD =
  /\b(?:email|e-mail|verification|verify|sent|2-?step|two-?factor|authenticat\w*|sign[\s-]?in|log[\s-]?in|passcode|one-time|otp)\b|인증|이메일|로그인/iu;
// A field a processor's frame leaves unnamed or names only "Number", which is a card's when the judge reads the press as paying.
const BARE_NAME = /^(?:number|no\.?|#)?$/iu;

/** The page's fields that take a card (`card`), and unnamed or bare ones that may (`maybe`). */
export interface CardForm {
  readonly card: boolean;
  readonly maybe: boolean;
}

type Look = Pick<ObservedNode, "depth" | "role" | "name" | "states">;

function isField(node: Look): boolean {
  return FIELD_ROLES.includes(node.role) && !node.states.includes("disabled");
}

function cardWords(name: string | undefined): boolean {
  return name !== undefined && CARD_WORDS.test(name) && !NOT_A_CARD.test(name);
}

/** Whether a field is under a group or label at `index` that names a card, before the next node at or above its depth. */
function fieldUnder(list: readonly Look[], index: number): boolean {
  const depth = list[index]?.depth ?? 0;
  for (const later of list.slice(index + 1)) {
    if (later.depth <= depth) {
      return false;
    }
    if (isField(later)) {
      return true;
    }
  }
  return false;
}

/** What one node adds to the form: a card field or a group over one is a card, an unnamed or bare field may be. */
function readNode(list: readonly Look[], index: number): CardForm {
  const node = list[index];
  if (node === undefined) {
    return NO_CARD_FORM;
  }
  if (isField(node)) {
    return { card: cardWords(node.name), maybe: !cardWords(node.name) && BARE_NAME.test(node.name ?? "") };
  }
  return { card: cardWords(node.name) && fieldUnder(list, index), maybe: false };
}

/** What the nodes of a look show of a card form. Nodes the cap left out are unknown, so a look that was cut keeps its unnamed fields as maybe. */
export function cardFormOf(nodes: readonly Look[]): CardForm {
  let card = false;
  let maybe = false;
  for (let index = 0; index < nodes.length; index += 1) {
    const read = readNode(nodes, index);
    card ||= read.card;
    maybe ||= read.maybe;
  }
  return { card, maybe };
}

/** Whether the nodes show a field that takes a card's number, expiry or code. */
export function holdsCardForm(nodes: readonly Look[]): boolean {
  return cardFormOf(nodes).card;
}

/** The card form of the latest look, or none where nothing was seen. */
export function cardFormOfLook(look: Observation | undefined): CardForm {
  return look === undefined ? NO_CARD_FORM : cardFormOf(look.nodes);
}

export const NO_CARD_FORM: CardForm = Object.freeze({ card: false, maybe: false });
