/**
 * The sample-data build's "Personal Info": ten synthetic details of every type, two emails and two phone numbers among them, each type's primary
 * marked. Times hang off `now` (the clock the app reads) and never fall after it. Every value is made up (example.com, a number reserved for fiction).
 */
import type { BookFor, Detail } from "@sylo/protocol/client/details";

import { DAY } from "../../things/time";

/** [days ago, type, value, label, primary, expires, country]: in the order they were kept. */
const TABLE: readonly (readonly [number, Detail["type"], string, string | undefined, boolean, string?, string?])[] = [
  [30, "email", "ana@example.com", "Personal", true],
  [22, "email", "ana.example@example.org", "Work", false],
  [20, "phone", "+44 7700 900123", "Mobile", true],
  [12, "phone", "+44 7700 900456", "Work", false],
  [9, "address", "10 Example Street, London, EX1 1AA, United Kingdom", "Home", true],
  [8, "name", "Ana Example", "Legal", true],
  [8, "birthday", "1990-03-14", undefined, true],
  [4, "id", "000000000", "Passport", true, "2031-06", "United Kingdom"],
  [3, "id", "EX 00000000", "Example Air", false],
  [2, "other", "TT000000", "Known Traveler Number", true],
];

/** The people they book for in the sample: [days ago, name, relation, page]. Made up, like every value here. */
const PEOPLE: readonly (readonly [number, string, string | undefined, string | undefined])[] = [
  [6, "Mia", "daughter", "person/mia"],
  [5, "Sam", "partner", "person/sam"],
];

/** What the sample keeps for them: [person's index, days ago, type, value, label, primary, expires, country]. */
const THEIRS: readonly (readonly [number, number, Detail["type"], string, string | undefined, boolean, string?, string?])[] = [
  [0, 6, "id", "000000001", "Passport", true, "2029-04", "United Kingdom"],
  [0, 6, "birthday", "2016-04-02", undefined, true],
  [1, 5, "id", "EX 00000001", "Example Air", true],
  [1, 5, "birthday", "--09-21", undefined, true],
];

/** The sample people at `now`, in the order kept. */
export function samplePeople(now: number): BookFor[] {
  return PEOPLE.map(([ago, name, relation, page], index) => ({
    id: samplePersonId(index),
    name,
    ...(relation === undefined ? {} : { relation }),
    ...(page === undefined ? {} : { page }),
    at: now - ago * DAY,
  }));
}

/** The sample details at `now`, in the order the server keeps them (ids are made, as the server makes them), the people's after the person's own. */
export function sampleDetails(now: number): Detail[] {
  const own: Detail[] = TABLE.map(([ago, type, value, label, primary, expires, country], index) => ({
    id: sampleId(index),
    type,
    value,
    ...(label === undefined ? {} : { label }),
    ...(expires === undefined ? {} : { expires }),
    ...(country === undefined ? {} : { country }),
    ...(primary ? { primary: true as const } : {}),
    at: now - ago * DAY,
  }));
  const theirs: Detail[] = THEIRS.map(([who, ago, type, value, label, primary, expires, country], index) => ({
    id: sampleId(TABLE.length + index),
    type,
    value,
    ...(label === undefined ? {} : { label }),
    ...(expires === undefined ? {} : { expires }),
    ...(country === undefined ? {} : { country }),
    for: samplePersonId(who),
    ...(primary ? { primary: true as const } : {}),
    at: now - ago * DAY,
  }));
  return [...own, ...theirs];
}

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/** An id of the protocol's shape: `d-` and ten base32 characters. */
export function sampleId(index: number): string {
  let rest = index + 1;
  let text = "";
  for (let at = 0; at < 10; at += 1) {
    text = `${BASE32[rest % 32]}${text}`;
    rest = Math.floor(rest / 32);
  }
  return `d-${text}`;
}

/** An id of the protocol's shape for a person: `p-` and ten base32 characters. */
export function samplePersonId(index: number): string {
  return `p-${sampleId(index).slice(2)}`;
}

let made = 100;
/** The id of a detail the sample build keeps, one after another. */
export function nextSampleId(): string {
  made += 1;
  return sampleId(made);
}

/** The id of a person the sample build keeps, one after another. */
export function nextSamplePersonId(): string {
  made += 1;
  return samplePersonId(made);
}
