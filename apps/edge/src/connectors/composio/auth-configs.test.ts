import { CallFailure } from "@sylo/connectors/connection";
import { FAKE_COMPOSIO_KEY, FakeComposio } from "@sylo/connectors/testing";
import { describe, expect, test } from "vitest";
import { type AuthConfigResult, authConfigFor, configName } from "./auth-configs.ts";
import { type ComposioConfigs, type ComposioListedConfig, composioFromEnv } from "./client.ts";

const listed = (over: Partial<ComposioListedConfig>): ComposioListedConfig => ({
  id: "ac_1",
  name: configName("linear", "managed"),
  toolkit: "linear",
  managed: true,
  enabled: true,
  scheme: "OAUTH2",
  created: 100,
  ...over,
});

/** A fake Composio: `existing` configs, what `make` adds, and every body it was asked to make. */
function fake(existing: ComposioListedConfig[], make?: (name: string) => ComposioListedConfig | Error) {
  const made: { toolkit: string; name: string; kind: string }[] = [];
  const configs: ComposioConfigs = {
    authConfigsOf: async () => [...existing],
    makeAuthConfig: async (request) => {
      made.push(request);
      const result = make?.(request.name);
      if (result instanceof Error) {
        throw result;
      }
      if (result !== undefined) {
        existing.push(result);
      }
      return result?.id ?? "ac_made";
    },
  };
  return { configs, made, existing };
}
const run = (configs: ComposioConfigs, toolkit = "linear", auth: "managed" | "open" | "key" = "managed"): Promise<AuthConfigResult> =>
  authConfigFor(configs, toolkit, auth, AbortSignal.timeout(1000));

describe("the auth config a generic connect uses", () => {
  test("finds the one of the exact name, enabled and of the kind, the oldest first, and makes nothing", async () => {
    const f = fake([
      listed({ id: "ac_b", created: 50 }),
      listed({ id: "ac_a", created: 50 }),
      listed({ id: "ac_old", created: 10, enabled: false }),
      listed({ id: "ac_young", created: 5, name: "sylo-linear-read" }),
      listed({ id: "ac_other", created: 1, managed: false }),
    ]);
    expect(await run(f.configs)).toEqual({ ok: true, id: "ac_a" });
    expect(f.made).toEqual([]);
  });

  test("an open config is a custom DCR_OAUTH one, never Composio's managed app of the same name", async () => {
    const name = configName("ramp_mcp", "open");
    const f = fake([
      listed({ id: "ac_m", name, toolkit: "ramp_mcp", managed: true }),
      listed({ id: "ac_o", name, toolkit: "ramp_mcp", managed: false, scheme: "DCR_OAUTH", created: 9 }),
    ]);
    expect(await run(f.configs, "ramp_mcp", "open")).toEqual({ ok: true, id: "ac_o" });
  });

  test("makes one when none fits, then lists again and takes the oldest, so two racing flows end on one id", async () => {
    const f = fake([], (name) => listed({ id: "ac_new", name, created: 200 }));
    // The racing flow's config was made first and shows in the second listing.
    const original = f.configs.makeAuthConfig;
    f.configs.makeAuthConfig = async (request) => {
      f.existing.push(listed({ id: "ac_rival", created: 150 }));
      return original(request, AbortSignal.timeout(1000));
    };
    expect(await run(f.configs)).toEqual({ ok: true, id: "ac_rival" });
    expect(f.made).toHaveLength(1);
    expect(f.made[0]).toEqual({ toolkit: "linear", name: "sylo-g-linear-managed", kind: "managed" });
  });

  test("a refused managed create is managed_unavailable, any other failure unavailable, a cap limit_reached", async () => {
    expect(await run(fake([], () => new CallFailure("internal_error", { unsent: true })).configs)).toEqual({ ok: false, code: "managed_unavailable" });
    expect(await run(fake([], () => new CallFailure("unavailable")).configs)).toEqual({ ok: false, code: "unavailable" });
    expect(await run(fake([], () => new CallFailure("internal_error", { unsent: true })).configs, "ramp_mcp", "open")).toEqual({
      ok: false,
      code: "unavailable",
    });
    const capped: ComposioConfigs = {
      authConfigsOf: async () => Promise.reject(new CallFailure("limit_reached", { unsent: true })),
      makeAuthConfig: async () => "x",
    };
    expect(await run(capped)).toEqual({ ok: false, code: "limit_reached" });
  });

  test("a key config is not made here, and nothing is asked of Composio", async () => {
    const f = fake([]);
    expect(await run(f.configs, "firecrawl", "key")).toEqual({ ok: false, code: "own_app_needed" });
    expect(f.made).toEqual([]);
  });
});

describe("against the fake Composio, through the real client", () => {
  function world() {
    const composio = new FakeComposio({
      upstream: { fetch: async () => ({ status: 404, headers: {}, bytes: new Uint8Array() }) as never, grant: () => "canary" },
      toolkits: [
        { slug: "linear", api: [], managed: true },
        { slug: "ramp_mcp", api: [], managed: false },
        { slug: "gone", api: [], managed: false },
      ],
      now: () => 1_000,
    });
    const store = new Map<string, unknown>();
    const client = composioFromEnv(
      { COMPOSIO_API_KEY: FAKE_COMPOSIO_KEY },
      { log: () => undefined, kv: { get: (key) => store.get(key), put: (key, value) => store.set(key, value) }, now: () => 1_000, fetch: composio.fetch },
      { allows: () => true, record: () => undefined },
    );
    if (client === undefined) {
      throw new Error("no client");
    }
    return { composio, client };
  }

  test("a managed and an open config are made once each, by name, and a second connect finds them", async () => {
    const { composio, client } = world();
    const managed = await authConfigFor(client, "linear", "managed", AbortSignal.timeout(1000));
    const open = await authConfigFor(client, "ramp_mcp", "open", AbortSignal.timeout(1000));
    expect(managed.ok && open.ok).toBe(true);
    expect([...composio.configs.values()].map((config) => [config.toolkit, config.name, config.managed, config.scheme])).toEqual([
      ["linear", "sylo-g-linear-managed", true, "OAUTH2"],
      ["ramp_mcp", "sylo-g-ramp_mcp-open", false, "DCR_OAUTH"],
    ]);
    expect(await authConfigFor(client, "linear", "managed", AbortSignal.timeout(1000))).toEqual(managed);
    expect(composio.configs.size).toBe(2);
  });

  test("the create bodies are the two fixed ones and never carry a credential of ours", async () => {
    const { composio, client } = world();
    await authConfigFor(client, "linear", "managed", AbortSignal.timeout(1000));
    await authConfigFor(client, "ramp_mcp", "open", AbortSignal.timeout(1000));
    const bodies = composio.requests.filter((request) => request.op === "make_config").map((request) => request.body);
    expect(bodies).toEqual([
      { toolkit: { slug: "linear" }, auth_config: { type: "use_composio_managed_auth", name: "sylo-g-linear-managed" } },
      { toolkit: { slug: "ramp_mcp" }, auth_config: { type: "use_custom_auth", authScheme: "DCR_OAUTH", name: "sylo-g-ramp_mcp-open" } },
    ]);
    for (const body of bodies) {
      expect(JSON.stringify(body)).not.toMatch(/credentials|client_secret|client_id|sealed/);
    }
  });

  test("a toolkit with no managed app is managed_unavailable", async () => {
    const { client } = world();
    expect(await authConfigFor(client, "gone", "managed", AbortSignal.timeout(1000))).toEqual({ ok: false, code: "managed_unavailable" });
  });
});
