// Getting a client at a custom authorization server (connectors spec, rule 122).
import { describe, expect, test } from "vitest";
import { chooseClient, registerClient } from "./register.ts";
import { fakeFetch, reply } from "./testing.ts";

const RUN = new AbortController().signal;
const OWN = ["sylo.im"];
const REGISTER = "https://auth.example.com/register";
const CALLBACK = "https://edge.example.net/connectors/callback";
const DOC = "https://edge.example.net/oauth/client.json";

describe("chooseClient", () => {
  test("the metadata document wins when the server takes one", () => {
    expect(chooseClient({ clientIdMetadata: true, registration: REGISTER }, DOC)).toEqual({ kind: "metadata", clientId: DOC });
  });
  test("else dynamic registration, else none", () => {
    expect(chooseClient({ clientIdMetadata: false, registration: REGISTER }, DOC)).toEqual({ kind: "dynamic", registration: REGISTER });
    expect(chooseClient({ clientIdMetadata: false }, DOC)).toEqual({ kind: "none" });
  });
  test("a document that is not https is not offered", () => {
    expect(chooseClient({ clientIdMetadata: true }, "http://edge.example.net/oauth/client.json")).toEqual({ kind: "none" });
  });
});

describe("registerClient", () => {
  test("posts a public client named Sylo with the callback and nothing of the person", async () => {
    const server = fakeFetch(() => reply(201, { client_id: "abc", token_endpoint_auth_method: "none" }));
    expect(await registerClient(REGISTER, CALLBACK, { fetch: server.fetch, own: OWN }, RUN)).toEqual({ ok: true, clientId: "abc" });
    expect(server.seen).toHaveLength(1);
    expect(JSON.parse(server.seen[0]?.body ?? "{}")).toEqual({
      client_name: "Sylo",
      redirect_uris: [CALLBACK],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    expect(server.seen[0]?.headers.authorization).toBeUndefined();
  });

  test("keeps the registration's address for removal only when it passes the origin check", async () => {
    const good = fakeFetch(() =>
      reply(201, { client_id: "abc", registration_client_uri: "https://auth.example.com/register/abc", registration_access_token: "rat-1" }),
    );
    expect(await registerClient(REGISTER, CALLBACK, { fetch: good.fetch, own: OWN }, RUN)).toEqual({
      ok: true,
      clientId: "abc",
      clientUri: "https://auth.example.com/register/abc",
      accessToken: "rat-1",
    });
    const bad = fakeFetch(() => reply(201, { client_id: "abc", registration_client_uri: "https://127.0.0.1/x" }));
    expect(await registerClient(REGISTER, CALLBACK, { fetch: bad.fetch, own: OWN }, RUN)).toEqual({ ok: true, clientId: "abc" });
  });

  test.for([
    ["a secret", reply(201, { client_id: "abc", client_secret: "s" })],
    ["another auth method", reply(201, { client_id: "abc", token_endpoint_auth_method: "client_secret_basic" })],
    ["no client id", reply(201, {})],
    ["a refusal", reply(400, { error: "invalid_redirect_uri" })],
    ["not JSON", reply(200, "<html>")],
  ] as const)("is registration_unavailable for %s", async ([, answer]) => {
    const server = fakeFetch(() => answer);
    expect(await registerClient(REGISTER, CALLBACK, { fetch: server.fetch, own: OWN }, RUN)).toEqual({ ok: false, code: "registration_unavailable" });
  });

  test("a server error is unavailable and an address that fails the origin check is never posted to", async () => {
    const down = fakeFetch(() => reply(503, {}));
    expect(await registerClient(REGISTER, CALLBACK, { fetch: down.fetch, own: OWN }, RUN)).toEqual({ ok: false, code: "unavailable" });
    const server = fakeFetch(() => reply(201, { client_id: "abc" }));
    expect(await registerClient("https://10.0.0.1/register", CALLBACK, { fetch: server.fetch, own: OWN }, RUN)).toEqual({
      ok: false,
      code: "registration_unavailable",
    });
    expect(server.seen).toEqual([]);
  });
});
