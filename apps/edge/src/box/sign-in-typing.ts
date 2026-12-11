// The boundary for the model's typing at a sign-in (docs/specs/commands/changes/signin-typing-boundary.md): the model never types an account identifier (an email
// address, a username, a phone number) into a sign-in the person's own words or the Vault did not supply, and never types into a sign-in's own field at all; the
// sign-in attempt does, from the Vault or from the account their words name. Pure: the call, what the run has seen and the sites it has attempted decide, and nothing
// is read from the page's markup, which is the classifier the box already used and can miss (a field the page hides from the accessibility tree has no mark).
import type { KnownNode } from "@sylo/protocol/box/checkout";
import { atPersonOnlyPage } from "@sylo/protocol/box/identity-pages";
import type { Observation } from "@sylo/protocol/box/observation";
import { keysKind } from "@sylo/protocol/box/ops";
import { siteOfHost } from "@sylo/protocol/box/registrable-domain";
import { namesIdentifier, signInPath } from "@sylo/protocol/box/sign-in-words";
import { emailsIn } from "../egress.ts";

/** The marks the box puts on a field of a sign-in step (a username, a password, a code): what the person's Vault fills, never the model's typing. */
const SIGN_IN_MARKS: readonly string[] = Object.freeze(["fills-username", "fills-password", "fills-code"]);

/** The roles of a field that takes an account's name. */
const NAME_ROLES: readonly string[] = Object.freeze(["textbox", "searchbox", "combobox"]);

/** A call as the gate reads it. */
export interface TypingCall {
  readonly op: string;
  readonly args: Readonly<Record<string, unknown>>;
}

/** What the run has seen: every element any look listed, and the latest full look (`PageMemory#seen`). */
export interface TypingSeen {
  readonly known: readonly KnownNode[];
  readonly latest?: Pick<Observation, "url" | "nodes">;
  /** The latest look narrowed with `--find` since the last full one: a slice of the page, but its marks and password fields are the page's, and its address the later one. */
  readonly narrowed?: Pick<Observation, "url" | "nodes">;
}

/**
 * Why the call is refused: `mark` (the field is one the box marks `fills-*`), `words` (the page is in a sign-in and the field is named for an account), `address` (the page
 * is in a sign-in and the text holds an email address). `account` is whether the refusal may start its attempt with the typed text as the account the person's words name:
 * a username field, or any field the text was an address for, but never a password's or a code's.
 */
export interface TypingRefusal {
  readonly why: "mark" | "words" | "address";
  readonly account: boolean;
}

/** Whether `call` puts characters into a field: a `type`, or a `press` of a key that edits (a letter, a digit, a space; not an arrow, Enter, a clipboard key, Backspace or Delete). */
export function putsText(call: TypingCall): boolean {
  if (call.op === "type") {
    return true;
  }
  const keys = call.args.keys;
  return call.op === "press" && typeof keys === "string" && keysKind(keys) === "editing" && !["backspace", "delete"].includes(keys.split("+").pop() ?? "");
}

/** The site of an address (its registrable domain, or the bare address of a shared host), or its host when it has none (an address, `localhost`); none for an address that does not parse. */
export function siteOfAddress(address: string): string | undefined {
  try {
    const host = new URL(address).hostname
      .toLowerCase()
      .replace(/^www\./u, "")
      .replace(/\.$/u, "");
    return host === "" ? undefined : (siteOfHost(host) ?? host);
  } catch {
    return undefined;
  }
}

/**
 * The dots and the at sign a text can be written with in other scripts, read as the ASCII ones (U+3002, U+FF0E and U+FF61 as ".", U+FF20 as "@"), and the characters that
 * show nothing removed (format characters such as U+00AD, U+200B to U+200F, U+2060 and U+FEFF, and the other default-ignorable ones), which a field that takes an address drops.
 */
function folded(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "")
    .replace(/[\u3002\uFF0E\uFF61]/gu, ".")
    .replace(/\uFF20/gu, "@");
}

/** The text as a page or a person could write an address into it: compatibility forms and other scripts' dots and at sign folded, and percent escapes undone, twice at most. */
function decoded(text: string): string {
  let each = folded(text);
  for (let times = 0; times < 2; times += 1) {
    try {
      const next = folded(decodeURIComponent(each));
      if (next === each) {
        break;
      }
      each = next;
    } catch {
      each = each.replace(/%40/giu, "@");
      break;
    }
  }
  return each;
}

/** Whether `text` holds an email address anywhere in it, with its percent escapes undone (`someone%40example.com`). */
export function holdsAddress(text: string): boolean {
  return emailsIn(decoded(text)).length > 0;
}

/** Whether a node carries a mark of a sign-in step. */
function marked(states: readonly string[] | undefined): boolean {
  return (states ?? []).some((state) => SIGN_IN_MARKS.includes(state));
}

/**
 * Whether the page's form takes a NEW password, from structure alone: a look lists a field of role `password` and no look marks any field `fills-*`. The box marks every
 * usable current-password field and the username beside it, and leaves a new-password field unmarked (`#fillKindOf`), so a form of password fields with no mark is a sign-up's.
 */
export function takesNewPassword(seen: TypingSeen): boolean {
  const nodes = [seen.latest, seen.narrowed].flatMap((look) => look?.nodes ?? []);
  return nodes.some((node) => node.role === "password") && !nodes.some((node) => marked(node.states));
}

/** Whether the target is a textbox of a form that takes a new password: the sign-up's own account name field. */
function namesOnNewForm(role: string | undefined, seen: TypingSeen): boolean {
  return role !== undefined && NAME_ROLES.includes(role) && takesNewPassword(seen);
}

/** What a run's attempts at a site came to: `attempted` (started, whatever came of it) or `signed_in` (the last one ended signed in, as the flow reads it). */
export type SiteSignIn = "attempted" | "signed_in";

/**
 * Whether the page itself is in a sign-in, by what the looks show; any one of these is enough (fail closed): a look, narrowed with `--find` or not, marks a field `fills-*`
 * or lists a field of role `password`, or the address (the later look's) is a sign-in page (`atPersonOnlyPage`, or a sign-in's own path).
 */
export function inSignIn(seen: TypingSeen): boolean {
  const { latest, narrowed } = seen;
  if ([latest, narrowed].some((look) => look?.nodes.some((node) => node.role === "password" || marked(node.states)) === true)) {
    return true;
  }
  const url = (narrowed ?? latest)?.url;
  return url !== undefined && (atPersonOnlyPage(url) || signInPath(url));
}

/** What the run's attempts say of the page's site, if it has attempted one. */
function siteState(seen: TypingSeen, attempted: ReadonlyMap<string, SiteSignIn> | undefined): SiteSignIn | undefined {
  const url = (seen.narrowed ?? seen.latest)?.url;
  const site = url === undefined ? undefined : siteOfAddress(url);
  return site === undefined ? undefined : attempted?.get(site);
}

/** The node a call aims at: the one its ref names, as the run last listed it, else the one the latest look shows focused when the call names none. */
function targetOf(
  call: TypingCall,
  seen: TypingSeen,
): { readonly ref?: string; readonly role?: string; readonly name?: string; readonly states?: readonly string[] } {
  const ref = call.args.ref;
  if (typeof ref === "string") {
    const node =
      seen.known.find((each) => each.ref === ref) ?? [seen.narrowed, seen.latest].flatMap((look) => look?.nodes.find((each) => each.ref === ref) ?? []).at(0);
    if (node !== undefined) {
      return node;
    }
    const { role, name } = call.args;
    return { ref, ...(typeof role === "string" ? { role } : {}), ...(typeof name === "string" ? { name } : {}) };
  }
  return [seen.narrowed, seen.latest].flatMap((look) => look?.nodes.find((each) => each.states.includes("focused")) ?? []).at(0) ?? {};
}

/**
 * Whether the model's typing is refused at a sign-in, and why. Refused when the call puts text and any of: the target is marked `fills-*` (`fills-code` apart); the page is in a sign-in
 * (`inSignIn`) and the target is a textbox named for an account, or the only unmarked textbox of a page that lists a password field; the page is in a sign-in and the text
 * holds an email address. Nothing else is: a search, a form, a contact address egress allows, and text with no address in a field that is not an account's.
 * The textbox of a form that takes a new password is the sign-up's own name field, which the task types: it is not a sign-in's.
 */
export function signInTyping(call: TypingCall, seen: TypingSeen, attempted: ReadonlyMap<string, SiteSignIn> | undefined): TypingRefusal | undefined {
  if (!putsText(call)) {
    return undefined;
  }
  const target = targetOf(call, seen);
  // A field marked `fills-code` and no other mark is the box's to judge: it types into a one-time code's field and refuses every other (a PIN's, a card's), so the call is sent.
  // A username's or a password's mark is refused here as ever.
  const codeOnly = target.states?.includes("fills-code") === true && !target.states.includes("fills-username") && !target.states.includes("fills-password");
  if (marked(target.states) && !codeOnly) {
    return { why: "mark", account: target.states?.includes("fills-username") === true };
  }
  // Any attempt at the site keeps the rules about an account's field (a flow that says "signed in" may have read a step it could not classify, so its word does not lift them);
  // only an attempt that has not ended signed in also keeps the one about an address in the text (a mail's To field after a good sign-in is the task's).
  const state = siteState(seen, attempted);
  const page = inSignIn(seen);
  if (!page && state === undefined) {
    return undefined;
  }
  if (namesOnNewForm(target.role, seen)) {
    return undefined;
  }
  // A key pressed where the look does not say the focus is (no ref, no focused node) may be going into the account's field: at a sign-in it is refused like a typed one.
  if (target.role === undefined) {
    return { why: "words", account: false };
  }
  const named = NAME_ROLES.includes(target.role) && target.name !== undefined && namesIdentifier(target.name);
  if (named || (target.role === "textbox" && onlyUnmarkedTextbox(target, seen))) {
    return { why: "words", account: true };
  }
  const text = call.args.text;
  return (page || state === "attempted") && typeof text === "string" && holdsAddress(text) ? { why: "address", account: true } : undefined;
}

/**
 * Whether the target is the one unmarked textbox of a page whose looks list a field of role `password`: an email-first form whose password field the page shows later. The
 * textboxes are counted over the latest full look and the looks narrowed since, by ref, the later look's word for a ref last.
 */
function onlyUnmarkedTextbox(target: { readonly ref?: string }, seen: TypingSeen): boolean {
  const nodes = [...(seen.latest?.nodes ?? []), ...(seen.narrowed?.nodes ?? [])];
  if (target.ref === undefined || !nodes.some((node) => node.role === "password")) {
    return false;
  }
  const byRef = new Map(nodes.flatMap((node) => (node.ref === undefined ? [] : [[node.ref, node] as const])));
  const boxes = [...byRef.values()].filter((node) => node.role === "textbox" && !marked(node.states));
  return boxes.length === 1 && boxes[0]?.ref === target.ref;
}
