// What a page that is a check for people, or one that refuses the task, is, shared by the command line (which tells the task) and the host (which times
// how long one stands). Read from the facts the box tells of the page (the browser-box spec, rule 32, change `page-standing-told`): the HTTP status its main
// document came with, and a check or a vendor's refusal the box found by the page's structure. Never from the page's words.
import type { Observation } from "@sylo/protocol/box/observation";
import { scopeOf } from "@sylo/protocol/box/scope";
import type { CheckKind } from "@sylo/protocol/box/standing";

// Temu's own verification page, which it sends the browser to when it has judged it a robot: the address `/bgn_verification.html`, and only on temu.com,
// since any page can serve a path and this is no mark on another site.
const TEMU_SITE = "temu.com";
const TEMU_BLOCK_PATH = /^\/bgn_verification\.html$/i;
/** The statuses a site refuses a browser with: forbidden, and too many requests. */
const REFUSING_STATUSES: ReadonlySet<number> = new Set([403, 429]);
/**
 * How many times the task looks at a check again after the first, trying to get past it as the person would, before the check stands (the commands
 * spec, rule 85: "after three tries"): the watch's grace is never short of the task's own tries, and a task goes on in their Chrome after them (rule 140).
 */
export const CHECK_TRIES = 3;

/**
 * How a page stands against the task: it refuses outright (`block`), asks to be proved a person and may clear by itself (`check`), loaded and shows
 * nothing though the task saw something at its address before (a shop that wipes its page once it has seen the box: `check` too), shows nothing on a
 * first look with no such history (`blank`: it may be a canvas, a viewer or a slow page, so it is waited on and asked about, and never moved).
 * A sign-in page is none of these: the task stays in the cloud browser and the person fills it in on the sign-in card (rule 105).
 */
export type Standing = "block" | "check" | "blank";

/** What the task has seen of the site so far, which tells a page that went wrong from one that was never right. */
export interface Seen {
  /** The last address the task saw with something on it, which tells a page that was wiped from one that never showed anything. */
  readonly shown?: string;
}

/** The checks for people the box knows by their structure (`CHECK_KINDS`). */
export type Captcha = CheckKind;

/** The check for people the page shows that still asks, as the box found it by the page's structure; undefined when there is none or it was passed. */
export function captchaOf(observation: Observation): Captcha | undefined {
  return observation.check;
}

/**
 * Whether the page refuses the task outright, and by what: a vendor's own refusal (`refused`), a verification address (`address`), or a 403 or 429 status
 * with no check on the page to pass (`status`). A sign-in page is none, whatever its status: a resource that answers a signed-out visitor with a 403 asks for a
 * login, which the person fills in on the sign-in card in the cloud browser (rule 105). Undefined when it isn't.
 */
export function blockOf(observation: Observation): "refused" | "address" | "status" | undefined {
  if (observation.refused !== undefined) {
    return "refused";
  }
  if (isBlockAddress(observation.url)) {
    return "address";
  }
  const status = observation.status;
  return status !== undefined && REFUSING_STATUSES.has(status) && observation.check === undefined && !isLoginWall(observation) ? "status" : undefined;
}

/** Whether the page is a server's own error, by its status (500 or more). Never a sign-in page. Not part of `standingOf`. */
export function serverErrorOf(observation: Observation): boolean {
  return observation.status !== undefined && observation.status >= 500 && !isLoginWall(observation);
}

/**
 * Whether the page asks the visitor to sign in: a password field, or a field the box marks as a sign-in's (rule 78). Such a page is no block, whatever
 * status it came with: the task stays in the cloud browser and the person signs in on the sign-in card (rule 105).
 */
export function isLoginWall(observation: Observation): boolean {
  return observation.nodes.some((node) => node.role === "password" || node.states.some((state) => state.startsWith("fills-")));
}

// A file the browser shows in its own viewer rather than as a page: the PDF viewer and a bare image are an embedded plugin or an unnamed picture to the
// accessibility tree, so such a page loads with a title and no elements and is not a page that was wiped. By the address's file name, or by the title the
// viewer gives it (the file's name, an image's with its size after it, `photo.jpg (800×600)`).
const DOCUMENT_FILE = /\.(?:pdf|png|jpe?g|gif|webp|avif|bmp|svg|ico|tiff?|heic|txt|csv|json|xml|mp4|webm|mp3|wav|ogg)$/i;
const IMAGE_TITLE = /\(\d+\s*[×x]\s*\d+\)$/u;

/** Whether the page is a document the browser shows in its viewer (a PDF, an image, a text file), which has no elements to read and is no check. */
export function isDocument(observation: Observation): boolean {
  const title = observation.title.trim();
  if (DOCUMENT_FILE.test(title) || IMAGE_TITLE.test(title)) {
    return true;
  }
  // The address up to its query and fragment: `https://shop.example.com/files/a.pdf?download=1` is a PDF.
  const path = observation.url.split(/[?#]/u)[0] ?? "";
  return DOCUMENT_FILE.test(path);
}

/**
 * How the page stands against the task, or undefined when it is an ordinary page. A page with nothing on it stands as a `check` only when the task
 * saw something at this very address before (`seen.shown`); on a first look it is `blank`, which is waited on and asked about but never moved on.
 */
export function standingOf(observation: Observation, seen: Seen = {}): Standing | undefined {
  if (blockOf(observation) !== undefined) {
    return "block";
  }
  // A sign-in page is neither, whatever its status: the person fills it in on the sign-in card in the cloud browser, and it never goes to their Chrome. A
  // vendor's refusal returned above, with or without a password field. A check that still asks, on the sign-in page or anywhere, is a check: no submit
  // passes it, so it is never read as a refused password.
  if (captchaOf(observation) !== undefined) {
    return "check";
  }
  if (isLoginWall(observation)) {
    return undefined;
  }
  const check = challengeOf(observation);
  if (check !== undefined) {
    return check === "empty" && (seen.shown === undefined || addressKey(seen.shown) !== addressKey(observation.url)) ? "blank" : "check";
  }
  return undefined;
}

/** Whether an address is a vendor's verification page by its address alone (Temu's), which is a block and no place a task came from or can be sent back to. */
export function isBlockAddress(url: string): boolean {
  return onTemu(url) && TEMU_BLOCK_PATH.test(pathOf(url));
}

/**
 * Whether an address is a verification page of any site: a block address, or any address that carries a `verifyCode`. The code is the cloud box's own, so
 * such an address is never opened in the person's Chrome (the commands spec, rule 140); it is no mark that a page blocks the task, which a page could write.
 */
export function isVerificationAddress(url: string): boolean {
  if (isBlockAddress(url)) {
    return true;
  }
  try {
    return queryOf(new URL(url).search).some(([key]) => key.toLowerCase() === "verifycode");
  } catch {
    return false;
  }
}

/**
 * The address a task goes on at in the person's Chrome when the one it stands on is a verification page's: the page that sent it there (its `from`),
 * when that is a page of the same host that is no verification page itself, else the site's front page. An ordinary address is its own.
 */
export function addressToGoOn(url: string): string {
  if (!isVerificationAddress(url)) {
    return url;
  }
  let here: URL;
  try {
    here = new URL(url);
  } catch {
    return url;
  }
  const from = queryOf(here.search).find(([key]) => key === "from")?.[1];
  if (from !== undefined) {
    try {
      const back = new URL(from);
      if (back.protocol === "https:" && back.hostname.toLowerCase() === here.hostname.toLowerCase() && !isVerificationAddress(back.href)) {
        return back.href;
      }
    } catch {
      // A `from` that is no address is none.
    }
  }
  return `${here.protocol}//${here.host}/`;
}

/** The pairs of a query string, decoded; a pair that does not decode is skipped. */
function queryOf(search: string): [string, string][] {
  return search
    .replace(/^\?/u, "")
    .split("&")
    .flatMap((pair) => {
      const at = pair.indexOf("=");
      try {
        return [
          [decodeURIComponent(at < 0 ? pair : pair.slice(0, at)), at < 0 ? "" : decodeURIComponent(pair.slice(at + 1).replace(/\+/gu, " "))] as [
            string,
            string,
          ],
        ];
      } catch {
        return [];
      }
    });
}

function onTemu(url: string): boolean {
  try {
    return scopeOf(new URL(url).hostname) === TEMU_SITE;
  } catch {
    return false;
  }
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return "";
  }
}

function addressKey(url: string): string {
  return url.trim().replace(/#.*$/u, "").replace(/\/$/u, "");
}

/**
 * Whether the page is a check for people the task waits on and then tries, or one that refuses it: a page that refuses outright (`blockOf`), a check the box
 * found by the page's structure that still asks (`widget`), or a loaded page that shows nothing at all, titled or not, as a shop that refused the box does
 * (not a document the browser shows in its viewer, which has nothing to read by nature). Undefined when it isn't.
 */
export function challengeOf(observation: Observation): "refused" | "address" | "status" | "widget" | "empty" | undefined {
  const blocked = blockOf(observation);
  if (blocked !== undefined) {
    return blocked;
  }
  if (captchaOf(observation) !== undefined) {
    return "widget";
  }
  const loading = observation.action?.endsWith("The page is still loading.") === true;
  const blank = observation.url === "about:blank" || observation.url.startsWith("chrome-error:");
  // A page that has loaded and shows nothing, whatever its title says: a site that wipes its page once it has seen the box (a shop that opens for a
  // second, then goes blank) refuses it as surely as a check does, and stands as one.
  return observation.nodes.length === 0 && observation.more === 0 && !loading && !blank && !isDocument(observation) ? "empty" : undefined;
}
