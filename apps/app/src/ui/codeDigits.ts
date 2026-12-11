/**
 * What a change to the field means as a code: its digits, the first `length` of them. No `maxLength` on the
 * input itself: the platform would cut a paste of "123 456" or "123-456" to six CHARACTERS before this ran,
 * leaving five digits. A whole code arriving in one change (paste, SMS autofill) is read whole.
 */
export function codeDigits(text: string, length = 6): string {
  return text.replace(/\D/g, "").slice(0, length);
}
