// Connecting the person's accounts at home, end to end in the workerd a home ships, its bundle built from this commit with the client ids a
// build carries: a phone asks through its channel, the runtime registers the flow's nonce with its relay before the consent URL or Connect Link
// goes out, the code comes back through the relay's callback, and the exchange, the revocation and every call to Composio go through the
// gateway by role, never with a client's secret, a redirect or a Composio user of the runtime's own. The relay and its gateway are the test's,
// in front of the connectors' fake Google, and a Composio of a few lines; the real gateway's side is apps/edge/src/home/gateway.test.ts. The
// test's gateway holds the runtime to the real one's rules for our clients' secrets: it exchanges only a code the relay handed on, once, and
// renews only a refresh token it issued.

import { rmSync } from "node:fs";
import type { ProviderDefinition } from "@sylo/connectors/definition";
import { providerTokenCall } from "@sylo/connectors/oauth";
import { GMAIL, GOOGLE_CALENDAR_CONNECTOR } from "@sylo/connectors/providers";
import { FAKE_GMAIL_CLIENT, FakeProviderServer } from "@sylo/connectors/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOnce, type Frame, type GatewayAnswer, type Home, Phone, startHome, testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

/** The local build's callback, which every consent URL sends its code to and the gateway's exchange names. */
const CALLBACK = "http://127.0.0.1:8787/oauth/callback";
/** The relay's route, which the test's relay welcomes the tunnel with: a flow's `state` begins with it. */
const ROUTE = "relay-route";
/** The relay's own Composio user (the home spec, rule 31). */
const RELAY_USER = "relay-composio-user";
const OUTLOOK_AUTH = "ac_outlook_home";
/** What a build of this computer carries for connecting accounts (connectors rule 109), beside what the local build copies from the edge. */
const SETTINGS = {
  GOOGLE_CLIENT_ID: FAKE_GMAIL_CLIENT.clientId,
  CONNECTOR_OUTLOOK: "composio",
  // An auth config the gateway doesn't name: the flow's account is checked against the one the Connect Link names.
  COMPOSIO_AUTH_OUTLOOK_READ: "ac_outlook_build",
};

const encoder = new TextEncoder();
/** The connection each connect id of this file ended connected as, which the removals name. */
const connections = new Map<string, string>();

type Answered = Partial<GatewayAnswer>;

function reply(value: unknown): Answered {
  return { status: 200, body: encoder.encode(JSON.stringify(value)) };
}

/** The fake Google of a provider, as the gateway reaches its token and revocation endpoints. */
function googleOf(definition: ProviderDefinition): { readonly definition: ProviderDefinition; readonly server: FakeProviderServer } {
  return { definition, server: new FakeProviderServer({ definition, client: FAKE_GMAIL_CLIENT }) };
}

/** The form a gateway posts for a token or revocation request (connectors rule 106), with the client and the redirect it adds itself. */
function tokenGrant(role: unknown, json: Readonly<Record<string, unknown>>): Readonly<Record<string, string>> {
  if (role === "oauth_revoke") {
    const hint = json.hint === "refresh_token" || json.hint === "access_token" ? { hint: json.hint } : {};
    return { grant: "revoke", token: String(json.token), ...hint };
  }
  if (json.grant === "refresh_token") {
    return { grant: "refresh_token", refresh: String(json.refresh_token) };
  }
  return { grant: "authorization_code", code: String(json.code), verifier: String(json.code_verifier), callback: CALLBACK };
}

/** The test's gateway (the home spec, rules 26 to 32): what it was asked, by role, with the authority each came under. */
class TestGateway {
  readonly google: ReadonlyMap<string, { readonly definition: ProviderDefinition; readonly server: FakeProviderServer }> = new Map([
    ["gmail", googleOf(GMAIL)],
    ["google-calendar", googleOf(GOOGLE_CALENDAR_CONNECTOR.native as ProviderDefinition)],
  ]);
  /** The Composio accounts the test's Composio holds for the relay's user, by id. */
  readonly accounts = new Map<string, { readonly status: string }>();
  readonly deleted: { readonly account: string; readonly revoke: boolean }[] = [];
  /** The codes the relay handed the runtime and not yet exchanged, and the refresh tokens an answer of this gateway issued. */
  readonly #delivered = new Set<string>();
  readonly #issued = new Set<string>();
  readonly #home: Home;
  #next = 1;

  constructor(home: Home) {
    this.#home = home;
  }

  /** The relay's callback found the flow's nonce: the code goes to the runtime as `connect_code`, good for one exchange. */
  deliver(nonce: unknown, code: string): void {
    this.#delivered.add(code);
    this.#home.relay.send({ type: "connect_code", nonce, code });
  }

  server(provider: string): FakeProviderServer {
    const found = this.google.get(provider);
    if (found === undefined) {
      throw new Error(`no fake for ${provider}`);
    }
    return found.server;
  }

  /** The relay's answer to a request, made after the hold as the relay would make it. */
  answer(request: Frame, body: Uint8Array): GatewayAnswer {
    const answer: { status: number; body: Uint8Array; error?: string; detail?: string } = { status: 200, body: new Uint8Array() };
    const json = JSON.parse(new TextDecoder().decode(body) || "{}") as Record<string, unknown>;
    const hold = Promise.resolve(this.#answer(request, json)).then((made) => {
      Object.assign(answer, made);
    });
    return Object.assign(answer, { hold }) as GatewayAnswer;
  }

  #answer(request: Frame, json: Record<string, unknown>): Promise<Answered> | Answered {
    const channel = typeof (request.authority as Record<string, unknown>).channel === "number";
    switch (request.role) {
      case "oauth_token":
      case "oauth_revoke":
        return this.#oauth(request, json, channel);
      case "composio_link":
        return this.#link(json, channel);
      case "composio_accounts":
        return this.#accounts(json);
      case "composio_proxy":
        return this.#proxy(json);
      case "composio_delete":
        return this.#delete(json, channel);
      default:
        return reply({ vectors: [] });
    }
  }

  /** As the gateway does: a code's exchange and a revocation for a person connected alone, the client's secret and redirect its own. */
  async #oauth(request: Frame, json: Record<string, unknown>, channel: boolean): Promise<Answered> {
    if (!channel && (request.role === "oauth_revoke" || json.grant !== "refresh_token")) {
      return { error: "authority_refused", detail: "wrong_role" };
    }
    const found = this.google.get(String((request.params as Record<string, unknown>).provider));
    if (found === undefined) {
      return { error: "invalid_body" };
    }
    const fetch = async (url: string, init: { readonly method: "POST"; readonly headers: Readonly<Record<string, string>>; readonly body: string }) => {
      const answered = await found.server.fetch(url, init);
      return { status: answered.status, text: () => answered.text() };
    };
    if (request.role === "oauth_token" && json.grant !== "refresh_token" && !this.#delivered.delete(String(json.code))) {
      return { error: "unknown_state" };
    }
    if (request.role === "oauth_token" && json.grant === "refresh_token" && !this.#issued.has(String(json.refresh_token))) {
      return { error: "account_not_yours" };
    }
    const call = { definition: found.definition, client: FAKE_GMAIL_CLIENT, fetch, now: Date.now, ...tokenGrant(request.role, json) };
    const answered = await providerTokenCall(call as unknown as Parameters<typeof providerTokenCall>[0]);
    const refresh = answered.status === 200 ? (JSON.parse(answered.text) as { refresh_token?: unknown }).refresh_token : undefined;
    if (typeof refresh === "string") {
      this.#issued.add(refresh);
    }
    return { status: answered.status, body: encoder.encode(answered.text) };
  }

  #link(json: Record<string, unknown>, channel: boolean): Answered {
    const registered = this.#home.relay.of("connect_register").some((frame) => frame.nonce === json.nonce);
    if (!(channel && registered)) {
      return { error: registered ? "authority_refused" : "unknown_state" };
    }
    const account = `ca_home${this.#next++}`;
    this.accounts.set(account, { status: "INITIATED" });
    return reply({ account, url: `https://connect.composio.dev/link/lk_${account}`, expires: Date.now() + 600_000, user: RELAY_USER, auth: OUTLOOK_AUTH });
  }

  #accounts(json: Record<string, unknown>): Answered {
    const wanted = Array.isArray(json.accounts) ? (json.accounts as string[]) : [...this.accounts.keys()];
    const listed = wanted.flatMap((id) => {
      const held = this.accounts.get(id);
      return held === undefined ? [] : [{ id, status: held.status, toolkit: "outlook", auth: OUTLOOK_AUTH, disabled: false, config_disabled: false }];
    });
    return reply({ accounts: listed });
  }

  #proxy(json: Record<string, unknown>): Answered {
    if (json.url !== "https://graph.microsoft.com/v1.0/me" || this.accounts.get(String(json.account))?.status !== "ACTIVE") {
      return { error: "account_not_yours" };
    }
    const text = JSON.stringify({ id: "outlook-subject", userPrincipalName: "ana@example.com" });
    return reply({ status: 200, headers: { "content-type": "application/json" }, text });
  }

  #delete(json: Record<string, unknown>, channel: boolean): Answered {
    if (!channel) {
      return { error: "authority_refused", detail: "wrong_role" };
    }
    this.deleted.push({ account: String(json.account), revoke: json.revoke === true });
    this.accounts.delete(String(json.account));
    return reply({ deleted: "deleted" });
  }
}

/** A phone with a channel open, a session and a sub-intent naming `connectors`, as the app sends one before it connects an account. */
async function phoneWithConnectors(home: Home): Promise<Phone> {
  const phone = await Phone.open(home.world, home.relay);
  const activation = await phone.connect();
  phone.say({ type: "session", ...home.world.session(activation, { sub: ["connectors"] }) });
  return phone;
}

function resultOf(phone: Phone, connectId: string): Frame | undefined {
  return phone.inner.find((frame) => frame.type === "account_result" && frame.connectId === connectId);
}

async function resultFor(phone: Phone, connectId: string, ms = 20_000): Promise<Frame> {
  await until(() => resultOf(phone, connectId) !== undefined, ms, `the result of ${connectId}`);
  const result = resultOf(phone, connectId) as Frame;
  if (typeof result.connection === "string") {
    connections.set(connectId, result.connection);
  }
  return result;
}

async function consentFor(phone: Phone, connectId: string): Promise<string> {
  await until(() => phone.inner.some((frame) => frame.type === "account_consent" && frame.connectId === connectId), 15_000, `the consent of ${connectId}`);
  return String(phone.inner.find((frame) => frame.type === "account_consent" && frame.connectId === connectId)?.url);
}

/** The nonce of a consent URL's `state`, which must begin with the relay's route; the nonce must be registered with the relay already. */
function registeredNonce(home: Home, state: string): string {
  expect(state.startsWith(`${ROUTE}.`)).toBe(true);
  const nonce = state.slice(ROUTE.length + 1);
  expect(home.relay.of("connect_register").find((frame) => frame.nonce === nonce)).toMatchObject({ kind: "web", lapses: expect.any(Number) });
  return nonce;
}

describe("connecting accounts at home", () => {
  const root = testRoot();
  let home: Home;
  let gateway: TestGateway;

  beforeAll(async () => {
    // A longer idle tail than the other files', so the keys stay while the tunnel drops and comes back in the waiting test.
    home = await startHome(root, buildOnce(root), 60_000, SETTINGS);
    gateway = new TestGateway(home);
    home.relay.answer = (request, body) => gateway.answer(request, body);
  }, 60_000);

  afterAll(async () => {
    await home.stop();
    rmSync(root, { recursive: true, force: true });
  });

  it("offers each connector as a Sylo in the cloud does, from the build's settings: Google natively with its client's id, Outlook through Composio", async () => {
    const phone = await Phone.open(home.world, home.relay);
    await phone.connect();
    const listed = await phone.next("connectors");
    const byId = new Map((listed.connectors as Record<string, unknown>[]).map((entry) => [entry.id, entry]));
    expect(byId.get("gmail")).toMatchObject({ offered: true, backend: "native", levels: ["read", "draft", "act"] });
    expect(byId.get("google-calendar")).toMatchObject({ offered: true, backend: "native" });
    expect(byId.get("outlook")).toMatchObject({ offered: true, backend: "composio", levels: ["read"] });
    expect(byId.get("notion")).toMatchObject({ offered: false });
    phone.close();
  }, 40_000);

  it("connects Gmail and Calendar: the nonce registered first, the code through the relay, the exchange through the gateway with no secret", async () => {
    const phone = await phoneWithConnectors(home);
    for (const [provider, email] of [
      ["gmail", "ana@example.com"],
      ["google-calendar", "ana.calendar@example.com"],
    ] as const) {
      const connectId = `c-${provider}`;
      phone.say({ type: "connect_account", connectId, provider, level: "read", return: "web" });
      const url = new URL(await consentFor(phone, connectId));
      expect(url.searchParams.get("redirect_uri")).toBe(CALLBACK);
      expect(url.searchParams.get("client_id")).toBe(FAKE_GMAIL_CLIENT.clientId);
      const nonce = registeredNonce(home, url.searchParams.get("state") ?? "");
      const server = gateway.server(provider);
      const { query } = await server.consent(url.href, { kind: "allow", email, subject: `${provider}-subject` });
      const code = new URLSearchParams(query).get("code") ?? "";
      // The relay's callback found the registered nonce and hands the code on; the runtime acknowledges it once taken.
      const acks = home.relay.of("connect_ack").length;
      gateway.deliver(nonce, code);
      expect(await resultFor(phone, connectId)).toMatchObject({ outcome: "connected", level: "read" });
      expect(home.relay.of("connect_ack").length).toBe(acks + 1);
      const exchange = home.relay.gateway.find(
        (call) => call.request.role === "oauth_token" && (call.request.params as { provider?: string }).provider === provider,
      );
      expect(exchange?.request).toMatchObject({ role: "oauth_token", category: "connectors", authority: { channel: phone.number } });
      const sent = JSON.parse(new TextDecoder().decode(exchange?.body)) as Record<string, unknown>;
      // The grant alone: the client's id, its secret and the redirect are the gateway's to add (connectors rule 106).
      expect(Object.keys(sent).sort()).toEqual(["code", "code_verifier", "grant"]);
      expect(sent).toMatchObject({ grant: "authorization_code", code });
      expect(server.authentications.length).toBe(1);
    }
    // The runtime's logs hold no token, code or verifier.
    const lines = JSON.stringify(home.logs());
    for (const { server } of gateway.google.values()) {
      for (const token of server.issued) {
        expect(lines.includes(token)).toBe(false);
      }
    }
    phone.close();
  }, 90_000);

  it("connects Outlook through Composio under the relay's user and the Connect Link's auth config, its identity read through the proxy", async () => {
    const phone = await phoneWithConnectors(home);
    phone.say({ type: "connect_account", connectId: "c-outlook", provider: "outlook", level: "read", return: "native" });
    const url = await consentFor(phone, "c-outlook");
    expect(url).toMatch(/^https:\/\/connect\.composio\.dev\/link\/lk_/);
    const link = home.relay.gateway.find((call) => call.request.role === "composio_link");
    const asked = JSON.parse(new TextDecoder().decode(link?.body)) as Record<string, unknown>;
    // The runtime names the connector, the level and its registered nonce: never a user, an auth config or a callback (the home spec, rule 27).
    expect(Object.keys(asked).sort()).toEqual(["connector", "level", "nonce"]);
    expect(home.relay.of("connect_register").find((frame) => frame.nonce === asked.nonce)).toMatchObject({ kind: "native", connect: "c-outlook" });
    const account = [...gateway.accounts.keys()].at(-1) ?? "";
    gateway.accounts.set(account, { status: "ACTIVE" });
    home.relay.send({ type: "connect_code", nonce: asked.nonce, status: "success", account });
    expect(await resultFor(phone, "c-outlook")).toMatchObject({ outcome: "connected", level: "read" });
    const roles = home.relay.gateway.map((call) => call.request.role);
    expect(roles).toEqual(expect.arrayContaining(["composio_link", "composio_accounts", "composio_proxy"]));
    const identity = home.relay.gateway.find((call) => call.request.role === "composio_proxy");
    expect(JSON.parse(new TextDecoder().decode(identity?.body))).toMatchObject({ account, method: "GET", url: "https://graph.microsoft.com/v1.0/me" });
    phone.close();
  }, 60_000);

  it("removes accounts: Gmail's grant revoked through the gateway, Outlook's account deleted at Composio, both for the person connected", async () => {
    const phone = await phoneWithConnectors(home);
    const connected = home.relay.gateway.length;
    for (const connectId of ["c-gmail", "c-outlook"]) {
      const connection = connections.get(connectId) ?? "";
      phone.say({ type: "disconnect_account", connectId: `${connectId}-off`, connection });
      expect(await resultFor(phone, `${connectId}-off`)).toMatchObject({ outcome: "disconnected", connection });
    }
    const asked = home.relay.gateway.slice(connected);
    const revoke = asked.find((call) => call.request.role === "oauth_revoke");
    expect(revoke?.request).toMatchObject({ params: { provider: "gmail" }, authority: { channel: phone.number } });
    expect(gateway.server("gmail").revoked.length).toBe(1);
    expect(gateway.deleted).toEqual([{ account: expect.stringMatching(/^ca_home/), revoke: true }]);
    phone.close();
  }, 60_000);

  it("holds a code that comes with nobody connected, and exchanges it once a person connects again", async () => {
    const first = await phoneWithConnectors(home);
    first.say({ type: "connect_account", connectId: "c-later", provider: "google-calendar", level: "read", return: "web" });
    const url = new URL(await consentFor(first, "c-later"));
    const nonce = registeredNonce(home, url.searchParams.get("state") ?? "");
    const { query } = await gateway.server("google-calendar").consent(url.href, {
      kind: "allow",
      email: "ana.later@example.com",
      subject: "later-subject",
    });
    // The tunnel drops, which ends every channel and its tail: the keys stay through the idle tail, and nobody is connected.
    const hellos = home.relay.of("home_hello").length;
    home.relay.drop();
    await home.relay.next("home_hello", hellos);
    const exchanges = home.relay.gateway.filter((call) => call.request.role === "oauth_token").length;
    gateway.deliver(nonce, new URLSearchParams(query).get("code") ?? "");
    await until(() => home.logs().some((line) => line.event === "connect.waiting"), 10_000, "the code held for a person");
    expect(home.relay.gateway.filter((call) => call.request.role === "oauth_token").length).toBe(exchanges);
    const again = await phoneWithConnectors(home);
    await until(
      () => home.relay.gateway.filter((call) => call.request.role === "oauth_token").length > exchanges,
      20_000,
      "the exchange once the person is back",
    );
    expect(home.relay.gateway.filter((call) => call.request.role === "oauth_token").at(-1)?.request).toMatchObject({ authority: { channel: again.number } });
    expect(await resultFor(again, "c-later")).toMatchObject({ outcome: "connected" });
    again.close();
  }, 90_000);
});
