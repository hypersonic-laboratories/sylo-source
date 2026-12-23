// What About's open-source list names: the npm libraries the app depends on (licenses.json), and the Rust crates in its crypto core
// (crate-licenses.json), both written by scripts/licenses.mjs, each with where its source is.
import crates from "./crate-licenses.json";
import packages from "./licenses.json";

export interface OpenSourceEntry {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  readonly url: string;
}

/** Every library in one list, by name; two versions of one crate are two entries. */
export const OPEN_SOURCE: readonly OpenSourceEntry[] = [...packages, ...crates].sort((a, b) =>
  a.name.replace("@", "").localeCompare(b.name.replace("@", ""), "en"),
);
