// The routes of a chat's object through the edge's own Worker: where chats are closed, what no chat's object is ever asked, what it is handed, and what is
// logged of all of it (docs/specs/chats/v1.md, rules 1, 3, 4, 5 and 37).
import { env } from "cloudflare:workers";
import { CHAT_PASS_HEADER, MAX_CHAT_BODY, MAX_CHAT_LOG_BODY, MAX_GROUP_BODY, MAX_GROUP_LOG_BODY } from "@sylo/protocol/chat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type EdgeEnv } from "../main.ts";
import { testBuild } from "../test-peers.ts";
import { atNoon, b64u, ChatPair, eventually, expectTaken, later, ownObject, random } from "./test-chat.ts";

const CHAT = `d.${"A".repeat(43)}`;
const edge = env as unknown as EdgeEnv;

/** Chats' objects that keep what they were asked, and answer `answer`. */
function spies(answer: () => Response | Promise<Response> = () => Response.json({})) {
  const asked: { readonly name: string; readonly request: Request }[] = [];
  const namespace = {
    idFromName: (name: string) => name,
    get: (name: string) => ({
      fetch: (handed: Request) => {
        asked.push({ name, request: handed });
        return Promise.resolve().then(answer);
      },
    }),
    jurisdiction: () => namespace,
  };
  return { asked, bindings: (SyloEnv: string): EdgeEnv => ({ ...edge, SYLO_ENV: SyloEnv, CHAT: namespace }) as unknown as EdgeEnv };
}

function request(path: string, init: RequestInit = {}): Request {
  return new Request(`https://edge.example.com${path}`, init);
}

async function said(response: Response): Promise<readonly [number, unknown]> {
  return [response.status, await response.json()];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("where chats are closed", () => {
  it.each(["production", "standalone", "home", "elsewhere"])("%s answers every route `not_available`, and reaches no object", async (deployment) => {
    const { asked, bindings } = spies();
    for (const [method, path] of [
      ["GET", `/chat/${CHAT}/messages`],
      ["GET", `/chat/${CHAT}/live`],
      ["POST", `/chat/${CHAT}/messages`],
      ["POST", `/chat/${CHAT}/log`],
      ["GET", "/chat/nothing"],
    ] as const) {
      const init = { method, headers: { [CHAT_PASS_HEADER]: b64u(random(32)) }, ...(method === "POST" ? { body: "{}" } : {}) };
      expect(await said(await worker.fetch(request(path, init), bindings(deployment)))).toEqual([403, { error: "not_available" }]);
    }
    expect(asked).toEqual([]);
  });

  it("and a deployment that binds no chats answers the same", async () => {
    const { CHAT: _chats, ...bindings } = edge;
    const answer = await worker.fetch(request(`/chat/${CHAT}/messages`), { ...bindings, SYLO_ENV: "staging" } as EdgeEnv);
    expect(await said(answer)).toEqual([403, { error: "not_available" }]);
  });
});

describe("what a chat's object is never asked", () => {
  it("is a request with a session or a cookie, before anything else of it is read", async () => {
    const { asked, bindings } = spies();
    for (const headers of [{ authorization: "Bearer x" }, { cookie: "a=b" }]) {
      for (const path of [`/chat/${CHAT}/messages`, "/chat/nothing"]) {
        const answer = await worker.fetch(request(path, { method: "POST", headers, body: "a".repeat(MAX_CHAT_BODY + 1) }), bindings("staging"));
        expect(await said(answer)).toEqual([400, { error: "credential_sent" }]);
      }
    }
    expect(asked).toEqual([]);
  });

  it("is a name of any other form, another method and another path", async () => {
    const { asked, bindings } = spies();
    const id = "A".repeat(43);
    for (const [method, path] of [
      ["GET", `/chat/g.${id}/messages`],
      ["GET", "/chat/group/messages"],
      ["GET", `/chat/${id}/messages`],
      ["GET", `/chat/d.${"A".repeat(42)}/messages`],
      ["GET", `/chat/d.${"A".repeat(42)}B/messages`],
      ["GET", `/chat/d.${"A".repeat(42)}%41/messages`],
      ["GET", `/chat/${CHAT}`],
      ["GET", `/chat/${CHAT}/`],
      ["GET", `/chat/${CHAT}/messages/`],
      ["GET", `/chat/${CHAT}/toString`],
      ["GET", `/chat/${CHAT}/unopened`],
      ["DELETE", `/chat/${CHAT}/removals`],
      ["DELETE", `/chat/${CHAT}/messages`],
      ["PUT", `/chat/${CHAT}/log`],
      ["OPTIONS", `/chat/${CHAT}/messages`],
    ] as const) {
      const answer = await worker.fetch(request(path, { method }), bindings("staging"));
      expect([path, ...(await said(answer))]).toEqual([path, 404, { error: "not_found" }]);
      // A page of another origin is allowed nothing here.
      expect(answer.headers.get("access-control-allow-origin")).toBeNull();
    }
    expect(asked).toEqual([]);
  });

  it("is a request with no pass, or with one of another form: nobody without a pass wakes an object", async () => {
    const { asked, bindings } = spies();
    const shown = [undefined, "", b64u(random(31)), b64u(random(33)), "?".repeat(43), `${b64u(random(32))}=`];
    for (const pass of shown) {
      const headers: Record<string, string> = pass === undefined ? {} : { [CHAT_PASS_HEADER]: pass };
      for (const init of [{ headers }, { headers: { ...headers, upgrade: "websocket" } }, { method: "POST", headers, body: "a".repeat(MAX_CHAT_BODY + 1) }]) {
        const path = "upgrade" in init.headers ? "live" : "messages";
        expect(await said(await worker.fetch(request(`/chat/${CHAT}/${path}`, init), bindings("staging")))).toEqual([401, { error: "no_pass" }]);
      }
    }
    expect(asked).toEqual([]);
  });

  it("is a body past its route's limit, whether or not it says so", async () => {
    const { asked, bindings } = spies();
    const send = async (path: string, length: number, declared: boolean) => {
      const bytes = new Uint8Array(length).fill(32);
      const body = declared ? bytes : new Blob([bytes]).stream();
      const headers = { [CHAT_PASS_HEADER]: b64u(random(32)) };
      return (await worker.fetch(request(`/chat/${CHAT}/${path}`, { method: "POST", headers, body }), bindings("staging"))).status;
    };
    for (const declared of [true, false]) {
      expect(await send("messages", MAX_CHAT_BODY + 1, declared)).toBe(413);
      expect(await send("removals", MAX_CHAT_BODY + 1, declared)).toBe(413);
      expect(await send("log", MAX_CHAT_LOG_BODY + 1, declared)).toBe(413);
      expect(asked.splice(0)).toEqual([]);
      expect(await send("messages", MAX_CHAT_BODY, declared)).toBe(200);
      expect(await send("log", MAX_CHAT_LOG_BODY, declared)).toBe(200);
      expect(asked.splice(0)).toHaveLength(2);
    }
  });
});

describe("a group's name", () => {
  it("is routed with its 16 bytes written the one way, and `notes` is a group's route alone", async () => {
    const { asked, bindings } = spies();
    const group = `g.${b64u(random(16))}`;
    const headers = { [CHAT_PASS_HEADER]: b64u(random(32)) };
    for (const path of ["messages", "log", "keys", "notes"]) {
      expect((await worker.fetch(request(`/chat/${group}/${path}`, { headers }), bindings("staging"))).status).toBe(200);
    }
    expect(asked.splice(0).map(({ name }) => name)).toEqual([group, group, group, group]);
    // 22 characters carry 4 bits past the 16 bytes: a name with any of them set is another spelling of one, and no group's.
    for (const path of [
      `/chat/${CHAT}/notes`,
      `/chat/g.${"A".repeat(21)}B/messages`,
      `/chat/g.${"A".repeat(21)}/messages`,
      `/chat/g.${"A".repeat(23)}/messages`,
    ]) {
      expect(await said(await worker.fetch(request(path, { headers }), bindings("staging")))).toEqual([404, { error: "not_found" }]);
    }
    expect(asked).toEqual([]);
  });

  it("takes a group's bodies up to a group's own limits (rule 52)", async () => {
    const { asked, bindings } = spies();
    const group = `g.${b64u(random(16))}`;
    const send = async (path: string, length: number) => {
      const headers = { [CHAT_PASS_HEADER]: b64u(random(32)) };
      return (await worker.fetch(request(`/chat/${group}/${path}`, { method: "POST", headers, body: new Uint8Array(length).fill(32) }), bindings("staging")))
        .status;
    };
    expect(await send("messages", MAX_GROUP_BODY + 1)).toBe(413);
    expect(await send("log", MAX_GROUP_LOG_BODY + 1)).toBe(413);
    expect(asked.splice(0)).toEqual([]);
    expect(await send("messages", MAX_GROUP_BODY)).toBe(200);
    expect(await send("log", MAX_GROUP_LOG_BODY)).toBe(200);
    expect(asked.splice(0)).toHaveLength(2);
  });
});

describe("what a chat's object is handed", () => {
  it("is the path, the query, the pass and the body, and nothing else of the device's request", async () => {
    const { asked, bindings } = spies();
    const pass = b64u(random(32));
    const headers = { [CHAT_PASS_HEADER]: pass, "cf-connecting-ip": "192.0.2.7", "user-agent": "a phone", "x-more": "1" };
    await worker.fetch(request(`/chat/${CHAT}/messages?after=1`, { headers }), bindings("staging"));
    await worker.fetch(request(`/chat/${CHAT}/unopened`, { method: "POST", headers, body: '{"epoch":1}' }), bindings("staging"));
    await worker.fetch(request(`/chat/${CHAT}/live`, { headers: { ...headers, upgrade: "websocket" } }), bindings("staging"));
    const [read, wrote, live] = asked.map((each) => each.request);
    expect(asked.map(({ name }) => name)).toEqual([CHAT, CHAT, CHAT]);
    expect([read?.url, Object.fromEntries(read?.headers ?? [])]).toEqual([`https://chat.invalid/chat/${CHAT}/messages?after=1`, { [CHAT_PASS_HEADER]: pass }]);
    expect([Object.fromEntries(wrote?.headers ?? []), await wrote?.text()]).toEqual([{ [CHAT_PASS_HEADER]: pass }, '{"epoch":1}']);
    expect(Object.fromEntries(live?.headers ?? [])).toEqual({ [CHAT_PASS_HEADER]: pass, upgrade: "websocket" });
  });

  it("and one that fails under a request is `unavailable`, with the error's name alone in the log", async () => {
    const lines = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { bindings } = spies(() => Promise.reject(new TypeError(`no such chat: ${CHAT}`)));
    const headers = { [CHAT_PASS_HEADER]: b64u(random(32)) };
    const answer = await worker.fetch(request(`/chat/${CHAT}/messages`, { headers }), bindings("staging"));
    expect(await said(answer)).toEqual([503, { error: "unavailable" }]);
    expect(lines.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
      { event: "chat.route", route: "messages", status: 503, code: "unavailable", error: "TypeError" },
    ]);
  });
});

describe.skipIf(testBuild() === undefined)("what is logged of a chat", () => {
  beforeEach(atNoon);
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is a route, a status, a code and what was owed: no account, chat, message, device, pass or word", async () => {
    const lines = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { chat, a, b } = await ChatPair.open();
    const message = chat.message(chat.a);
    await chat.send(a, chat.a, message);
    expectTaken(await chat.remove(a, chat.removal(chat.a, message.id)));
    await chat.say(a, chat.a, { count: 9 });
    await chat.a.lockOut();
    await chat.put(a, chat.a);
    await chat.get(b, "messages");
    (await chat.live(b)).socket.close(1000);
    await ownObject(chat.b).fails(true);
    later(5000);
    await chat.say(a, chat.a);
    await chat.api.tellGone({ account: chat.a.id });
    await eventually(() => expect(lines.mock.calls.some(([line]) => String(line).includes("chat.owed"))).toBe(true));
    const logged = lines.mock.calls.map(([line]) => String(line));
    const members = new Set(logged.flatMap((line) => Object.keys(JSON.parse(line) as object)));
    expect([...members].filter((name) => !["event", "route", "status", "code", "error", "what"].includes(name))).toEqual([]);
    const secret = [chat.chat, chat.a.id, chat.b.id, b64u(a.bytes), b64u(a.hash), b64u(b.bytes), a.device, b.device, b64u(message.id), "See you"];
    expect(secret.filter((each) => logged.some((line) => line.includes(each)))).toEqual([]);
  });
});
