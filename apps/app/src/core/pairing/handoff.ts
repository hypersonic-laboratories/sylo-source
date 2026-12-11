// A pairing code handed over from a link the app was opened with, or a QR its own scanner read (link.ts), to the pairing screens: kept in
// memory only, read once. A code never goes into a route's URL or its params, which the web build shows in the address bar and keeps in
// history (the pairing code spec keeps codes in a link's fragment alone), so whatever reads a link hands the code here and opens the pairing
// screens, which take it from here.

interface Handed {
  readonly code: string;
  /** The code came from the Sylo extension on this Mac, by way of the app's host, not from a link or a scan: only a Chrome's offer may be approved. */
  readonly fromExtension: boolean;
  /** This Mac's own name, as the app's host read it with the code: what the sheet compares with the name the offer says. */
  readonly computer?: string;
}

let handed: Handed | undefined;

/**
 * Hands `code` (as the link carried it) to the next pairing screen that opens; a code handed before and not taken yet is replaced.
 * `fromExtension` marks a code the extension on this Mac handed to the app's host: the screen that takes it then approves a Chrome's offer
 * and declines any other. It is kept beside the code and taken with it.
 */
export function handOffCode(code: string, options?: { readonly fromExtension?: boolean; readonly computer?: string }): void {
  handed = { code, fromExtension: options?.fromExtension === true, ...(options?.computer === undefined ? {} : { computer: options.computer }) };
}

/** The code handed over and not taken yet, once: a second call gives nothing until another is handed. */
export function takeHandedCode(): string | undefined {
  return takeHanded()?.code;
}

/** The handed code with where it came from, once. */
function takeHanded(): Handed | undefined {
  const taken = handed;
  handed = undefined;
  return taken;
}

/** Whether a code waits to be taken, without taking it: what picks the screen it starts on (approving when signed in, joining when not). */
export function hasHandedCode(): boolean {
  return handed !== undefined;
}

/** What takes a handed code: a pairing core, as the side that types one. */
export interface TakesCode {
  type(): void;
  setTyped(text: string): void;
  submit(): void;
  /** The approving side: from now until it types or shows again, it approves a Chrome's offer and declines any other. */
  requireChrome?(computer?: string): void;
}

/**
 * Takes the code handed over, when one waits, into `core` as a code typed and submitted; says whether one did. A code from the extension goes
 * only to a core that holds it to a Chrome's offer: any other is dropped, so nothing but the approving side ever acts on it.
 */
export function typeHandedCode(core: TakesCode): boolean {
  const taken = takeHanded();
  if (taken === undefined) {
    return false;
  }
  if (taken.fromExtension && core.requireChrome === undefined) {
    return false;
  }
  core.type();
  if (taken.fromExtension) {
    core.requireChrome?.(taken.computer);
  }
  core.setTyped(taken.code);
  core.submit();
  return true;
}
