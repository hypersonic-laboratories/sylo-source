// The version of the lead rules and the fingerprint of the lead code that holds them, apart from `page-lead.ts` so that the writer-2 basis can read the version
// without importing the lead code (which reads the article types that the basis lives in).

/** Bumped when the contract changes: part of a page's basis, so every page written under an older one is written again once. */
export const LEAD_RULES = 10;
/** The hash of `page-lead.ts` without comments and whitespace, which `lead-rules.test.ts` checks: a change to the lead code must bump `LEAD_RULES` and this together. */
// biome-ignore lint/security/noSecrets: a hash of source text, not a secret
export const LEAD_RULES_FINGERPRINT = "e148f7386054a7a02a7592c4a588e513a46c452d27ec37ea4633df2e9a0ba8c2";
