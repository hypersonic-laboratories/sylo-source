// The developer route that says where the caller's browser tasks run: local only, as the box's routes are, one word kept in the object.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker, { type EdgeEnv } from "../main.ts";
import { syloStub } from "../sylo.ts";
import { HOST_KEY, WHERE_KEY } from "./mac-route.ts";

const USERS = ["where-ana", "where-ben", "where-cal"] as const;
type User = (typeof USERS)[number];

function tokenOf(user: User): string {
  return `${user}-where-route-token`.padEnd(40, "0");
}

const DEV_TOKENS = JSON.stringify(Object.fromEntries(USERS.map((user) => [tokenOf(user), user])));

function ask(user: User | undefined, method: string, body: string, overrides: Partial<EdgeEnv> = {}): Promise<Response> {
  const headers: Record<string, string> = user === undefined ? {} : { authorization: `Bearer ${tokenOf(user)}` };
  const init: RequestInit = method === "GET" ? { method, headers } : { method, headers, body };
  return worker.fetch(new Request("https://edge.example.com/dev/browser/where", init), { ...env, DEV_TOKENS, ...overrides });
}

const kept = (user: User) => runInDurableObject(syloStub(env, user), (_instance, state) => state.storage.kv.get(WHERE_KEY));

describe("the developer route for where browser tasks run", () => {
  it("keeps the word the caller sends in their own Sylo and says whether their browser is connected", async () => {
    expect(await kept("where-ana")).toBeUndefined();
    const chosen = await ask("where-ana", "POST", '{"where":"chrome"}');
    expect(chosen.status).toBe(200);
    expect(await chosen.json()).toEqual({ where: "chrome", connected: false });
    expect(await kept("where-ana")).toBe("chrome");
    expect(await kept("where-ben")).toBeUndefined();
    expect(await (await ask("where-ana", "POST", '{"where":"cloud"}')).json()).toEqual({ where: "cloud", connected: false });
    expect(await kept("where-ana")).toBe("cloud");
  });

  it("keeps the browser link a caller names beside the word, and no link when none is named and none is connected", async () => {
    const hostOf = (user: User) => runInDurableObject(syloStub(env, user), (_instance, state) => state.storage.kv.get(HOST_KEY));
    expect(await (await ask("where-ana", "POST", '{"where":"chrome"}')).json()).toEqual({ where: "chrome", connected: false });
    expect(await hostOf("where-ana")).toBeUndefined();
    expect((await ask("where-ana", "POST", '{"where":"chrome","host":"chrome-ana"}')).status).toBe(200);
    expect(await hostOf("where-ana")).toBe("chrome-ana");
    expect(await hostOf("where-ben")).toBeUndefined();
  });

  it("refuses a body that names neither place, a missing token and the wrong method, and keeps nothing", async () => {
    expect((await ask("where-ben", "POST", '{"where":"mac"}')).status).toBe(400);
    expect((await ask("where-ben", "POST", "nonsense")).status).toBe(400);
    expect((await ask(undefined, "POST", '{"where":"chrome"}')).status).toBe(401);
    expect((await ask("where-ben", "GET", "")).status).toBe(405);
    expect(await kept("where-ben")).toBeUndefined();
  });

  it("doesn't exist in production", async () => {
    expect((await ask("where-cal", "POST", '{"where":"chrome"}', { SYLO_ENV: "production" })).status).toBe(404);
    expect(await kept("where-cal")).toBeUndefined();
  });
});
