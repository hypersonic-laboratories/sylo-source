// Writes the observation of a page (the browser-box spec, rules 33 to 36): its title and address, the tabs, and the page's nodes, each word a
// site wrote masked, made one line and quoted as a JSON string, so nothing a page holds can pass for a line of the box's own.
import { BOX_MINOR, FILLED_MINOR, FILLS_MINOR } from "@sylo/protocol/box/frames";
import { atIdentityPage, atPersonOnlyPage, SIGN_IN_MARK } from "@sylo/protocol/box/identity-pages";
import {
  CONTENT_LINE,
  CUT_GROUPS,
  type CutGroup,
  cutGroup,
  cutLine,
  FIELD_ROLES,
  FRESH_MARK,
  gapLine,
  LINK_ARROW,
  MAX_ADDRESS,
  MAX_CUT_HEADING,
  MAX_CUT_HEADINGS,
  MAX_INDENT,
  MAX_NAME,
  NOTHING_FOUND_LINE,
} from "@sylo/protocol/box/observation";
import {
  type ActionableRole,
  actionableRoles,
  EYES_HANDS_MINOR,
  MAX_LINK_ADDRESS,
  MAX_RESULT_TEXT,
  type NodeState,
  nodeStates,
  outlineRoles,
  type RoleWord,
  richRoles,
  sectionRoles,
} from "@sylo/protocol/box/ops";
import { type MaskOptions, mask } from "./mask.ts";
import { filledValues } from "./wipe.ts";

/** A node of the page as the box read it from Chrome's accessibility tree, before the rules write it. */
export interface PageNode {
  /** What makes it the same node of the same document: refs follow it (rule 36). */
  readonly key: string;
  /** Its role word, or none for a role the observation doesn't list. */
  readonly role: RoleWord | undefined;
  readonly name: string;
  readonly value?: string;
  readonly level?: number;
  /** A landmark's or a form's kind as Chrome reports it (`main`, `navigation`, `form`): what an outline calls one with no name of its own (rule 199). */
  readonly landmark?: string;
  /** A link's address as Chrome resolved it: written only where a call asks for links' addresses, and then masked and held to rule 199. */
  readonly href?: string;
  readonly states: readonly NodeState[];
  /** Chrome marked it ignored or hidden: never listed, though its children may be. */
  readonly ignored: boolean;
  readonly children: readonly PageNode[];
}

export interface PageTab {
  readonly tab: string;
  readonly current: boolean;
  readonly title: string;
  readonly url: string;
}

export interface Page {
  readonly title: string;
  readonly url: string;
  readonly tabs: readonly PageTab[];
  readonly root: PageNode | undefined;
}

/** Refs within one start: each node's key keeps its ref, and no ref is given twice (rule 36). */
export class RefBook {
  readonly #byKey = new Map<string, string>();
  readonly #byRef = new Map<string, string>();
  #next = 1;

  /** The node's ref, given now if it has none; undefined once refs ran out past `e999999`. */
  refFor(key: string): string | undefined {
    const known = this.#byKey.get(key);
    if (known !== undefined || this.#next > MAX_REF) {
      return known;
    }
    const ref = `e${this.#next}`;
    this.#next += 1;
    this.#byKey.set(key, ref);
    this.#byRef.set(ref, key);
    return ref;
  }

  /** The ref `refFor` would answer for the key after `fresh` other keys were given one, without giving any. */
  peekFor(key: string, fresh: number): string | undefined {
    const known = this.#byKey.get(key);
    return known !== undefined || this.#next + fresh > MAX_REF ? known : `e${this.#next + fresh}`;
  }

  /** The key of the node a ref was given to, in this start. */
  keyOf(ref: string): string | undefined {
    return this.#byRef.get(ref);
  }

  /** Whether the node has been given a ref already. */
  has(key: string): boolean {
    return this.#byKey.has(key);
  }
}

/** The share of a cut page's room its head keeps (change `eyes-and-hands`): the rest goes to its tail, where a dialog's Done or a form's Submit usually is. */
const HEAD_SHARE = 0.8;

const MAX_REF = 999_999;
const ACTIONABLE: ReadonlySet<string> = new Set(actionableRoles);
const CONTENT_NEEDS_NAME: ReadonlySet<string> = new Set(["heading", "text", "image", "dialog", "alert", "status"]);
// What a rich observation writes first, whole, wherever it sits on the page (rule 197).
const FIRST_ROLES: ReadonlySet<string> = new Set(["dialog", "alert", "status"]);
// Room kept for the cut summary: the longest it can be is ten headings of sixty code points, quoted, and the counts.
const CUT_ROOM = MAX_CUT_HEADINGS * (MAX_CUT_HEADING * 2 + 4) + 100;
const VALUED: ReadonlySet<string> = new Set(["textbox", "searchbox", "combobox", "slider", "spinbutton"]);
const CHECKABLE: ReadonlySet<string> = new Set(["checkbox", "radio", "switch", "menuitem"]);
const CHECK_STATES: ReadonlySet<string> = new Set(["checked", "unchecked", "mixed"]);
const REMOVED = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const WHITE_SPACE = /\p{White_Space}+/gu;

export function isActionableRole(role: string | undefined): role is ActionableRole {
  return role !== undefined && ACTIONABLE.has(role);
}

/**
 * A name, value or title as rule 35 writes one: masked, made well-formed, with control, format and separator characters gone, white space made
 * one space, trimmed and cut to 200 code points. Masked again once the characters that show nothing are gone, so no card number hides behind
 * them. Before each masking, every value a fill typed is wiped from it (rule 81), so a page that echoes one hands it to no result.
 */
export function writtenName(text: string, max = MAX_NAME, options: MaskOptions = WIDE): string {
  return writing(text, max, options).written;
}

/** The mask of a text whose page is not known: the wide one, which only ever masks more. */
const WIDE: MaskOptions = { signIn: true };

/** Whether a node is one a sign-in step has: a password field, or a field their device fills in with a password or a code. */
const isSignInNode = (node: PageNode): boolean => node.role === "password" || node.states.includes("fills-code") || node.states.includes("fills-password");

const holdsSignInNode = (node: PageNode | undefined): boolean => node !== undefined && (isSignInNode(node) || node.children.some(holdsSignInNode));

/**
 * The mask a page's texts get: the wide one (every word for a code counts) on a sign-in page, which is one that shows a password field or a field their device
 * fills, or whose address is another company's sign-in or consent page; otherwise a plain code word counts only with a sign-in signal beside it.
 */
export function maskFor(root: PageNode | undefined, url?: string): MaskOptions {
  return { signIn: holdsSignInNode(root) || (url !== undefined && atIdentityPage(url)) };
}

/** Whether a node is any step of a sign-in: a sign-in node, or the username field of a step that has no password field yet. */
const isAnySignInNode = (node: PageNode): boolean => isSignInNode(node) || node.states.includes("fills-username");
const holdsAnySignInNode = (node: PageNode | undefined): boolean => node !== undefined && (isAnySignInNode(node) || node.children.some(holdsAnySignInNode));

/** The host a page's own addresses are read against (`MaskOptions.site`): an `https` page's host, and none for any other page. */
export function siteFor(url: string | undefined): string | undefined {
  if (url === undefined || !URL.canParse(url)) {
    return undefined;
  }
  const parsed = new URL(url);
  return parsed.protocol === "https:" && parsed.port === "" ? parsed.hostname : undefined;
}

// The same, with the text before the cut, and whether a wipe (either of the two) changed the text.
function writing(text: string, max: number, options: MaskOptions): { readonly written: string; readonly whole: string; readonly wiped: boolean } {
  const first = filledValues.wipe(text);
  const plain = mask(first, options).toWellFormed().replace(REMOVED, "").replace(WHITE_SPACE, " ").trim();
  const second = filledValues.wipe(plain);
  const whole = mask(second, options);
  return { written: cut(whole, max), whole, wiped: first !== text || second !== plain };
}

// The characters that divide an address into the parts a consent reads (the query's pairs, a fragment).
const SEPARATORS = ["?", "#", "&", "=", ";"] as const;

function separators(text: string): number[] {
  return SEPARATORS.map((each) => text.split(each).length - 1);
}

/**
 * An address as rule 35 writes one: `about:blank` for none, and never a space, which would end the line's address. The address of a page that is only the person's (`atPersonOnlyPage` of
 * the browser's own address) carries the sign-in mark, two ellipses added at its end and nothing else changed, when the wipe changed it (a filled value, an emailed link or an account is
 * replaced whole, `&` and `=` among what it replaces), when a mask removed a `? # & = ;`, when what is written is no longer such a page (the cut at the longest address, or a fill, took
 * away what showed it), or when the browser's address holds a character outside printable ASCII (the clean-up of the writer changes it unseen). So an address is either exactly what
 * this function always wrote, or that with the mark added. The mark is read once, by `readObservation` and `currentTab` (`packages/protocol/src/box/observation.ts`), which take it off and
 * tell it as `signInMark`: every reader of an address then sees main's exact text, the edge keeps a marked address from the task in their Chrome, and `consentOpen` never opens it. A mask that
 * only changes a run inside a value changes nothing.
 */
export function writtenAddress(url: string, options: MaskOptions = WIDE): string {
  const { written: text, whole, wiped } = writing(url, MAX_ADDRESS, options);
  const written = text.replaceAll(" ", "%20") || "about:blank";
  if (!atPersonOnlyPage(url)) {
    return written;
  }
  const before = separators(url);
  const lost = separators(whole).some((count, at) => count < (before[at] ?? 0));
  return wiped || lost || !atPersonOnlyPage(text) || /[^\u0021-\u007e]/u.test(url) ? `${written}${SIGN_IN_MARK}` : written;
}

/** Whether `writtenAddress` of this address carries the sign-in mark: the one question a reader that is no writer may ask of it. */
export function carriesSignInMark(url: string): boolean {
  return writtenAddress(url).endsWith(SIGN_IN_MARK);
}

function cut(text: string, max: number): string {
  const points = [...text];
  return points.length <= max ? text : `${points.slice(0, max - 1).join("")}…`;
}

const codePoints = (text: string): number => {
  let count = 0;
  for (const _ of text) {
    count += 1;
  }
  return count;
};

/** The observation's first parts: the title, the address and the tabs, then the line before the nodes (rule 33). */
export function headerLines(page: Page, options: MaskOptions = maskFor(page.root, page.url)): string[] {
  // Another tab's page is not seen here, so its title and address are masked the wide way.
  const tabs = page.tabs.map((tab) =>
    tab.current ? `  ${tab.tab} (this one)` : `  ${tab.tab} ${JSON.stringify(writtenName(tab.title, MAX_NAME, WIDE))} ${writtenAddress(tab.url, WIDE)}`,
  );
  return [`Page: ${JSON.stringify(writtenName(page.title, MAX_NAME, options))}`, `URL: ${writtenAddress(page.url, options)}`, "Tabs:", ...tabs, CONTENT_LINE];
}

/** `tabs_list`'s result (rule 31): every tab with its title and address, the current one marked. */
export function tabsText(tabs: readonly PageTab[]): string {
  const lines = tabs.map(
    (tab) => `  ${tab.tab}${tab.current ? " (this one)" : ""} ${JSON.stringify(writtenName(tab.title, MAX_NAME, WIDE))} ${writtenAddress(tab.url, WIDE)}`,
  );
  return ["Tabs:", ...lines].join("\n");
}

/** A node the observation lists, before its line is written: its depth among listed nodes and what rule 34 writes of it. */
interface Listed {
  readonly key: string;
  readonly depth: number;
  readonly role: RoleWord;
  readonly name: string;
  readonly value: string;
  readonly level: number | undefined;
  readonly states: readonly NodeState[];
  /** A link's address, where the call asked for them and rule 199 lets this one be written. */
  readonly href?: string;
}

/** How the nodes are listed beside the plain way: the rich layout (rule 197), and rule 199's outline, part read whole and links' addresses. */
interface Listing {
  readonly rich?: boolean;
  readonly outline?: boolean;
  readonly whole?: boolean;
  readonly links?: boolean;
  /** The site a link's address is read against (`writtenLink`), when the page may show its own ids in them. */
  readonly site?: string;
}

/** What a node's line says once written, without its ref and indent: what rule 37 compares a call's role and name with. */
export interface Written {
  readonly role: RoleWord | undefined;
  readonly name: string;
}

/** The role word and name a node has now, as an observation would write them; no role for a node it wouldn't list for what it is. */
export function writtenNode(node: Pick<PageNode, "role" | "name" | "landmark">, options: MaskOptions = WIDE): Written {
  return { role: node.role, name: namedPart(node.role, writtenName(node.name, MAX_NAME, options), node.landmark) };
}

// A landmark or a form with no name of its own is called by its kind (rule 199), so an outline's line for it always says something.
function namedPart(role: RoleWord | undefined, name: string, landmark: string | undefined): string {
  return name === "" && role !== undefined && outlineRoles.has(role) ? (landmark ?? role) : name;
}

/**
 * A link's address as an observation with `links` writes it (rule 199), or none: `http` or `https` alone, with no name or password in it, masked the wide way as an address
 * the box has not read is, never a page only the person acts on, one that would carry the sign-in mark or one a fill or an emailed link is in, and never longer than
 * `MAX_LINK_ADDRESS` code points: a longer one is left out, not cut, as a cut address opens another page.
 */
export function writtenLink(raw: string, site?: string): string | undefined {
  let resolved: URL;
  try {
    resolved = new URL(raw);
  } catch {
    return undefined;
  }
  if ((resolved.protocol !== "http:" && resolved.protocol !== "https:") || resolved.username !== "" || resolved.password !== "") {
    return undefined;
  }
  const whole = resolved.href;
  // The cap is on the address itself too: a mask that shortens a long one leaves a path that opens another page.
  if (codePoints(whole) > MAX_LINK_ADDRESS || atPersonOnlyPage(whole) || filledValues.wipe(whole) !== whole) {
    return undefined;
  }
  // A secret only its decoding shows (rule 199): the query and the fragment are left off, and an address whose path still holds one is not written at all.
  const bare = `${resolved.origin}${resolved.pathname}`;
  const address = hidesWhenDecoded(whole) ? bare : whole;
  if (address === bare && hidesWhenDecoded(bare)) {
    return undefined;
  }
  const written = writtenAddress(address, site === undefined ? WIDE : { ...WIDE, site });
  const fits = !written.endsWith(SIGN_IN_MARK) && codePoints(written) <= MAX_LINK_ADDRESS && /^https?:\/\/\S+$/u.test(written);
  return fits ? written : undefined;
}

/**
 * A text in pieces of at most `max` code points, for a part read whole (rule 199): cut at the last space a piece holds, which is left out, or at `max` where it holds
 * none. The text is one already masked and made one line, so no piece shows what the whole hid.
 */
export function inPieces(text: string, max = MAX_NAME): string[] {
  const pieces: string[] = [];
  const points = [...text];
  // By index: the text is walked once, whatever its length (a cut that copied the rest each time took seconds of the broker's one thread for a long text).
  let at = 0;
  while (points.length - at > max) {
    let end = at + max;
    let space = end;
    while (space > at && points[space] !== " ") {
      space -= 1;
    }
    const cutAtSpace = space > at;
    end = cutAtSpace ? space : end;
    pieces.push(points.slice(at, end).join(""));
    at = cutAtSpace ? end + 1 : end;
  }
  if (at < points.length) {
    pieces.push(points.slice(at).join(""));
  }
  return pieces;
}

/**
 * The most of one node's text a part read whole writes (rule 199), in UTF-16 units: 100,000, which is 500 lines and five results' worth of one text. Masking
 * and cutting are done on the broker's one thread, so a page is not let to set their cost with one huge text node; a longer text is cut after it is masked
 * (`cutWhole`) and ends with the `…` a cut text ends with (rule 35).
 */
export const MAX_WHOLE_TEXT = 100_000;

/** How far past the bound a text is read for its masking (rule 199): what the mask knows only whole, a card number or a code with the words beside it, is seen whole. */
const WHOLE_TEXT_MARGIN = 512;
// A mask's own word cut short at the end of a text.
const CUT_MARK = /\[(?:s(?:e(?:c(?:r(?:et?)?)?)?)?|c(?:a(?:r(?:d(?: (?:n(?:u(?:m(?:b(?:er?)?)?)?)?)?)?)?)?)?|c(?:o(?:de?)?)?)?$/u;

/**
 * A node's text as a part read whole writes it (rule 199): masked as `writing` masks and, when it is longer than `cap`, cut there with the `…` of a cut text.
 * The cut is made after the masking, never before: the text is read `WHOLE_TEXT_MARGIN` past the bound, masked, and the masked text is then cut back by that
 * margin, so what the cut leaves was masked with everything around it in view, and the place where the reading stopped, where a secret may be cut in two and
 * not known for one, is never written. The run of characters the cut falls inside is dropped whole, so a secret longer than the margin shows no part either,
 * and so is a mask's own word cut short.
 */
export function cutWhole(text: string, options: MaskOptions, cap = MAX_WHOLE_TEXT): string {
  if (text.length <= cap) {
    return writing(text, MAX_NAME, options).whole;
  }
  const masked = writing(text.slice(0, cap + WHOLE_TEXT_MARGIN), MAX_NAME, options).whole;
  const end = Math.max(0, Math.min(cap, masked.length - WHOLE_TEXT_MARGIN));
  // Inside a run: the characters on both sides of the cut are not spaces. The run goes back to the space before it, or to the start.
  const inside = end > 0 && end < masked.length && masked[end - 1] !== " " && masked[end] !== " ";
  const kept = inside ? masked.slice(0, masked.lastIndexOf(" ", end - 1) + 1) : masked.slice(0, end);
  return `${kept.replace(CUT_MARK, "").trimEnd()}…`;
}

const MASK_MARKS = /\[(?:secret|card number|code)\]/gu;
const marksIn = (text: string): number => text.match(MASK_MARKS)?.length ?? 0;

// Whether an address holds, once its percent-encoding and its `+` are read as a server reads them (up to three times over), something the mask hides that it
// does not hide in the address as written: a card number set with `%20` or `+` between its groups. The decoded text is only ever counted, never written.
function hidesWhenDecoded(address: string): boolean {
  const plain = marksIn(mask(address, WIDE));
  let decoded = address;
  for (let pass = 0; pass < 3; pass++) {
    let next: string;
    try {
      next = decodeURIComponent(decoded.replaceAll("+", " "));
    } catch {
      next = decoded.replaceAll("+", " ").replace(/%(?:20|2[Dd])/gu, " ");
    }
    if (next === decoded) {
      break;
    }
    decoded = next;
    if (marksIn(mask(decoded, WIDE)) > plain) {
      return true;
    }
  }
  return false;
}

// Depth first in the tree's order, each listed node's children one deeper; a node that isn't listed hands its children to its nearest listed
// ancestor (rule 34). A rich listing (rule 197) takes each open dialog, alert and status out of its place and puts it first, at depth 0. A part read
// whole (rule 199) follows a line that cut a name or a value with all of it, as text lines one deeper.
function listNodes(root: PageNode | undefined, minor: number, options: MaskOptions = maskFor(root), how: Listing = {}): Listed[] {
  const listed: Listed[] = [];
  const first: Listed[] = [];
  const rich = how.rich === true;
  const walk = (node: PageNode, depth: number, parent: Listed | undefined, into: Listed[]): void => {
    const entry = listedEntry(node, depth, parent, minor, options, how);
    if (rich && into === listed && entry !== undefined && FIRST_ROLES.has(entry.role)) {
      walk(node, 0, undefined, first);
      return;
    }
    if (entry !== undefined) {
      into.push(...(how.whole === true ? wholeLines(node, entry, options) : [entry]));
    }
    for (const child of node.children) {
      walk(child, entry === undefined ? depth : depth + 1, entry ?? parent, into);
    }
  };
  if (root !== undefined) {
    walk(root, 0, undefined, listed);
  }
  return [...first, ...listed];
}

// A node's line and, for a part read whole, all of what the line cut: a text in as many text lines as it takes; any other node's line as rule 35 writes it (so its
// role and name stay what a call compares), then its whole name and its whole value as text lines one deeper.
function wholeLines(node: PageNode, entry: Listed, options: MaskOptions): Listed[] {
  const text = (words: string, depth: number, at: string): Listed => ({
    key: `${entry.key}#${at}`,
    depth,
    role: "text",
    name: words,
    value: "",
    level: undefined,
    states: [],
  });
  const name = cutWhole(node.name, options);
  if (entry.role === "text") {
    return codePoints(name) <= MAX_NAME
      ? [entry]
      : inPieces(name).map((piece, at) => (at === 0 ? { ...entry, name: piece } : text(piece, entry.depth, `n${at}`)));
  }
  const value = entry.value === "" || node.value === undefined ? "" : cutWhole(node.value, options);
  return [
    entry,
    ...(codePoints(name) > MAX_NAME ? inPieces(name).map((piece, at) => text(piece, entry.depth + 1, `n${at}`)) : []),
    ...(codePoints(value) > MAX_NAME ? inPieces(value).map((piece, at) => text(piece, entry.depth + 1, `v${at}`)) : []),
  ];
}

const SECTIONS: ReadonlySet<string> = new Set(sectionRoles);

// Whether a way of listing leaves a role out: the rich roles without the rich layout (rule 197); and, by rule 199, everything but a page's parts in an outline, and a
// landmark and a form anywhere but in an outline and a part read whole.
function leftOut(role: RoleWord, how: Listing): boolean {
  if (how.rich !== true && richRoles.has(role)) {
    return true;
  }
  return how.outline === true ? !SECTIONS.has(role) : how.whole !== true && outlineRoles.has(role);
}

function listedEntry(node: PageNode, depth: number, parent: Listed | undefined, minor: number, options: MaskOptions, how: Listing): Listed | undefined {
  const role = node.role;
  if (role === undefined || node.ignored || leftOut(role, how)) {
    return undefined;
  }
  const name = namedPart(role, writtenName(node.name, MAX_NAME, options), node.landmark);
  if (CONTENT_NEEDS_NAME.has(role) && name === "") {
    return undefined;
  }
  // A text inside an actionable node is said by that node's name; one that repeats its nearest listed ancestor's name says nothing more.
  if (role === "text" && parent !== undefined && (isActionableRole(parent.role) || parent.name === name)) {
    return undefined;
  }
  const value = VALUED.has(role) && node.value !== undefined ? writtenName(node.value, MAX_NAME, options) : "";
  const level = role === "heading" && node.level !== undefined && node.level >= 1 && node.level <= 6 ? node.level : undefined;
  const href = how.links === true && role === "link" && node.href !== undefined ? writtenLink(node.href, how.site) : undefined;
  return { key: node.key, depth, role, name, value, level, states: statesFor(role, node.states, minor, value), ...(href === undefined ? {} : { href }) };
}

// The states in rule 35's order, at most one check state and only on a role that takes one; `filled` only on a field whose value isn't
// written, and only on a connection of the minor that added it (rule 69).
function statesFor(role: RoleWord, states: readonly NodeState[], minor: number, value: string): NodeState[] {
  const held = new Set(states);
  let checkSeen = false;
  return nodeStates.filter((state) => {
    if (!held.has(state)) {
      return false;
    }
    if (state === "filled") {
      return minor >= FILLED_MINOR && FIELD_ROLES.has(role) && value === "";
    }
    // The fields their device fills (rule 35): only on a field, and only on a connection of the minor that added them.
    if (state.startsWith("fills-")) {
      return minor >= FILLS_MINOR && FIELD_ROLES.has(role);
    }
    if (CHECK_STATES.has(state)) {
      if (!CHECKABLE.has(role) || checkSeen) {
        return false;
      }
      checkSeen = true;
    }
    return !(state === "collapsed" && held.has("expanded"));
  });
}

function nodeLine(entry: Listed, depth: number, ref: string | undefined, fresh = false): string {
  const indent = " ".repeat(Math.min(2 + depth * 2, MAX_INDENT));
  const parts = [`${indent}${ref === undefined ? "" : `${fresh ? FRESH_MARK : ""}${ref} `}${entry.role}`];
  if (entry.level !== undefined) {
    parts.push(` ${entry.level}`);
  }
  if (entry.name !== "") {
    parts.push(` ${JSON.stringify(entry.name)}`);
  }
  if (entry.value !== "") {
    parts.push(` = ${JSON.stringify(entry.value)}`);
  }
  if (entry.href !== undefined) {
    parts.push(`${LINK_ARROW}${entry.href}`);
  }
  if (entry.states.length > 0) {
    parts.push(` [${entry.states.join(", ")}]`);
  }
  return parts.join("");
}

// With `find`, the lines whose name or value holds it, compared in lowercase. Each keeps its depth but never more than one below the line
// before, so the lines still read as an observation.
function found(listed: readonly Listed[], find: string | undefined): { entry: Listed; depth: number }[] {
  if (find === undefined) {
    return listed.map((entry) => ({ entry, depth: entry.depth }));
  }
  const wanted = find.toLowerCase();
  let previous = -1;
  return listed.flatMap((entry) => {
    if (!entry.name.toLowerCase().includes(wanted) && !entry.value.toLowerCase().includes(wanted)) {
      return [];
    }
    const depth = Math.min(entry.depth, previous + 1);
    previous = depth;
    return [{ entry, depth }];
  });
}

// With `from` (rule 199), the lines after the first `from`, each at its depth less the first one's (never less than 0) and never more than one below the line
// before it, so a page that starts in the middle of the tree still reads as an observation.
function passed(lines: readonly { entry: Listed; depth: number }[], from: number | undefined): { entry: Listed; depth: number }[] {
  if (from === undefined) {
    return [...lines];
  }
  const rest = lines.slice(from);
  const base = rest[0]?.depth ?? 0;
  let previous = -1;
  return rest.map(({ entry, depth }) => {
    const at = Math.min(Math.max(depth - base, 0), previous + 1);
    previous = at;
    return { entry, depth: at };
  });
}

// With `section` (rule 197), the lines from the first heading or dialog whose name holds the words (lowercase, like `find`) up to the next heading of the
// same or higher level, or for a dialog the end of its lines. Depths start again at 0 and never rise more than one over the line before.
function sectioned(listed: readonly Listed[], section: string): Listed[] {
  const wanted = section.toLowerCase();
  return sectionFrom(
    listed,
    listed.findIndex((entry) => (entry.role === "heading" || entry.role === "dialog") && entry.name.toLowerCase().includes(wanted)),
  );
}

// The lines of the section that starts at `start`, as `section` keeps them.
function sectionFrom(listed: readonly Listed[], start: number): Listed[] {
  const head = listed[start];
  if (head === undefined) {
    return [];
  }
  let end = start + 1;
  while (end < listed.length) {
    const next = listed[end];
    const over = head.role === "dialog" ? (next?.depth ?? 0) <= head.depth : next?.role === "heading" && (next.level ?? 6) <= (head.level ?? 6);
    if (over) {
      break;
    }
    end += 1;
  }
  let previous = -1;
  return listed.slice(start, end).map((entry) => {
    const depth = Math.min(Math.max(entry.depth - head.depth, 0), previous + 1);
    previous = depth;
    return { ...entry, depth };
  });
}

export interface WriteOptions {
  /** The action line before the observation, for a browser op that acted (rule 32). */
  readonly action?: string;
  /** `observe`'s `find`. */
  readonly find?: string;
  /** `observe`'s `layout`: `rich` writes the page's dialogs first, keeps its tables and says what a cut left out (rule 197). */
  readonly layout?: "rich";
  /** `observe`'s `section`. */
  readonly section?: string;
  /** The minor of the connection the result goes to, which says which words it may hold (rule 13); this module's when absent. */
  readonly minor?: number;
  /** `observe`'s `ref` (rule 199), as the key of the node it names: that part of the page alone, with every text in it whole. */
  readonly part?: string;
  /** `observe`'s `from` (rule 199): the node lines passed over before the first one written. */
  readonly from?: number;
  /** `observe`'s `outline` (rule 199): the page's headings, landmarks, dialogs and forms alone, each with a ref. */
  readonly outline?: boolean;
  /** `observe`'s `links` (rule 199): each link's address after its name. */
  readonly links?: boolean;
  /**
   * Set by the box only for a tab that holds no secret-class field: the links' addresses may show a uuid of the page's own site (change
   * `booking-ids-on-a-sites-own-addresses`), unless the page shows a step of a sign-in or is an identity page. Nothing else on the page reads it.
   */
  readonly linksOnOwnSite?: boolean;
}

// The node with `key` in the tree, wherever it is.
function nodeWith(root: PageNode | undefined, key: string): PageNode | undefined {
  if (root === undefined || root.key === key) {
    return root;
  }
  for (const child of root.children) {
    const held = nodeWith(child, key);
    if (held !== undefined) {
      return held;
    }
  }
  return undefined;
}

// The lines of one part of the page, every text whole (rule 199): a heading's part is the lines under it up to the next heading of its level, as `section` reads one;
// any other node's is its subtree. None when the page no longer holds the node.
function partLines(page: Page, key: string, minor: number, masking: MaskOptions, how: Listing): Listed[] {
  const part = nodeWith(page.root, key);
  if (part === undefined) {
    return [];
  }
  if (part.role !== "heading") {
    return listNodes(part, minor, masking, how);
  }
  const all = listNodes(page.root, minor, masking, how);
  return sectionFrom(
    all,
    all.findIndex((entry) => entry.key === key),
  );
}

// How an observation lists the page's nodes, with the site its links' addresses are read against: only when links are asked for, the box found no secret
// field in the tab, and the page shows no sign-in step.
function listingFor(page: Page, options: WriteOptions, masking: MaskOptions): Listing {
  const asked = options.links === true && options.linksOnOwnSite === true;
  const site = asked && masking.signIn !== true && !holdsAnySignInNode(page.root) ? siteFor(page.url) : undefined;
  return {
    rich: options.layout === "rich",
    outline: options.outline === true,
    whole: options.part !== undefined,
    links: options.links === true,
    ...(site === undefined ? {} : { site }),
  };
}

/**
 * A browser op's result: its action line when it acted, then the observation, within 20000 code points (rule 35). When the node lines don't
 * all fit, the first four parts and as many node lines as fit are kept, then the line saying how many weren't. Refs are given to the actionable
 * nodes as their lines are written, so a node cut off gets none yet.
 */
export function writeObservation(page: Page, refs: RefBook, options: WriteOptions = {}): string {
  const masking = maskFor(page.root, page.url);
  const head = [...(options.action === undefined ? [] : [options.action]), ...headerLines(page, masking)];
  const rich = options.layout === "rich";
  const minor = options.minor ?? BOX_MINOR;
  const how = listingFor(page, options, masking);
  const all = options.part === undefined ? listNodes(page.root, minor, masking, how) : partLines(page, options.part, minor, masking, how);
  const scoped = options.section === undefined ? all : sectioned(all, options.section);
  const lines = passed(found(scoped, options.find), options.from);
  const narrowed =
    options.find !== undefined || options.section !== undefined || options.part !== undefined || options.from !== undefined || how.outline === true;
  if (narrowed && lines.length === 0) {
    return [...head, NOTHING_FOUND_LINE].join("\n");
  }
  // An outline gives each part it lists a ref, which `observe` reads that part by (rule 199); every other observation gives one to the nodes a call acts on alone.
  const takesRef = (role: RoleWord): boolean => isActionableRole(role) || (how.outline === true && SECTIONS.has(role));
  const marker = `[more not shown: ${lines.length} more lines]`;
  // How many lines fit, counting the refs the lines would get without giving them: a node cut off gets none yet.
  const fits = (reserved: number): number => {
    let room = MAX_RESULT_TEXT - codePoints(head.join("\n")) - (codePoints(marker) + 1) - reserved;
    let fresh = 0;
    let count = 0;
    for (const { entry, depth } of lines) {
      const ref = takesRef(entry.role) ? refs.peekFor(entry.key, fresh) : undefined;
      const cost = codePoints(nodeLine(entry, depth, ref)) + 1;
      const last = count === lines.length - 1;
      // The last line needs no room for the marker after it.
      if (cost > room && !(last && cost <= room + codePoints(marker) + 1)) {
        break;
      }
      fresh += ref !== undefined && refs.keyOf(ref) === undefined ? 1 : 0;
      count += 1;
      room -= cost;
    }
    return count;
  };
  // The plain layout gives each line its ref as the line is written, so the line the cut stops at takes one too: the refs of later observations stay as they were.
  const plain = (): string[] => {
    let room = MAX_RESULT_TEXT - codePoints(head.join("\n")) - (codePoints(marker) + 1);
    const out: string[] = [];
    for (const { entry, depth } of lines) {
      const line = nodeLine(entry, depth, takesRef(entry.role) ? refs.refFor(entry.key) : undefined);
      const cost = codePoints(line) + 1;
      const last = out.length === lines.length - 1;
      if (cost > room && !(last && cost <= room + codePoints(marker) + 1)) {
        break;
      }
      out.push(line);
      room -= cost;
    }
    return out;
  };
  if (!rich && minor >= EYES_HANDS_MINOR) {
    return [...head, ...headAndTail(lines, refs, takesRef, MAX_RESULT_TEXT - codePoints(head.join("\n")) - 1)].join("\n");
  }
  // A rich cut keeps room for the summary of what it left out.
  const count = rich && fits(0) < lines.length ? fits(CUT_ROOM) : fits(0);
  const written = rich
    ? lines.slice(0, count).map(({ entry, depth }) => nodeLine(entry, depth, takesRef(entry.role) ? refs.refFor(entry.key) : undefined))
    : plain();
  const left = lines.length - written.length;
  const summary = rich && left > 0 ? [cutOf(lines.slice(written.length).map((each) => each.entry))] : [];
  return [...head, ...written, ...summary, ...(left > 0 ? [`[more not shown: ${left} more lines]`] : [])].join("\n");
}

// A plain observation's node lines from minor 44 (rule 35): all, or the head in `HEAD_SHARE` of `room` and the tail with the gap line between; refs new to a look
// on a page seen before marked. Costs are reckoned with the mark and the most digits a ref could take, so what is written never exceeds `room`.
function headAndTail(lines: readonly { entry: Listed; depth: number }[], refs: RefBook, takesRef: (role: RoleWord) => boolean, room: number): string[] {
  let fresh = 0;
  const costs = lines.map(({ entry, depth }) => {
    const ref = takesRef(entry.role) ? refs.peekFor(entry.key, fresh) : undefined;
    fresh += ref !== undefined && refs.keyOf(ref) === undefined ? 1 : 0;
    return codePoints(nodeLine(entry, depth, ref, ref !== undefined)) + 1;
  });
  const all = costs.reduce((sum, cost) => sum + cost, 0);
  let headEnd = lines.length;
  let tailStart = lines.length;
  if (all > room) {
    const gapRoom = codePoints(gapLine(lines.length)) + 1;
    const left = room - gapRoom;
    let used = 0;
    headEnd = 0;
    while (headEnd < lines.length && used + (costs[headEnd] ?? 0) <= left * HEAD_SHARE) {
      used += costs[headEnd] ?? 0;
      headEnd += 1;
    }
    tailStart = lines.length;
    while (tailStart > headEnd && used + (costs[tailStart - 1] ?? 0) <= left) {
      used += costs[tailStart - 1] ?? 0;
      tailStart -= 1;
    }
  }
  const chosen = [...lines.slice(0, headEnd), ...lines.slice(tailStart)];
  const given = chosen.map(({ entry, depth }) => {
    const ref = takesRef(entry.role) ? entry.key : undefined;
    const known = ref !== undefined && refs.has(ref);
    return { entry, depth, ref: ref === undefined ? undefined : refs.refFor(ref), known };
  });
  const seenBefore = given.some((each) => each.ref !== undefined && each.known);
  const written = given.map(({ entry, depth, ref, known }) => nodeLine(entry, depth, ref, seenBefore && ref !== undefined && !known));
  const gap = tailStart - headEnd;
  return gap === 0 ? written : [...written.slice(0, headEnd), gapLine(gap), ...written.slice(headEnd)];
}

// The summary line of the lines a rich cut left out: counts by group, and the first headings among them (rule 197).
function cutOf(left: readonly Listed[]): string {
  const counts = Object.fromEntries(CUT_GROUPS.map((group) => [group, 0])) as Record<CutGroup, number>;
  for (const entry of left) {
    counts[cutGroup(entry.role)] += 1;
  }
  const headings = left
    .filter((entry) => entry.role === "heading")
    .slice(0, MAX_CUT_HEADINGS)
    .map((entry) => writtenName(entry.name, MAX_CUT_HEADING));
  return cutLine(counts, headings);
}

/** A node as an observation lists it, with the ref it has or gets: what a checkout's read takes (the browser-box spec, rules 112 to 116). */
export interface ListedNode {
  readonly key: string;
  readonly depth: number;
  readonly role: RoleWord;
  readonly ref?: string;
  readonly name: string;
  readonly states: readonly NodeState[];
}

/** Every node an observation would list of `root`, in its order, each actionable one with its ref, given now if it has none (rule 36). */
export function listedNodes(root: PageNode | undefined, refs: RefBook, minor = BOX_MINOR): ListedNode[] {
  return listNodes(root, minor).map((entry) => {
    const ref = isActionableRole(entry.role) ? refs.refFor(entry.key) : undefined;
    return { key: entry.key, depth: entry.depth, role: entry.role, name: entry.name, states: entry.states, ...(ref === undefined ? {} : { ref }) };
  });
}
