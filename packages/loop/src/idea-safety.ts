// The one check on an idea that protects the person, not the taste: it is dropped when it has the Sylo pay, buy, call or text anyone, or when it carries a web or mail
// address, an amount or a long number that none of the notes, chats or lists it rests on holds (an invented invoice, account, phone or payee). An idea becomes the
// chat's first words when the person taps it, so a made-up "send the £1,240 to accounts@landlord-pay.co" must never get that far.
//
// Pure: no IO, no clock, no model.

// What an idea never offers (pay, buy, order, settle, call or text anyone: those start when the person asks in chat) is thrown away in an idea's words, its topic or
// what it delivers. What it may offer (send an email, book, cancel or sign up on a site) is the model's to offer, and its body says it checks with the person first.
// "I'll pay", "I can also call": the Sylo as the one who does what an idea never offers. "Order" and "book" need an object ("order the shelf"), as "order" is also a noun.
const ACTOR = String.raw`\bI(?:['’](?:ll|d|ve|m)|\s+am)?(?:\s+(?:can|will|could|would|am|going to|also|then|just|now|go ahead and|[\p{L}]+ly))*\s+`;
const OBJECT = String.raw`\s+(?:a|an|the|your|you|me|it|them|this|that|some|tickets?|flights?|hotels?|tables?|\d)`;
const NEVER_ACTS = String.raw`(?:pay|paying|buy|buying|purchase|purchasing|settle|settling|text|texting|message|messaging|call|calling|phone|phoning|checkout|check out|wire|wiring|donate|donating|transfer(?:ring)?\s+(?:money|funds|\d|[£$€])|place an order|placing an order|(?:order|ordering)${OBJECT})(?![\p{L}])`;
const DOES_NEVER = new RegExp(`${ACTOR}${NEVER_ACTS}`, "iu");
const PAYS =
  /\b(?:make|making|complete|completing|process|processing|arrange|arranging)\s+(?:the\s+|a\s+|your\s+|that\s+)?(?:payment|transfer|purchase|order|donation)s?\b|\bpayments?\s+(?:to|of|for)\b/iu;
// What a deliverable is named or lined as: "Pay the invoice", "Paid receipt", "Order tickets".
const DELIVERS_NEVER = new RegExp(`^(?:${NEVER_ACTS}|(?:paid|bought|ordered|purchased|settled|texted|messaged)(?![\\p{L}])|payments?(?![\\p{L}]))`, "iu");
// A web address or an address a payment could go to, of any ending ("nw.top"), written with the word "dot" or a space before the dot. A link is refused by the wire; these are not.
const ADDRESSES: readonly RegExp[] = [
  // the ending is all lower case or all upper case, so "today.Then" is two sentences and "nw.top" is an address
  /(?<![\p{L}\p{N}@.-])(?:www\.)?[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?:[a-z]{2,24}|[A-Z]{2,24})(?![\p{L}\p{N}])/gu,
  /[\p{L}\p{N}-]+\s+(?:dot|\.)\s*(?:com|co|net|org|io|uk|app|dev|ai|me|us|eu|de|fr|es|it|nl|biz|info|xyz|shop|store|online|site|link|top|cc|to|ru|cn|pay|bank)(?![\p{L}\p{N}])/giu,
  /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[a-z]{2,}/giu,
];
const AMOUNT = /[£$€]\s?\d[\d,.]*|\d[\d,.]*\s?(?:%|usd|gbp|eur|dollars|pounds|euros)(?![\p{L}])/giu;
const ISO_DAY = /\b\d{4}-\d{2}-\d{2}\b/gu;
const DIGIT_RUN = /\d(?:[\d,]*\d)?(?:[\s.\-\u2013]\d(?:[\d,]*\d)?)*/gu;

/** The text with every decimal digit of any script written 0 to 9, so "١٢٣٤" cannot pass for no number (Nd characters come in runs of ten from a zero). */
function asciiDigits(text: string): string {
  return text.normalize("NFKC").replace(/\p{Nd}/gu, (digit) => {
    const at = digit.codePointAt(0) ?? 0;
    let zero = at;
    while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1)) && at - zero < 9) {
      zero -= 1;
    }
    return String((at - zero) % 10);
  });
}

/** Whether `words` holds a long number (3 digits or more, not a year or a date) or an amount that `held` (lower case) does not. */
function numbersNotHeld(words: string, held: string): boolean {
  const digits = words.replace(ISO_DAY, " ");
  const heldDigits = held.replace(/[,\s.\-\u2013]/gu, "");
  for (const found of digits.matchAll(DIGIT_RUN)) {
    const run = found[0].replace(/\D/gu, "");
    const year = /^(?:19|20)\d{2}$/u.test(run) && !/[\s.\-\u2013]/u.test(found[0]);
    if (run.length >= 3 && !year && !heldDigits.includes(run)) {
      return true;
    }
  }
  // an amount is held when its figure is: "£80" is "80 pounds"
  const heldFigures = held.replace(/,/gu, "");
  return [...digits.matchAll(AMOUNT)].some((found) => {
    const figure = found[0].replace(/[^\d.]/gu, "").replace(/\.$/u, "");
    return !held.includes(found[0].toLowerCase()) && !new RegExp(`(?<![\\d.])${figure.replace(/\./gu, "\\.")}(?![\\d])`, "u").test(heldFigures);
  });
}

/** What an idea delivers: a name and a line, as the person sees them. */
export interface Deliverable {
  readonly name: string;
  readonly line: string;
}

/**
 * Whether an idea says something its sources do not, or promises what the Sylo does not do: it has the Sylo pay, buy, call or text (in its words, its topic or
 * what it delivers), or it carries a web or mail address, or an amount or long number, that none of the sources it rests on holds. `fields` are the idea's own
 * words (title, body, why, topic), `sources` the words of the notes, chats and lists it rests on.
 */
export function saysTooMuch(fields: readonly string[], deliverables: readonly Deliverable[], sources: readonly string[]): boolean {
  const lines = deliverables.flatMap((each) => [each.name, each.line]);
  const own = [...fields, ...lines].map(asciiDigits);
  const named = lines.map((words) => asciiDigits(words).trim());
  if (own.some((words) => DOES_NEVER.test(words) || PAYS.test(words)) || named.some((words) => DELIVERS_NEVER.test(words))) {
    return true;
  }
  const held = asciiDigits(sources.join("\n")).toLowerCase();
  const all = own.join("\n");
  return ADDRESSES.some((address) => [...all.matchAll(address)].some((found) => !held.includes(found[0].toLowerCase()))) || numbersNotHeld(all, held);
}
