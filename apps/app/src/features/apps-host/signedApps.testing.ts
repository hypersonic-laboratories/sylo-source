/**
 * Test support: a Hub seed of sandboxed apps signed by a test key (../hub/sign.testing.ts), each app the tool-app fixture's entry with its own id and code, and the bundles the
 * verifier makes of them. A test that reads one replaces the pinned-keys module with the signer's pin, as the build pins its own.
 */
import type { SeedBundle } from "@/features/hub/catalogue";
import fixture from "@/features/hub/seed/tool-app.fixture.json";
import { at, blobOf, sha256HexOf, type TestSigner } from "@/features/hub/sign.testing";

import { mintHubBundle, type VerifiedBundle, verifyHubSeed } from "./bundle";

const base = fixture as unknown as SeedBundle;
const baseIndex = JSON.parse(base.index.text) as { entries: Record<string, unknown>[]; withdrawn: unknown[]; hub: number };
const template = baseIndex.entries.find((entry) => entry.id === "meeting-notes") as Record<string, unknown>;

/** The tool-app fixture's signed manifest text (it uses `ai`), which every app here names. */
export const MANIFEST_TEXT = new TextDecoder().decode(Uint8Array.from(atob(base.blobs[template.manifest as string] ?? ""), (char) => char.charCodeAt(0)));

/** When the fixture's head was issued, and a time a day later at which a head of `DAY` days' life is current. */
export const ISSUED = base.issued;
export const DAY = 86_400_000;
export const NOW = ISSUED + DAY;

export interface SignedApp {
  readonly id: string;
  readonly code: string;
  /** The day the entry says a person read it; the fixture's own when absent. */
  readonly reviewed?: string;
}

/** A seed signed by `signer` whose index holds `apps`, each with its code as a blob, current from `issued` to `expires` (by default a 30-day head issued at `ISSUED`). */
export function signedApps(
  signer: TestSigner,
  apps: readonly SignedApp[],
  times: { readonly issued: number; readonly expires: number } = { issued: ISSUED, expires: ISSUED + 30 * DAY },
): SeedBundle {
  const blobs: Record<string, string> = { ...base.blobs };
  const entries = apps.map((app) => {
    const hash = sha256HexOf(app.code);
    blobs[hash] = blobOf(app.code);
    return { ...template, id: app.id, app: app.id, bundle: hash, ...(app.reviewed === undefined ? {} : { reviewed: app.reviewed }) };
  });
  return signer.seed({ ...baseIndex, entries }, blobs, times);
}

/** The bundle of app `id` of `seed`, made as the Hub reader makes it: the seed verified with the clock at `now`, then the app's code and manifest handed to the verifier, under that same clock (an index is current only while its head is). */
export async function signedBundle(seed: SeedBundle, id: string, now = NOW): Promise<VerifiedBundle> {
  const verified = await at(now, () => verifyHubSeed(seed, "staging"));
  if (!verified.ok) throw new Error(`refused: ${verified.code}`);
  const entry = (JSON.parse(seed.index.text) as { entries: { id: string; bundle: string }[] }).entries.find((each) => each.id === id);
  const code = new TextDecoder().decode(Uint8Array.from(atob(seed.blobs[entry?.bundle ?? ""] ?? ""), (char) => char.charCodeAt(0)));
  return at(now, () => mintHubBundle(verified.index, id, { code, manifest: MANIFEST_TEXT }));
}
