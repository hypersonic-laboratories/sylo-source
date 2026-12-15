/**
 * Test files prepush runs beyond Vitest's --changed selection (which follows static imports, and falls back to the branch's own test files above the fan-out cap).
 * Data only: prepush-tests.ts reads it.
 */

/** Cross-cutting lab tests that reach a widely imported file through `@sylo/loop/testing` or the edge's entry point, so --changed misses them. */
export const GUARD_SET: readonly string[] = [
  "apps/edge/src/one-note-every-writer.test.ts",
  "apps/edge/src/secret-never-in-context.test.ts",
  "apps/edge/src/notes-asked-flow.test.ts",
  "apps/edge/src/memory-writer-flow.test.ts",
  "apps/edge/src/removal-acts.test.ts",
  "apps/edge/src/own-words-one-list.test.ts",
  "packages/loop/src/keep.test.ts",
  "packages/loop/src/mode-skills.test.ts",
  "packages/loop/src/prompt-text.test.ts",
];

/** The guard set runs always for a change under one of these (and whenever the fan-out cap is hit). */
export const GUARD_TRIGGERS: readonly string[] = ["packages/loop/src/", "apps/edge/src/"];

/** A test that reads files it does not import: it runs whenever a path under one of its prefixes (or equal to one) changed. */
export const READS: Readonly<Record<string, readonly string[]>> = {
  "packages/loop/src/prompt-text.test.ts": ["packages/loop/prompt/", "packages/loop/src/prompt-text.ts"],
  // The no-word-gates guard reads source files it does not import; it must fail before the push, as a lane PR runs no CI.
  "tools/src/no-word-gates.test.ts": ["packages/loop/src/", "packages/cli/src/", "apps/edge/src/", "apps/app/src/features/chat/", "tools/src/no-word-gates"],
  // The server image's checks read files they do not import: production's vars it carries, its own Dockerfile beside the backend's, and the lockfile's workerd.
  "apps/selfhost/src/edge-settings.test.ts": ["apps/edge/wrangler.jsonc"],
  "apps/selfhost/src/dockerfile.test.ts": ["apps/selfhost/Dockerfile", "apps/selfhost/NOTICE", "apps/selfhost/src/", "apps/api/Dockerfile"],
  "apps/selfhost/src/workerd-pin.test.ts": ["pnpm-lock.yaml"],
};

/** The extra test files a branch's changed paths add; `exists` drops a name this checkout does not have. */
export function extraTests(changed: readonly string[], capHit: boolean, exists: (path: string) => boolean): string[] {
  const guarded = capHit || changed.some((path) => GUARD_TRIGGERS.some((prefix) => path.startsWith(prefix)));
  const found = new Set<string>(guarded ? GUARD_SET : []);
  for (const [test, prefixes] of Object.entries(READS)) {
    if (changed.some((path) => prefixes.some((prefix) => path.startsWith(prefix)))) {
      found.add(test);
    }
  }
  return [...found].filter(exists);
}
