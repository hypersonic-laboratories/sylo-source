// `extract` (the browser-box spec, rule 198): a page's rows read by selectors into lists of values, by one function of the box's own that only reads. The function is a string
// constant, run in a script world the box makes, so no word of a page or of a call is ever part of its code; what a call names reaches it as data (JSON), and the fields that
// are secret-class (rule 67) reach it as the nodes themselves, so it can leave out any row that is or holds one. What it finds is written here, every value through the
// rules a name or an address of an observation goes through (rule 35).

import { type ExtractField, HIDDEN_ADDRESS, MAX_EXTRACT_SCANNED } from "@sylo/protocol/box/extract";
import { atPersonOnlyPage } from "@sylo/protocol/box/identity-pages";
import { MAX_RESULT_TEXT } from "@sylo/protocol/box/ops";
import { carriesSignInMark, writtenAddress, writtenName } from "./observation.ts";
import { filledValues } from "./wipe.ts";

/** The script world the function runs in: one of the box's own, whose built-ins no script of the page can reach or change. */
export const EXTRACT_WORLD = "sylo-extract";
/** The most secret-class nodes a call passes to the function; a page with more is not read at all. */
export const MAX_EXTRACT_SECRETS = 300;
/** The most characters the function hands back, over every value; past it the rows left are counted in `more` and not sent. */
const MAX_FOUND_CHARACTERS = 400_000;
/** The most characters of one value the function reads: more than a value is written with, as writing removes white space. */
const MAX_VALUE_CHARACTERS = 2000;

/**
 * The function, run with the call's spec as its first argument and the secret-class nodes as the rest. It reads the page with the prototypes' own methods taken
 * before anything else (a form or an image named like a method does not stand in for it), calls only `querySelectorAll`, `querySelector`, `getAttribute`, `hasAttribute`, `contains`, and
 * the getters of `firstChild`, `nextSibling`, `nodeType`, `data`, `localName` and `baseURI`, writes nothing, listens to nothing and fetches nothing, and stops after `spec.scan` elements.
 */
export const EXTRACT_FUNCTION = `function (spec, ...secrets) {
  const elementProto = Element.prototype;
  const queryAll = elementProto.querySelectorAll;
  const query = elementProto.querySelector;
  const attribute = elementProto.getAttribute;
  const documentQueryAll = Document.prototype.querySelectorAll;
  const holds = Node.prototype.contains;
  const own = (proto, name) => Object.getOwnPropertyDescriptor(proto, name).get;
  const firstOf = own(Node.prototype, "firstChild");
  const nextOf = own(Node.prototype, "nextSibling");
  const typeOf = own(Node.prototype, "nodeType");
  const dataOf = own(CharacterData.prototype, "data");
  const hasAttribute = elementProto.hasAttribute;
  const unseen = { script: 1, style: 1, template: 1, noscript: 1, textarea: 1, select: 1, option: 1, head: 1 };
  const nameOf = Object.getOwnPropertyDescriptor(Element.prototype, "localName").get;
  const baseOf = Object.getOwnPropertyDescriptor(Node.prototype, "baseURI").get;
  const controls = "input, textarea, select";
  const skipped = (element) => unseen[nameOf.call(element)] === 1 || hasAttribute.call(element, "hidden");
  const textIn = (root) => {
    if (skipped(root)) {
      return "";
    }
    let out = "";
    const later = [];
    let node = firstOf.call(root);
    while (node !== null && out.length < spec.value) {
      const type = typeOf.call(node);
      if (type === 1 && !skipped(node)) {
        later.push(nextOf.call(node));
        node = firstOf.call(node);
        continue;
      }
      if (type === 3) {
        out += dataOf.call(node);
      }
      node = nextOf.call(node);
      while (node === null && later.length > 0) {
        node = later.pop();
      }
    }
    return out;
  };
  let all;
  try {
    all = documentQueryAll.call(document, spec.rows);
  } catch (error) {
    return { error: "selector" };
  }
  const rows = [];
  let scanned = 0;
  let characters = 0;
  let eligible = 0;
  let more = 0;
  let index = 0;
  for (; index < all.length; index += 1) {
    if (scanned >= spec.scan) {
      break;
    }
    const row = all[index];
    scanned += 1;
    const tag = nameOf.call(row);
    let secret = tag === "input" || tag === "textarea" || tag === "select" || query.call(row, controls) !== null;
    for (let at = 0; !secret && at < secrets.length; at += 1) {
      secret = secrets[at] === row || holds.call(row, secrets[at]);
    }
    if (secret) {
      continue;
    }
    eligible += 1;
    if (eligible <= spec.skip) {
      continue;
    }
    if (rows.length >= spec.limit || characters > spec.characters) {
      more += 1;
      continue;
    }
    const values = [];
    for (const field of spec.fields) {
      let element = row;
      if (field.at !== null) {
        scanned += 1;
        try {
          element = query.call(row, field.at);
        } catch (error) {
          return { error: "selector" };
        }
      }
      let value = null;
      if (element !== null) {
        value = field.read === "text" ? textIn(element) : attribute.call(element, field.read === "label" ? "aria-label" : field.read);
      }
      if (typeof value === "string") {
        value = value.slice(0, spec.value);
        characters += value.length;
      } else {
        value = null;
      }
      values.push(value);
    }
    rows.push(values);
  }
  return { rows, more: more + (all.length - index), base: baseOf.call(document) };
}`;

/** What the function was given, as JSON: the call's selectors and bounds. Nothing here is code. */
export interface ExtractSpec {
  readonly rows: string;
  readonly fields: ReadonlyArray<{ readonly at: string | null; readonly read: string }>;
  readonly skip: number;
  readonly limit: number;
  readonly scan: number;
  readonly characters: number;
  readonly value: number;
}

export function specOf(rows: string, fields: readonly ExtractField[], skip: number, limit: number): ExtractSpec {
  return {
    rows,
    fields: fields.map((field) => ({ at: field.at ?? null, read: field.read })),
    skip,
    limit,
    scan: MAX_EXTRACT_SCANNED,
    characters: MAX_FOUND_CHARACTERS,
    value: MAX_VALUE_CHARACTERS,
  };
}

/** What the function found: the raw values of the rows it kept, how many rows more the page holds, and the page's base address. */
export interface Found {
  readonly rows: ReadonlyArray<ReadonlyArray<string | null>>;
  readonly more: number;
  readonly base: string;
}

/** The function's answer read: the rows it found, `selector` when a selector was not valid CSS, or undefined for anything else. */
export function readFound(value: unknown): Found | "selector" | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { rows, more, base, error } = value as Record<string, unknown>;
  if (error === "selector") {
    return "selector";
  }
  const fine =
    Array.isArray(rows) &&
    typeof more === "number" &&
    Number.isSafeInteger(more) &&
    more >= 0 &&
    typeof base === "string" &&
    rows.every((row) => Array.isArray(row) && row.every((cell) => cell === null || typeof cell === "string"));
  return fine ? { rows: rows as Found["rows"], more, base } : undefined;
}

const codePoints = (text: string): number => [...text].length;

// An address a row holds, as an observation writes one, but hidden when it is a page only the person acts on, would carry the sign-in mark, holds what a fill typed or a link
// the person was emailed (the wipe changes it), is not a web, mail or phone address, or holds a password (`user:password@`).
function addressOf(raw: string, base: string, site: string | undefined): string {
  let resolved: URL;
  try {
    resolved = new URL(raw, base);
  } catch {
    return HIDDEN_ADDRESS;
  }
  if (!["http:", "https:", "mailto:", "tel:"].includes(resolved.protocol) || resolved.username !== "" || resolved.password !== "") {
    return HIDDEN_ADDRESS;
  }
  const address = resolved.href;
  const written = writtenAddress(address, site === undefined ? undefined : { signIn: true, site });
  return atPersonOnlyPage(address) || carriesSignInMark(address) || filledValues.wipe(address) !== address ? HIDDEN_ADDRESS : written;
}

/**
 * `extract`'s result (rule 198): `{"rows":[[...]],"more":n}`, a value of each row for each field in the call's order, written as an observation writes a name (masked,
 * what a fill typed wiped, at most 200 code points) and an address as it writes an address (`(hidden)` where it hides one); `null` where the row has no such element or
 * attribute. Whole rows only, as many as fit in 20000 code points; `more` counts every row the page holds that is not written.
 */
export function writeExtract(found: Found, fields: readonly ExtractField[], site?: string): string {
  const rows = found.rows.map((row) =>
    row.map((raw, at) => {
      if (raw === null) {
        return null;
      }
      const read = fields[at]?.read;
      return read === "href" || read === "src" ? addressOf(raw, found.base, site) : writtenName(raw);
    }),
  );
  const fixed = codePoints(JSON.stringify({ rows: [], more: found.more + rows.length }));
  let room = MAX_RESULT_TEXT - fixed;
  const kept: Array<ReadonlyArray<string | null>> = [];
  for (const row of rows) {
    const cost = codePoints(JSON.stringify(row)) + (kept.length === 0 ? 0 : 1);
    if (cost > room) {
      break;
    }
    kept.push(row);
    room -= cost;
  }
  return JSON.stringify({ rows: kept, more: found.more + rows.length - kept.length });
}
