import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { COMPOSIO_API, ComposioApiError, composioApi, type Fetch, keyFrom } from "./api.ts";

const KEY = "ak_canary_0000000000";

interface Sent {
  readonly url: URL;
  readonly init: RequestInit;
}

function fake(answer: (url: URL, init: RequestInit) => Response): { readonly fetch: Fetch; readonly sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    fetch: async (url, init) => {
      sent.push({ url: new URL(url), init });
      return answer(new URL(url), init);
    },
  };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("the maintainers' Composio client", () => {
  test("sends the key only in x-api-key, to v3.1, and reads every page of a list", async () => {
    const { fetch, sent } = fake((url) =>
      url.searchParams.get("cursor") === null
        ? json({
            items: [
              { id: "ac_1", name: "sylo-gmail", toolkit: { slug: "gmail" }, is_composio_managed: true, status: "ENABLED", credentials: { scopes: "a, b" } },
            ],
            next_cursor: "c2",
          })
        : json({ items: [{ id: "ac_2", toolkit: { slug: "notion" }, is_composio_managed: false, status: "DISABLED" }], next_cursor: null }),
    );
    const configs = await composioApi(KEY, fetch).authConfigs();
    expect(configs).toEqual([
      { id: "ac_1", toolkit: "gmail", managed: true, enabled: true, name: "sylo-gmail", scopes: ["a", "b"] },
      { id: "ac_2", toolkit: "notion", managed: false, enabled: false, name: "" },
    ]);
    expect(sent.map((each) => `${each.url.origin}${each.url.pathname}`)).toEqual([`${COMPOSIO_API}/auth_configs`, `${COMPOSIO_API}/auth_configs`]);
    expect(sent[0]?.url.searchParams.get("show_disabled")).toBe("true");
    for (const { url, init } of sent) {
      expect(url.toString()).not.toContain(KEY);
      expect((init.headers as Record<string, string>)["x-api-key"]).toBe(KEY);
    }
  });

  test("asks for accounts by user, toolkit and status, comma-separated, and runs a tool through the account and its user", async () => {
    const { fetch, sent } = fake((url) =>
      url.pathname.endsWith("/connected_accounts")
        ? json({ items: [{ id: "ca_1", user_id: "u_1", status: "ACTIVE", toolkit: { slug: "notion" }, auth_config: { id: "ac_1" } }] })
        : json({ successful: true, data: { results: [] }, error: null }),
    );
    const api = composioApi(KEY, fetch);
    const [account] = await api.accounts({ user: "u_1", toolkits: ["notion", "gmail"], statuses: ["ACTIVE"] });
    expect(sent[0]?.url.searchParams.get("toolkit_slugs")).toBe("notion,gmail");
    expect(sent[0]?.url.searchParams.get("user_ids")).toBe("u_1");
    expect(account).toEqual({ id: "ca_1", user: "u_1", toolkit: "notion", status: "ACTIVE", authConfig: "ac_1" });
    if (account === undefined) {
      return;
    }
    const answer = await api.execute("NOTION_SEARCH_NOTION_PAGE", { account, version: "20261018_00", arguments: { query: "trip" } });
    expect(answer).toEqual({ successful: true, data: { results: [] } });
    expect(sent[1]?.url.pathname).toBe("/api/v3.1/tools/execute/NOTION_SEARCH_NOTION_PAGE");
    expect(JSON.parse(String(sent[1]?.init.body))).toEqual({
      connected_account_id: "ca_1",
      user_id: "u_1",
      version: "20261018_00",
      arguments: { query: "trip" },
    });
  });

  test("fails with Composio's status and slug, never its message, which can echo the key", async () => {
    const { fetch } = fake(() => json({ error: { message: `Invalid key ${KEY}`, slug: "key_refused", status: 401 } }, 401));
    const failure = await composioApi(KEY, fetch)
      .authConfigs()
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ComposioApiError);
    expect(failure).toMatchObject({ status: 401, slug: "key_refused", message: "listing auth configs: Composio answered 401 (key_refused)" });
    const unreachable = await composioApi(KEY, async () => {
      throw new TypeError(`fetch failed for ${KEY}`);
    })
      .authConfigs()
      .catch((error: unknown) => error);
    expect(unreachable).toMatchObject({ status: 0, message: "listing auth configs: no answer from Composio" });
  });

  test("counts a listing, and tells a refusal for lack of permission from a failure", async () => {
    const answers: Response[] = [json({ items: [{}, {}], total_items: 2 }), json({ items: [] }), json({ error: { slug: "Forbidden" } }, 403), json({}, 500)];
    const { fetch } = fake(() => answers.shift() ?? json({}, 500));
    const api = composioApi(KEY, fetch);
    expect(await api.count("/trigger_instances/active")).toEqual({ readable: true, count: 2 });
    expect(await api.count("/webhook_subscriptions")).toEqual({ readable: true, count: 0 });
    expect(await api.count("/webhook_subscriptions")).toEqual({ readable: false, status: 403 });
    await expect(api.count("/webhook_subscriptions")).rejects.toThrow("Composio answered 500");
  });

  test("takes the key from the environment, or from a .dev.vars line of its name", () => {
    expect(keyFrom({ COMPOSIO_API_KEY: `  ${KEY}\n` }, undefined)).toBe(KEY);
    expect(keyFrom({ COMPOSIO_API_KEY: " " }, undefined)).toBeUndefined();
    const dir = mkdtempSync(join(tmpdir(), "composio-key-"));
    try {
      const file = join(dir, ".dev.vars");
      writeFileSync(file, `OPENROUTER_API_KEY=other\r\nCOMPOSIO_API_KEY="${KEY}"\r\n`);
      expect(keyFrom({ COMPOSIO_API_KEY: "from-env" }, file)).toBe(KEY);
      writeFileSync(file, "OPENROUTER_API_KEY=other\n");
      expect(keyFrom({}, file)).toBeUndefined();
      expect(keyFrom({}, join(dir, "missing"))).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
