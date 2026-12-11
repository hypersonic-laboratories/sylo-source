// Who may publish a version of an id: the owners record against the submitter, the id against the
// ids that are taken, the version against the published one. Pure; the bot reads the record and passes it in.

import type { Manifest } from "@sylo/bundle/manifest";
import type { OwnerRecord, Submitter } from "./types.ts";

export type OwnerProblem =
  | { readonly code: "not-owner"; readonly says: string }
  | { readonly code: "id-taken"; readonly says: string }
  | { readonly code: "version"; readonly says: string }
  | { readonly code: "unlisted-suffix"; readonly says: string }
  | { readonly code: "bad-submitter"; readonly says: string };

export interface OwnerInput {
  readonly manifest: Pick<Manifest, "id" | "version" | "kind">;
  readonly submitter: Submitter;
  /** The owners record for the id, or undefined when the id has never been published. */
  readonly owners: OwnerRecord | undefined;
  /** The highest version published for the id, or undefined when none. */
  readonly published: number | undefined;
  /** Ids no submission may take: the command catalogue's namespaces and every id of the first-party seed. */
  readonly reserved: ReadonlySet<string>;
  readonly unlisted: boolean;
}

/** An unlisted entry's id ends in a hyphen and ten random characters (the hub spec, rule 29). */
export const UNLISTED_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*-[a-z0-9]{10}$/u;

/** The same account: by its numeric GitHub id only (a login can be renamed or handed to someone else). */
export function sameSubmitter(a: Submitter, b: Submitter): boolean {
  return a.github === b.github;
}

export function ownerProblems(input: OwnerInput): OwnerProblem[] {
  const problems: OwnerProblem[] = [];
  const { submitter } = input;
  if (!Number.isSafeInteger(submitter.github) || submitter.github <= 0) {
    problems.push({ code: "bad-submitter", says: "the submitter is a positive GitHub account number" });
    return problems;
  }
  if (input.owners === undefined) {
    if (input.reserved.has(input.manifest.id)) {
      problems.push({ code: "id-taken", says: "this id belongs to Sylo or to a command namespace, and cannot be taken" });
    }
  } else if (!input.owners.some((each) => sameSubmitter(each, submitter))) {
    problems.push({ code: "not-owner", says: "this id is owned by someone else, so only they can publish a new version" });
  }
  if (input.published !== undefined && input.manifest.version <= input.published) {
    problems.push({ code: "version", says: `version ${input.manifest.version} is not above the published ${input.published}` });
  }
  if (input.unlisted && !UNLISTED_ID.test(input.manifest.id)) {
    problems.push({ code: "unlisted-suffix", says: "an unlisted id ends in a hyphen and ten random characters of a to z and 0 to 9" });
  }
  return problems;
}
