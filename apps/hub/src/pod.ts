// A pod app in the Hub (the hub spec, rule 29): an app entry whose `pod` is the hash of the app's `.sylo` zip. The build opens it and runs the same `checkBundle` the edge runs,
// then writes the page's abilities and reaches from the manifest so the page cannot promise less or more than the bundle asks for. Opening a zip is asynchronous, so it is
// done once before `build`, which stays a function of its input.

import { checkBundle } from "@sylo/bundle/check";
import type { AppManifest } from "@sylo/bundle/manifest";
import { openZip } from "@sylo/bundle/zip";
import type { Source } from "./content.ts";

/** A pod entry's zip opened and checked: its manifest, or what is wrong with it. */
export type PodOpened = { readonly ok: true; readonly manifest: AppManifest } | { readonly ok: false; readonly problem: string };

const ABILITY_MAX = 12;
const REACH_MAX = 8;
const WHAT_MAX = 60;
const WHY_MAX = 120;
const SAYS_MAX = 80;

/** The zip each pod entry names, opened and checked, by the entry's name; an entry with no `pod` has none. */
export async function openPods(sources: readonly Source[]): Promise<Map<string, PodOpened>> {
  const opened = new Map<string, PodOpened>();
  for (const source of sources) {
    const named = (source.authored as { pod?: unknown } | null)?.pod;
    const bytes = typeof named === "string" ? source.files.get(named) : undefined;
    if (bytes !== undefined) {
      opened.set(source.name, await openOne(bytes));
    }
  }
  return opened;
}

async function openOne(bytes: Uint8Array): Promise<PodOpened> {
  try {
    const checked = await checkBundle(await openZip(bytes));
    if (!checked.ok) {
      return {
        ok: false,
        problem: `the bundle breaks the standard: ${checked.problems.map((each) => `${each.path} (rule ${each.rule}) ${each.message}`).join("; ")}`,
      };
    }
    return checked.manifest.kind === "app"
      ? { ok: true, manifest: checked.manifest }
      : { ok: false, problem: `the bundle is a ${checked.manifest.kind}, and only an app is published` };
  } catch (error) {
    return { ok: false, problem: `the zip is not read: ${error instanceof Error ? error.message : "unknown"}` };
  }
}

/** What each action of the app says it does, once each: the abilities of its page. */
export function abilitiesOfPod(manifest: AppManifest, fail: (message: string) => void): string[] {
  const says = [...new Set(Object.values(manifest.app.actions).map((action) => action.says))];
  if (says.length === 0) {
    fail("the bundle has no actions, so its page has no abilities to list");
  }
  if (says.length > ABILITY_MAX) {
    fail(`${says.length} distinct actions, and a page lists at most ${ABILITY_MAX} abilities`);
  }
  for (const each of says) {
    if ([...each].length > SAYS_MAX) {
      fail(`an action says "${each}", over the ${SAYS_MAX} characters an ability is`);
    }
  }
  return says;
}

/** What the app reaches, each with its reason: a capability, a key and where it is sent, a schedule. */
export function reachesOfPod(manifest: AppManifest, fail: (message: string) => void): { what: string; why: string }[] {
  const app = manifest.app;
  const out: { what: string; why: string }[] = [
    ...app.capabilities.map((capability) => ({
      what: capability.origins === undefined ? capability.api : `${capability.api}: ${capability.origins.join(", ")}`,
      why: capability.why,
    })),
    ...(app.secrets ?? []).map((secret) => ({ what: `Your ${secret.label} key`, why: `Sent only to ${secret.origins.join(", ")}` })),
    ...(app.server?.schedule ?? []).map((entry) => ({
      what: `Runs ${entry.run}`,
      why: "every" in entry ? `Every ${entry.every}` : `At ${entry.at.join(", ")}`,
    })),
  ];
  if (out.length > REACH_MAX) {
    fail(`${out.length} things it reaches, and a page lists at most ${REACH_MAX}`);
  }
  for (const each of out) {
    if ([...each.what].length > WHAT_MAX || [...each.why].length > WHY_MAX) {
      fail(`"${each.what}" does not fit a page's line (${WHAT_MAX} characters, and ${WHY_MAX} for its reason)`);
    }
  }
  return out;
}
