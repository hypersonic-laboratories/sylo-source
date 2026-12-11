// A site's own sign-in page that is safe to load again: the one reading the edge's sign-in flow (going back to the page the person named after the start check loaded the site's root) and
// `sylo browser signin --site` (staying on that page) share, so neither can take for a sign-in page what the other would not.

/** A path that ends in a sign-in page's own name ("/login", "/practice-test-login/", "/Login.action"). */
const SIGN_IN_PAGE = /(?:^|[-_/])(?:sign[-_]?in|log[-_]?in)(?:\.[a-z]+)?\/?$/iu;
/** The words of a step that changes something when it is loaded: a sign-out, a callback, a one-time link, a sign-up, a reset. */
const LOADS_WITH_EFFECT =
  /log[-_ ]?out|sign[-_ ]?out|log[-_ ]?off|sign[-_ ]?up|register|callback|session|verify|oauth|confirm|token|magic|invite|unsubscribe|activate|reset|check[-_ ]?(?:your[-_ ])?(?:e-?mail|inbox|mail)|e-?mail[-_ ]?sent|link[-_ ]?sent|inbox|otp|passwordless/iu;

/**
 * The host of an address that is a sign-in page safe to load again, or undefined: an https address on its default port, with no user or password, no query and no fragment, whose path
 * ends in a sign-in page's name and holds no word of a step that acts when it is loaded. The words are read in the path as the site reads it (a percent-encoded "magic" is "magic"),
 * and a path that does not decode is none.
 */
export function signInPageHost(address: string | undefined): string | undefined {
  if (address === undefined) {
    return undefined;
  }
  let url: URL;
  let path: string;
  try {
    url = new URL(address);
    path = decoded(url.pathname);
  } catch {
    return undefined;
  }
  const plain =
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.host === url.hostname &&
    url.search === "" &&
    !url.href.includes("#") &&
    !url.href.includes("?") &&
    url.hostname !== "";
  // The words of a step that acts are looked for in the path as written, as decoded, and as a server that folds look-alike letters (a fullwidth "m") would read it; the sign-in name is read as decoded.
  const folded = path.normalize("NFKC");
  const acts = [url.pathname, path, folded].some((each) => LOADS_WITH_EFFECT.test(each));
  return plain && SIGN_IN_PAGE.test(path) && !acts ? url.hostname : undefined;
}

/** The most times a path is percent-decoded: a path that still has an escape after that is nested more deeply than any site writes one, and is none. */
const MAX_DECODES = 3;

/** `pathname` decoded until it stops changing, so a word written as `%256D` (a "%6D", a "m") is read as the word it is; throws for a path that does not decode or that is still nested after `MAX_DECODES`. */
function decoded(pathname: string): string {
  let path = pathname;
  for (let times = 0; times < MAX_DECODES; times += 1) {
    const next = decodeURIComponent(path);
    if (next === path) {
      return path;
    }
    path = next;
  }
  if (decodeURIComponent(path) !== path) {
    throw new URIError("a path nested too deeply");
  }
  return path;
}
