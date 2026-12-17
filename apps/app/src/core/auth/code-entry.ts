import { holdsDigit, isLetterCode, LETTER_CODE_LENGTH } from "@sylo/protocol/api/auth";

/** A code from an email or a text: six digits. */
export const CODE_LENGTH = 6;

export interface CodeEntry {
  /** The digits the field holds: at most six, whatever else was typed or pasted around them. */
  readonly digits: string;
  /** A whole code that wasn't there before, so it goes now: a seventh keystroke that leaves the same six never spends another attempt. */
  readonly isNew: boolean;
}

/** What a change to a code field means. The field takes no maxLength: the platform would cut a pasted " 123456" to six characters first. */
export function codeEntry(text: string, before: string): CodeEntry {
  const digits = text.replace(/\D/g, "").slice(0, CODE_LENGTH);
  return { digits, isNew: digits.length === CODE_LENGTH && digits !== before };
}

export interface LetterEntry {
  /** The letters the field holds, upper case: at most eight, and none once a digit came. */
  readonly letters: string;
  /** The text held a digit of any script: none of it is kept, so nothing of it is ever sent. */
  readonly digit: boolean;
  /** A whole code that wasn't there before, so it goes now. */
  readonly isNew: boolean;
  /** Why eight letters or more are no code to send: one the codes never have (`outside`), or more than eight (`long`, the field keeping what it held). */
  readonly refused?: "outside" | "long";
}

/**
 * What a change to the code field of a server of the person's own means: its letters, or a text holding a digit, dropped whole. Only a text whose
 * letters are a code goes, whatever marks came with it, or a code pasted after full wells: none is cut out of a longer text.
 */
export function letterEntry(text: string, before: string): LetterEntry {
  if (holdsDigit(text)) {
    return { letters: "", digit: true, isNew: false };
  }
  const letters = text.replace(/[^A-Za-z]/g, "").toUpperCase();
  const pastedAfter = before.length === LETTER_CODE_LENGTH && letters.startsWith(before) ? letters.slice(LETTER_CODE_LENGTH) : letters;
  const code = [letters, pastedAfter].find(isLetterCode);
  if (code !== undefined) {
    return { letters: code, digit: false, isNew: code !== before };
  }
  if (letters.length > LETTER_CODE_LENGTH) {
    return { letters: before, digit: false, isNew: false, refused: "long" };
  }
  return letters.length === LETTER_CODE_LENGTH ? { letters, digit: false, isNew: false, refused: "outside" } : { letters, digit: false, isNew: false };
}

/** Seconds left, as a countdown reads them: 0:30, 0:05. */
export function countdown(seconds: number): string {
  const whole = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
