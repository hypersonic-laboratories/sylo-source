// Connecting accounts at home as the runtime asks the gateway (connectors spec, rules 105 to 107): a morning routine's renewal of an expired
// token goes as `oauth_token` with the refresh token alone, under the routine's home receipt, while nobody is connected to exchange a code; a
// confidential client's form never carries its id, secret or redirect out; and Composio's answers through the gateway reach the connections
// as the cloud's adapter's own failures, so they lapse, wait and count as they do in the cloud.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CallFailure } from "@sylo/connectors/connection";
import { renewTokens } from "@sylo/connectors/oauth";
import { GMAIL } from "@sylo/connectors/providers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { HOME_RECEIPTS } from "../keyrelease.ts";
import { type HomeGateway, HomeGatewayRefused } from "../model/home-gateway.ts";
import { syloStub } from "../sylo.ts";
import { SyloKeys } from "../sylo-keys.ts";
import { TestPerson } from "../test-backend.ts";
import { HomeComposio, HomeConnect, MAX_REGISTERED } from "./connectors.ts";
import { HomeRuntime, type RuntimeHost } from "./runtime.ts";

const HOUR = 3_600_000;

function ok<T extends { readonly ok: boolean }>(outcome: T): Extract<T, { readonly ok: true }> {
  if (!outcome.ok) {
    throw new Error(`refused: ${JSON.stringify(outcome)}`);
  }
  return outcome as Extract<T, { readonly ok: true }>;
}

/** A token made at run time, never a literal. */
function made(): string {
  return encodeBase64url(crypto.getRandomValues(new Uint8Array(24)));
}

/** One call the gateway took: its role, the body it carried, and the authority the runtime chose for it. */
interface Taken {
  readonly role: string;
  readonly params: Readonly<Record<string, unknown>> | undefined;
  readonly body: Record<string, unknown>;
  readonly authority: unknown;
}

/** A gateway answering every call with `answer`, recording each and, when a runtime is named, the authority it would carry. */
function gatewayOf(answer: (taken: Taken) => Response | HomeGatewayRefused, runtime?: () => HomeRuntime | undefined): { gateway: HomeGateway; taken: Taken[] } {
  const taken: Taken[] = [];
  const gateway: HomeGateway = {
    call: async (input) => {
      const call: Taken = {
        role: input.role,
        params: input.params,
        body: JSON.parse(new TextDecoder().decode(input.body)) as Record<string, unknown>,
        authority: runtime?.()?.authority(input.role),
      };
      taken.push(call);
      const answered = answer(call);
      if (answered instanceof HomeGatewayRefused) {
        throw answered;
      }
      return answered;
    },
  };
  return { gateway, taken };
}

function connectOver(gateway: HomeGateway, personHere = () => false): HomeConnect {
  return new HomeConnect({ gateway, log: () => undefined, now: () => Date.now(), register: () => true, personHere });
}

/** A runtime over `keys` with nothing bound: no keeper, no edge, so nothing it asks leaves. */
function runtimeOver(keys: SyloKeys, heads: readonly Uint8Array[]): HomeRuntime {
  const nothing = () => undefined;
  const host: RuntimeHost = {
    env: {},
    keys,
    heads: async () => heads,
    log: nothing,
    now: () => Date.now(),
    version: "0",
    storageVersion: 1,
    cancelled: () => [],
    release: async () => ({ ok: false, code: "unavailable" }),
    link: async () => ({ ok: false, code: "unavailable" }),
    accept: async () => undefined,
    answer: () => false,
    take: async () => undefined,
    oneTurn: async () => "unavailable",
    checkItem: async () => undefined,
    openItem: nothing,
    admit: async () => "invalid",
    quiet: () => true,
    seal: nothing,
    spent: nothing,
    connectCode: async () => undefined,
    ledger: () => undefined,
    homeState: nothing,
    holding: () => false,
    leaving: () => false,
    takeTail: async () => ({ package: "AAAAAAAAAAAAAAAAAAAAAA", refused: "not_moving" }),
    takeBox: async () => ({ refused: "no_box" }),
    restart: nothing,
    awaitingTail: () => false,
    notHome: () => undefined,
    noTail: nothing,
  };
  return new HomeRuntime(host);
}

describe("a token's renewal at home", () => {
  it("goes under a morning routine's receipt with the refresh token alone, while a code's exchange waits for a person connected", async () => {
    const person = new TestPerson();
    const { device, crypto: core, account } = person;
    const now = Date.now();
    const id = device.info().id;
    const statement = ok(device.sign("home", { account, prev: person.chain.last().head, seq: 1, to: id, at: now - HOUR }, "passcode")).signed;
    const homeHead = ok(device.signHomeHead({ chain: person.chain, statement, home: id, at: now - HOUR })).head;
    ok(person.chain.extend(homeHead));
    const heads = [...person.heads, homeHead];
    const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(stub, async (_, state) => {
      const keys = new SyloKeys(cryptoModule, "local", account, state.storage);
      expect(await keys.loadChain(async () => heads)).toBe(true);
      const runtime = runtimeOver(keys, heads);
      // A routine at 07:00 that reads the person's calendar: its run released by the computer's keeper, as the morning's is.
      const routine = person.routineIntent({ schedule: { tz: "UTC", at: [420] }, scopes: ["connectors"] });
      const scopes = ok(device.homeReleaseScopes({ chain: person.chain, intent: routine.bytes })).scopes;
      const activation = decodeBase64url(keys.activationKey) ?? new Uint8Array();
      const members = {
        account,
        bundle: person.chain.last().head,
        seq: 1,
        intent: routine.id,
        aud: ok(core.decodeObject("activation-key", activation)).id,
        scopes: scopes.map((scope) => ({ scope: scope.scope, epoch: scope.epoch })),
        due: now,
        at: now,
      };
      const receipt = ok(device.sign("home-receipt", members, "background")).signed;
      const receiptId = ok(core.decodeObject("home-receipt", receipt)).id;
      const release = ok(device.sealHomeRelease({ chain: person.chain, activationKey: activation, receipt: receiptId, scopes })).release;
      ok(keys.openRelease({ receipt, release, intent: routine.bytes, keySet: HOME_RECEIPTS }));

      const renewed = { access: made(), refresh: made() };
      const { gateway, taken } = gatewayOf(
        () => Response.json({ access_token: renewed.access, expires_in: 3600, scope: GMAIL.scopes.read?.join(" ") ?? "" }),
        () => runtime,
      );
      const home = connectOver(gateway, () => runtime.personHere());
      const expired = made();
      const answer = await renewTokens({
        definition: GMAIL,
        client: { clientId: "gmail-client.apps.example.com" },
        fetch: home.tokenFetch(GMAIL),
        now: Date.now,
        refresh: expired,
        scopes: GMAIL.scopes.read ?? [],
      });
      expect(answer).toMatchObject({ ok: true, tokens: { access: renewed.access } });
      expect(taken).toEqual([
        {
          role: "oauth_token",
          params: { provider: "gmail" },
          body: { grant: "refresh_token", refresh_token: expired },
          authority: { receipt: encodeBase64url(receipt), routine: encodeBase64url(routine.bytes) },
        },
      ]);
      // Nobody is connected: a code that comes now waits, as the gateway pays for a code's exchange only with a channel.
      expect(runtime.personHere()).toBe(false);
      expect(home.personHere()).toBe(false);
      runtime.stop();
    });
  });

  it("tells a refusal before the provider from a call that may have reached it, so a rotating renewal keeps its token only when it might be spent", async () => {
    const refused = (code: string, detail?: string) => connectOver(gatewayOf(() => new HomeGatewayRefused(code, detail)).gateway);
    const ask = (home: HomeConnect) =>
      renewTokens({ definition: GMAIL, client: { clientId: "c" }, fetch: home.tokenFetch(GMAIL), now: Date.now, refresh: made(), scopes: ["openid"] });
    expect(await ask(refused("authority_refused", "wrong_role"))).toEqual({ ok: false, code: "unavailable" });
    expect(await ask(refused("provider_failed", "no_tunnel"))).toEqual({ ok: false, code: "unavailable" });
    expect(await ask(refused("provider_failed"))).toEqual({ ok: false, code: "unavailable", lost: true });
    // The provider's own refusal of the refresh token comes through as it answered, and lapses the connection as in the cloud.
    const dead = connectOver(gatewayOf(() => Response.json({ error: "invalid_grant" }, { status: 400 })).gateway);
    expect(await ask(dead)).toEqual({ ok: false, code: "invalid_grant" });
    // So does the gateway's refusal of a refresh token our client never issued this account: the person connects it again.
    expect(await ask(refused("account_not_yours"))).toEqual({ ok: false, code: "invalid_grant" });
  });

  it("revokes through `oauth_revoke` with the token and its hint, never the client's id", async () => {
    const { gateway, taken } = gatewayOf(() => new Response("", { status: 200 }));
    const fetch = connectOver(gateway).tokenFetch(GMAIL);
    const token = made();
    const answered = await fetch(GMAIL.revoke ?? "", {
      method: "POST",
      headers: {},
      body: `token=${token}&token_type_hint=refresh_token&client_id=gmail-client.apps.example.com`,
      redirect: "manual",
      signal: AbortSignal.timeout(1000),
    });
    expect(answered.status).toBe(200);
    expect(taken).toEqual([{ role: "oauth_revoke", params: { provider: "gmail" }, body: { token, hint: "refresh_token" }, authority: undefined }]);
  });

  it("registers no more flows than the relay keeps", () => {
    const home = connectOver(gatewayOf(() => new Response("")).gateway);
    const flow = (index: number) => ({ nonce: `n${index}`, lapses: Date.now() + 60_000, kind: "web" as const, connect: `c${index}` });
    for (let index = 0; index < MAX_REGISTERED; index += 1) {
      expect(home.register(flow(index))).toBe(true);
    }
    expect(home.register(flow(MAX_REGISTERED))).toBe(false);
    home.done("n0");
    expect(home.register(flow(MAX_REGISTERED))).toBe(true);
  });
});

describe("Composio through the gateway, as the connections read it", () => {
  const account = { account: "ca_1", user: "relay-user", auth: "ac_1" };
  const proxied = {
    account,
    connection: "c",
    toolkit: "outlook",
    version: "20261022_00",
    method: "GET",
    url: "https://graph.microsoft.com/v1.0/me",
    headers: {},
  };

  it("reads a provider's 401 as not_connected, and the gateway's limits as limit_reached, sent nowhere", async () => {
    const dead = new HomeComposio(gatewayOf(() => Response.json({ status: 401, headers: {}, text: "" }, { status: 401 })).gateway);
    await expect(dead.proxy(proxied, AbortSignal.timeout(1000))).rejects.toMatchObject({ code: "not_connected", unsent: true });
    const capped = new HomeComposio(gatewayOf(() => new HomeGatewayRefused("limit_reached")).gateway);
    await expect(capped.proxy(proxied, AbortSignal.timeout(1000))).rejects.toMatchObject({ code: "limit_reached", unsent: true });
    const failed = new HomeComposio(gatewayOf(() => new HomeGatewayRefused("provider_failed")).gateway);
    const error = await failed.proxy(proxied, AbortSignal.timeout(1000)).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(CallFailure);
    expect(error).toMatchObject({ code: "unavailable", unsent: false });
  });

  it("sends a proxied call's request alone, and the account by its id: never a user or an auth config", async () => {
    const { gateway, taken } = gatewayOf(() => Response.json({ status: 200, headers: { "content-type": "application/json" }, text: "{}" }));
    const answered = await new HomeComposio(gateway).identify(proxied, AbortSignal.timeout(1000));
    expect(answered).toEqual({ status: 200, headers: { "content-type": "application/json" }, text: "{}", truncated: false });
    expect(taken).toEqual([
      { role: "composio_proxy", params: undefined, body: { account: "ca_1", method: "GET", url: proxied.url, headers: {} }, authority: undefined },
    ]);
  });

  it("lists the relay's user's accounts by id, filters the rest here, and takes a deletion of one the user lacks as gone", async () => {
    const listed = [
      { id: "ca_1", status: "ACTIVE", toolkit: "outlook", auth: "ac_1", disabled: false, config_disabled: false },
      { id: "ca_2", status: "EXPIRED", toolkit: "gmail", auth: "ac_2", disabled: false, config_disabled: true },
    ];
    const { gateway, taken } = gatewayOf((call) =>
      call.role === "composio_delete" ? new HomeGatewayRefused("account_not_yours") : Response.json({ accounts: listed }),
    );
    const composio = new HomeComposio(gateway);
    expect(await composio.list({ user: "anyone", toolkits: ["gmail"] }, AbortSignal.timeout(1000))).toEqual([
      { id: "ca_2", status: "EXPIRED", toolkit: "gmail", authConfig: "ac_2", managed: false, disabled: false, configDisabled: true },
    ]);
    expect(await composio.account("ca_1", AbortSignal.timeout(1000))).toMatchObject({ id: "ca_1", status: "ACTIVE", authConfig: "ac_1" });
    expect(taken.map((call) => call.body)).toEqual([{}, { accounts: ["ca_1"] }]);
    expect(await composio.delete("ca_9", { revoke: true }, AbortSignal.timeout(1000))).toBe("gone");
    expect(taken.at(-1)?.body).toEqual({ account: "ca_9", revoke: true });
    // A Connect Link is made for a registered flow alone, never here.
    await expect(composio.link()).rejects.toMatchObject({ code: "unavailable", unsent: true });
  });
});
