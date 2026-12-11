// Whether a lone email or username field is a sign-in's (rule 78, the sign-in cue): pure, so it is tested without Chrome. `#stepOf` reads the page
// (`CUE_SCRIPT`, the frames' addresses) and this decides. A field without a cue is no username step: it is neither marked nor offered.
import { atPersonOnlyPage } from "@sylo/protocol/box/identity-pages";
import { holdsSignInCue, signInPath } from "@sylo/protocol/box/sign-in-words";

/** What `CUE_SCRIPT` read of the field's scope: its nearest dialog, or its document. */
export interface CueScope {
  /** The scope is a dialog (`<dialog>`, `role=dialog`, `role=alertdialog` or `aria-modal`), not the whole document. */
  readonly dialog: boolean;
  /** The scope holds a password input of any visibility. */
  readonly password: boolean;
  /** The field sits in a shadow root, whose text the scope's text may not hold: a sign-in widget in one is not told apart, so it has the cue. */
  readonly shadow: boolean;
  /**
   * The scope's text, the first `CUE_TEXT_LIMIT` characters: its dialog's label or its document's title, its `innerText`, the text of the open shadow roots under it, the
   * values of its submit and plain buttons and the `aria-label` of its buttons and links. Never a field's value.
   */
  readonly text: string;
  /** Text of the scope was left unread or cut: it was longer than `CUE_TEXT_LIMIT` characters, or a part after those was never looked at. */
  readonly long: boolean;
}

/** The longest scope text `CUE_SCRIPT` reads; a longer scope counts as a cue. */
export const CUE_TEXT_LIMIT = 20000;

/** Whether an address is a sign-in page: a person-only page (a sign-in or OAuth host or path) or a sign-in path segment. */
export function signInAddress(address: string): boolean {
  return atPersonOnlyPage(address) || signInPath(address);
}

/** Whether a field's own `autocomplete` names the account's identifier (`username`, `webauthn`); `email` alone is not a cue. */
export function usernameAutocomplete(autocomplete: string | undefined): boolean {
  return (autocomplete ?? "")
    .toLowerCase()
    .split(/[\t\n\f\r ]+/u)
    .some((token) => token === "username" || token === "webauthn");
}

/**
 * Whether a field has a sign-in cue, any of: its own `autocomplete` (`username`, `webauthn`); its frame's or the page's address a sign-in page; a
 * password input in its scope; the field in a shadow root; sign-in words in its scope's text. `scope` is undefined when the script failed or returned nothing, which counts as a
 * cue, as does a scope too long to read: every doubt keeps the mark.
 */
export function hasSignInCue(read: {
  readonly autocomplete: string | undefined;
  readonly addresses: readonly string[];
  readonly scope: CueScope | undefined;
}): boolean {
  if (usernameAutocomplete(read.autocomplete) || read.addresses.some(signInAddress)) {
    return true;
  }
  const scope = read.scope;
  return scope === undefined || scope.long || scope.shadow || scope.password || holdsSignInCue(scope.text);
}
