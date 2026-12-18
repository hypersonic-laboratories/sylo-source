import { readFileSync } from "node:fs";
import { join } from "node:path";

// Files the public copy carries at paths it never takes from this repository: its own CI and the workflow that builds and stores the server image,
// which must never run here, so they can't be kept in this repository's .github/, its own README, a front page for people who find the project,
// where this repository's README is the team's setup page (it names AGENTS.md, docs/ops and the lanes, which stay here), how to report a
// security problem, the contributor agreement and the pull request form whose box agrees to it (this repository's own form is the team's).
// Each is kept in PUBLIC_DIR, which the copy carries too, so a reader there finds the file a sync writes it from.

export const PUBLIC_DIR = "tools/src/oss/public/";

/** The public copy's CI, by its path there. */
export const PUBLIC_CI = ".github/workflows/ci.yml";

/** The workflow that builds the server image there, tries it and, for a version tag alone, stores it in GitHub's registry, by its path there. */
export const PUBLIC_IMAGE = ".github/workflows/image.yml";

/** The public copy's README, by its path there. */
export const PUBLIC_README = "README.md";

/** Where the public copy says how to report a security problem, by its path there: the file GitHub shows under the repository's Security tab. */
export const PUBLIC_SECURITY = "SECURITY.md";

/** The contributor agreement's text, by its path there; agreement.ts holds its version and who has agreed. */
export const PUBLIC_CLA = "CLA.md";

/** The form GitHub opens a pull request with there, by its path there: its one box is how a contributor agrees. */
export const PUBLIC_PR_FORM = ".github/pull_request_template.md";

/** Each file the copy adds from PUBLIC_DIR: its path in the copy, and the path it is kept at here. */
export const PUBLIC_FILES: Readonly<Record<string, string>> = {
  [PUBLIC_CI]: `${PUBLIC_DIR}ci.yml`,
  [PUBLIC_IMAGE]: `${PUBLIC_DIR}image.yml`,
  [PUBLIC_README]: `${PUBLIC_DIR}README.md`,
  [PUBLIC_SECURITY]: `${PUBLIC_DIR}SECURITY.md`,
  [PUBLIC_CLA]: `${PUBLIC_DIR}CLA.md`,
  [PUBLIC_PR_FORM]: `${PUBLIC_DIR}pull_request_template.md`,
};

/** The files the copy adds from PUBLIC_DIR, by their path in the copy, byte for byte. */
export function publicFiles(repoRoot: string): Map<string, Uint8Array> {
  return new Map(Object.entries(PUBLIC_FILES).map(([path, source]) => [path, readFileSync(join(repoRoot, source))]));
}
