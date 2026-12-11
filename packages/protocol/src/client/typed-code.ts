// Whether words the person typed are only a code (client protocol, rule 739 and the connectors spec's rule 32). The phone's composer and your Sylo's
// `#admit` ask the same question here, so a code typed in a chat is taken the same way wherever the message is first read. Pure and dependency-free.

/**
 * A code, when the whole of `text` is one as the connectors spec's rule 32 reads a code: a number run (4 to 10 digits, or 2 or 3 groups of 2 to 5 joined
 * by one space or `-` each, 4 to 10 digits in all) with its joiners taken out, or a letter run of 6 to 10 capitals and digits holding at least two digits
 * and a letter. Undefined for any other words: a message is a message unless it is only this.
 */
export function codeOf(text: string): string | undefined {
  const typed = text.trim();
  const digits = typed.replace(/[ -]/g, "");
  if (/^\d{4,10}$/.test(typed) || (/^\d{2,5}(?:[ -]\d{2,5}){1,2}$/.test(typed) && digits.length >= 4 && digits.length <= 10)) {
    return digits;
  }
  if (/^[A-Z0-9]{6,10}$/.test(typed) && (typed.match(/\d/g)?.length ?? 0) >= 2 && /[A-Z]/.test(typed)) {
    return typed;
  }
  return undefined;
}

/** A date written as eight digits (1900 to 2099), which is never a code. */
const EIGHT_DIGIT_DATE = /^(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;

/**
 * The code in words typed in the chat's composer, which is stricter than `codeOf` because a miss there is a message sent to the model and a hit
 * is words that never reach the chat. With the box's field count (`parts`) known, a code of exactly that many characters, joiners allowed; with
 * none, one run of 6 to 8 digits that is not a date (unbroken, or two equal groups of 3 or 4) or a letter run `codeOf` takes. A year, a phone number, a
 * date or a short number is a message.
 */
export function typedCodeOf(text: string, parts: number | undefined): string | undefined {
  const code = codeOf(text);
  if (code === undefined) {
    return undefined;
  }
  if (parts !== undefined) {
    return [...code].length === parts ? code : undefined;
  }
  const typed = text.trim();
  if (/^\d+$/.test(typed)) {
    return /^\d{6,8}$/.test(typed) && !EIGHT_DIGIT_DATE.test(typed) ? typed : undefined;
  }
  // as a text message writes one: two groups of 3 or 4 digits, "482 913" or "1234-5678" (a phone number or a date is not two equal groups)
  if (/^(?:\d{3}[ -]\d{3}|\d{4}[ -]\d{4})$/.test(typed)) {
    return EIGHT_DIGIT_DATE.test(code) ? undefined : code;
  }
  return /^[A-Z0-9]+$/.test(typed) ? typed : undefined;
}
