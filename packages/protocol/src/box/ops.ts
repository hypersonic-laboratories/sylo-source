// The ops of the browser-box spec (docs/specs/browser-box/v1.md): what your Sylo may ask its own browser box to do, what each op takes, and the
// command code each answer becomes. Your Sylo checks a call here before sending it; the broker in the box checks it again.
import { decodeBase64url } from "../base64url.ts";
import { isHost, isOrigin } from "../origin.ts";
import { isExtractSelector, MAX_EXTRACT_LIMIT, MAX_EXTRACT_SKIP, parseExtractFields } from "./extract.ts";
import { BOX_MINOR } from "./frames.ts";
import { isJpegOfSize } from "./jpeg.ts";
import { SHAPE_MAX, SHAPE_MIN } from "./view.ts";

/** What an op does: nothing to the page, the tabs, the profile or the views, or something it may change. */
export const boxOpClasses = ["see", "change"] as const;
/** The codes a box answers with, in the order its pipeline reports them (rule 62). */
export const boxCodes = [
  "unsupported",
  "invalid_args",
  "budget",
  "person_active",
  "clipboard",
  "not_found",
  "stale_ref",
  "changed",
  "wrong_kind",
  "secret_field",
  "bad_seal",
  "code_parts",
  "unsafe_frame",
  "out_of_order",
  "exists",
  "busy",
  "no_relay",
  "obscured",
  "bad_archive",
  "bad_answer",
  "load_failed",
  "no_request",
  "too_large",
  "failed",
] as const;
/** Why a checkout's total isn't certain (rule 116), in the order the rule reports them. */
export const uncertainTotals = ["unknown_currency", "no_total", "totals_differ"] as const;
/** The role words an observation writes for nodes calls can act on, which get refs (rule 34). */
export const actionableRoles = [
  "button",
  "link",
  "textbox",
  "searchbox",
  "password",
  "combobox",
  "listbox",
  "option",
  "checkbox",
  "radio",
  "switch",
  "slider",
  "spinbutton",
  "tab",
  "menuitem",
  "treeitem",
] as const;
/** The role words of nodes an observation lists for what they say, without a ref (rule 34). */
export const contentRoles = ["heading", "text", "image", "dialog", "alert", "status", "table", "row", "cell", "header", "region", "form"] as const;
/** The content roles only a rich layout lists (rule 197): a plain observation never writes them, so nothing that reads one sees them. */
export const richRoles: ReadonlySet<string> = new Set(["status", "table", "row", "cell", "header"]);
/** The content roles only an outline lists (rule 199): a page's landmarks and its forms. No other observation writes them. */
export const outlineRoles: ReadonlySet<string> = new Set(["region", "form"]);
/** The role words an outline lists, each with a ref (rule 199): the parts of a page `observe` reads one of with `ref`. Their refs name a part to read, and no call acts on one. */
export const sectionRoles = ["heading", "dialog", "region", "form"] as const;
export type SectionRole = (typeof sectionRoles)[number];
/** A node's states, in the order an observation writes them (rule 35). */
export const nodeStates = [
  "focused",
  "disabled",
  "required",
  "invalid",
  "readonly",
  "checked",
  "unchecked",
  "mixed",
  "selected",
  "expanded",
  "collapsed",
  "filled",
  "fills-username",
  "fills-password",
  "fills-code",
] as const;

export type BoxOpClass = (typeof boxOpClasses)[number];
export type BoxCode = (typeof boxCodes)[number];
export type ActionableRole = (typeof actionableRoles)[number];
export type ContentRole = (typeof contentRoles)[number];
export type RoleWord = ActionableRole | ContentRole;
export type NodeState = (typeof nodeStates)[number];
export type UncertainTotal = (typeof uncertainTotals)[number];
/** How a call of a browser op ended for the command line: refused, failed, or with no result at all (rule 63). */
export type BoxOutcome = "refused" | "failed" | "lost";
/** The command codes a box's answer becomes in the error the model reads (the commands spec). */
export type BoxCommandCode =
  | "internal_error"
  | "not_allowed"
  | "not_found"
  | "unavailable"
  | "page_changed"
  | "invalid_flag_value"
  | "hand_over"
  | "interrupted"
  | "browser_unreachable";
/**
 * What a `press` does to a field's text (rules 70 and 71): a navigation key moves the focus, the caret or the page, or submits; a clipboard
 * key copies, cuts or pastes; any other key may put text in the field or take some out.
 */
export type KeysKind = "navigation" | "clipboard" | "editing";

/**
 * The minor that added filling a sign-in (rules 74 to 83): the own ops `fill_offer`, `fill` and `fill_end` and the codes `bad_seal` and
 * `unsafe_frame`, sent only on a connection of this minor or later.
 */
export const FILL_MINOR = 4;
/**
 * The minor that added paying at a recognised processor (rules 92 to 102): the own ops `pay_offer`, `pay_start`, `pay_part`, `pay_fulfill` and
 * `pay_end` and the codes `no_request` and `bad_answer`, sent only on a connection of this minor or later.
 */
export const PAY_MINOR = 5;
/**
 * The minor that added opening the link a site emailed the person (rule 190): the own op `open_signin_link`, sent only on a connection of this minor
 * or later. It is the box's `hello.minor` from 32; the spec's 1.65 is the version that wrote it.
 */
export const SIGNIN_LINK_BOX_MINOR = 32;
/**
 * The minor that added reading a checkout (rules 111 to 119): the own ops `checkout_read` and `checkout_submit`, sent only on a connection of
 * this minor or later.
 */
export const CHECKOUT_MINOR = 6;
/**
 * The minor that added windows (rules 120 to 125): the argument `window` on the browser ops, fill_offer, checkout_read and view_open, and the
 * ops `window_new` and `window_close`, accepted only on a connection of this minor or later.
 */
export const WINDOW_MINOR = 7;
/**
 * The minor from which a window of a Chrome that went away by itself is said to be (change `chrome-went-away`): a call naming one, or naming none once the first
 * window went with it, is `not_found` with `detail` `chrome_restarted`, so your Sylo opens the task's page again in a window of its own and tells the task.
 */
export const CHROME_GONE_MINOR = 48;
/** The `detail` of a `not_found` for a window that went with its Chrome (`CHROME_GONE_MINOR`). */
export const CHROME_RESTARTED = "chrome_restarted";
/**
 * The minor that added one-time codes (rules 130 to 135): a code group offered whole, `parts` on a `fill_offer`'s answer and the code
 * `code_parts`, sent only on a connection of this minor or later.
 */
export const CODE_GROUP_MINOR = 9;
/**
 * The minor from which, on a connection of it or later, a code group fills on a page that moves the focus on to the group's next field as each
 * fills (rule 133), and a group's field of no kind beside a code's field is of the kind `code` (rules 76 and 132).
 */
export const ADVANCING_GROUP_MINOR = 10;
/**
 * The minor that added downloads and uploads (rules 136 to 142): the own ops `downloads`, `download_part`, `download_end` and `upload`, sent
 * only on a connection of this minor or later.
 */
export const DOWNLOAD_MINOR = 11;
/**
 * The minor that added paying at a token recogniser (rules 143 to 145): the own op `pay_again`, which hands out the processor's second request,
 * sent only on a connection of this minor or later.
 */
export const TOKEN_PAY_MINOR = 12;
/**
 * The minor that added a window's still (rules 157 and 158): the own op `window_thumb`, sent only on a connection of this minor or later.
 * Browser-box minors 13 to 17 added no op, so this is the first minor whose box lists anything new since 12.
 */
export const BOX_THUMB_MINOR = 18;
/** The narrowest and widest a still is asked at, in pixels (rule 157), and the width it has without being asked (rule 157). */
export const BOX_MIN_THUMB_WIDTH = 64;
export const BOX_MAX_THUMB_WIDTH = 256;
export const BOX_DEFAULT_THUMB_WIDTH = 128;
/** The most bytes of picture a still holds (rule 157): 12288, which as base64url and a few members fits a result of 20000 code points (rule 31). */
export const BOX_MAX_THUMB_BYTES = 12_288;
/**
 * The minor that added bringing a view's window to the front (rule 159): the own op `view_show`, sent only on a connection of this minor or
 * later.
 */
export const VIEW_SHOW_MINOR = 19;
/**
 * The minor that made the box your Sylo's computer too (rules 160 to 166): the computer's ops, in a line of calls of their own, sent only on a
 * connection of this minor or later.
 */
export const COMPUTER_MINOR = 21;
/**
 * The minor that added jobs on the computer (rules 195 and 196): `computer_run` takes `background`, which starts the code as a job that goes on
 * after the call, and the op `computer_jobs` lists the jobs and stops one, sent only on a connection of this minor or later.
 */
export const JOBS_MINOR = 33;
/** The most jobs running at once, and the most the box keeps a record of (the running ones and the newest that ended), rule 195. */
export const MAX_COMPUTER_JOBS_RUNNING = 4;
export const MAX_COMPUTER_JOBS_KEPT = 8;
/** The most code points of a job's latest output a listing names for each job (rule 195). */
export const MAX_COMPUTER_JOB_TAIL = 800;
/** The longest a job runs (rule 195): the box stops it there, as the hold the edge keeps for it lapses (the browser-box spec, rule 196). */
export const COMPUTER_JOB_MAX_MS = 4 * 60 * 60_000;
/**
 * A job's id (rule 195): `j`, its number in the broker's run, a hyphen and six lowercase hexadecimal digits the broker draws once when it starts, so
 * an id is never given twice in one start of the box, though the broker is started again in it.
 */
export const COMPUTER_JOB_ID = /^j[1-9][0-9]{0,5}-[0-9a-f]{6}$/;
/**
 * The minor that added what a run received (rule 161): a `computer_run` answer names how many bytes the box received over the network while the run
 * went, only on a connection of this minor or later; an older box says nothing, and a run it ran counts as having brought content in.
 */
export const COMPUTER_RECEIVED_MINOR = 34;
/**
 * The minor that added the computer's jails (rule 161): `computer_run` takes `offline` (`yes`: the code runs with no network and none of the box user's
 * home but ~/Sylo's `folder` and the read-only tools), `folder` (the one folder of ~/Sylo the run writes, and with `offline` the only one it sees) and
 * `hidden` (the folders of ~/Sylo a run with the network never sees), sent only on a connection of this minor or later. A box that cannot jail a run it
 * was asked to jail refuses it, and never runs it unjailed.
 */
export const COMPUTER_JAIL_MINOR = 35;
/**
 * The minor that added window views (change `window-views`): `view_open` takes `screencast` (`true`; with no `window` it is of the home window), a view the box serves from
 * that window's own tab by DevTools and drives through that tab alone, with control held per window; `view_control` and `view_close` answer `holders`,
 * every window held after the call. Sent only on a connection of this minor or later.
 */
export const WINDOW_VIEWS_MINOR = 36;
/**
 * The minor that added the identifier step (change `identifier-step-offer`): a `fill_offer` for a sign-in step that asks for the account's email or
 * username alone (rule 78) says so (`identifier`: `true`), and takes `step` (`identifier`) to ask for that step's place and never a password's, even on
 * a form that shows its password field. Sent only on a connection of this minor or later.
 */
export const IDENTIFIER_STEP_MINOR = 37;
/**
 * The minor that added the rich layout (rule 197): the observing ops take `layout` (`rich`), which writes the page's open dialogs and status
 * regions first, keeps a table's rows and cells, and says what a cut left out; `observe` also takes `section`. Sent only on a connection of this minor or later.
 */
export const RICH_PAGE_MINOR = 38;
/**
 * The minor that added the op `extract` (rule 198): a page's rows read by selectors into lists of values, by code of the box's own that only reads. Sent only on a connection of
 * this minor or later.
 */
export const EXTRACT_MINOR = 39;
/**
 * The minor that added typing a one-time code (change `typed-one-time-code`): `type` and `press` take `code` (`true`), which lets the call put text and keys into a field that is a
 * one-time code's and no other secret-class field. Sent only on a connection of this minor or later.
 */
export const ONE_TIME_CODE_MINOR = 40;
/**
 * The minor that added `apex` to `open_signin_link` (rule 190, change `site-of-a-shared-host`): the link, the tab and the page the load ends on are each read as one site by the site of the host, so a shared host's own address
 * (`substack.com`) is a site and a tenant of it is another. Sent only on a connection of this minor or later.
 */
export const LINK_APEX_MINOR = 41;
/**
 * The minor that added reading all of a page and acting on it as a person's hands do (rules 199 to 203, change `whole-page-and-hands`): `observe` takes `ref`, `from`,
 * `outline` and `links`; `click` takes `button`, `count` and `dialog`; `type` takes `multiline`; `wait` takes `gone`, `ref` and `until`; `look` takes `ref` and `parts`;
 * and the ops `hover`, `forward`, `reload` and `look_part`. Each is refused by a connection of an earlier minor, as a member or an op it does not list.
 */
export const WHOLE_PAGE_MINOR = 42;
/**
 * The minor that added a file put onto the computer as a stream (rules 204 to 207, change `bigger-files-in`): `computer_put` takes `sha256` on its first part
 * and `stream`, the id the box answered it with, on every later one, and so carries a file of up to `MAX_COMPUTER_STREAM_BYTES`, written part by part to a
 * file of its own in `~/Sylo`, checked whole and moved over its name. A put without them is rule 164's, of at most `MAX_COMPUTER_PUT_BYTES`.
 */
export const STREAM_PUT_MINOR = 43;
/**
 * The minor that added the box's eyes and hands (change `eyes-and-hands`): an action's outcome and a typed field's read-back in the action line, a page
 * someone else changed since the last result said so, refs new since the last look marked `*`, and a cut that keeps the page's head and its tail with a
 * line between them. Written only on a connection of this minor or later; an earlier one reads every result as before.
 */
export const EYES_HANDS_MINOR = 44;
/**
 * The minor from which the box checks Chrome's sandbox itself at a load's last part, before the cookies go in, and starts Chrome with a start's logins
 * (rules 47 and 59, change `logins-before-chrome`). Your Sylo asks `health` first, as before, only of a box below it.
 */
export const LOGINS_FIRST_MINOR = 45;
/**
 * The minor that added the hands on a page's own widgets (change `hard-widgets`): an `upload` of several files to one field (`several`), and a `scroll`
 * with both `ref` and `direction`, which turns the wheel inside the panel the node is in. Your Sylo sends neither to a browser of an earlier minor.
 */
export const HARD_WIDGETS_MINOR = 46;
/** Which file of several an `upload` part brings to one field (rule 142, change `hard-widgets`): the first, one between, or the last, with which the field gets them all. */
export const uploadSeveral = ["first", "next", "last"] as const;
export type UploadSeveral = (typeof uploadSeveral)[number];
/** The roles `select` picks from in a list the page draws (rule 38, change `hard-widgets`): options only, as a menu's items are `click`ed and judged as presses are. */
export const LISTED_OPTION_ROLES: readonly RoleWord[] = ["option"];
/** The `detail` of a `select` refused `not_found` once the list it opened shows no option by that name (rule 38): the list is left open for your Sylo to read. */
export const LIST_OPEN = "list_open";
/** The `detail` of an `upload` refused `wrong_kind` for several files where the field takes one (rule 142). */
export const ONE_FILE = "one_file";
/** The `detail` of an `upload` refused `wrong_kind` because its node is no file field and would be pressed, which the call didn't say was judged (`press`, rule 142). */
export const UPLOAD_PRESSES = "presses";
/**
 * The minor from which `click_at` takes `hold`, the seconds the button stays down before it comes up (rule 184, change `press-and-hold`): what a
 * check for people that asks to press and hold wants. Your Sylo sends it only to a browser of this minor or later (`olderBrowserRefusal`).
 */
export const HOLD_MINOR = 49;
/**
 * The minor from which a `computer_put` may be an edit (rule 212, change `edit-in-the-box`): `before` and `after` in place of a file's parts. It is a form of
 * the put and no op of its own, as a `hello` lists at most `MAX_BOX_OPS` and an edge of an earlier minor refuses a longer one.
 */
export const COMPUTER_EDIT_MINOR = 50;
/**
 * The minor from which a `computer_put` over a file that holds a hidden key puts the key back where its mark stands as it stood, and answers how many
 * (rule 164, change `keys-kept-in-a-whole-write`).
 */
export const COMPUTER_KEPT_PUT_MINOR = 51;
/** The most characters of the text an edit replaces, and of the text that takes its place. */
export const MAX_COMPUTER_EDIT_TEXT = 6000;
/** What stands for a key kept in the box wherever it would show, in a run's output or a file taken (rule 192). */
export const HIDDEN_KEPT_KEY = "[a kept key, hidden]";
/** The longest `hold` of a `click_at`, in seconds: the checks that ask to press and hold fill in well under it. */
export const MAX_HOLD_SECONDS = 10;
/** What `wait` may wait for of a node (rule 201): that it can be used, that it shows, or that the page no longer has it. */
export const waitUntils = ["enabled", "gone", "visible"] as const;
export type WaitUntil = (typeof waitUntils)[number];
/** The most node lines `observe`'s `from` passes over (rule 199). */
export const MAX_OBSERVE_FROM = 100_000;
/** The most code points of a link's address an observation with `links` writes (rule 199); a longer one is not written. */
export const MAX_LINK_ADDRESS = 300;
/** A folder of ~/Sylo a jail names (rule 161): one path segment, never `.` or `..`. */
export const COMPUTER_FOLDER_NAME = /^(?!\.\.?$)[A-Za-z0-9._-]{1,80}$/;
/** The most folders one run's `hidden` names; a run that would hide more is not sent with the network. */
export const MAX_COMPUTER_HIDDEN = 32;
/** `hidden`: the folders, each as `COMPUTER_FOLDER_NAME`, joined by `/` (a character no name holds). */
export const COMPUTER_HIDDEN_LIST = /^(?!\.\.?(?:\/|$))[A-Za-z0-9._-]{1,80}(?:\/(?!\.\.?(?:\/|$))[A-Za-z0-9._-]{1,80}){0,31}$/;
/**
 * The most bytes a box receives in a run's time that are not content from outside (rule 161): two bare packets, a keepalive and its acknowledgement.
 * Any answer a site gives, even one sentence of it, comes in more.
 */
export const COMPUTER_QUIET_BYTES = 128;
/**
 * The minor that added a window's page at near full size (rules 181 and 182): the own ops `window_still` and `still_part`, sent only on a
 * connection of this minor or later.
 */
export const BOX_STILL_MINOR = 23;
/**
 * The minor that added the argument `frames` (rule 34): an op that answers with an observation may ask for the page's top frame only, so
 * a task held to one site reads nothing of the frames in it. Sent only on a connection of this minor or later.
 */
export const FRAMES_MINOR = 24;
/**
 * The minor that added the argument `grant` of `view_open` (rules 146 and 147): the signed web grant of a browser's session key, which the extension
 * checks an offer that session key signed against (crypto objects spec, rule 287). Sent only on a connection of this minor or later, to a Chrome
 * whose viewer is a browser; an extension of an earlier minor takes no such offer and the app tells the person to update it.
 */
export const VIEW_GRANT_MINOR = 25;
/**
 * The minor that added looking at the page and pointing at it (rules 183 to 185): the ops `look`, `click_at` and `drag`, sent only on a connection of
 * this minor or later.
 */
export const POINTER_MINOR = 26;
/** The most bytes of picture a `look` holds (rule 183): 14000, which as base64url and its members fits a result of 20000 code points (rule 31). */
export const BOX_MAX_LOOK_BYTES = 14_000;
/**
 * The most bytes of picture a `look` taken in parts holds (rule 203), and the bytes of each part: a part is a result of 20000 code points, as a still's is. About ten
 * times what a look inside one result holds, which is what a page of text takes to be read at the screen's own pixels.
 */
export const BOX_MAX_PICTURE_BYTES = 150_000;
export const LOOK_PART_BYTES = 15_000;
export const MAX_LOOK_PARTS = Math.ceil(BOX_MAX_PICTURE_BYTES / LOOK_PART_BYTES);
/** The widest and tallest a `look`'s picture is, in pixels (rule 183). */
export const BOX_MAX_LOOK_WIDTH = 1280;
export const BOX_MAX_LOOK_HEIGHT = 1280;
/** The largest coordinate in CSS pixels a point or a region of a page takes (rule 184). */
export const MAX_POINT = 20_000;
/**
 * The `detail` of an `obscured` refusal (rule 38): `at_<x>_<y>`, the middle of the node that something covers, in the tab's own CSS pixels. Your Sylo asks what is
 * on top there with a `click_at` probe (rule 184) and tells the model, so a cover is named and not only reported. None for a point outside what `click_at` takes.
 */
export function coverDetail(x: number, y: number): string | undefined {
  const [at, to] = [Math.round(x), Math.round(y)];
  return Number.isFinite(at) && Number.isFinite(to) && at >= 0 && to >= 0 && at <= MAX_POINT && to <= MAX_POINT ? `at_${at}_${to}` : undefined;
}

/** The point an `obscured` refusal's `detail` names, or none for any other detail (a refusal from a box that names no point). */
export function coverPoint(detail: string | undefined): { readonly x: number; readonly y: number } | undefined {
  const [, left = "", right = ""] = (detail ?? "").match(/^at_(\d{1,5})_(\d{1,5})$/) ?? [];
  const [x, y] = [Number(left), Number(right)];
  return left !== "" && right !== "" && x <= MAX_POINT && y <= MAX_POINT ? { x, y } : undefined;
}
/** The widest a page's still is asked at, in pixels (rule 181): the box's screen is a phone's width, so this is the page at its own size. */
export const BOX_STILL_WIDTH = 768;
/** The tallest a page's still is, in pixels (rule 181). */
export const BOX_STILL_HEIGHT = 1536;
/**
 * The most bytes of picture a page's still holds (rule 181), and the bytes of each part of it (rule 182): a part is a result of 20000 code points. A dense
 * page of small text at the screen's own pixels takes about 90000 bytes at the lowest quality tried, and a sealed still must stay within a frame (rule 1).
 */
export const BOX_MAX_STILL_BYTES = 92_000;
export const STILL_PART_BYTES = 15_000;
export const MAX_STILL_PARTS = Math.ceil(BOX_MAX_STILL_BYTES / STILL_PART_BYTES);
/** The box's one user's home, and the folder of it a run works in (rules 161 and 165). */
export const COMPUTER_HOME = "/home/neko";
export const COMPUTER_FOLDER = `${COMPUTER_HOME}/Sylo`;
/** The minor that kept the box's home folder between starts (rules 171 to 180): the home's ops, in a fourth line of calls. */
export const HOME_MINOR = 22;
/**
 * The minor that told a restore's failures of the box's own from a backup that can't come back (rule 177): `disk`, `killed` and `swap`. On a
 * connection before it the box says `store` for each, which an edge of then keeps the record for, as it would let go of one said `archive`.
 */
export const HOME_KEEP_MINOR = 30;
/**
 * The minor that added keeping a value a page shows (rules 191 to 193): the op `keep`, which writes the text of a node into a file of the box's
 * user under a name and answers the name, the origin and the length, never the text.
 */
export const KEEP_MINOR = 31;
/** What a kept key is called (rule 191): the name `keep` takes and the box's folder of keys lists. */
export const KEPT_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
/** The most characters of text `keep` takes from a node (rule 191); a longer text is `too_large`. */
export const MAX_KEPT_CHARACTERS = 4096;
/** Where the box writes a backup and reads one back (rule 173): a name the runtime hands to your Sylo's edge, never to the network. */
export const HOME_ROUTE_HOST = "home.sylo.internal";
export const HOME_ROUTE = `http://${HOME_ROUTE_HOST}`;
/** The archive's stretches each sealed as a segment (rule 171), and the parts a backup's bytes go to the route in (rule 173). */
export const HOME_SEGMENT_BYTES = 1_048_576;
export const HOME_PART_BYTES = 8_388_608;
/** The most a backup's bytes hold (rule 179), and so the most parts its upload takes. */
export const MAX_HOME_BACKUP_BYTES = 8_589_934_592;
export const MAX_HOME_PARTS = MAX_HOME_BACKUP_BYTES / HOME_PART_BYTES;
/** The longest header a backup has (the crypto objects spec, rule 231), and a workspace public key's length. */
export const MAX_HOME_HEADER_BYTES = 4096;
export const HOME_KEY_BYTES = 32;
/** What no backup holds and no restore touches, by its path from the home (rule 171); and the restore's own folders' names, at the top. */
export const HOME_LEFT_OUT: readonly string[] = Object.freeze([
  "profile",
  "box-downloads",
  "box-downloads-reads",
  "box-uploads",
  ".pki",
  ".cache",
  ".npm",
  ".config/pulse",
  ".local/share/xorg",
  ".Xresources",
  ".icons",
]);
export const HOME_STAGING_PREFIX = ".sylo-home-";
/**
 * The coding programs' sign-in files, by their path from the home, whose changes the box counts (rule 178): the files that hold their tokens.
 * Not `~/.claude.json`, Claude Code's settings, which it writes at every start, even of `claude auth status`, and which no restore keeps live.
 */
export const HOME_SIGNIN_FILES: readonly string[] = Object.freeze([".claude/.credentials.json", ".codex/auth.json"]);
/** What `computer_run` runs code with (rule 161), as the commands spec's `--language` names it. */
export const computerLanguages = ["python", "javascript", "shell"] as const;
export type ComputerLanguage = (typeof computerLanguages)[number];
/** The most bytes of code a run takes, the commands spec's 20000 characters at four bytes each, its parts, and the most seconds it runs (rule 161). */
export const MAX_COMPUTER_CODE_BYTES = 80_000;
export const MAX_COMPUTER_SECONDS = 120;
/** A run's output, a file put in and a file taken move in parts of this many bytes (rules 162, 164 and 165), as an archive's do. */
export const COMPUTER_PART_BYTES = 15_000;
/** The most of a run's output the box keeps (rule 161), a file it puts in (rule 164) and a file it takes (rule 165), and their parts. */
export const MAX_COMPUTER_OUTPUT_BYTES = 1_048_576;
export const MAX_COMPUTER_OUTPUT_PARTS = Math.ceil(MAX_COMPUTER_OUTPUT_BYTES / COMPUTER_PART_BYTES);
export const MAX_COMPUTER_PUT_BYTES = 1_048_576;
export const MAX_COMPUTER_PUT_PARTS = Math.ceil(MAX_COMPUTER_PUT_BYTES / COMPUTER_PART_BYTES);
/** The most a file put in as a stream holds (rule 204), a file of the person's Files at its largest (the client protocol, rule 769), and its parts. */
export const MAX_COMPUTER_STREAM_BYTES = 10_485_760;
export const MAX_COMPUTER_STREAM_PARTS = Math.ceil(MAX_COMPUTER_STREAM_BYTES / COMPUTER_PART_BYTES);
/** The streams a box holds open at once, the bytes their sizes add up to at most, and how long one waits for its next part before it is dropped (rule 206). */
export const MAX_COMPUTER_STREAMS = 2;
export const MAX_COMPUTER_STREAMS_BYTES = 16_777_216;
export const COMPUTER_STREAM_IDLE_MS = 60_000;
/** What the box's disk keeps free beyond a stream's size: with less, the stream is refused before a byte is written (rule 206). */
export const COMPUTER_STREAM_DISK_ROOM = 67_108_864;
/** A stream's id (rule 204), 32 lowercase hexadecimal digits the box draws at random, and the SHA-256 of the whole file its first part names. */
export const COMPUTER_STREAM_ID = /^[0-9a-f]{32}$/;
export const COMPUTER_STREAM_SHA256 = /^[0-9a-f]{64}$/;
export const MAX_COMPUTER_FILE_BYTES = 10_485_760;
export const MAX_COMPUTER_FILE_PARTS = Math.ceil(MAX_COMPUTER_FILE_BYTES / COMPUTER_PART_BYTES);
export const MAX_COMPUTER_CODE_PARTS = Math.ceil(MAX_COMPUTER_CODE_BYTES / COMPUTER_PART_BYTES);
/** The longest path `computer_file` takes, and how much of `~/Sylo` a listing names (rule 163). */
export const MAX_COMPUTER_PATH = 240;
export const MAX_LISTED_COMPUTER_FILES = 100;
export const MAX_COMPUTER_LISTING_TEXT = 19_000;
/** The most bytes a download the box keeps holds (rule 137), and the parts of 15000 bytes it is handed out in (rule 140). */
export const MAX_DOWNLOAD_BYTES = 10_485_760;
export const DOWNLOAD_PART_BYTES = 15_000;
export const MAX_DOWNLOAD_PARTS = Math.ceil(MAX_DOWNLOAD_BYTES / DOWNLOAD_PART_BYTES);
/** The most bytes an upload brings, as many as a chat attachment holds and a download the box keeps (rule 142), and its parts. */
export const MAX_UPLOAD_BYTES = 10_485_760;
export const UPLOAD_PART_BYTES = 15_000;
export const MAX_UPLOAD_PARTS = Math.ceil(MAX_UPLOAD_BYTES / UPLOAD_PART_BYTES);
/** The most records `downloads` answers with (rule 139). */
export const MAX_LISTED_DOWNLOADS = 20;
/** The fewest and the most fields of one character a code group holds (rule 130). */
export const MIN_CODE_PARTS = 2;
export const MAX_CODE_PARTS = 8;
/** A payment's held request and the processor's answer move in parts of this many bytes, as an archive does (rules 95 and 98). */
export const PAY_PART_BYTES = 15_000;
/** The longest held request or answer written as its JSON object, and so the most parts either takes. */
export const MAX_PAY_BYTES = 131_072;
export const MAX_PAY_PARTS = Math.ceil(MAX_PAY_BYTES / PAY_PART_BYTES);
/** The kinds of field a fill types in (rule 76): a `card` field is never filled; a payment types a test card into one (rule 95). */
export const fillFields = ["password", "code"] as const;
export type FillField = (typeof fillFields)[number];

/** The broker's port in the box, the path of your Sylo's connection, a view connection's prefix and the subprotocol both offer (rules 6 and 7). */
export const BOX_PORT = 8790;
export const BOX_PATH = "/sylo";
export const VIEW_PATH_PREFIX = "/sylo/view/";
export const BOX_SUBPROTOCOL = "sylo.box";
/** The environment a start puts the box's id and secret in (rule 4). */
export const START_ENV = "SYLO_BOX_START";
export const SECRET_ENV = "SYLO_BOX_SECRET";
/** Says a start's logins will be loaded (rule 47): the box starts Chrome with them, not before them, unless something needs Chrome first. */
export const LOGINS_COMING_ENV = "SYLO_BOX_LOGINS_COMING";
/** Has a box take its build's test-mode recognisers too, for a processor's recurring check alone (`sandboxRecognisers`). */
export const SANDBOX_RECOGNISERS_ENV = "SYLO_BOX_SANDBOX_RECOGNISERS";
/** The most code points all of a call's texts hold together, and the longest result. */
export const MAX_ARGS_TEXT = 24_000;
export const MAX_RESULT_TEXT = 20_000;
/** An archive's limits and the bytes each of its parts holds but the last (rule 24). */
export const MAX_ARCHIVE_BYTES = 16_777_216;
export const ARCHIVE_PART_BYTES = 15_000;
export const MAX_ARCHIVE_PARTS = Math.ceil(MAX_ARCHIVE_BYTES / ARCHIVE_PART_BYTES);
/** How long the box keeps a result by its call's id (rule 18), and how long past its budget your Sylo waits for one (rule 20). */
export const RESULT_KEPT_MS = 10 * 60_000;
export const BUDGET_GRACE_MS = 5000;

export interface BoxOpTraits {
  readonly class: BoxOpClass;
  /** An own op, which only your Sylo's code sends and no command becomes (rule 25). */
  readonly own: boolean;
  /** The op's base budget; `wait` also gets its `seconds`. */
  readonly budgetMs: number;
}

export type BoxRefused = { readonly ok: false; readonly code: "unsupported" | "invalid_args" };
export type BoxChecked = { readonly ok: true } | BoxRefused;

interface Arg {
  readonly required: boolean;
  readonly accepts: (value: unknown) => boolean;
  /** The minor that added the argument; a connection of an earlier one refuses it like a member the op doesn't list. */
  readonly since?: number;
}

interface OpDefinition extends BoxOpTraits {
  readonly args: Readonly<Record<string, Arg>>;
  /** The minor that added the op, when it came after 1.0 and matters to which ops a box lists. */
  readonly since?: number;
  /** A rule across members, such as exactly one of two. */
  readonly rule?: (args: ReadonlyMap<string, unknown>) => boolean;
}

// Arguments are typed text from the model: no control character, line or paragraph separator, or explicit bidirectional control, which
// could make what the person reads differ from what runs (the device-host spec's line type).
const LINE_REFUSED = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
const URL_FORM = /^https:\/\/([A-Za-z0-9.-]{1,253})(?::([1-9][0-9]{0,4}))?(?:[/?#][\x21-\x7e]*)?$/;
/** A page on the box's own loopback, by the names Chrome lets a tab load (rule 73): over http, as what a program on the computer serves is. */
const LOCAL_URL_FORM = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::([1-9][0-9]{0,4}))?(?:[/?#][\x21-\x7e]*)?$/;
const RELAY_URL_FORM = /^turns?:([A-Za-z0-9.-]{1,253})(?::([1-9][0-9]{0,4}))?(?:\?transport=(?:udp|tcp))?$/;
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const REF = /^e[1-9][0-9]{0,5}$/;
const TAB = /^t[1-9][0-9]{0,3}$/;
const WINDOW = /^w[1-9][0-9]{0,2}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const VALUE_TOKEN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const SECRET_TEXT = /^[\x21-\x7e]{1,256}$/;
const CURRENCY = /^[A-Z]{3}$/;
const DOWNLOAD = /^d[1-9][0-9]{0,3}$/;
const STILL = /^s[1-9][0-9]{0,5}$/;
const LOOK = /^k[1-9][0-9]{0,5}$/;
const MODIFIERS: ReadonlySet<string> = new Set(["ctrl", "alt", "shift"]);
const NAMED_KEYS = ["enter", "tab", "space", "escape", "backspace", "delete", "up", "down", "left", "right", "home", "end", "page-up", "page-down"];
const LETTERS_AND_DIGITS = Array.from({ length: 36 }, (_, index) => index.toString(36));
const PUNCTUATION = ["`", "-", "=", "[", "]", "\\", ";", "'", ",", ".", "/"];
const KEYS: ReadonlySet<string> = new Set([...NAMED_KEYS, ...LETTERS_AND_DIGITS, ...PUNCTUATION]);
const NAVIGATION_KEYS: ReadonlySet<string> = new Set(["enter", "tab", "escape", "up", "down", "left", "right", "home", "end", "page-up", "page-down"]);
const CLIPBOARD_WITH_CTRL: ReadonlySet<string> = new Set(["c", "x", "v"]);
const ROLES: ReadonlySet<string> = new Set(actionableRoles);
const MAX_KEYS = 40;
const MAX_URL = 2048;
const MAX_RELAY_URL = 254;
const MAX_RELAY_URLS = 4;
const MAX_DATA = 20_000;
// A fill seal of at most 16400 bytes (the crypto objects spec, rule 126), in base64url.
const MAX_SEAL = 21_867;

const codePoints = (value: string): number => [...value].length;

const line =
  (max: number) =>
  (value: unknown): value is string =>
    typeof value === "string" && value.isWellFormed() && value !== "" && codePoints(value) <= max && !LINE_REFUSED.test(value);

// A text of one or more lines, for a field that takes several (rule 200): a line's rule for every character but the line feed, which divides the lines.
const lines =
  (max: number) =>
  (value: unknown): value is string =>
    typeof value === "string" && value.isWellFormed() && value !== "" && codePoints(value) <= max && !LINE_REFUSED.test(value.replaceAll("\n", ""));

const integer =
  (min: number, max: number) =>
  (value: unknown): boolean =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;

const token =
  (...values: readonly string[]) =>
  (value: unknown): boolean =>
    typeof value === "string" && values.includes(value);

const matches =
  (pattern: RegExp) =>
  (value: unknown): boolean =>
    typeof value === "string" && pattern.test(value);

const flag = (value: unknown): boolean => value === true;
const role = (value: unknown): boolean => typeof value === "string" && ROLES.has(value);
const format = (value: unknown): boolean => typeof value === "string" && value.length <= 32 && VALUE_TOKEN.test(value);
const currency = (value: unknown): boolean => typeof value === "string" && CURRENCY.test(value);

// A host of labels and an optional port: the device-host spec's url, which is https and nothing else.
function hostAndPort(match: RegExpExecArray | null): boolean {
  const [host, port] = [match?.[1], match?.[2]];
  return (host?.split(".").every((label) => LABEL.test(label)) ?? false) && (port === undefined || Number(port) <= 65_535);
}

const url = (value: unknown): boolean => typeof value === "string" && value.length <= MAX_URL && hostAndPort(URL_FORM.exec(value));
const localUrl = (value: unknown): boolean => {
  const match = typeof value === "string" && value.length <= MAX_URL ? LOCAL_URL_FORM.exec(value) : null;
  return match !== null && (match[1] === undefined || Number(match[1]) <= 65_535);
};
/** What a tab may be sent to: a page of the web, or one of the box's own. A `read` takes only the first. */
const page = (value: unknown): boolean => url(value) || localUrl(value);
const relayUrl = (value: unknown): boolean => typeof value === "string" && value.length <= MAX_RELAY_URL && hostAndPort(RELAY_URL_FORM.exec(value));

/** A relay address of rule 48's form, in parts: `turns:` or `turn:`, its host of labels, its port when it names one and its transport. */
export interface RelayAddress {
  readonly tls: boolean;
  readonly host: string;
  readonly port: number | undefined;
  readonly transport: "udp" | "tcp" | undefined;
}

/** The parts of a relay address, or undefined for anything rule 48's `urls` doesn't take. */
export function relayAddress(value: string): RelayAddress | undefined {
  const match = value.length <= MAX_RELAY_URL ? RELAY_URL_FORM.exec(value) : null;
  if (match === null || !hostAndPort(match)) {
    return undefined;
  }
  const [host, port] = [match[1] ?? "", match[2]];
  const asked = value.split("?transport=")[1];
  const transport = asked === "tcp" || asked === "udp" ? asked : undefined;
  return { tls: value.startsWith("turns:"), host, port: port === undefined ? undefined : Number(port), transport };
}

const relayUrls = (value: unknown): boolean =>
  Array.isArray(value) && value.length >= 1 && value.length <= MAX_RELAY_URLS && value.every(relayUrl) && new Set(value).size === value.length;
const decodes =
  (max: number) =>
  (value: unknown): boolean =>
    typeof value === "string" && value.length <= max && decodeBase64url(value) !== undefined && value !== "";
const data = decodes(MAX_DATA);
const seal = decodes(MAX_SEAL);
// The home's `data` arguments by their bytes (rule 28): a public key of exactly 32, a header of at most 4096.
const bytesOf = (value: unknown): number => (typeof value === "string" ? (decodeBase64url(value)?.length ?? -1) : -1);
const homeKey = (value: unknown): boolean => data(value) && bytesOf(value) === HOME_KEY_BYTES;
const homeHeader = (value: unknown): boolean => data(value) && bytesOf(value) <= MAX_HOME_HEADER_BYTES;

/** A path from `~/Sylo` as rule 23's `path` takes one: a line of parts joined by `/`, none empty, `.` or `..`. */
export function isComputerPath(value: unknown): value is string {
  return line(MAX_COMPUTER_PATH)(value) && value.split("/").every((part) => part !== "" && part !== "." && part !== "..");
}

/** What the box stages a file put in under until it is whole (rules 164 and 205): no file put in is named so, as a sweep removes such names (rule 207). */
export const COMPUTER_STAGED_PREFIX = ".sylo-put-";

/** A file name `computer_put` takes (rule 164): one part of a path, and never a name the box stages files under. */
export function isComputerName(value: unknown): value is string {
  return line(120)(value) && value !== "." && value !== ".." && !value.includes("/") && !value.startsWith(COMPUTER_STAGED_PREFIX);
}

/**
 * What a non-stream `computer_put` names: a file of ~/Sylo at a path of folders, none of whose parts is a staged name, so that Sylo's coder can write
 * `app/index.html` as it writes a file. A stream (rule 204) still names one part only (`isComputerName`).
 */
export function isComputerFilePath(value: unknown): value is string {
  return isComputerPath(value) && value.split("/").every((part) => !part.startsWith(COMPUTER_STAGED_PREFIX));
}

/** A side of an edit: any text, line breaks and all, as the file holds it. */
const editText = (value: unknown): boolean => typeof value === "string" && value.length <= MAX_COMPUTER_EDIT_TEXT;

// A `computer_put`'s parts add up to its size, as an upload's do, but a size of 0 is one part with no data (rule 164). `sha256` opens a stream on the
// first part alone and `stream` names it on each later one; only a stream carries more than `MAX_COMPUTER_PUT_BYTES`, and never an empty file (rule 204).
function computerPutFits(args: ReadonlyMap<string, unknown>): boolean {
  // An edit (rule 212) names its file and its two texts, and nothing else.
  if (args.has("before") || args.has("after")) {
    return args.has("before") && args.has("after") && args.size === 3;
  }
  // A path of folders is a plain put's name alone: a stream still names one part of a path (rule 204).
  return (!(args.has("sha256") || args.has("stream")) || isComputerName(args.get("name"))) && computerPutParts(args);
}

function computerPutParts(args: ReadonlyMap<string, unknown>): boolean {
  const [part, parts, size, text] = [args.get("part"), args.get("parts"), args.get("size"), args.get("data")];
  if (typeof part !== "number" || typeof parts !== "number" || typeof size !== "number" || part > parts) {
    return false;
  }
  const [opens, names] = [args.has("sha256"), args.has("stream")];
  if ((opens && part !== 1) || (names && part === 1) || ((opens || names) && size === 0) || (!opens && !names && size > MAX_COMPUTER_PUT_BYTES)) {
    return false;
  }
  if (size === 0) {
    return parts === 1 && text === undefined;
  }
  if (typeof text !== "string" || parts !== Math.ceil(size / COMPUTER_PART_BYTES)) {
    return false;
  }
  const bytes = decodeBase64url(text)?.length;
  return bytes === (part < parts ? COMPUTER_PART_BYTES : size - COMPUTER_PART_BYTES * (parts - 1));
}

// Modifiers, each at most once and in any order, then one key: `ctrl+a`, `enter`, `shift+tab`.
function keys(value: unknown): boolean {
  if (typeof value !== "string" || value.length > MAX_KEYS) {
    return false;
  }
  const parts = value.split("+");
  const key = parts.pop() ?? "";
  return KEYS.has(key) && parts.every((part) => MODIFIERS.has(part)) && new Set(parts).size === parts.length;
}

/**
 * What a `keys` value that passed `check_args` does (rules 70 and 71), whatever other modifiers it holds: `c`, `x` or `v` with `ctrl`, and
 * `delete` with `shift`, are the clipboard's; enter, tab, escape, the arrows, home, end, page up and page down navigate; the rest edit.
 */
export function keysKind(value: string): KeysKind {
  const parts = value.split("+");
  const key = parts.pop() ?? "";
  if ((parts.includes("ctrl") && CLIPBOARD_WITH_CTRL.has(key)) || (parts.includes("shift") && key === "delete")) {
    return "clipboard";
  }
  return NAVIGATION_KEYS.has(key) ? "navigation" : "editing";
}

const required = (accepts: (value: unknown) => boolean): Arg => ({ required: true, accepts });
const optional = (accepts: (value: unknown) => boolean): Arg => ({ required: false, accepts });
const NAME = optional(line(200));
// Which of the box's windows a call works in (rule 121): none names the first one.
const WINDOW_ARG: Arg = { required: false, accepts: matches(WINDOW), since: WINDOW_MINOR };
// What an observation lists of the page's frames (rule 34): all of them when none is named, or the top frame's alone.
const FRAMES_ARG: Arg = { required: false, accepts: token("top"), since: FRAMES_MINOR };
// How an observation is laid out (rule 197): `rich` is the one layout beside the plain one every call without it gets.
const LAYOUT_ARG: Arg = { required: false, accepts: token("rich"), since: RICH_PAGE_MINOR };
// The heading or dialog `observe` keeps the lines of (rule 197).
const SECTION_ARG: Arg = { required: false, accepts: line(100), since: RICH_PAGE_MINOR };
// A call that may put into a field of a one-time code (change `typed-one-time-code`): `true` is the one value; a password's or a card's field takes nothing either way.
// A part of the page `observe` reads alone, whole (rule 199): the node a ref names, by the role an outline or an observation wrote for it.
const sectionRole = (value: unknown): boolean => typeof value === "string" && (ROLES.has(value) || (sectionRoles as readonly string[]).includes(value));
const WHOLE: { readonly since: number } = { since: WHOLE_PAGE_MINOR };
const CODE_ARG: Arg = { required: false, accepts: flag, since: ONE_TIME_CODE_MINOR };
// The web grant a browser's offer was signed under (rule 147): a signed intent in base64url, at most as long as a fill key's.
const GRANT_ARG: Arg = { required: false, accepts: (value) => fitsKey(value), since: VIEW_GRANT_MINOR };
// The shape of the picture the phone draws, as "WxH" in points (rule 189): each side a whole number from `SHAPE_MIN` to `SHAPE_MAX`, the sealed channel's own bounds. It
// has no minor of its own: your Sylo passes it only to an extension that said, in its `box_admit`, that it `resumes` (rule 187), so `hello.minor` is unchanged.
const SHAPE = /^([1-9][0-9]{2,3})x([1-9][0-9]{2,3})$/;
const SHAPE_ARG: Arg = {
  required: false,
  accepts: (value) => {
    const sides = typeof value === "string" ? SHAPE.exec(value) : null;
    return sides !== null && [sides[1], sides[2]].every((side) => Number(side) >= SHAPE_MIN && Number(side) <= SHAPE_MAX);
  },
};
// `role` comes exactly with `ref`, and `name` only with it, for the ops whose ref is optional.
const roleWithRef = (args: ReadonlyMap<string, unknown>): boolean => args.has("ref") === args.has("role") && (args.has("ref") || !args.has("name"));

// A `look` of a region names all four of its members, or none of them for the page's whole visible area (rule 183).
const lookRegion = (args: ReadonlyMap<string, unknown>): boolean => ["x", "y", "width", "height"].filter((name) => args.has(name)).length % 4 === 0;

// The bytes each part holds: `each` for a part before the last, the rest for the last, so the parts add up to `size` (rules 24 and 98).
// A `pay_start` carries all of what the extension checks (rule 186), or none of it.
const APPROVAL_ARGS = ["approval", "action", "heads", "request", "merchant", "amount", "currency", "expires"] as const;
const approvalWhole = (args: ReadonlyMap<string, unknown>): boolean => {
  const given = APPROVAL_ARGS.filter((name) => args.has(name)).length;
  return given === 0 || given === APPROVAL_ARGS.length;
};

const partsFit =
  (each: number) =>
  (args: ReadonlyMap<string, unknown>): boolean => {
    const [part, parts, size, text] = [args.get("part"), args.get("parts"), args.get("size"), args.get("data")];
    if (typeof part !== "number" || typeof parts !== "number" || typeof size !== "number" || typeof text !== "string") {
      return false;
    }
    const bytes = decodeBase64url(text)?.length;
    const expected = part < parts ? each : size - each * (parts - 1);
    return parts === Math.ceil(size / each) && part <= parts && bytes === expected;
  };
const partFits = partsFit(ARCHIVE_PART_BYTES);
// An upload's every part names the field and the file as the first did (rule 142); the box holds them to the first part's.
const UPLOAD_PARTS = partsFit(UPLOAD_PART_BYTES);

const OPS: Readonly<Record<string, OpDefinition>> = {
  open: {
    class: "change",
    own: false,
    budgetMs: 30_000,
    args: { window: WINDOW_ARG, frames: FRAMES_ARG, layout: LAYOUT_ARG, url: required(page), new: optional(flag) },
  },
  observe: {
    class: "see",
    own: false,
    budgetMs: 10_000,
    args: {
      window: WINDOW_ARG,
      frames: FRAMES_ARG,
      layout: LAYOUT_ARG,
      find: optional(line(100)),
      section: SECTION_ARG,
      ref: { required: false, accepts: matches(REF), ...WHOLE },
      role: { required: false, accepts: sectionRole, ...WHOLE },
      name: { ...NAME, ...WHOLE },
      from: { required: false, accepts: integer(1, MAX_OBSERVE_FROM), ...WHOLE },
      outline: { required: false, accepts: flag, ...WHOLE },
      links: { required: false, accepts: flag, ...WHOLE },
    },
    // One part at a time (rule 199): by its ref, by a heading's words, or the outline; `role` exactly with `ref`, and `name` only with it.
    rule: (args) => roleWithRef(args) && ["ref", "outline", "section"].filter((name) => args.has(name)).length <= 1,
  },
  extract: {
    class: "see",
    own: false,
    budgetMs: 10_000,
    since: EXTRACT_MINOR,
    args: {
      window: WINDOW_ARG,
      rows: required(isExtractSelector),
      fields: required((value) => parseExtractFields(value) !== undefined),
      skip: optional(integer(0, MAX_EXTRACT_SKIP)),
      limit: optional(integer(1, MAX_EXTRACT_LIMIT)),
    },
  },
  click: {
    class: "change",
    own: false,
    budgetMs: 15_000,
    args: {
      window: WINDOW_ARG,
      frames: FRAMES_ARG,
      layout: LAYOUT_ARG,
      ref: required(matches(REF)),
      role: required(role),
      name: NAME,
      // The other mouse button, and a click made twice in a row as a double click is (rule 200).
      button: { required: false, accepts: token("right"), ...WHOLE },
      count: { required: false, accepts: integer(2, 2), ...WHOLE },
      // What the box answers a confirm or a prompt this press opens (rule 202): OK only to the question it was told, Cancel as ever otherwise.
      dialog: { required: false, accepts: token("accept", "dismiss"), ...WHOLE },
      // The question an `accept` says OK to, as the box told it (rule 202): the words your Sylo had judged. None for a question that had no words.
      asked: { required: false, accepts: line(200), ...WHOLE },
    },
    // A double click is the left button's; the question comes only with the OK it is for.
    rule: (args) => !(args.has("button") && args.has("count")) && (!args.has("asked") || args.get("dialog") === "accept"),
  },
  hover: {
    class: "change",
    own: false,
    budgetMs: 15_000,
    since: WHOLE_PAGE_MINOR,
    args: { window: WINDOW_ARG, frames: FRAMES_ARG, layout: LAYOUT_ARG, ref: required(matches(REF)), role: required(role), name: NAME },
  },
  type: {
    class: "change",
    own: false,
    budgetMs: 15_000,
    args: {
      window: WINDOW_ARG,
      frames: FRAMES_ARG,
      layout: LAYOUT_ARG,
      ref: required(matches(REF)),
      role: required(role),
      name: NAME,
      text: required(lines(4000)),
      clear: optional(flag),
      code: CODE_ARG,
      // The text may hold line breaks, and goes into a field of several lines without a key (rule 200).
      multiline: { required: false, accepts: flag, ...WHOLE },
    },
    // A text of one line is every `type`'s; one with a line break needs `multiline`, which an earlier minor does not list.
    rule: (args) => args.has("multiline") || !String(args.get("text")).includes("\n"),
  },
  select: {
    class: "change",
    own: false,
    budgetMs: 15_000,
    args: {
      window: WINDOW_ARG,
      frames: FRAMES_ARG,
      layout: LAYOUT_ARG,
      ref: required(matches(REF)),
      role: required(role),
      name: NAME,
      option: required(line(200)),
    },
  },
  press: {
    class: "change",
    own: false,
    budgetMs: 15_000,
    args: {
      window: WINDOW_ARG,
      frames: FRAMES_ARG,
      layout: LAYOUT_ARG,
      keys: required(keys),
      times: optional(integer(1, 20)),
      ref: optional(matches(REF)),
      role: optional(role),
      name: NAME,
      code: CODE_ARG,
    },
    rule: roleWithRef,
  },
  scroll: {
    class: "change",
    own: false,
    budgetMs: 10_000,
    args: {
      window: WINDOW_ARG,
      frames: FRAMES_ARG,
      layout: LAYOUT_ARG,
      direction: optional(token("up", "down", "left", "right")),
      amount: optional(integer(1, 10)),
      ref: optional(matches(REF)),
      role: optional(role),
      name: NAME,
    },
    // A ref alone brings the node into view; a direction alone turns the page; both turn the wheel in the node's panel (change `hard-widgets`).
    rule: (args) => (args.has("direction") || args.has("ref")) && (args.has("direction") || !args.has("amount")) && roleWithRef(args),
  },
  click_at: {
    class: "change",
    own: false,
    budgetMs: 15_000,
    since: POINTER_MINOR,
    args: {
      window: WINDOW_ARG,
      frames: FRAMES_ARG,
      layout: LAYOUT_ARG,
      x: required(integer(0, MAX_POINT)),
      y: required(integer(0, MAX_POINT)),
      probe: optional(flag),
      role: optional(role),
      name: NAME,
      hold: { required: false, accepts: integer(1, MAX_HOLD_SECONDS), since: HOLD_MINOR },
    },
    // A probe names no control and holds nothing, and a control's name comes with its role (rule 184).
    rule: (args) => !(args.has("probe") && (args.has("role") || args.has("name") || args.has("hold"))) && (args.has("role") || !args.has("name")),
  },
  drag: {
    class: "change",
    own: false,
    budgetMs: 20_000,
    since: POINTER_MINOR,
    args: {
      window: WINDOW_ARG,
      frames: FRAMES_ARG,
      layout: LAYOUT_ARG,
      x: required(integer(0, MAX_POINT)),
      y: required(integer(0, MAX_POINT)),
      "to-x": required(integer(0, MAX_POINT)),
      "to-y": required(integer(0, MAX_POINT)),
      role: optional(role),
      name: NAME,
      "to-role": optional(role),
      "to-name": NAME,
    },
    // Each end's control is named by its role, and a name comes with its role (rule 185).
    rule: (args) => (args.has("role") || !args.has("name")) && (args.has("to-role") || !args.has("to-name")),
  },
  look: {
    class: "see",
    own: false,
    budgetMs: 10_000,
    since: POINTER_MINOR,
    args: {
      window: WINDOW_ARG,
      x: optional(integer(0, MAX_POINT)),
      y: optional(integer(0, MAX_POINT)),
      width: optional(integer(1, MAX_POINT)),
      height: optional(integer(1, MAX_POINT)),
      // The picture of one node alone, and a picture kept in the box and taken in parts (rule 203).
      ref: { required: false, accepts: matches(REF), ...WHOLE },
      role: { required: false, accepts: sectionRole, ...WHOLE },
      name: { ...NAME, ...WHOLE },
      parts: { required: false, accepts: flag, ...WHOLE },
    },
    // A region or a node, never both; `role` exactly with `ref`, and `name` only with it.
    rule: (args) => lookRegion(args) && roleWithRef(args) && !(args.has("ref") && args.has("x")),
  },
  look_part: {
    class: "see",
    own: true,
    budgetMs: 5000,
    since: WHOLE_PAGE_MINOR,
    args: { window: WINDOW_ARG, look: required(matches(LOOK)), part: required(integer(1, MAX_LOOK_PARTS)) },
  },
  keep: {
    class: "see",
    own: false,
    budgetMs: 10_000,
    since: KEEP_MINOR,
    args: { window: WINDOW_ARG, ref: required(matches(REF)), role: required(role), name: NAME, as: required(matches(KEPT_NAME)) },
  },
  // `back` answers with an observation, so it takes `layout` as the other acting ops do, from minor 42: rule 197 named it and the table left it out.
  back: { class: "change", own: false, budgetMs: 30_000, args: { window: WINDOW_ARG, frames: FRAMES_ARG, layout: { ...LAYOUT_ARG, ...WHOLE } } },
  forward: {
    class: "change",
    own: false,
    budgetMs: 30_000,
    since: WHOLE_PAGE_MINOR,
    args: { window: WINDOW_ARG, frames: FRAMES_ARG, layout: LAYOUT_ARG },
  },
  reload: {
    class: "change",
    own: false,
    budgetMs: 30_000,
    since: WHOLE_PAGE_MINOR,
    // `resend` lets a page that came from a form be loaded again, which sends the form again (rule 200).
    args: { window: WINDOW_ARG, frames: FRAMES_ARG, layout: LAYOUT_ARG, resend: optional(flag) },
  },
  tabs_list: { class: "see", own: false, budgetMs: 5000, args: { window: WINDOW_ARG } },
  tabs_switch: {
    class: "change",
    own: false,
    budgetMs: 10_000,
    args: { window: WINDOW_ARG, frames: FRAMES_ARG, layout: LAYOUT_ARG, tab: required(matches(TAB)) },
  },
  tabs_new: { class: "change", own: false, budgetMs: 30_000, args: { window: WINDOW_ARG, frames: FRAMES_ARG, layout: LAYOUT_ARG, url: optional(page) } },
  tabs_close: {
    class: "change",
    own: false,
    budgetMs: 10_000,
    args: { window: WINDOW_ARG, frames: FRAMES_ARG, layout: LAYOUT_ARG, tab: required(matches(TAB)) },
  },
  wait: {
    class: "see",
    own: false,
    budgetMs: 10_000,
    args: {
      window: WINDOW_ARG,
      frames: FRAMES_ARG,
      layout: LAYOUT_ARG,
      seconds: required(integer(1, 30)),
      text: optional(line(100)),
      // What else a wait may end on (rule 201): the page no longer holding some words, or a node becoming enabled, visible or gone.
      gone: { required: false, accepts: line(100), ...WHOLE },
      ref: { required: false, accepts: matches(REF), ...WHOLE },
      role: { required: false, accepts: role, ...WHOLE },
      name: { ...NAME, ...WHOLE },
      until: { required: false, accepts: token(...waitUntils), ...WHOLE },
    },
    // One thing to wait for at most; a node comes with its role and with what it is waited for.
    rule: (args) => roleWithRef(args) && args.has("ref") === args.has("until") && ["text", "gone", "ref"].filter((name) => args.has(name)).length <= 1,
  },
  window_new: { class: "change", own: false, budgetMs: 30_000, since: WINDOW_MINOR, args: { url: optional(page) } },
  window_close: { class: "change", own: false, budgetMs: 10_000, since: WINDOW_MINOR, args: { window: required(matches(WINDOW)) } },
  read: { class: "see", own: false, budgetMs: 30_000, args: { url: required(url) } },
  logins_load: {
    class: "change",
    own: true,
    budgetMs: 60_000,
    args: {
      part: required(integer(1, MAX_ARCHIVE_PARTS)),
      parts: required(integer(1, MAX_ARCHIVE_PARTS)),
      size: required(integer(1, MAX_ARCHIVE_BYTES)),
      format: required(format),
      data: required(data),
    },
    rule: partFits,
  },
  logins_save: { class: "see", own: true, budgetMs: 30_000, args: {} },
  logins_part: { class: "see", own: true, budgetMs: 10_000, args: { snapshot: required(matches(ID)), part: required(integer(1, MAX_ARCHIVE_PARTS)) } },
  relay_set: {
    class: "change",
    own: true,
    budgetMs: 30_000,
    args: { urls: required(relayUrls), username: required(matches(SECRET_TEXT)), credential: required(matches(SECRET_TEXT)) },
  },
  window_thumb: {
    class: "see",
    own: true,
    budgetMs: 3000,
    since: BOX_THUMB_MINOR,
    args: { window: WINDOW_ARG, width: optional(integer(BOX_MIN_THUMB_WIDTH, BOX_MAX_THUMB_WIDTH)) },
  },
  window_still: {
    class: "see",
    own: true,
    budgetMs: 6000,
    since: BOX_STILL_MINOR,
    args: { window: WINDOW_ARG, width: optional(integer(BOX_MIN_THUMB_WIDTH, BOX_STILL_WIDTH)) },
  },
  still_part: {
    class: "see",
    own: true,
    budgetMs: 5000,
    since: BOX_STILL_MINOR,
    args: { still: required(matches(STILL)), part: required(integer(1, MAX_STILL_PARTS)) },
  },
  view_open: {
    class: "change",
    own: true,
    budgetMs: 15_000,
    args: {
      window: WINDOW_ARG,
      view: required(matches(ID)),
      run: optional(matches(ID)),
      grant: GRANT_ARG,
      shape: SHAPE_ARG,
      screencast: { required: false, accepts: flag, since: WINDOW_VIEWS_MINOR },
    },
  },
  view_show: { class: "change", own: true, budgetMs: 10_000, since: VIEW_SHOW_MINOR, args: { view: required(matches(ID)) } },
  view_control: { class: "change", own: true, budgetMs: 10_000, args: { view: required(matches(ID)), control: required(token("person", "sylo")) } },
  view_close: { class: "change", own: true, budgetMs: 10_000, args: { view: required(matches(ID)) } },
  health: { class: "see", own: true, budgetMs: 10_000, args: {} },
  fill_offer: {
    class: "see",
    own: true,
    budgetMs: 10_000,
    since: FILL_MINOR,
    args: {
      window: WINDOW_ARG,
      run: required(matches(ID)),
      ref: optional(matches(REF)),
      role: optional(role),
      name: NAME,
      step: { required: false, accepts: token("identifier"), since: IDENTIFIER_STEP_MINOR },
    },
    rule: roleWithRef,
  },
  fill: { class: "change", own: true, budgetMs: 15_000, since: FILL_MINOR, args: { fill: required(matches(ID)), sealed: required(seal) } },
  fill_end: { class: "see", own: true, budgetMs: 10_000, since: FILL_MINOR, args: { run: required(matches(ID)) } },
  open_signin_link: {
    class: "change",
    own: true,
    budgetMs: 45_000,
    since: SIGNIN_LINK_BOX_MINOR,
    args: { window: WINDOW_ARG, run: required(matches(ID)), url: required(url), apex: { required: false, accepts: flag, since: LINK_APEX_MINOR } },
  },
  pay_offer: {
    class: "see",
    own: true,
    budgetMs: 10_000,
    since: PAY_MINOR,
    args: { window: WINDOW_ARG, run: required(matches(ID)), ref: required(matches(REF)), role: required(role), name: NAME },
  },
  pay_start: {
    class: "change",
    own: true,
    budgetMs: 45_000,
    since: PAY_MINOR,
    args: {
      pay: required(matches(ID)),
      ref: required(matches(REF)),
      role: required(role),
      name: NAME,
      // What the Chrome extension checks before it presses (rule 186): the approving device's approval, the action it signed, the account's
      // heads, and the payment request's own members. A box that runs in the cloud ignores them.
      approval: optional(data),
      action: optional(data),
      heads: optional(data),
      request: optional(matches(ID)),
      merchant: optional(line(253)),
      amount: optional(integer(1, Number.MAX_SAFE_INTEGER)),
      currency: optional(currency),
      expires: optional(integer(1, Number.MAX_SAFE_INTEGER)),
    },
    rule: approvalWhole,
  },
  pay_part: { class: "see", own: true, budgetMs: 10_000, since: PAY_MINOR, args: { pay: required(matches(ID)), part: required(integer(1, MAX_PAY_PARTS)) } },
  pay_fulfill: {
    class: "change",
    own: true,
    budgetMs: 15_000,
    since: PAY_MINOR,
    args: {
      pay: required(matches(ID)),
      part: required(integer(1, MAX_PAY_PARTS)),
      parts: required(integer(1, MAX_PAY_PARTS)),
      size: required(integer(1, MAX_PAY_BYTES)),
      data: required(data),
    },
    rule: partsFit(PAY_PART_BYTES),
  },
  pay_end: { class: "change", own: true, budgetMs: 10_000, since: PAY_MINOR, args: { pay: required(matches(ID)) } },
  pay_again: { class: "see", own: true, budgetMs: 15_000, since: TOKEN_PAY_MINOR, args: { pay: required(matches(ID)) } },
  checkout_read: {
    class: "see",
    own: true,
    budgetMs: 10_000,
    since: CHECKOUT_MINOR,
    args: { window: WINDOW_ARG, run: required(matches(ID)), ref: required(matches(REF)), role: required(role), name: NAME },
  },
  checkout_submit: {
    class: "change",
    own: true,
    budgetMs: 15_000,
    since: CHECKOUT_MINOR,
    args: {
      checkout: required(matches(ID)),
      ref: required(matches(REF)),
      role: required(role),
      name: NAME,
      amount: required(integer(1, Number.MAX_SAFE_INTEGER)),
      currency: required(currency),
    },
  },
  downloads: { class: "see", own: true, budgetMs: 10_000, since: DOWNLOAD_MINOR, args: { window: WINDOW_ARG } },
  download_part: {
    class: "see",
    own: true,
    budgetMs: 10_000,
    since: DOWNLOAD_MINOR,
    args: { download: required(matches(DOWNLOAD)), part: required(integer(1, MAX_DOWNLOAD_PARTS)) },
  },
  download_end: { class: "change", own: true, budgetMs: 10_000, since: DOWNLOAD_MINOR, args: { download: required(matches(DOWNLOAD)) } },
  upload: {
    class: "change",
    own: true,
    budgetMs: 15_000,
    since: DOWNLOAD_MINOR,
    args: {
      window: WINDOW_ARG,
      ref: required(matches(REF)),
      role: required(role),
      name: NAME,
      file: required(line(120)),
      part: required(integer(1, MAX_UPLOAD_PARTS)),
      parts: required(integer(1, MAX_UPLOAD_PARTS)),
      size: required(integer(1, MAX_UPLOAD_BYTES)),
      data: required(data),
      several: { required: false, accepts: token(...uploadSeveral), since: HARD_WIDGETS_MINOR },
      press: { required: false, accepts: flag, since: HARD_WIDGETS_MINOR },
    },
    rule: UPLOAD_PARTS,
  },
  computer_run: {
    class: "change",
    own: false,
    budgetMs: 15_000,
    since: COMPUTER_MINOR,
    args: {
      language: required(token(...computerLanguages)),
      seconds: required(integer(1, MAX_COMPUTER_SECONDS)),
      part: required(integer(1, MAX_COMPUTER_CODE_PARTS)),
      parts: required(integer(1, MAX_COMPUTER_CODE_PARTS)),
      size: required(integer(1, MAX_COMPUTER_CODE_BYTES)),
      data: required(data),
      background: { required: false, accepts: token("yes"), since: JOBS_MINOR },
      offline: { required: false, accepts: token("yes"), since: COMPUTER_JAIL_MINOR },
      folder: { required: false, accepts: matches(COMPUTER_FOLDER_NAME), since: COMPUTER_JAIL_MINOR },
      hidden: { required: false, accepts: matches(COMPUTER_HIDDEN_LIST), since: COMPUTER_JAIL_MINOR },
    },
    rule: partsFit(COMPUTER_PART_BYTES),
  },
  computer_jobs: { class: "change", own: false, budgetMs: 10_000, since: JOBS_MINOR, args: { stop: optional(matches(COMPUTER_JOB_ID)) } },
  computer_output: { class: "see", own: false, budgetMs: 10_000, since: COMPUTER_MINOR, args: { part: required(integer(1, MAX_COMPUTER_OUTPUT_PARTS)) } },
  computer_files: { class: "see", own: false, budgetMs: 10_000, since: COMPUTER_MINOR, args: {} },
  computer_put: {
    class: "change",
    own: false,
    budgetMs: 15_000,
    since: COMPUTER_MINOR,
    args: {
      name: required(isComputerFilePath),
      // Every put but an edit has these three: `computerPutFits` asks for them.
      part: optional(integer(1, MAX_COMPUTER_STREAM_PARTS)),
      parts: optional(integer(1, MAX_COMPUTER_STREAM_PARTS)),
      size: optional(integer(0, MAX_COMPUTER_STREAM_BYTES)),
      data: optional(data),
      // A put past 1 MiB is a stream (rule 204), which a box of an earlier minor does not list: `computerPutFits` holds a put without these to 1 MiB.
      sha256: { required: false, accepts: matches(COMPUTER_STREAM_SHA256), since: STREAM_PUT_MINOR },
      stream: { required: false, accepts: matches(COMPUTER_STREAM_ID), since: STREAM_PUT_MINOR },
      before: { required: false, accepts: (value) => editText(value) && value !== "", since: COMPUTER_EDIT_MINOR },
      after: { required: false, accepts: editText, since: COMPUTER_EDIT_MINOR },
    },
    rule: computerPutFits,
  },
  computer_file: { class: "see", own: false, budgetMs: 15_000, since: COMPUTER_MINOR, args: { path: required(isComputerPath) } },
  computer_take: { class: "see", own: false, budgetMs: 10_000, since: COMPUTER_MINOR, args: { part: required(integer(1, MAX_COMPUTER_FILE_PARTS)) } },
  home_backup: {
    class: "see",
    own: true,
    budgetMs: 15_000,
    since: HOME_MINOR,
    args: { kem: required(integer(0, 65_535)), pk: required(homeKey), token: required(matches(ID)) },
  },
  home_key: { class: "see", own: true, budgetMs: 10_000, since: HOME_MINOR, args: {} },
  home_restore: { class: "change", own: true, budgetMs: 15_000, since: HOME_MINOR, args: { header: required(homeHeader), token: required(matches(ID)) } },
  home_status: { class: "see", own: true, budgetMs: 10_000, since: HOME_MINOR, args: {} },
};

// A Map, not the object: an op name comes from the wire, and a plain object would answer `toString` or `__proto__`.
const ENTRIES: ReadonlyMap<string, OpDefinition> = new Map(Object.entries(OPS));
const ARGS: ReadonlyMap<string, ReadonlyMap<string, Arg>> = new Map(
  Object.entries(OPS).map(([op, definition]) => [op, new Map(Object.entries(definition.args))]),
);

/** Every op of this version, in the spec's table order. */
export const definedBoxOps: readonly string[] = [...ENTRIES.keys()];
/** The names of the arguments `op` takes, in the table's order; none for an op this version doesn't define. Each goes in a `host_call` frame's `args`. */
export function boxOpArgNames(op: string): readonly string[] {
  return [...(ARGS.get(op)?.keys() ?? [])];
}
/** The ops a box of `BOX_MINOR` runs and lists in its `hello` (rule 16): every op of this version but those of a later minor. */
export const boxOps: readonly string[] = definedBoxOps.filter((op) => (ENTRIES.get(op)?.since ?? 0) <= BOX_MINOR);
/** The ops that act on the page: refused while a view's person holds control, and followed by the page settling (rules 40 and 51). */
export const pageActingOps: ReadonlySet<string> = new Set([
  "open",
  "click",
  "hover",
  "type",
  "select",
  "press",
  "scroll",
  "back",
  "forward",
  "reload",
  "click_at",
  "drag",
  "tabs_switch",
  "tabs_new",
  "tabs_close",
]);

/** The ops that answer with an observation of the page, and so take `frames` (rule 34): the acting ops, `observe` and `wait`. */
export const observingOps: ReadonlySet<string> = new Set([...pageActingOps, "observe", "wait"]);

/** The ops that open or close a window of the box's: refused while a view's person holds control, like those that act on the page (rule 125). */
export const windowOps: ReadonlySet<string> = new Set(["window_new", "window_close"]);
/** The ops that take `window` (rule 121): a call of one works in the window it names, or in the first window when it names none. */
export const windowScopedOps: ReadonlySet<string> = new Set(definedBoxOps.filter((op) => ARGS.get(op)?.has("window") === true));

/**
 * The ops of the views' line (rule 17): the box runs them one at a time among themselves, beside the task's calls rather than behind them, and
 * your Sylo sends them without waiting for a task's call to the box.
 */
export const boxViewLineOps: ReadonlySet<string> = new Set([
  "relay_set",
  "view_open",
  "view_show",
  "view_control",
  "view_close",
  "window_thumb",
  "window_still",
  "still_part",
]);

/**
 * The ops of the views' line that only a box of `BOX_STILL_MINOR` or later runs there (rule 17): a window's pictures only look, so they wait for no
 * task's page load, which a last still of a task in a busy box must not. To an older box your Sylo sends them in the task's line, as before.
 */
export const boxStillLineOps: ReadonlySet<string> = new Set(["window_thumb", "window_still", "still_part"]);

/** The minor from which your Sylo sends the views' calls beside the task's (rule 17); to an older box, one line of calls as before. */
export const BOX_VIEW_LINE_MINOR = 20;

/**
 * The minor from which your Sylo sends the views' calls beside the task's to the person's own Chrome (the extension), as it does to the cloud box from
 * `BOX_VIEW_LINE_MINOR` (rule 17). An extension of an earlier minor has the line but never runs a view call beside a task's, and counts the wait in
 * its budget, so to it every call goes in one line, one at a time.
 */
export const BOX_CHROME_VIEW_LINE_MINOR = 27;

/**
 * The minor from which the task's line is one line for each window (rule 17), in the cloud box and in the person's own Chrome: calls that name
 * different windows run at once, and calls in one window one at a time. To a connection of an earlier minor every task call goes in one line.
 */
export const BOX_WINDOW_LINES_MINOR = 28;

/**
 * The task's ops that work in one window, named by the `window` argument or the box's first window when it names none (rule 121): the page's ops and the
 * tab ops, `look`, and `window_close`, which waits behind that window's own calls. Every other op of the task's line (a fill, an upload, the logins, a payment)
 * touches more than one window, so it runs alone: none of the task's calls runs beside it.
 */
export const boxWindowLineOps: ReadonlySet<string> = new Set([...observingOps, "tabs_list", "look", "look_part", "keep", "extract", "window_close"]);

/** The name a call without `window` works in (rule 121): the box's first window. */
export const FIRST_BOX_WINDOW = "w1";

/**
 * The window line a task's call goes in from `BOX_WINDOW_LINES_MINOR`: `window:<name>` for a call that works in one window, `window:new` for the call that
 * opens one (it works in no window yet, and runs beside every other window's calls), and undefined for a call that runs alone or is not the task's.
 */
export function boxWindowLine(op: string, args: Readonly<Record<string, unknown>>): string | undefined {
  if (boxViewLineOps.has(op) || boxHomeLineOps.has(op) || boxComputerLineOps.has(op)) {
    return undefined;
  }
  if (op === "window_new") {
    return "window:new";
  }
  if (!boxWindowLineOps.has(op)) {
    return undefined;
  }
  const window = args.window;
  return `window:${typeof window === "string" && window !== "" ? window : FIRST_BOX_WINDOW}`;
}

/** The ops of the computer's line (rule 160): one at a time among themselves, beside the task's line and the views', and waiting for neither. */
export const boxComputerLineOps: ReadonlySet<string> = new Set([
  "computer_run",
  "computer_jobs",
  "computer_output",
  "computer_files",
  "computer_put",
  "computer_file",
  "computer_take",
]);

/** The ops of the home's line (rule 172): one at a time among themselves, beside the other three lines, and waiting for none of them. */
export const boxHomeLineOps: ReadonlySet<string> = new Set(["home_backup", "home_key", "home_restore", "home_status"]);

/** The line a call goes in beside the task's (rules 17, 160 and 172): `views`, `computer`, `home`, or undefined for the task's own. */
export function boxLineOf(op: string): "views" | "computer" | "home" | undefined {
  if (boxViewLineOps.has(op)) {
    return "views";
  }
  if (boxHomeLineOps.has(op)) {
    return "home";
  }
  return boxComputerLineOps.has(op) ? "computer" : undefined;
}

/**
 * The line a call goes in on the connection that sent it (rule 17): a window's pictures are in the task's own for an edge older than `BOX_STILL_MINOR`,
 * which sends one call at a time and counts on the box to have done with the last before it starts the next.
 */
export function boxLineFor(op: string, minor: number): "views" | "computer" | "home" | undefined {
  return boxStillLineOps.has(op) && minor < BOX_STILL_MINOR ? undefined : boxLineOf(op);
}

const UNSUPPORTED: BoxRefused = { ok: false, code: "unsupported" };
const INVALID: BoxRefused = { ok: false, code: "invalid_args" };

/** An op's class, whether it is an own op, and its base budget; undefined for an op this version doesn't define (`unsupported`). */
export function classifyBoxOp(op: string): BoxOpTraits | undefined {
  const entry = ENTRIES.get(op);
  return entry === undefined ? undefined : { class: entry.class, own: entry.own, budgetMs: entry.budgetMs };
}

/**
 * Checks a call's arguments against its op's schema: `unsupported` for an op this version doesn't define, `invalid_args` for anything else.
 * With the `minor` a connection speaks, an op of a later minor is `unsupported` and an argument of a later minor is not one the op lists.
 */
export function checkBoxArgs(op: string, args: unknown, minor?: number): BoxChecked {
  const entry = ENTRIES.get(op);
  const checks = ARGS.get(op);
  if (entry === undefined || checks === undefined || (minor !== undefined && (entry.since ?? 0) > minor)) {
    return UNSUPPORTED;
  }
  const members = membersOf(args);
  return members !== undefined && fits(checks, entry, members, minor) ? { ok: true } : INVALID;
}

/** The `detail` of a `reload` refused (`wrong_kind`) because the page came from a form and the call did not say `resend` (rule 200). */
export const RELOAD_RESENDS = "resends_form";
/** The `detail` of a `type` with `multiline` refused (`wrong_kind`) because the field takes one line (rule 200). */
export const ONE_LINE_FIELD = "one_line";

/** The `detail` of the `unsupported` your Sylo answers a call with, unsent, when the browser it would go to is of a minor before what the call names (rule 199). */
export const OLDER_BROWSER = "older_browser";

/**
 * Whether a call names something minor 42 added (rules 199 to 203): one of its ops, or one of its arguments on an older op. Your Sylo answers such a call to a browser
 * of an earlier minor itself (`unsupported`, `OLDER_BROWSER`), so a Chrome that has not updated is never sent what it does not know.
 */
export function usesWholePage(op: string, args: Readonly<Record<string, unknown>>): boolean {
  const checks = ARGS.get(op);
  return ENTRIES.get(op)?.since === WHOLE_PAGE_MINOR || Object.keys(args).some((name) => checks?.get(name)?.since === WHOLE_PAGE_MINOR);
}

/**
 * Whether a call names what minor 46 added (change `hard-widgets`): a `scroll` with both a ref and a direction, which a browser of an earlier minor refuses as
 * arguments it doesn't take, or an `upload` part of several files. Your Sylo answers it for such a browser itself, as `usesWholePage`'s.
 */
export function usesHardWidgets(op: string, args: Readonly<Record<string, unknown>>): boolean {
  return (op === "scroll" && args.ref !== undefined && args.direction !== undefined) || (op === "upload" && args.several !== undefined);
}

/**
 * Whether `value` alone is one the op's argument `name` takes, whatever the call's other arguments: what tells the command line which flag of
 * a call `checkBoxArgs` would refuse is the wrong one. False for an op or an argument this version doesn't define.
 */
export function fitsBoxArg(op: string, name: string, value: unknown): boolean {
  return ARGS.get(op)?.get(name)?.accepts(value) === true;
}

/**
 * How long a `view_control` with `person` may take, from when the box reads it to its result (rules 17 and 20): it may wait for another task's call in a
 * page to end before it gives the person control, and that call is a page load, which takes longer than a change of hands does. Your Sylo's own wait for
 * the box (`OWN_CALL_MS`, 45 seconds) is longer, so the box's `budget` is what ends a hand-over that waited too long.
 */
export const BOX_HAND_OVER_MS = 40_000;

/**
 * The budget a call of `op` with these arguments gets before your Sylo lowers it: the op's base budget, a `wait`'s or a run's seconds, a held press's, and a hand-over to
 * the person's (`view_control` with `person`) 40 seconds in all (rule 20).
 */
export function boxCallBudgetMs(op: string, args: Readonly<Record<string, unknown>>): number | undefined {
  const entry = ENTRIES.get(op);
  if (entry === undefined) {
    return undefined;
  }
  if (op === "view_control" && args.control === "person") {
    return BOX_HAND_OVER_MS;
  }
  const seconds = (op === "wait" || op === "computer_run") && typeof args.seconds === "number" ? args.seconds : 0;
  // A press held down (rule 184) takes its seconds on top of a click's budget.
  const held = op === "click_at" && typeof args.hold === "number" ? args.hold : 0;
  return entry.budgetMs + (seconds + held) * 1000;
}

const COMMAND_CODES: ReadonlyMap<string, BoxCommandCode> = new Map<BoxCode, BoxCommandCode>([
  ["unsupported", "unavailable"],
  ["invalid_args", "internal_error"],
  ["budget", "unavailable"],
  ["person_active", "not_allowed"],
  ["clipboard", "invalid_flag_value"],
  ["not_found", "not_found"],
  ["stale_ref", "page_changed"],
  ["changed", "page_changed"],
  ["wrong_kind", "invalid_flag_value"],
  ["secret_field", "hand_over"],
  ["out_of_order", "internal_error"],
  ["exists", "internal_error"],
  ["busy", "internal_error"],
  ["no_relay", "internal_error"],
  ["obscured", "page_changed"],
  ["bad_archive", "internal_error"],
  ["bad_seal", "internal_error"],
  ["code_parts", "internal_error"],
  ["unsafe_frame", "internal_error"],
  ["bad_answer", "internal_error"],
  ["no_request", "internal_error"],
  ["load_failed", "unavailable"],
  ["too_large", "internal_error"],
  ["failed", "unavailable"],
]);

/** A read's result (rule 66): the page's title and address, its text's lines joined by line feeds, and how many lines weren't written whole. */
export interface BoxRead {
  readonly title: string;
  readonly url: string;
  readonly text: string;
  readonly more: number;
}

/** A `read` result's text as rule 66 gives it; undefined for anything else. */
export function readBoxRead(text: string): BoxRead | undefined {
  const members = jsonMembers(text);
  if (members === undefined || members.size !== 4) {
    return undefined;
  }
  const [title, address, body, more] = [members.get("title"), members.get("url"), members.get("text"), members.get("more")];
  const fine = typeof title === "string" && typeof address === "string" && typeof body === "string" && typeof more === "number" && Number.isSafeInteger(more);
  return fine && more >= 0 ? { title, url: address, text: body, more } : undefined;
}

/** A `keep`'s answer (rule 191): the name the value was kept as, the origin of the page it came from, its length in characters and whether it replaced a key. */
export interface BoxKept {
  readonly name: string;
  readonly origin: string;
  readonly length: number;
  readonly replaced: boolean;
}

/** A `keep` result's text as rule 191 gives it; undefined for anything else. */
export function readBoxKept(text: string): BoxKept | undefined {
  const members = jsonMembers(text);
  if (members?.size !== 4) {
    return undefined;
  }
  const [name, origin, length, replaced] = [members.get("kept"), members.get("origin"), members.get("length"), members.get("replaced")];
  return typeof name === "string" && KEPT_NAME.test(name) && typeof origin === "string" && wholeNumber(length) && typeof replaced === "boolean"
    ? { name, origin, length, replaced }
    : undefined;
}

/** A `window_new`'s answer (rule 123): the window it opened and its one tab. */
export interface BoxWindowOpened {
  readonly window: string;
  readonly tab: string;
}

/** A `window_new` result's text as rule 123 gives it; undefined for anything else. */
export function readBoxWindowOpened(text: string): BoxWindowOpened | undefined {
  const members = jsonMembers(text);
  const [window, tab] = [members?.get("window"), members?.get("tab")];
  return members?.size === 2 && matches(WINDOW)(window) && matches(TAB)(tab) ? { window: window as string, tab: tab as string } : undefined;
}

/**
 * A `look`'s answer (rule 183): the window and tab it pictured, the region of the page's visible area it shows in CSS pixels from the area's top left
 * (`x`, `y`, `width`, `height`), the picture's size in pixels (`w`, `h`) and the JPEG in base64url. A point of the picture is the region's origin plus its
 * pixels times `width / w`, the coordinates `click_at` and `drag` take.
 */
export interface BoxLook {
  readonly window: string;
  readonly tab: string;
  readonly region: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly w: number;
  readonly h: number;
  readonly data: Uint8Array;
}

/** A `look` result's text as rule 183 gives it; undefined for anything else. */
export function readBoxLook(text: string): BoxLook | undefined {
  const members = jsonMembers(text);
  if (members === undefined || members.size !== 10) {
    return undefined;
  }
  const [window, tab, x, y, width, height, w, h, type, encoded] = ["window", "tab", "x", "y", "width", "height", "w", "h", "type", "data"].map((name) =>
    members.get(name),
  );
  const bytes = typeof encoded === "string" ? decodeBase64url(encoded) : undefined;
  if (!matches(WINDOW)(window) || !matches(TAB)(tab) || type !== "jpeg" || bytes === undefined || bytes.length > BOX_MAX_LOOK_BYTES) {
    return undefined;
  }
  const placed = integer(0, MAX_POINT)(x) && integer(0, MAX_POINT)(y) && integer(1, MAX_POINT)(width) && integer(1, MAX_POINT)(height);
  const sized = integer(1, BOX_MAX_LOOK_WIDTH)(w) && integer(1, BOX_MAX_LOOK_HEIGHT)(h);
  // Bytes that are not a JPEG of the size the box says are not a picture: a compromised box does not get its own bytes into the model's request.
  return placed && sized && isJpegOfSize(bytes, w as number, h as number)
    ? {
        window: window as string,
        tab: tab as string,
        region: { x: x as number, y: y as number, width: width as number, height: height as number },
        w: w as number,
        h: h as number,
        data: bytes,
      }
    : undefined;
}

/** A `look`'s answer when it was asked in parts (rule 203): what rule 183's answer says of the picture, without it, and how it is taken in parts. */
export interface BoxLookKept {
  readonly window: string;
  readonly tab: string;
  readonly region: BoxLook["region"];
  readonly w: number;
  readonly h: number;
  readonly look: string;
  readonly size: number;
  readonly parts: number;
}

/** A `look` result's text as rule 203 gives it for a picture taken in parts; undefined for anything else, rule 183's own answer included. */
export function readBoxLookKept(text: string): BoxLookKept | undefined {
  const members = jsonMembers(text);
  if (members === undefined || members.size !== 12) {
    return undefined;
  }
  const [window, tab, x, y, width, height, w, h, type, look, size, parts] = [
    "window",
    "tab",
    "x",
    "y",
    "width",
    "height",
    "w",
    "h",
    "type",
    "look",
    "size",
    "parts",
  ].map((name) => members.get(name));
  const placed = integer(0, MAX_POINT)(x) && integer(0, MAX_POINT)(y) && integer(1, MAX_POINT)(width) && integer(1, MAX_POINT)(height);
  const sized = integer(1, BOX_MAX_LOOK_WIDTH)(w) && integer(1, BOX_MAX_LOOK_HEIGHT)(h) && integer(1, BOX_MAX_PICTURE_BYTES)(size);
  if (!matches(WINDOW)(window) || !matches(TAB)(tab) || type !== "jpeg" || !matches(LOOK)(look) || !placed || !sized) {
    return undefined;
  }
  return parts === Math.ceil((size as number) / LOOK_PART_BYTES)
    ? {
        window: window as string,
        tab: tab as string,
        region: { x: x as number, y: y as number, width: width as number, height: height as number },
        w: w as number,
        h: h as number,
        look: look as string,
        size: size as number,
        parts: parts as number,
      }
    : undefined;
}

/**
 * The picture a `look` kept in the box, put together from its parts in order (rule 203): undefined unless the bytes are exactly as many as the answer said and are a
 * JPEG of the size it said, as rule 183's own answer is checked. A compromised box does not get its own bytes into the model's request.
 */
export function lookFromParts(kept: BoxLookKept, parts: readonly Uint8Array[]): BoxLook | undefined {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  const whole =
    parts.length === kept.parts && bytes.length === kept.size && parts.every((part, index) => index === parts.length - 1 || part.length === LOOK_PART_BYTES);
  return whole && isJpegOfSize(bytes, kept.w, kept.h)
    ? { window: kept.window, tab: kept.tab, region: kept.region, w: kept.w, h: kept.h, data: bytes }
    : undefined;
}

/** A `window_thumb`'s answer (rule 157): the window and the tab it pictured, the picture's size in pixels and the JPEG in base64url. */
export interface BoxWindowThumb {
  readonly window: string;
  readonly tab: string;
  readonly w: number;
  readonly h: number;
  readonly data: Uint8Array;
}

/** A `window_thumb` result's text as rule 157 gives it; undefined for anything else. */
export function readBoxWindowThumb(text: string): BoxWindowThumb | undefined {
  const members = jsonMembers(text);
  if (members === undefined || members.size !== 6) {
    return undefined;
  }
  const [window, tab, w, h, type, encoded] = ["window", "tab", "w", "h", "type", "data"].map((name) => members.get(name));
  const bytes = typeof encoded === "string" ? decodeBase64url(encoded) : undefined;
  if (!matches(WINDOW)(window) || !matches(TAB)(tab) || type !== "jpeg" || bytes === undefined || bytes.length > BOX_MAX_THUMB_BYTES) {
    return undefined;
  }
  const sized = integer(1, BOX_MAX_THUMB_WIDTH)(w) && integer(1, 1024)(h);
  // Bytes that are not a JPEG of the size the box says are not a still: a compromised box does not get its own bytes sealed into every device's image decoder.
  return sized && isJpegOfSize(bytes, w as number, h as number)
    ? { window: window as string, tab: tab as string, w: w as number, h: h as number, data: bytes }
    : undefined;
}

/** A `window_still`'s answer (rule 181): the window and tab it pictured, the picture's size in pixels, and how it is taken in parts. */
export interface BoxWindowStill {
  readonly window: string;
  readonly tab: string;
  readonly w: number;
  readonly h: number;
  readonly still: string;
  readonly size: number;
  readonly parts: number;
}

/** A `window_still` result's text as rule 181 gives it; undefined for anything else. */
export function readBoxWindowStill(text: string): BoxWindowStill | undefined {
  const members = jsonMembers(text);
  if (members === undefined || members.size !== 7) {
    return undefined;
  }
  const [window, tab, w, h, still, size, parts] = ["window", "tab", "w", "h", "still", "size", "parts"].map((name) => members.get(name));
  const sized = integer(1, BOX_STILL_WIDTH)(w) && integer(1, BOX_STILL_HEIGHT)(h) && integer(1, BOX_MAX_STILL_BYTES)(size);
  if (!matches(WINDOW)(window) || !matches(TAB)(tab) || !matches(STILL)(still) || !sized || parts !== Math.ceil((size as number) / STILL_PART_BYTES)) {
    return undefined;
  }
  return { window: window as string, tab: tab as string, w: w as number, h: h as number, still: still as string, size: size as number, parts: parts as number };
}

/** A `window_close` result's text (rule 123): the window it named; undefined for anything else. */
export function readBoxWindowClosed(text: string): string | undefined {
  const members = jsonMembers(text);
  const [window, closed] = [members?.get("window"), members?.get("closed")];
  return members?.size === 2 && matches(WINDOW)(window) && closed === true ? (window as string) : undefined;
}

/**
 * A `fill_offer`'s answer (rule 79): the fill's id, the field's frame and page origins, its kind, from minor 9 the fields of one character a code
 * group splits the code over (rule 132), and the key to seal to, in one of two shapes. The cloud box's offer has `key`, the fill key's bytes in
 * base64url. A paired Chrome extension's has `signed`, its fill key signed by its session key, and `grant`, the hands grant it was signed under
 * (the crypto objects spec, rules 205 and 206), and no `key`: a device seals to a `signed` key only after checking it against that grant.
 */
export interface BoxFillOffer {
  readonly fill: string;
  readonly key?: string;
  readonly signed?: string;
  readonly origin: string;
  readonly top: string;
  readonly field: FillField;
  readonly username: boolean;
  readonly parts?: number;
  readonly grant?: string;
  /** Set (`true`) when the field is a sign-in step that asks for the account's email or username alone (rule 78), from minor 37. */
  readonly identifier?: true;
  /** Set (`true`) when the field takes a new password: its `autocomplete` holds `new-password`, or its form shows two or more password fields (rule 210). */
  readonly new?: true;
}

// A fill's id is 16 random bytes, and a fill key at most 2048 bytes (the crypto objects spec, rules 49 and 125), each in base64url.
const FILL_ID = /^[A-Za-z0-9_-]{22}$/;
const MAX_FILL_KEY_TEXT = 2731;

/** A `fill_offer` result's text as rule 79 gives it; undefined for anything else. */
export function readBoxFillOffer(text: string): BoxFillOffer | undefined {
  const members = jsonMembers(text);
  const [parts, grant, key, signed, identifier, fresh] = ["parts", "grant", "key", "signed", "identifier", "new"].map((name) => members?.get(name));
  // `key` alone (the cloud box), or `signed` with its `grant` and no `key` (a paired Chrome): never both, never neither, never a grant with a key.
  const shaped = (key === undefined) === (signed !== undefined) && (grant === undefined) === (signed === undefined);
  if (members === undefined || !shaped || members.size !== offerMemberCount({ parts, key, signed, identifier, new: fresh })) {
    return undefined;
  }
  const [fill, origin, top, field, username] = ["fill", "origin", "top", "field", "username"].map((name) => members.get(name));
  const kind = fillFields.find((each) => each === field);
  const place = placeOf(origin, top);
  const whole = typeof fill === "string" && FILL_ID.test(fill) && [key, signed, grant].every((each) => each === undefined || fitsKey(each));
  if (!whole || place === undefined || kind === undefined || typeof username !== "boolean" || (kind === "code" && username)) {
    return undefined;
  }
  if (!flagsFit({ identifier, fresh }, { kind, username, parts })) {
    return undefined;
  }
  const offer = {
    fill,
    ...(key === undefined ? { signed: signed as string, grant: grant as string } : { key: key as string }),
    ...place,
    field: kind,
    username,
    ...(identifier === true ? { identifier: true as const } : {}),
    ...(fresh === true ? { new: true as const } : {}),
  };
  if (parts === undefined) {
    return offer;
  }
  return kind === "code" && isCodeParts(parts) ? { ...offer, parts } : undefined;
}

/**
 * The offer's two flags beside its kind (rules 78 and 210): the identifier step is a password's request with a username and no `parts`, and a new password's field is a password's
 * request that is neither a step nor a code's group; each is `true` or absent, and no other value is read.
 */
function flagsFit(
  flags: { readonly identifier: unknown; readonly fresh: unknown },
  offer: { readonly kind: string; readonly username: unknown; readonly parts: unknown },
): boolean {
  const password = offer.kind === "password" && offer.parts === undefined;
  if (flags.identifier !== undefined && !(flags.identifier === true && password && offer.username === true)) {
    return false;
  }
  return flags.fresh === undefined || (flags.fresh === true && password && flags.identifier === undefined);
}

/** How many members an offer has: its five, and each of the optional ones that is there (`signed` brings its `grant`). */
function offerMemberCount(members: { readonly [name: string]: unknown }): number {
  const there = (name: string): boolean => members[name] !== undefined;
  return 5 + Number(there("parts")) + Number(there("key")) + 2 * Number(there("signed")) + Number(there("identifier")) + Number(there("new"));
}

/** A frame's and the top-level page's origins, as rule 77 reads them. */
function placeOf(origin: unknown, top: unknown): { readonly origin: string; readonly top: string } | undefined {
  return typeof origin === "string" && isOrigin(origin) && typeof top === "string" && isOrigin(top) ? { origin, top } : undefined;
}

/** A fill key's or a grant's bytes in base64url, at most as long as a fill key's. */
function fitsKey(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_FILL_KEY_TEXT && data(value);
}

/**
 * The `detail` of a `fill` that failed `changed` once every value's insert was made and the field's document is gone (rule 80, step 4): a page
 * that took the whole entry and went on to another document.
 * A box that doesn't say so fails `changed` with no detail, which is a failure all the same.
 */
export const FILL_AFTER_INSERT = "after_insert";

/** A `fill` result's text (rules 80 and 133): how many fields the box typed into, one or two, or a code group's fields; undefined for anything else. */
export function readBoxFilled(text: string): number | undefined {
  const members = jsonMembers(text);
  const filled = members?.get("filled");
  return members?.size === 1 && (filled === 1 || isCodeParts(filled)) ? (filled as number) : undefined;
}

function isCodeParts(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= MIN_CODE_PARTS && (value as number) <= MAX_CODE_PARTS;
}

/** An `open_signin_link` result's text (rule 190): the page the tab ended on, its origin alone; true for exactly that, whatever the origin. */
export function readBoxOpened(text: string): boolean {
  const members = jsonMembers(text);
  const [opened, address, landed] = [members?.get("opened"), members?.get("url"), members?.get("landed")];
  // From minor 41 an answer to a call that said `apex` also holds `landed`, a fixed word and never an address.
  return (
    (members?.size === 2 || (members?.size === 3 && (landed === "site" || landed === "other"))) &&
    opened === true &&
    typeof address === "string" &&
    isOriginOnly(address)
  );
}

/** The `landed` of an `open_signin_link` answer (minor 41): `site` when the load ended on the tab's own site, `other` otherwise; undefined for an answer with none. */
export function readBoxLanded(text: string): "site" | "other" | undefined {
  const landed = jsonMembers(text)?.get("landed");
  return landed === "site" || landed === "other" ? landed : undefined;
}

// An origin and nothing after it: `https`, a host, a port at most. A path, query or fragment makes it more than the rule gives.
const ORIGIN_ONLY = /^https:\/\/[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/;
const isOriginOnly = (address: string): boolean => ORIGIN_ONLY.test(address);

/** A `fill_end` result's text (rule 82): the run it named; undefined for anything else. */
export function readBoxFillEnded(text: string): string | undefined {
  const members = jsonMembers(text);
  const [run, ended] = [members?.get("run"), members?.get("ended")];
  return members?.size === 2 && typeof run === "string" && ID.test(run) && ended === true ? run : undefined;
}

/**
 * A `pay_offer`'s answer (rule 94): a pending payment at a recognised processor, a card field in a frame no recogniser knows (its host, which
 * your Sylo counts, rule 101), or a card field in the merchant's own site.
 */
export type BoxPayOffer =
  | { readonly kind: "recognised"; readonly pay: string; readonly recogniser: string; readonly host: string; readonly frame: string; readonly top: string }
  | { readonly kind: "unrecognised"; readonly host: string }
  | { readonly kind: "own" };

// A payment's id is 16 random bytes in base64url (rule 94); a recogniser's id is a name (the crypto objects spec, rule 156).
const PAY_ID = /^[A-Za-z0-9_-]{22}$/;
const RECOGNISER_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** A `pay_offer` result's text as rule 94 gives it; undefined for anything else. */
export function readBoxPayOffer(text: string): BoxPayOffer | undefined {
  const members = jsonMembers(text);
  if (members?.size === 1 && members.get("own") === true) {
    return { kind: "own" };
  }
  const unrecognised = members?.get("unrecognised");
  if (members?.size === 1 && typeof unrecognised === "string" && isHost(unrecognised)) {
    return { kind: "unrecognised", host: unrecognised };
  }
  if (members?.size !== 5) {
    return undefined;
  }
  const [pay, recogniser, host, frame, top] = ["pay", "recogniser", "host", "frame", "top"].map((name) => members.get(name));
  const idsFit = typeof pay === "string" && PAY_ID.test(pay) && typeof recogniser === "string" && recogniser.length <= 32 && RECOGNISER_ID.test(recogniser);
  const placeFit = typeof host === "string" && isHost(host) && typeof frame === "string" && isOrigin(frame) && typeof top === "string" && isOrigin(top);
  return idsFit && placeFit ? { kind: "recognised", pay, recogniser, host, frame, top } : undefined;
}

/** A `pay_start` result's text (rule 95): the held request's size and how many parts it takes; undefined for anything else. */
export function readBoxPayHeld(text: string): { readonly pay: string; readonly size: number; readonly parts: number } | undefined {
  const members = jsonMembers(text);
  const [pay, size, parts] = [members?.get("pay"), members?.get("size"), members?.get("parts")];
  const whole = typeof pay === "string" && PAY_ID.test(pay) && typeof size === "number" && Number.isSafeInteger(size) && typeof parts === "number";
  return members?.size === 3 && whole && size >= 1 && size <= MAX_PAY_BYTES && parts === Math.ceil(size / PAY_PART_BYTES) ? { pay, size, parts } : undefined;
}

/** A `pay_fulfill` result's text for its last part (rule 98): the status the page was given; undefined for anything else. */
export function readBoxPayFulfilled(text: string): number | undefined {
  const members = jsonMembers(text);
  const status = members?.get("fulfilled");
  return members?.size === 1 && typeof status === "number" && Number.isSafeInteger(status) && status >= 100 && status <= 599 ? status : undefined;
}

/** A `pay_end` result's text (rule 99): the payment it named; undefined for anything else. */
export function readBoxPayEnded(text: string): string | undefined {
  const members = jsonMembers(text);
  const [pay, ended] = [members?.get("pay"), members?.get("ended")];
  return members?.size === 2 && typeof pay === "string" && PAY_ID.test(pay) && ended === true ? pay : undefined;
}

/**
 * A `checkout_read`'s answer (rule 112): a pending checkout, with the merchant's origin, the total, and whether the page pays with what the site
 * keeps or wants a card typed in the field it names; or why the total isn't certain.
 */
export type BoxCheckout =
  | {
      readonly kind: "certain";
      readonly checkout: string;
      readonly top: string;
      readonly amount: number;
      readonly currency: string;
      readonly card: { readonly kind: "site" } | ({ readonly kind: "field" } & CheckoutField);
      /** `charge` when the page has no total label and the amount is the one a charge phrase states (rule 115); absent for a read of the labels or the control's name. */
      readonly from?: "charge";
      /** `charge` when a charge label is in the page and does not read certain and agree with this amount (rule 115). */
      readonly unsure?: "charge";
    }
  | { readonly kind: "uncertain"; readonly top: string; readonly why: UncertainTotal };

/** The card field a read names: its ref, with its role word and name as an observation writes them. */
export interface CheckoutField {
  readonly ref: string;
  readonly role: RoleWord;
  readonly name?: string;
}

// A checkout's id is 16 random bytes in base64url (rule 112).
const CHECKOUT_ID = /^[A-Za-z0-9_-]{22}$/;
const CARD_FIELD_ROLES: ReadonlySet<string> = new Set(["textbox", "searchbox", "password", "combobox", "listbox", "spinbutton"]);

/** A `checkout_read` result's text as rule 112 gives it; undefined for anything else. */
export function readBoxCheckout(text: string): BoxCheckout | undefined {
  const members = jsonMembers(text);
  const top = members?.get("top");
  if (members === undefined || typeof top !== "string" || !isOrigin(top)) {
    return undefined;
  }
  const why = uncertainTotals.find((each) => each === members.get("uncertain"));
  if (why !== undefined) {
    return members.size === 2 ? { kind: "uncertain", top, why } : undefined;
  }
  const [checkout, amount, code] = [members.get("checkout"), members.get("amount"), members.get("currency")];
  const total = typeof amount === "number" && integer(1, Number.MAX_SAFE_INTEGER)(amount) && typeof code === "string" && currency(code);
  if (typeof checkout !== "string" || !CHECKOUT_ID.test(checkout) || !total) {
    return undefined;
  }
  const marks = chargeMarks(members);
  const card = marks === undefined ? undefined : cardOf(members, members.size - marks.members);
  return card === undefined || marks === undefined ? undefined : { kind: "certain", checkout, top, amount, currency: code, card, ...marks.say };
}

// The one optional member a certain read may add (rule 115), `from` or `unsure` and each only as `charge`; undefined for any other, or both.
function chargeMarks(members: ReadonlyMap<string, unknown>): { readonly members: 0 | 1; readonly say: { from?: "charge"; unsure?: "charge" } } | undefined {
  const [from, unsure] = [members.get("from"), members.get("unsure")];
  if (from === undefined && unsure === undefined) {
    return { members: 0, say: {} };
  }
  if (from === "charge" && unsure === undefined) {
    return { members: 1, say: { from } };
  }
  return unsure === "charge" && from === undefined ? { members: 1, say: { unsure } } : undefined;
}

// What a certain read says of the card: the site's own, with no more members, or the field it names, with its role and maybe its name.
function cardOf(members: ReadonlyMap<string, unknown>, size: number): Extract<BoxCheckout, { kind: "certain" }>["card"] | undefined {
  const card = members.get("card");
  if (card === "site") {
    return size === 5 ? { kind: "site" } : undefined;
  }
  const [ref, fieldRole, name] = [members.get("field"), members.get("role"), members.get("name")];
  const named = name === undefined ? size === 7 : size === 8 && line(200)(name);
  if (card !== "field" || typeof ref !== "string" || !REF.test(ref) || typeof fieldRole !== "string" || !CARD_FIELD_ROLES.has(fieldRole) || !named) {
    return undefined;
  }
  return { kind: "field", ref, role: fieldRole as RoleWord, ...(typeof name === "string" ? { name } : {}) };
}

/** A `checkout_submit` result's text (rule 117): the checkout whose control the box pressed; undefined for anything else. */
export function readBoxPressed(text: string): string | undefined {
  const members = jsonMembers(text);
  const [checkout, pressed] = [members?.get("checkout"), members?.get("pressed")];
  return members?.size === 2 && typeof checkout === "string" && CHECKOUT_ID.test(checkout) && pressed === true ? checkout : undefined;
}

/** A `computer_run`'s answer (rule 161): its exit code, 128 and the signal's number for a signal; its time; whether it was stopped at its seconds; the output kept; and what the box received while it ran. */
export interface BoxComputerRun {
  readonly exit: number;
  readonly ms: number;
  readonly stopped: boolean;
  readonly size: number;
  readonly parts: number;
  /** Bytes the box received over the network (every interface but the loopback) from the run's start to its end; absent when the box did not say or could not count. */
  readonly received?: number;
}

const wholeNumber = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** A `computer_run` result's text as rule 161 gives it; undefined for anything else. */
export function readBoxComputerRun(text: string): BoxComputerRun | undefined {
  const members = jsonMembers(text);
  const counted = members?.size === 6;
  if (members === undefined || (members.size !== 5 && !counted)) {
    return undefined;
  }
  const [exit, ms, stopped, size, parts] = ["exit", "ms", "stopped", "size", "parts"].map((name) => members.get(name));
  const received = members.get("received");
  const exited = integer(0, 255)(exit);
  const sized = wholeNumber(size) && size <= MAX_COMPUTER_OUTPUT_BYTES && parts === Math.ceil(size / COMPUTER_PART_BYTES);
  const counts = !counted || received === null || wholeNumber(received);
  if (!(exited && wholeNumber(ms) && typeof stopped === "boolean" && sized && counts)) {
    return undefined;
  }
  return { exit: exit as number, ms, stopped, size, parts: parts as number, ...(typeof received === "number" ? { received } : {}) };
}

/**
 * Whether a run brought content in from outside (rule 161): the box received more than a keepalive's bytes while it ran, or did not say how many. What the
 * run printed does not decide it; what arrived does.
 */
export function runReadOutside(run: Pick<BoxComputerRun, "received">): boolean {
  return run.received === undefined || run.received > COMPUTER_QUIET_BYTES;
}

/** A job's state (rule 195): going, ended by itself with an exit code, or stopped by the person's Sylo or by the box. */
export type BoxComputerJobState = "running" | "ended" | "stopped";

/** One job as `computer_jobs` lists it (rule 195): its id, state, how long it has run or ran, its exit code once it ended, and its latest output. */
export interface BoxComputerJob {
  readonly id: string;
  readonly state: BoxComputerJobState;
  readonly ms: number;
  readonly exit?: number;
  readonly tail: string;
}

/** A `computer_run` with `background`'s answer (rule 195): the id of the job it started; undefined for anything else. */
export function readBoxComputerJobStarted(text: string): string | undefined {
  const members = jsonMembers(text);
  const job = members?.get("job");
  return members?.size === 1 && typeof job === "string" && COMPUTER_JOB_ID.test(job) ? job : undefined;
}

/** A `computer_jobs` result's text as rule 195 gives it: the jobs, the oldest first; undefined for anything else. */
export function readBoxComputerJobs(text: string): readonly BoxComputerJob[] | undefined {
  const members = jsonMembers(text);
  const listed = members?.get("jobs");
  if (members?.size !== 1 || !Array.isArray(listed) || listed.length > MAX_COMPUTER_JOBS_KEPT) {
    return undefined;
  }
  const jobs: BoxComputerJob[] = [];
  for (const each of listed) {
    const job = membersOf(each);
    const [id, state, ms, exit, tail] = ["id", "state", "ms", "exit", "tail"].map((name) => job?.get(name));
    const exited = state === "ended";
    if (
      job?.size !== (exited ? 5 : 4) ||
      typeof id !== "string" ||
      !COMPUTER_JOB_ID.test(id) ||
      (state !== "running" && state !== "ended" && state !== "stopped") ||
      !wholeNumber(ms) ||
      (exited && !integer(0, 255)(exit)) ||
      typeof tail !== "string" ||
      !tail.isWellFormed() ||
      [...tail].length > MAX_COMPUTER_JOB_TAIL
    ) {
      return undefined;
    }
    jobs.push({ id, state, ms, ...(exited ? { exit: exit as number } : {}), tail });
  }
  return jobs;
}

/** A file `computer_files` names (rule 163): its path from `~/Sylo` and its size. */
export interface BoxComputerFile {
  readonly path: string;
  readonly size: number;
}

/** A `computer_files` result's text as rule 163 gives it: the files named and how many more there are; undefined for anything else. */
export function readBoxComputerFiles(text: string): { readonly files: readonly BoxComputerFile[]; readonly more: number } | undefined {
  const members = jsonMembers(text);
  const [listed, more] = [members?.get("files"), members?.get("more")];
  if (members?.size !== 2 || !Array.isArray(listed) || listed.length > MAX_LISTED_COMPUTER_FILES || !wholeNumber(more)) {
    return undefined;
  }
  const files: BoxComputerFile[] = [];
  for (const each of listed) {
    const file = membersOf(each);
    const [path, size] = [file?.get("path"), file?.get("size")];
    if (file?.size !== 2 || typeof path !== "string" || path === "" || !path.isWellFormed() || !wholeNumber(size)) {
      return undefined;
    }
    files.push({ path, size });
  }
  return { files, more };
}

/** A `computer_file` result's text (rule 165): the size of the file taken and its parts; undefined for anything else. */
export function readBoxComputerTaken(text: string): { readonly size: number; readonly parts: number } | undefined {
  const members = jsonMembers(text);
  const [size, parts] = [members?.get("size"), members?.get("parts")];
  return members?.size === 2 && wholeNumber(size) && size <= MAX_COMPUTER_FILE_BYTES && parts === Math.ceil(size / COMPUTER_PART_BYTES)
    ? { size, parts }
    : undefined;
}

/**
 * A streamed `computer_put`'s answer to a part before its last (rule 204): the part, the parts, and on the first the stream's id, which every later part
 * names; undefined for anything else.
 */
export function readBoxComputerStream(text: string): { readonly part: number; readonly parts: number; readonly stream?: string } | undefined {
  const members = jsonMembers(text);
  const [part, parts, stream] = [members?.get("part"), members?.get("parts"), members?.get("stream")];
  if (members === undefined || !wholeNumber(part) || !wholeNumber(parts) || part < 1 || part >= parts || parts > MAX_COMPUTER_STREAM_PARTS) {
    return undefined;
  }
  if (members.size === 2) {
    return { part, parts };
  }
  return members.size === 3 && part === 1 && typeof stream === "string" && COMPUTER_STREAM_ID.test(stream) ? { part, parts, stream } : undefined;
}

/** A `computer_put`'s answer to its last part (rule 164): the bytes it wrote; undefined for anything else. */
export function readBoxComputerPut(text: string): number | undefined {
  const members = jsonMembers(text);
  const put = members?.get("put");
  return members?.size === 1 && wholeNumber(put) && put <= MAX_COMPUTER_STREAM_BYTES ? put : undefined;
}

/** How many hidden secrets a `computer_put`'s answer to its last part says went back into the file (rule 164): none from a box before `COMPUTER_KEPT_PUT_MINOR`. */
export function readBoxComputerPutKept(text: string): number {
  const kept = jsonMembers(text)?.get("kept");
  return wholeNumber(kept) ? kept : 0;
}

/** An edit's answer (rule 212): how many times the file holds the text to replace, which was replaced only for one; undefined for anything else. */
export function readBoxComputerEdit(text: string): number | undefined {
  const members = jsonMembers(text);
  const found = members?.get("found");
  return members?.size === 1 && wholeNumber(found) ? found : undefined;
}

/** A backup's id (the crypto objects spec, rule 231) and the restore key's KEM (rule 234 there). */
const BACKUP_ID_BYTES = 16;
const RESTORE_KEM = 32;

const backupId = (value: unknown): value is string => typeof value === "string" && decodeBase64url(value)?.length === BACKUP_ID_BYTES;

/** A `home_backup`'s or `home_restore`'s answer (rules 174 and 176): the backup's id in base64url; undefined for anything else. */
export function readBoxHomeBegun(text: string): string | undefined {
  const members = jsonMembers(text);
  const backup = members?.get("backup");
  return members?.size === 1 && backupId(backup) ? backup : undefined;
}

/** A `home_key`'s answer (rule 175): the restore key's KEM and public key; undefined for anything else. */
export function readBoxHomeKey(text: string): { readonly kem: number; readonly pk: Uint8Array } | undefined {
  const members = jsonMembers(text);
  const [kem, pk] = [members?.get("kem"), members?.get("pk")];
  const key = typeof pk === "string" ? decodeBase64url(pk) : undefined;
  return members?.size === 2 && kem === RESTORE_KEM && key?.length === HOME_KEY_BYTES ? { kem, pk: key } : undefined;
}

/** Why the last backup or restore ended without its end (rule 177); `disk`, `killed` and `swap` from `HOME_KEEP_MINOR`. */
export const homeFailures = ["too_large", "refused", "store", "archive", "stopped", "disk", "killed", "swap"] as const;
export type HomeFailure = (typeof homeFailures)[number];

/** What `home_status` says (rule 177), with rule 178's count of the sign-in files' changes in every answer. */
export type BoxHomeStatus = { readonly signins: number } & (
  | { readonly state: "idle" }
  | { readonly state: "backing_up" | "restoring"; readonly bytes: number }
  | { readonly state: "backed_up"; readonly backup: string; readonly size: number; readonly header: number }
  | { readonly state: "restored"; readonly backup: string; readonly size: number }
  | { readonly state: "failed"; readonly op: "backup" | "restore"; readonly code: HomeFailure; readonly detail?: string }
);

/** A `home_status` result's text as rule 177 gives it; undefined for anything else. */
export function readBoxHomeStatus(text: string): BoxHomeStatus | undefined {
  const members = jsonMembers(text);
  const signins = members?.get("signins");
  if (members === undefined || !wholeNumber(signins)) {
    return undefined;
  }
  const exactly = (...names: readonly string[]): boolean => members.size === names.length + 2 && names.every((name) => members.has(name));
  const [state, backup, bytes, size, header] = ["state", "backup", "bytes", "size", "header"].map((name) => members.get(name));
  switch (state) {
    case "idle":
      return exactly() ? { state, signins } : undefined;
    case "backing_up":
    case "restoring":
      return exactly("bytes") && wholeNumber(bytes) ? { state, bytes, signins } : undefined;
    case "backed_up":
      return exactly("backup", "size", "header") &&
        backupId(backup) &&
        wholeNumber(size) &&
        wholeNumber(header) &&
        header > 0 &&
        header <= size &&
        header <= MAX_HOME_HEADER_BYTES
        ? { state, backup, size, header, signins }
        : undefined;
    case "restored":
      return exactly("backup", "size") && backupId(backup) && wholeNumber(size) ? { state, backup, size, signins } : undefined;
    case "failed":
      return failedHome(members, signins);
    default:
      return undefined;
  }
}

function failedHome(members: ReadonlyMap<string, unknown>, signins: number): BoxHomeStatus | undefined {
  const [op, code, detail] = [members.get("op"), members.get("code"), members.get("detail")];
  const known = (homeFailures as readonly unknown[]).includes(code) && (op === "backup" || op === "restore");
  const detailed = detail === undefined || (typeof detail === "string" && detail.length <= 32 && VALUE_TOKEN.test(detail));
  if (!known || !detailed || members.size !== (detail === undefined ? 4 : 5)) {
    return undefined;
  }
  return { state: "failed", op, code: code as HomeFailure, signins, ...(typeof detail === "string" ? { detail } : {}) };
}

// An own op's result: one JSON object (rule 31), read as its members.
function jsonMembers(text: string): ReadonlyMap<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  return membersOf(parsed);
}

/**
 * The code your Sylo itself refuses a task's browser call with once it stopped waiting for it at its end-to-end deadline (the commands spec, rule 86):
 * no code of the box's. Nothing is known of what the call did, so it is read as a call your Sylo holds no result for (rule 63).
 */
export const CALL_DEADLINE_CODE = "deadline";

/** Whether your Sylo holds no result for a call: none came (`lost`), or it stopped waiting for one at the call's deadline (`CALL_DEADLINE_CODE`). */
function noResultHeld(outcome: BoxOutcome, code: string | undefined): boolean {
  return outcome === "lost" || (outcome === "refused" && code === CALL_DEADLINE_CODE);
}

/**
 * The command code a call of `op` that ended `refused` or `failed` with `code`, or got no result (`lost`), becomes (rule 63). A failed call
 * of a `change` op may have pressed or sent something, so it is `interrupted`, but for a page that couldn't be reached. A call your Sylo stopped
 * waiting for at its deadline (`refused` with `CALL_DEADLINE_CODE`) is one it holds no result for, as a lost one is: the box may have reached its
 * commit point all the same (rule 21). Undefined for an op this version doesn't define.
 */
export function boxCommandCode(op: string, outcome: BoxOutcome, code?: string): BoxCommandCode | undefined {
  const entry = ENTRIES.get(op);
  if (entry === undefined) {
    return undefined;
  }
  // The computer's answers are the commands spec's words, not the browser's (rule 166): a run that may have run, or the computer couldn't.
  if (boxComputerLineOps.has(op)) {
    return op === "computer_run" && (outcome === "lost" || (outcome === "failed" && code === "budget")) ? "interrupted" : "unavailable";
  }
  if (noResultHeld(outcome, code)) {
    return entry.class === "see" ? "browser_unreachable" : "interrupted";
  }
  if (outcome === "failed" && entry.class === "change" && code !== "load_failed") {
    return "interrupted";
  }
  return (code === undefined ? undefined : COMMAND_CODES.get(code)) ?? "unavailable";
}

// Arguments are a plain JSON object; an array, null or anything built from a class is refused before its members are read.
function membersOf(args: unknown): ReadonlyMap<string, unknown> | undefined {
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    return undefined;
  }
  const prototype: unknown = Object.getPrototypeOf(args);
  return prototype === Object.prototype || prototype === null ? new Map(Object.entries(args)) : undefined;
}

function fits(checks: ReadonlyMap<string, Arg>, entry: OpDefinition, members: ReadonlyMap<string, unknown>, minor?: number): boolean {
  for (const [name, value] of members) {
    const arg = checks.get(name);
    if (arg?.accepts(value) !== true || (minor !== undefined && (arg.since ?? 0) > minor)) {
      return false;
    }
  }
  const present = [...checks].every(([name, arg]) => !arg.required || members.has(name));
  return present && (entry.rule?.(members) ?? true) && textLength(members) <= MAX_ARGS_TEXT;
}

function textLength(members: ReadonlyMap<string, unknown>): number {
  let total = 0;
  for (const value of members.values()) {
    const texts: readonly unknown[] = Array.isArray(value) ? value : [value];
    for (const item of texts) {
      total += typeof item === "string" ? codePoints(item) : 0;
    }
  }
  return total;
}
