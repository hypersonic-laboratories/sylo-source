// The report of a community version (`report.json`, written by the bot on `main` after a merge): which checks passed, and the SHA-256 of every file of the version it covered.
// The signer reads it as data and trusts nothing in it but what it can recompute: the hashes are compared with the folder's own bytes (publish.ts).

import { createHash } from "node:crypto";

export interface Report {
  readonly v: 1;
  readonly kind: "soul" | "skill" | "app";
  readonly entry: string;
  readonly version: number;
  /** The automatic checks passed. */
  readonly passed: true;
  /** `YYYY-MM-DD`: the date they passed. */
  readonly checkedAt: string;
  /** The audited head of the pull request. */
  readonly head: string;
  /** The checks' own verdict that a person must read it (the model audit's `needs_human`, or the sensitivity table). */
  readonly sensitive: boolean;
  /** Every file of the version's folder, by path, with its SHA-256. */
  readonly files: Readonly<Record<string, string>>;
}

const HEX64 = /^[0-9a-f]{64}$/u;
const SHA = /^[0-9a-f]{40}$/u;

export const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** The report as its bytes say, or why it is not one. A report that says a check failed is refused here, as a missing one is. */
export function readReport(bytes: Uint8Array | undefined): Report | string {
  if (bytes === undefined) {
    return "there is no report.json";
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return "report.json is not JSON";
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "report.json is not an object";
  }
  const report = value as Record<string, unknown>;
  const files = report.files;
  if (report.v !== 1 || typeof report.entry !== "string" || typeof report.version !== "number" || !["soul", "skill", "app"].includes(String(report.kind))) {
    return "report.json is not a version 1 report of an entry";
  }
  if (report.passed !== true) {
    return "the report does not say the checks passed";
  }
  if (typeof report.checkedAt !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(report.checkedAt)) {
    return "the report's date is not YYYY-MM-DD";
  }
  if (typeof report.head !== "string" || !SHA.test(report.head) || typeof report.sensitive !== "boolean") {
    return "the report has no audited head or no sensitivity";
  }
  if (
    typeof files !== "object" ||
    files === null ||
    Array.isArray(files) ||
    Object.values(files).some((hash) => typeof hash !== "string" || !HEX64.test(hash))
  ) {
    return "the report's files are not a list of hashes";
  }
  return report as unknown as Report;
}

/** What differs between the report's hashes and the folder's bytes: empty only when they name the same files with the same hashes. */
export function hashProblems(report: Report, files: ReadonlyMap<string, Uint8Array>): string[] {
  const problems: string[] = [];
  for (const [path, bytes] of files) {
    const named = report.files[path];
    if (named === undefined) {
      problems.push(`${path} is in the folder and the report does not cover it`);
    } else if (named !== sha256Hex(bytes)) {
      problems.push(`${path} is not the file the report covered`);
    }
  }
  for (const path of Object.keys(report.files)) {
    if (!files.has(path)) {
      problems.push(`${path} is in the report and not in the folder`);
    }
  }
  return problems;
}
