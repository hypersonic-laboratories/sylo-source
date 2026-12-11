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

/** Seconds left, as a countdown reads them: 0:30, 0:05. */
export function countdown(seconds: number): string {
  const whole = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
