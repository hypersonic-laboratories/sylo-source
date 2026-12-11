// The auth config a generic connect is made with (connectors spec, rule 134): found or made, by name, at Composio. Composio is the registry; nothing here
// is stored at Sylo and no binding is added. Called only from a device's connect flow (`tools/src/catalogue-door.test.ts` holds that), with the three fixed
// bodies of `ComposioClient.makeAuthConfig`, none of which carries a credential of ours.
import type { GenericAuth } from "@sylo/connectors/catalogue-entry";
import { CallFailure } from "@sylo/connectors/connection";
import type { ComposioConfigs, ComposioListedConfig } from "./client.ts";

/** The name a generic connect's config goes by at Composio: one per toolkit and sign-in kind. */
export function configName(toolkit: string, auth: GenericAuth): string {
  return `sylo-g-${toolkit}-${auth}`;
}

export type AuthConfigResult =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly code: "managed_unavailable" | "unavailable" | "own_app_needed" | "limit_reached" };

/** Whether a listed config is the one for `toolkit` and `auth`: its exact name, enabled, and of the kind (rule 134, step 1). */
function fits(config: ComposioListedConfig, toolkit: string, auth: "managed" | "open"): boolean {
  if (config.name !== configName(toolkit, auth) || !config.enabled || config.toolkit !== toolkit) {
    return false;
  }
  return auth === "managed" ? config.managed : !config.managed && config.scheme === "DCR_OAUTH";
}

/** The oldest of `configs` that fits: created first, then the lowest id, so two flows that raced take the same one. */
function oldest(configs: readonly ComposioListedConfig[], toolkit: string, auth: "managed" | "open"): string | undefined {
  const kept = configs.filter((config) => fits(config, toolkit, auth));
  kept.sort((a, b) => a.created - b.created || a.id.localeCompare(b.id));
  return kept[0]?.id;
}

/** What a refused create is: Composio saying no to a managed create (its managed app is gone) is not a fault of ours or of its service. */
function refusedCreate(error: CallFailure, auth: GenericAuth): AuthConfigResult {
  const gone = auth === "managed" && (error.code === "internal_error" || error.code === "not_connected");
  return { ok: false, code: gone ? "managed_unavailable" : "unavailable" };
}

/**
 * The auth config of `toolkit` for `auth`: the oldest enabled one of the right name and kind, made first when none exists (then listed again, so a
 * race ends on one id; the spare holds no account). `key` is not built in this slice. A managed create Composio refuses is `managed_unavailable`.
 */
export async function authConfigFor(client: ComposioConfigs, toolkit: string, auth: GenericAuth, signal: AbortSignal): Promise<AuthConfigResult> {
  if (auth === "key") {
    return { ok: false, code: "own_app_needed" };
  }
  try {
    const found = oldest(await client.authConfigsOf(toolkit, signal), toolkit, auth);
    if (found !== undefined) {
      return { ok: true, id: found };
    }
    try {
      await client.makeAuthConfig({ toolkit, name: configName(toolkit, auth), kind: auth }, signal);
    } catch (error) {
      if (error instanceof CallFailure) {
        return refusedCreate(error, auth);
      }
      throw error;
    }
    const made = oldest(await client.authConfigsOf(toolkit, signal), toolkit, auth);
    return made === undefined ? { ok: false, code: "unavailable" } : { ok: true, id: made };
  } catch (error) {
    if (error instanceof CallFailure) {
      return { ok: false, code: error.code === "limit_reached" ? "limit_reached" : "unavailable" };
    }
    throw error;
  }
}
