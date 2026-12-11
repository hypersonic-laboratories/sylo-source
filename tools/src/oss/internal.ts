import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Machine, OtherProduct, Person } from "./scrub.ts";

// The names of other products, of team members and of the company's own machines the copy leaves out, kept where the copy never goes
// (paths.ts denies the folder). Where a file isn't there, as in the copy, there are no names.
export const NAMES_FILE = "tools/src/oss/internal/names.json";
export const PEOPLE_FILE = "tools/src/oss/internal/people.json";
export const MACHINES_FILE = "tools/src/oss/internal/machines.json";

const SHAPE = `[{ "name": "<letters>", "notPartOf": ["<name>"], "allowed": [{ "prefix": "<path>", "reason": "<why>" }] }]`;
const MACHINES_SHAPE = `[{ "name": "<a host label or a bucket>", "what": "<what it is>", "allowed": [{ "prefix": "<path>", "reason": "<why>" }] }]`;
const PEOPLE_SHAPE = `[{ "name": "<a name or a handle: letters and digits, hyphens inside a word, one space between words>", "what": "<whose it is>" }]`;

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function isProduct(value: unknown): value is OtherProduct {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { name, notPartOf, allowed } = value as Record<string, unknown>;
  // A name of letters only, as the scrubber puts it into a pattern as it is.
  return (
    typeof name === "string" &&
    /^\p{L}+$/u.test(name) &&
    Array.isArray(notPartOf) &&
    notPartOf.every(isText) &&
    Array.isArray(allowed) &&
    allowed.every(
      (rule: unknown) =>
        typeof rule === "object" && rule !== null && isText((rule as Record<string, unknown>).prefix) && isText((rule as Record<string, unknown>).reason),
    )
  );
}

function isPerson(value: unknown): value is Person {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { name, what } = value as Record<string, unknown>;
  // A first name, a handle (`name-x9`) or a full name (`Name Other`): nothing the scrubber's pattern would read as more than the characters themselves.
  return typeof name === "string" && /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*(?: [\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*)*$/u.test(name) && isText(what);
}

const isAllowed = (rule: unknown): boolean =>
  typeof rule === "object" && rule !== null && isText((rule as Record<string, unknown>).prefix) && isText((rule as Record<string, unknown>).reason);

function isMachine(value: unknown): value is Machine {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { name, what, allowed } = value as Record<string, unknown>;
  // A host label or a bucket's name (`box-9`): nothing the scrubber's pattern would read as more than the characters themselves.
  return typeof name === "string" && /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(name) && isText(what) && Array.isArray(allowed) && allowed.every(isAllowed);
}

function readList<T>(repoRoot: string, path: string, shape: string, is: (value: unknown) => value is T): T[] {
  const file = join(repoRoot, path);
  if (!existsSync(file)) {
    return [];
  }
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${path} isn't JSON (${error instanceof Error ? error.message : String(error)}); expected ${shape}`, { cause: error });
  }
  if (!Array.isArray(value) || !value.every(is)) {
    throw new Error(`${path}: expected ${shape}`);
  }
  return value;
}

export function readOtherProducts(repoRoot: string): OtherProduct[] {
  return readList(repoRoot, NAMES_FILE, SHAPE, isProduct);
}

export function readPeople(repoRoot: string): Person[] {
  return readList(repoRoot, PEOPLE_FILE, PEOPLE_SHAPE, isPerson);
}

export function readMachines(repoRoot: string): Machine[] {
  return readList(repoRoot, MACHINES_FILE, MACHINES_SHAPE, isMachine);
}
