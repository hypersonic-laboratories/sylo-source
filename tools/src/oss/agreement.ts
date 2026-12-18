import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { plainAddress } from "./outside-text.ts";

// Who has agreed to the contributor agreement the copy carries (public/CLA.md): the record an import holds a pull request's authors to. A person
// agrees by ticking the box in the pull request's form there, and a maintainer who has seen it records it (signer.ts). The record holds people's
// logins and addresses, so it is kept where the copy never goes (paths.ts denies the folder); where the file isn't there, nobody has agreed.

/** The version of the agreement's text: CLA.md starts with it, the form's sentence names it and each record carries it. A new text raises it. */
export const CLA_VERSION = 1;

export const SIGNERS_FILE = "tools/src/oss/internal/signers.json";

/** One person's agreement: the addresses of their commits it covers, the text's version, and the public pull request and UTC day they agreed. */
export interface Signer {
  readonly login: string;
  readonly addresses: readonly string[];
  readonly version: number;
  readonly pullRequest: number;
  readonly day: string;
}

const SHAPE = [
  `[{ "login": "<a GitHub login>", "addresses": ["<name@domain, its A to Z in lowercase>", ...], "version": <the agreement's version>,`,
  `"pullRequest": <the public pull request's number>, "day": "<YYYY-MM-DD in UTC>" }], one entry a login and each address under one login`,
].join(" ");

/** GitHub's own limit on a login's length. */
export const LOGIN_MAX = 39;

/** A GitHub login: letters, digits and single hyphens, none at either end. */
export function loginProblem(login: string): string | undefined {
  return login.length <= LOGIN_MAX && /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(login)
    ? undefined
    : `is no GitHub login (letters, digits and single hyphens, at most ${LOGIN_MAX} characters)`;
}

// An address as the record keeps it and as it is looked up: A to Z in lowercase and nothing else changed, so the case a commit writes it in makes no
// difference while a look-alike stays another address (a full case fold reads U+212A, the Kelvin sign, as k).
export const addressKey = (address: string): string => address.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

const FIELDS: readonly string[] = ["login", "addresses", "version", "pullRequest", "day"];

function isSigner(value: unknown): value is Signer {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const { login, addresses, version, pullRequest, day } = value as Record<string, unknown>;
  return (
    Object.keys(value).length === FIELDS.length &&
    Object.keys(value).every((field) => FIELDS.includes(field)) &&
    typeof login === "string" &&
    loginProblem(login) === undefined &&
    Array.isArray(addresses) &&
    addresses.length > 0 &&
    addresses.every((address: unknown) => typeof address === "string" && plainAddress(address) && address === addressKey(address)) &&
    isCount(version) &&
    isCount(pullRequest) &&
    isDay(day)
  );
}

// A login or an address twice would make who agreed depend on which entry is read first.
function twice(signers: readonly Signer[]): string | undefined {
  const logins = signers.map((signer) => signer.login.toLowerCase());
  const addresses = signers.flatMap((signer) => signer.addresses);
  const again = (values: readonly string[]) => values.find((value, at) => values.indexOf(value) !== at);
  const login = again(logins);
  const address = again(addresses);
  if (login !== undefined) {
    return `the login ${login} has two entries`;
  }
  return address === undefined ? undefined : `the address ${address} is recorded twice`;
}

/** The record as a file's text holds it, or a throw naming the file and the shape it takes. */
export function parseSigners(text: string): Signer[] {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`${SIGNERS_FILE} isn't JSON (${error instanceof Error ? error.message : String(error)}); expected ${SHAPE}`, { cause: error });
  }
  if (!Array.isArray(value) || !value.every(isSigner)) {
    throw new Error(`${SIGNERS_FILE}: expected ${SHAPE}`);
  }
  const problem = twice(value);
  if (problem !== undefined) {
    throw new Error(`${SIGNERS_FILE}: ${problem}; expected ${SHAPE}`);
  }
  return value;
}

export function readSigners(repoRoot: string): Signer[] {
  const file = join(repoRoot, SIGNERS_FILE);
  return existsSync(file) ? parseSigners(readFileSync(file, "utf8")) : [];
}

/** The version of the text the person writing commits under this address agreed to, or undefined where no record names the address. */
export function agreedVersion(address: string, signers: readonly Signer[]): number | undefined {
  const key = addressKey(address);
  return signers.find((signer) => signer.addresses.includes(key))?.version;
}

/** An agreement to add to the record: who, under which addresses of theirs, and where and when they agreed. */
export interface Agreement {
  readonly login: string;
  readonly addresses: readonly string[];
  readonly pullRequest: number;
  readonly day: string;
}

/** The record once an agreement is in it: every entry, the person's own, and whether theirs is other than it was. */
export interface Recorded {
  readonly signers: readonly Signer[];
  readonly entry: Signer;
  readonly changed: boolean;
}

const sorted = (values: Iterable<string>): string[] => [...new Set(values)].sort();

// A person's entry for the text as it is now gains the addresses and keeps where and when they first agreed; an entry for an older text is
// replaced whole, as that agreement was to other words. An address stays under one login.
export function recorded(signers: readonly Signer[], agreement: Agreement, version: number = CLA_VERSION): Recorded | string {
  const addresses = sorted(agreement.addresses.map(addressKey));
  const mine = (signer: Signer) => signer.login.toLowerCase() === agreement.login.toLowerCase();
  const taken = signers.find((signer) => !mine(signer) && signer.addresses.some((address) => addresses.includes(address)));
  if (taken !== undefined) {
    return `${taken.addresses.filter((address) => addresses.includes(address)).join(", ")} is already recorded under the login ${taken.login}`;
  }
  const before = signers.find(mine);
  const entry: Signer =
    before?.version === version
      ? { ...before, addresses: sorted([...before.addresses, ...addresses]) }
      : { login: before?.login ?? agreement.login, addresses, version, pullRequest: agreement.pullRequest, day: agreement.day };
  const all = [...signers.filter((signer) => !mine(signer)), entry].sort((a, b) => (a.login.toLowerCase() < b.login.toLowerCase() ? -1 : 1));
  return { signers: all, entry, changed: before === undefined || formatSigner(before) !== formatSigner(entry) };
}

/** How many columns a line of the file takes at most before its addresses go one a line, as the formatter breaks them. */
const LINE_WIDTH = 160;

// Anything outside printable ASCII is written as its escape, so a letter of another script that looks like one of these can't pass for it in a review.
const inAscii = (address: string): string =>
  JSON.stringify(address).replace(/[^\x20-\x7e]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`);

function formatSigner(signer: Signer): string {
  const quotedAddresses = signer.addresses.map(inAscii);
  const inline = `    "addresses": [${quotedAddresses.join(", ")}],`;
  const addresses = inline.length <= LINE_WIDTH ? inline : `    "addresses": [\n${quotedAddresses.map((address) => `      ${address}`).join(",\n")}\n    ],`;
  return [
    "  {",
    `    "login": ${JSON.stringify(signer.login)},`,
    addresses,
    `    "version": ${signer.version},`,
    `    "pullRequest": ${signer.pullRequest},`,
    `    "day": ${JSON.stringify(signer.day)}`,
    "  }",
  ].join("\n");
}

/** The file's text: an entry a person, each field on a line of its own, so recording an agreement changes only that person's lines. */
export function formatSigners(signers: readonly Signer[]): string {
  return signers.length === 0 ? "[]\n" : `[\n${signers.map(formatSigner).join(",\n")}\n]\n`;
}
