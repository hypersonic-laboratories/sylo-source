// One submission through every deterministic check: the bundle checker, the limits, the reach scan, the secrets
// scan, the owner rules and the sensitivity table. Pure over bytes: nothing submitted is run, and nothing is fetched. The container (`container.ts`) is where this
// runs in production, so even a bug here cannot reach a network, a secret or a file outside the folder it was given.

import { checkBundle } from "@sylo/bundle/check";
import { limitFindings } from "./limits.ts";
import { ownerProblems } from "./owners.ts";
import { type GateOf, type Reach, reachOf } from "./reach.ts";
import { secretFindings } from "./secrets.ts";
import { type Sensitivity, sensitivityOf } from "./sensitive.ts";
import type { CheckFinding, OwnerRecord, Submitter } from "./types.ts";

export interface SubmissionInput {
  /** Every file of the submission by path, as the zip reader or the folder reader gave them. */
  readonly files: Readonly<Record<string, Uint8Array>>;
  /** The `.sylo`'s own byte length when the submission was a zip. */
  readonly archiveBytes?: number | undefined;
  /** Files outside the layout the submission carried (a `.env`, notes): read only to be scanned for secrets, never stored. */
  readonly strays?: Readonly<Record<string, Uint8Array>> | undefined;
  readonly submitter: Submitter;
  readonly owners: OwnerRecord | undefined;
  readonly published: number | undefined;
  readonly reserved: ReadonlySet<string>;
  readonly unlisted: boolean;
  /** Gate class of a command from the catalogue; a command it returns nothing for is unknown and sensitive. */
  readonly gateOf: GateOf;
}

export interface CheckOutcome {
  readonly name: "bundle" | "limits" | "secrets" | "owner" | "reach";
  /** `reach` never fails: its findings raise sensitivity (a tripwire) and are reported. */
  readonly pass: boolean;
  readonly findings: readonly CheckFinding[];
}

export interface SubmissionChecks {
  readonly v: 1;
  /** Every check passed (all but the reach scan, which never fails a submission by itself). */
  readonly pass: boolean;
  readonly checks: readonly CheckOutcome[];
  /** The bundle's hash (the bundle spec, rule 33) and manifest identity, only when the bundle check passed. */
  readonly bundle?: { readonly hash: string; readonly id: string; readonly version: number; readonly kind: string; readonly title: string };
  readonly reach?: Reach;
  /** Sensitivity from the reach alone: the audit's `needs_human` is added by the caller with `sensitivityOf(reach, verdict)`. */
  readonly sensitivity?: Sensitivity;
}

export async function checkSubmission(input: SubmissionInput): Promise<SubmissionChecks> {
  const limits = limitFindings(input.files, input.archiveBytes);
  const bundle = await checkBundle(input.files);
  const bundleFindings: CheckFinding[] = bundle.ok
    ? []
    : bundle.problems.map((each) => ({ check: "bundle", rule: `rule ${each.rule}`, path: each.path, line: 0, excerpt: each.message.slice(0, 120) }));
  const checks: CheckOutcome[] = [
    { name: "bundle", pass: bundle.ok, findings: bundleFindings },
    { name: "limits", pass: limits.length === 0, findings: limits },
  ];
  if (!bundle.ok) {
    return { v: 1, pass: false, checks };
  }
  const secrets = secretFindings(bundle.files, input.strays);
  const owner = ownerProblems({
    manifest: bundle.manifest,
    submitter: input.submitter,
    owners: input.owners,
    published: input.published,
    reserved: input.reserved,
    unlisted: input.unlisted,
  }).map((each): CheckFinding => ({ check: "owner", rule: each.code, path: "sylo.json", line: 0, excerpt: each.says.slice(0, 120) }));
  const reach = reachOf(bundle.manifest, bundle.files, { gateOf: input.gateOf });
  checks.push(
    { name: "secrets", pass: secrets.length === 0, findings: secrets },
    { name: "owner", pass: owner.length === 0, findings: owner },
    { name: "reach", pass: true, findings: reach.tripwires },
  );
  return {
    v: 1,
    pass: checks.every((each) => each.pass),
    checks,
    bundle: { hash: bundle.hash, id: bundle.manifest.id, version: bundle.manifest.version, kind: bundle.manifest.kind, title: bundle.manifest.title },
    reach,
    sensitivity: sensitivityOf(reach),
  };
}
