// What the box's clipboard may put on the device's: the text a page copies in the moment after the person's own tap or key while they hold control
// (a page's Copy button, a selection and Ctrl or Command with C). A page that copies on its own, text an earlier click left on the box's
// clipboard and the echo of the person's own paste reach nothing here (the browser-box spec, rule 128).

import { MAX_COPIED_CHARS } from "@sylo/protocol/box/view";

/** How long after the person's last tap or key the box's clipboard may reach the device's. */
export const COPY_WINDOW_MS = 3000;
/** How long after the device put text on the box's clipboard (a paste) the box telling of that same text is its echo. */
export const COPY_ECHO_MS = 2000;
/** The most characters one copy carries to the device: a longer text is not put on its clipboard, and the person is told. */
export const COPY_MAX_CHARS = MAX_COPIED_CHARS;

/** What a page copied that reaches the device: the text, or that it was longer than one copy carries (nothing of it is kept). */
export type PageCopy = { readonly text: string } | { readonly tooLong: true };

/** The most texts one tap or key lets through: a page that copies again and again after one tap gets the first few. */
export const COPY_PER_TOUCH = 3;

/** A short fingerprint of a text and its length, so the gate can tell a paste's echo without keeping what the person pasted (it may be a password). */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at++) {
    hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193) >>> 0;
  }
  return `${text.length}:${hash}`;
}

/** What a text the box's clipboard just told of is to the device: let through, too long to carry, or not the person's copy. */
export type CopyVerdict = "pass" | "long" | "no";

export class CopyGate {
  #until = 0;
  #left = 0;
  /** The last text this gate saw put on the box's clipboard by the device (a paste) or passed to it, by fingerprint, and when. */
  #pasted: { readonly print: string; readonly at: number } | undefined;
  #passed: { readonly print: string; readonly at: number } | undefined;
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** The person tapped or pressed a key in the page: what the page copies in the next moments is theirs. */
  touch(): void {
    this.#forgetOld(this.#now());
    this.#until = this.#now() + COPY_WINDOW_MS;
    this.#left = COPY_PER_TOUCH;
  }

  /** The device put `text` on the box's clipboard for the page to paste: the box telling of it next is no copy. */
  pasted(text: string): void {
    this.#pasted = { print: fingerprint(text), at: this.#now() };
  }

  /** The fingerprints of what was pasted or passed are not kept past the moment they are looked for. */
  #forgetOld(now: number): void {
    if (this.#pasted !== undefined && now - this.#pasted.at > COPY_ECHO_MS) {
      this.#pasted = undefined;
    }
    if (this.#passed !== undefined && now - this.#passed.at > COPY_ECHO_MS) {
      this.#passed = undefined;
    }
  }

  /** Whether the person acted a moment ago: a copy too long to carry (the extension says so without the text) is then worth telling them of. */
  open(): boolean {
    return this.#now() <= this.#until;
  }

  /** Whether the text the box's clipboard just told of may pass: the person acted a moment ago, it is text and it is not their own paste coming back. */
  admits(text: string): CopyVerdict {
    const now = this.#now();
    this.#forgetOld(now);
    if (text === "" || now > this.#until || this.#left <= 0) {
      return "no";
    }
    const print = fingerprint(text);
    const recent = (seen: { readonly print: string; readonly at: number } | undefined) =>
      seen !== undefined && seen.print === print && now - seen.at <= COPY_ECHO_MS;
    // (the paste's echo, and the same text twice: the page's copy told once by the Copy button's ask and once by the page)
    if (recent(this.#pasted) || recent(this.#passed)) {
      return "no";
    }
    this.#left -= 1;
    if (text.length > COPY_MAX_CHARS) {
      return "long";
    }
    this.#passed = { print, at: now };
    return "pass";
  }
}
