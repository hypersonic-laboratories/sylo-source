// The one door (the connectors spec, rule 131; invariant 1): a proposal connects nothing, only a device's `custom_connect` makes a record, and what a person
// is left with afterwards (tools, calls, removal) works from that record alone. Run in workerd, over the object's own storage.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { permissionsTool } from "@sylo/connectors/entry";
import { PERMISSIONS_ACTION_VERSION, permissionsActionFields } from "@sylo/connectors/permissions";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { connectCardBlock } from "@sylo/protocol/client/ui";
import { describe, expect, it } from "vitest";
import { syloStub } from "../../sylo.ts";
import { TestPerson } from "../../test-backend.ts";
import { harness, json, mcpServer, type Reply, type Seen } from "./testing.ts";

const ENDPOINT = "https://mcp.example.com/mcp";
const SOCKET = {} as WebSocket;
const TOOLS = [
  { name: "lookup", description: "Reads a page", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
  { name: "publish", description: "Publishes a page", inputSchema: { type: "object" } },
];

function server(call?: (seen: Seen) => string) {
  return mcpServer({ tools: TOOLS, ...(call === undefined ? {} : { call }) });
}

const kinds = (sent: readonly ServerFrame[], type: string): ServerFrame[] => sent.filter((frame) => frame.type === type);
let people = 0;
const person = (): string => `custom-door-${people++}-${crypto.randomUUID()}`;

describe("adding a server with no sign-in", () => {
  it("proposes without connecting, and connects only on a device's tap, then lists, calls and removes", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const Run = new AbortController().signal;
      const h = harness(
        state.storage,
        server((seen) => `ran ${JSON.parse(seen.body ?? "{}").params?.name}`),
      );
      const port = h.custom.port();

      const proposed = await port.propose({ url: ENDPOINT, by: "sylo", source: "https://docs.example.com/mcp" }, Run);
      expect(proposed).toMatchObject({
        ok: true,
        proposal: { title: "Demo server", endpointHost: "mcp.example.com", tools: 2, toolNames: ["lookup", "publish"] },
      });
      // The proposal is all a command can make: no record, no write to the backend, no account result.
      expect(h.records.connections()).toEqual([]);
      expect(h.changes).toEqual([]);
      expect(kinds(h.sent, "account_result")).toEqual([]);
      const card = kinds(h.sent, "custom_proposed")[0];
      expect(card).toMatchObject({ type: "custom_proposed", by: "sylo", kind: "remote", runs: "sylo", endpointHost: "mcp.example.com" });
      expect(card).not.toHaveProperty("probeId");
      const proposalId = proposed.ok ? proposed.proposal.proposalId : "";
      // A card is named by its proposal, and a card's name is lower case letters, digits and hyphens (a name the Connect card grammar takes).
      expect(connectCardBlock([`add-${proposalId}`])).toContain(`add-${proposalId}`);

      await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c1", return: "web", proposalId });
      expect(kinds(h.sent, "account_result")).toMatchObject([{ outcome: "connected", level: "act" }]);
      const [account] = h.records.connections();
      expect(account).toMatchObject({ server: "x-demo-server", title: "Demo server", auth: { kind: "none" }, added: { by: "sylo" } });
      // A new connection is written at `act` (read and act); the person may lower it afterwards.
      expect(account?.level).toBe("act");
      expect(h.records.snapshots()[0]?.record.tools.map((tool) => [tool.tool, tool.class])).toEqual([
        ["lookup", "read"],
        ["publish", "act"],
      ]);
      // Both records reached the backend, sealed: no host and no tool name in what it was given.
      expect(h.changes).toHaveLength(2);
      for (const change of h.changes) {
        expect(change).not.toContain("example.com");
        expect(change).not.toContain("lookup");
      }

      // A proposal is taken once: the same tap again connects nothing more.
      await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c2", return: "web", proposalId });
      expect(h.records.connections()).toHaveLength(1);
      expect(kinds(h.sent, "account_result").at(-1)).toMatchObject({ outcome: "failed", code: "not_found" });

      expect(port.servers()).toMatchObject([{ server: "x-demo-server", host: "mcp.example.com", tools: 2 }]);
      expect(await port.search("page", false, Run)).toMatchObject({
        ok: true,
        tools: [
          { name: "x-demo-server.lookup", class: "read" },
          { name: "x-demo-server.publish", class: "act" },
        ],
      });
      expect(await port.help("x-demo-server.publish", Run)).toMatchObject({ ok: true, class: "act", description: "Publishes a page" });
      expect(await port.call("x-demo-server.lookup", { q: "a" }, Run)).toEqual({ ok: true, text: "ran lookup", truncated: false });
      // A name outside the snapshot is refused and nothing is sent.
      const before = h.seen.length;
      expect(await port.call("x-demo-server.drop_tables", {}, Run)).toEqual({ ok: false, code: "internal_error" });
      expect(h.seen).toHaveLength(before);

      expect(await port.remove("x-demo-server", Run)).toEqual({ ok: true });
      expect(h.records.connections()).toEqual([]);
      expect(h.records.snapshots()).toEqual([]);
    });
  });

  it("adding an endpoint with no sign-in that is already connected refreshes that connection: a server with no sign-in has one account", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const Run = new AbortController().signal;
      const h = harness(state.storage, server());
      const port = h.custom.port();
      const first = await port.propose({ url: ENDPOINT, by: "person" }, Run);
      await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c1", return: "web", proposalId: first.ok ? first.proposal.proposalId : "" });
      const [before] = h.records.connections();
      await h.records.put("custom", before?.connection ?? "", { ...(before as NonNullable<typeof before>), level: "read", generation: 2 }, {} as never);
      const again = await port.propose({ url: ENDPOINT, by: "sylo" }, Run);
      await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c2", return: "web", proposalId: again.ok ? again.proposal.proposalId : "" });
      expect(h.records.connections()).toHaveLength(1);
      expect(h.records.snapshots()).toHaveLength(1);
      // The held connection keeps its id, its label and the level the person chose.
      expect(h.records.connections()[0]).toMatchObject({ connection: before?.connection, label: "Demo server", level: "read", generation: 2 });
      expect(kinds(h.sent, "account_result").at(-1)).toMatchObject({ outcome: "connected", connection: before?.connection });
      expect(await port.remove("x-demo-server", Run)).toEqual({ ok: true });
      expect(h.records.connections()).toEqual([]);
    });
  });

  it("a long title's cut never leaves a server name ending in a hyphen", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const Run = new AbortController().signal;
      const h = harness(state.storage, mcpServer({ tools: TOOLS, title: `${"a".repeat(26)} bcd` }));
      const proposed = await h.custom.port().propose({ url: ENDPOINT, by: "person" }, Run);
      await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c1", return: "web", proposalId: proposed.ok ? proposed.proposal.proposalId : "" });
      expect(h.records.connections()[0]?.server).toBe(`x-${"a".repeat(26)}`);
    });
  });

  it("refuses an act tool on a connection the person left at read", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const Run = new AbortController().signal;
      const h = harness(state.storage, server());
      const port = h.custom.port();
      const proposed = await port.propose({ url: ENDPOINT, by: "person" }, Run);
      await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c1", return: "web", proposalId: proposed.ok ? proposed.proposal.proposalId : "" });
      const [account] = h.records.connections();
      await h.records.put("custom", account?.connection ?? "", { ...(account as NonNullable<typeof account>), level: "read", generation: 2 }, {} as never);
      expect(await port.call("x-demo-server.publish", {}, Run)).toEqual({ ok: false, code: "not_allowed" });
      expect(await port.call("x-demo-server.lookup", {}, Run)).toMatchObject({ ok: true });
    });
  });

  it("lowers a connection to read through connector_permissions, and raising it again needs an approval", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const run = new AbortController().signal;
      const h = harness(state.storage, server());
      const proposed = await h.custom.port().propose({ url: ENDPOINT, by: "person" }, run);
      await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c1", return: "web", proposalId: proposed.ok ? proposed.proposal.proposalId : "" });
      const connection = h.records.connections()[0]?.connection ?? "";
      await h.custom.setLevel({ type: "connector_permissions", requestId: "r1", connection, allow: ["read"], from: 0 });
      expect(h.sent.at(-1)).toMatchObject({ type: "permissions_result", requestId: "r1", outcome: "changed", allow: ["read"] });
      expect(h.records.connections()[0]?.level).toBe("read");
      await h.custom.setLevel({ type: "connector_permissions", requestId: "r2", connection, allow: ["read", "act"], from: 1 });
      expect(h.sent.at(-1)).toMatchObject({ type: "permissions_result", requestId: "r2", outcome: "failed", code: "approval_required" });
      expect(h.records.connections()[0]?.level).toBe("read");
    });
  });

  it("raises a connection back to act only with a device's approval of this change", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const run = new AbortController().signal;
      const text = (bytes: Uint8Array): string => encodeBase64url(bytes);
      const raises = {
        decodeAction: (bytes: Uint8Array) => ({ ok: true as const, object: JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown> }),
        verify: async ({ approval }: { approval: Uint8Array }) =>
          new TextDecoder().decode(approval) === "signed" ? { ok: true as const } : { ok: false as const, code: "bad_signature" },
      };
      const h = harness(state.storage, server(), { raises });
      const proposed = await h.custom.port().propose({ url: ENDPOINT, by: "person" }, run);
      await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c1", return: "web", proposalId: proposed.ok ? proposed.proposal.proposalId : "" });
      const connection = h.records.connections()[0]?.connection ?? "";
      await h.custom.setLevel({ type: "connector_permissions", requestId: "r1", connection, allow: ["read"], from: 1 });
      const lowered = h.records.connections()[0];
      const from = lowered?.generation ?? 0;
      const action = (requestId: string, wanted: readonly ("read" | "act")[]): string =>
        text(
          new TextEncoder().encode(
            JSON.stringify({
              kind: "app",
              connection,
              run: requestId,
              app: "x-demo-server",
              tool: permissionsTool("x-demo-server"),
              version: PERMISSIONS_ACTION_VERSION,
              fields: permissionsActionFields(["read", "act"], wanted, from, (cls) => cls),
            }),
          ),
        );
      const ask = (requestId: string, approval: string | undefined, wanted: readonly ("read" | "act")[] = ["read", "act"]) =>
        h.custom.setLevel({
          type: "connector_permissions",
          requestId,
          connection,
          allow: [...wanted],
          from,
          ...(approval === undefined ? {} : { action: action(requestId, wanted), approval: text(new TextEncoder().encode(approval)) }),
        });
      await ask("r2", undefined);
      expect(h.sent.at(-1)).toMatchObject({ outcome: "failed", code: "approval_required" });
      await ask("r3", "forged");
      expect(h.sent.at(-1)).toMatchObject({ outcome: "failed", code: "bad_signature" });
      // An approval of another change's action (it allows read only) is not this change's.
      await h.custom.setLevel({
        type: "connector_permissions",
        requestId: "r4",
        connection,
        allow: ["read", "act"],
        from,
        action: action("r4", ["read"]),
        approval: text(new TextEncoder().encode("signed")),
      });
      expect(h.sent.at(-1)).toMatchObject({ outcome: "failed", code: "wrong_action" });
      expect(h.records.connections()[0]?.level).toBe("read");
      await ask("r5", "signed");
      expect(h.sent.at(-1)).toMatchObject({ type: "permissions_result", requestId: "r5", outcome: "changed", allow: ["read", "act"] });
      expect(h.records.connections()[0]?.level).toBe("act");
    });
  });

  it("raises back to act only on an approval the real chain verifies for this change", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const run = new AbortController().signal;
      const who = new TestPerson();
      const fail = (code: string): never => {
        throw new Error(code);
      };
      // The crypto core's own decoder and the pinned chain's verifier, as the object wires them: nothing is faked.
      const raises = {
        decodeAction: (bytes: Uint8Array) => {
          const decoded = who.crypto.decodeObject("action", bytes);
          return decoded.ok ? { ok: true as const, object: decoded.object } : { ok: false as const, code: decoded.code };
        },
        verify: async (input: { approval: Uint8Array; action: Uint8Array; connection: string; run: string }) => {
          const verified = who.chain.verifyApproval({ ...input, kind: "app", now: Date.now(), used: 0, since: null });
          return verified.ok ? { ok: true as const } : { ok: false as const, code: verified.code };
        },
      };
      const h = harness(state.storage, server(), { raises });
      const proposed = await h.custom.port().propose({ url: ENDPOINT, by: "person" }, run);
      await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c1", return: "web", proposalId: proposed.ok ? proposed.proposal.proposalId : "" });
      const connection = h.records.connections()[0]?.connection ?? "";
      await h.custom.setLevel({ type: "connector_permissions", requestId: "r1", connection, allow: ["read"], from: 1 });
      const from = h.records.connections()[0]?.generation ?? 0;
      const signed = (requestId: string, wanted: readonly ("read" | "act")[], approvedWanted = wanted) => {
        const encode = (classes: readonly ("read" | "act")[]) => {
          const made = who.crypto.encodeObject("action", {
            kind: "app",
            account: who.account,
            run: requestId,
            idem: new Uint8Array(16).fill(7),
            connection,
            app: "x-demo-server",
            tool: permissionsTool("x-demo-server"),
            version: PERMISSIONS_ACTION_VERSION,
            fields: permissionsActionFields(["read", "act"], classes, from, (cls) => cls),
          });
          return made.ok ? made.bytes : fail(made.code);
        };
        const action = encode(wanted);
        return { action: encodeBase64url(action), approval: who.approval(encodeBase64url(encode(approvedWanted))) };
      };
      const ask = (requestId: string, proof: { action: string; approval: string }) =>
        h.custom.setLevel({ type: "connector_permissions", requestId, connection, allow: ["read", "act"], from, ...proof });
      // An approval signed for another action (one that allows read only) fails the real check, and the level stays read.
      await ask("r2", signed("r2", ["read", "act"], ["read"]));

      expect(h.sent.at(-1)).toMatchObject({ outcome: "failed", code: "wrong_action" });
      expect(h.records.connections()[0]?.level).toBe("read");
      await ask("r3", signed("r3", ["read", "act"]));
      expect(h.sent.at(-1)).toMatchObject({ type: "permissions_result", requestId: "r3", outcome: "changed", allow: ["read", "act"] });
      expect(h.records.connections()[0]?.level).toBe("act");
    });
  });

  it("refuses a source that is not an https page before it spends a proposal or fetches anything", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const h = harness(state.storage, server());
      for (const source of ["not a url", "http://docs.example.com/mcp"]) {
        const refused = await h.custom.port().propose({ url: ENDPOINT, by: "sylo", source }, new AbortController().signal);
        expect(refused).toEqual({ ok: false, code: "invalid_flag_value" });
      }
      expect(h.seen).toEqual([]);
    });
  });

  it("answers a probe of an address it will not talk to with a code and fetches nothing", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const h = harness(state.storage, server());
      for (const url of ["http://mcp.example.com/mcp", "https://127.0.0.1/mcp", "https://localhost/mcp", "https://10.0.0.1/", "https://sylo.im/mcp"]) {
        await h.custom.probe(SOCKET, { type: "custom_probe", probeId: "p1", url });
      }
      expect(h.seen).toEqual([]);
      expect(kinds(h.sent, "custom_proposed")).toHaveLength(5);
      for (const frame of kinds(h.sent, "custom_proposed")) {
        expect(frame).toEqual({ type: "custom_proposed", probeId: "p1", code: "invalid_flag_value" });
      }
    });
  });

  it("is a failure `not_mcp` for an address that is not an MCP server, keeping nothing", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const h = harness(state.storage, () => json(200, "<html>hello</html>"));
      await h.custom.probe(SOCKET, { type: "custom_probe", probeId: "p2", url: ENDPOINT });
      expect(kinds(h.sent, "custom_proposed")).toEqual([{ type: "custom_proposed", probeId: "p2", code: "not_mcp" }]);
      expect(h.store.peekProposal("anything", 0)).toBeUndefined();
    });
  });
});

describe("where it is not offered", () => {
  it("answers `not_available` to a probe and a tap, makes no request and writes nothing", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const Run = new AbortController().signal;
      const h = harness(state.storage, server(), { offered: false });
      expect(await h.custom.port().propose({ url: ENDPOINT, by: "person" }, Run)).toEqual({ ok: false, code: "not_available" });
      await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c1", return: "web", server: "x-demo-server" });
      expect(h.sent).toEqual([{ type: "account_result", connectId: "c1", outcome: "failed", code: "not_available" }]);
      expect(h.seen).toEqual([]);
      expect(h.changes).toEqual([]);
    });
  });
});

describe("proposals", () => {
  it("are not counted: eight in a row are taken", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const Run = new AbortController().signal;
      const h = harness(state.storage, server());
      for (let n = 0; n < 8; n++) {
        expect((await h.custom.port().propose({ url: ENDPOINT, by: "person" }, Run)).ok, `proposal ${n}`).toBe(true);
      }
    });
  });
});

describe("what is logged", () => {
  it("holds ids, counts and codes: no host, no title, no tool name across a whole add and call", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const Run = new AbortController().signal;
      const h = harness(state.storage, server());
      const port = h.custom.port();
      const proposed = await port.propose({ url: ENDPOINT, by: "person" }, Run);
      await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c1", return: "web", proposalId: proposed.ok ? proposed.proposal.proposalId : "" });
      await port.call("x-demo-server.lookup", {}, Run);
      expect(h.logs.length).toBeGreaterThan(0);
      for (const line of h.logs) {
        expect(line).not.toMatch(/example\.com|Demo|lookup|publish/);
      }
    });
  });
});

describe("a tool the server no longer has", () => {
  it("reads the server's tools again when a call to a listed tool fails, so the next ask sees what is left, and not more than once in ten minutes", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const Run = new AbortController().signal;
      let tools: readonly unknown[] = TOOLS;
      let listed = 0;
      const base = (seen: Seen): Reply | undefined => mcpServer({ tools })(seen);
      const route = (seen: Seen): Reply | undefined => {
        const method = seen.body === undefined ? undefined : (JSON.parse(seen.body) as { method?: string; id?: number }).method;
        if (method === "tools/list") {
          listed += 1;
        }
        if (method === "tools/call") {
          const id = (JSON.parse(seen.body ?? "{}") as { id?: number }).id;
          return json(200, JSON.stringify({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: "Unknown tool: lookup" }] } }));
        }
        return base(seen);
      };
      let clock = 1_000_000;
      const h = harness(state.storage, route, { now: () => clock });
      const port = h.custom.port();
      const proposed = await port.propose({ url: ENDPOINT, by: "person" }, Run);
      await h.custom.connect(SOCKET, { type: "custom_connect", connectId: "c1", return: "web", proposalId: proposed.ok ? proposed.proposal.proposalId : "" });
      expect(await port.help("x-demo-server.lookup", Run)).toMatchObject({ ok: true });
      tools = [TOOLS[1]];
      const before = listed;
      expect(await port.call("x-demo-server.lookup", {}, Run)).toMatchObject({ ok: false });
      expect(listed).toBe(before + 1);
      // The snapshot moved: the tool is gone, and asking again sends nothing.
      expect(await port.help("x-demo-server.lookup", Run)).toEqual({ ok: false, code: "not_found" });
      // A second failure inside ten minutes does not read the list again.
      expect(await port.call("x-demo-server.publish", {}, Run)).toMatchObject({ ok: false });
      expect(listed).toBe(before + 1);
      clock += 11 * 60_000;
      await port.call("x-demo-server.publish", {}, Run);
      expect(listed).toBe(before + 2);
    });
  });
});

describe("a session intent that does not name connectors", () => {
  it("sends no record to the backend, which refuses them under it; the sub-intent that names connectors sends them", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const h = harness(state.storage, server());
      // a record the backend has not taken yet, as a connection written while no sub-intent was open leaves
      h.store.keep("held-1", "custom", 1, new Uint8Array([1, 2, 3]), true);
      const named = (...scopes: string[]) => ({ scopes: scopes.map((scope) => ({ scope })) }) as unknown as Parameters<typeof h.custom.intentOpened>[0];
      h.custom.intentOpened(named("conversation", "core"));
      await h.settled();
      expect(h.changes).toEqual([]);
      h.custom.intentOpened(named("connectors"));
      await h.settled();
      expect(h.changes).toHaveLength(1);
    });
  });
});

describe("another account of a server behind a sign-in", () => {
  const Auth = "https://auth.example.com";
  const encode = (value: unknown): string => encodeBase64url(new TextEncoder().encode(JSON.stringify(value)));
  /** A JWT as a token endpoint gives one: only its claims are read, never its signature, which here names the subject so a call can say whose token it carried. */
  const jwt = (claims: Record<string, unknown>): string => `${encode({ alg: "RS256", typ: "JWT" })}.${encode(claims)}.sig-${String(claims.sub)}`;

  /** An OAuth server whose token endpoint answers each exchange with the next answer queued, and whose MCP endpoint echoes the token it was called with. */
  function signInWorld() {
    const answers: Record<string, unknown>[] = [];
    const mcp = mcpServer({
      tools: TOOLS,
      auth: (seen) =>
        seen.headers.authorization?.startsWith("Bearer ") === true
          ? undefined
          : json(401, {}, { "www-authenticate": 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"' }),
      call: (seen) => `as ${seen.headers.authorization?.split(".").at(-1)}`,
    });
    const route = (seen: Seen): Reply | undefined => {
      if (seen.url.includes("oauth-protected-resource")) {
        return json(200, { resource: ENDPOINT, authorization_servers: [Auth], scopes_supported: ["mcp"] });
      }
      if (seen.url.startsWith(`${Auth}/.well-known/oauth-authorization-server`)) {
        return json(200, {
          issuer: Auth,
          authorization_endpoint: `${Auth}/authorize`,
          token_endpoint: `${Auth}/token`,
          registration_endpoint: `${Auth}/register`,
          code_challenge_methods_supported: ["S256"],
        });
      }
      if (seen.url === `${Auth}/register`) {
        return json(201, { client_id: "client-for-this-person", token_endpoint_auth_method: "none" });
      }
      if (seen.url === `${Auth}/token`) {
        return json(200, { token_type: "Bearer", expires_in: 3600, ...answers.shift() });
      }
      return seen.url.startsWith("https://mcp.example.com/") ? mcp(seen) : undefined;
    };
    return { route, answers };
  }

  /** A clock that moves on at every reading, so two sign-ins are never connected at the same moment and the order they were connected in is known. */
  const ticking = (): (() => number) => {
    let clock = 1_000_000;
    return () => (clock += 1);
  };
  type Harness = ReturnType<typeof harness>;
  let connects = 0;
  /** One tap (on a proposal, or on "connect another account" of a server), the consent page, the callback and the exchange with `answer`. */
  async function signIn(
    h: Harness,
    answers: Record<string, unknown>[],
    tap: { readonly proposalId: string } | { readonly server: string },
    answer: Record<string, unknown>,
  ) {
    answers.push(answer);
    const connectId = `c${connects++}`;
    await h.custom.connect(SOCKET, { type: "custom_connect", connectId, return: "web", ...tap });
    const consent = h.sent.filter((frame) => frame.type === "custom_consent").at(-1);
    const nonce = (new URL(consent?.type === "custom_consent" ? consent.url : "https://x.example").searchParams.get("state") ?? "").split(".")[1] ?? "";
    expect(h.custom.callback({ nonce, code: "the-code", iss: Auth })).toMatchObject({ ok: true });
    await h.settled();
    expect(h.sent.at(-1)).toMatchObject({ type: "account_result", connectId, outcome: "connected" });
  }

  async function first(h: Harness, answers: Record<string, unknown>[], answer: Record<string, unknown>) {
    const proposed = await h.custom.port().propose({ url: ENDPOINT, by: "person" }, new AbortController().signal);
    await signIn(h, answers, { proposalId: proposed.ok ? proposed.proposal.proposalId : "" }, answer);
  }

  const Alice = jwt({ sub: "user-alice", email: "alice@example.com" });
  const Bob = jwt({ sub: "user-bob", email: "bob@example.com" });
  const byLabel = (h: Harness) => Object.fromEntries(h.records.connections().map((record) => [record.label, record]));

  it("adds a second account as a record of its own, named by its email, and leaves the first account's token alone", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const run = new AbortController().signal;
      const { route, answers } = signInWorld();
      const h = harness(state.storage, route, { now: ticking() });
      await first(h, answers, { access_token: Alice, refresh_token: "refresh-alice" });
      const [alice] = h.records.connections();
      await signIn(h, answers, { server: "x-mcp-example-com" }, { access_token: Bob, refresh_token: "refresh-bob" });

      expect(h.records.connections()).toHaveLength(2);
      const { "alice@example.com": a, "bob@example.com": b } = byLabel(h);
      expect(a).toEqual(alice);
      expect(a).toMatchObject({ access: Alice, refresh: "refresh-alice", ext: { subject: "user-alice" } });
      expect(b).toMatchObject({ server: "x-mcp-example-com", access: Bob, refresh: "refresh-bob", ext: { subject: "user-bob" } });
      expect(b?.connection).not.toBe(a?.connection);
      // One server, one tool snapshot; the listing names both accounts.
      expect(h.records.snapshots()).toHaveLength(1);
      expect(
        h.custom
          .port()
          .servers()[0]
          ?.accounts.map((account) => account.label),
      ).toEqual(["alice@example.com", "bob@example.com"]);
      // A call through the account named goes with that account's token; with none named, the first account's.
      expect(await h.custom.port().call("x-mcp-example-com.lookup", {}, run, b?.connection)).toMatchObject({ ok: true, text: "as sig-user-bob" });
      expect(await h.custom.port().call("x-mcp-example-com.lookup", {}, run)).toMatchObject({ ok: true, text: "as sig-user-alice" });
      expect(await h.custom.port().call("x-mcp-example-com.lookup", {}, run, "not-a-connection-0000a")).toEqual({ ok: false, code: "not_found" });
    });
  });

  it("names two accounts that share a label as the apps do, #1 and #2 in the order they were connected", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const { route, answers } = signInWorld();
      const h = harness(state.storage, route, { now: ticking() });
      // An opaque access token, and the ID token gives the subject but no name.
      await first(h, answers, { access_token: "opaque-one", id_token: jwt({ sub: "one" }) });
      await signIn(h, answers, { server: "x-mcp-example-com" }, { access_token: "opaque-two", id_token: jwt({ sub: "two" }) });
      // A server behind a sign-in tells no title before it, so its host is the title and the label.
      expect(h.records.connections().map((record) => record.label)).toEqual(["mcp.example.com", "mcp.example.com"]);
      const accounts = h.custom.port().servers()[0]?.accounts ?? [];
      const subjects = new Map(h.records.connections().map((record) => [record.connection, record.ext?.subject]));
      expect(accounts.map((account) => [account.label, subjects.get(account.connection)])).toEqual(
        expect.arrayContaining([
          ["mcp.example.com #1", "one"],
          ["mcp.example.com #2", "two"],
        ]),
      );
    });
  });

  it("the same account signing in again replaces its own record, keeping its id, level and the time it was first connected", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      let clock = 1_000_000;
      const { route, answers } = signInWorld();
      const h = harness(state.storage, route, { now: () => clock });
      await first(h, answers, { access_token: Alice });
      const [before] = h.records.connections();
      await h.records.put("custom", before?.connection ?? "", { ...(before as NonNullable<typeof before>), level: "read", generation: 2 }, {} as never);
      clock += 60_000;
      const again = jwt({ sub: "user-alice", email: "alice@example.com", jti: "second" });
      await signIn(h, answers, { server: "x-mcp-example-com" }, { access_token: again });
      expect(h.records.connections()).toHaveLength(1);
      expect(h.records.connections()[0]).toMatchObject({
        connection: before?.connection,
        level: "read",
        connectedAt: before?.connectedAt,
        access: again,
        ext: { subject: "user-alice" },
      });
    });
  });

  it("removing or disconnecting one account leaves the other and the server's tools", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const run = new AbortController().signal;
      const { route, answers } = signInWorld();
      const h = harness(state.storage, route, { now: ticking() });
      await first(h, answers, { access_token: Alice });
      await signIn(h, answers, { server: "x-mcp-example-com" }, { access_token: Bob });
      const { "alice@example.com": a, "bob@example.com": b } = byLabel(h);

      expect(await h.custom.port().remove("x-mcp-example-com", run, b?.connection)).toEqual({ ok: true });
      expect(h.records.connections()).toEqual([a]);
      expect(h.records.snapshots()).toHaveLength(1);
      expect(await h.custom.port().remove("x-mcp-example-com", run, b?.connection)).toEqual({ ok: false, code: "not_found" });

      await signIn(h, answers, { server: "x-mcp-example-com" }, { access_token: Bob });
      const bob = byLabel(h)["bob@example.com"];
      await h.custom.disconnect({ connectId: "d1", connection: bob?.connection ?? "" });
      expect(h.sent.at(-1)).toMatchObject({ outcome: "disconnected", connection: bob?.connection });
      expect(h.records.connections()).toEqual([a]);
      expect(h.records.snapshots()).toHaveLength(1);
    });
  });

  it("a record written before records kept a subject is the first account: its own sign-in fills the subject, another account adds a record", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      const { route, answers } = signInWorld();
      const h = harness(state.storage, route, { now: ticking() });
      await first(h, answers, { access_token: Alice });
      const [made] = h.records.connections();
      const { ext: _ext, ...legacy } = made as NonNullable<typeof made>;
      await h.records.put("custom", legacy.connection, { ...legacy, label: "mcp.example.com", generation: 2 }, {} as never);
      expect(h.records.connections()[0]?.ext).toBeUndefined();

      await signIn(h, answers, { server: "x-mcp-example-com" }, { access_token: jwt({ sub: "user-alice", jti: "again" }) });
      expect(h.records.connections()).toHaveLength(1);
      expect(h.records.connections()[0]).toMatchObject({ connection: legacy.connection, ext: { subject: "user-alice" } });

      await signIn(h, answers, { server: "x-mcp-example-com" }, { access_token: Bob });
      expect(h.records.connections()).toHaveLength(2);
      expect(byLabel(h)["bob@example.com"]?.ext).toEqual({ subject: "user-bob" });
    });
  });

  it("where nothing names the account, another account is a record of its own, a lapsed one is taken again, and adding the address again refreshes", async () => {
    await runInDurableObject(syloStub(env, person()), async (_instance, state) => {
      let clock = 1_000_000;
      const { route, answers } = signInWorld();
      const h = harness(state.storage, route, { now: () => clock });
      await first(h, answers, { access_token: "opaque-one" });
      clock += 1000;
      await signIn(h, answers, { server: "x-mcp-example-com" }, { access_token: "opaque-two" });
      expect(h.records.connections().map((record) => record.access)).toEqual(expect.arrayContaining(["opaque-one", "opaque-two"]));
      expect(h.records.connections()).toHaveLength(2);

      const lapsing = h.records.connections().find((record) => record.access === "opaque-two");
      const { access: _a, accessExpires: _e, refresh: _r, ...rest } = lapsing as NonNullable<typeof lapsing>;
      await h.records.put("custom", rest.connection, { ...rest, lapsed: true, generation: rest.generation + 1 }, {} as never);
      await signIn(h, answers, { server: "x-mcp-example-com" }, { access_token: "opaque-three" });
      expect(h.records.connections()).toHaveLength(2);
      expect(h.records.connections().find((record) => record.connection === rest.connection)).toMatchObject({ access: "opaque-three" });
      expect(h.records.connections().find((record) => record.connection === rest.connection)?.lapsed).toBeUndefined();

      await first(h, answers, { access_token: "opaque-four" });
      expect(h.records.connections()).toHaveLength(2);
      expect(h.records.connections().map((record) => record.access)).toEqual(expect.arrayContaining(["opaque-four", "opaque-three"]));
    });
  });
});
