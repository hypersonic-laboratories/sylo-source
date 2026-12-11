// The GitHub client over a fake `fetch`: the merge names the audited SHA, a blob must be the one its SHA names, the open list is an ETag request, and the token goes only in the
// authorization header.
import { describe, expect, test } from "vitest";
import { GithubError, gitBlobSha, githubApi } from "./github.ts";

interface Seen {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}

function api(answer: (seen: Seen) => Response) {
  const seen: Seen[] = [];
  const gh = githubApi({
    repository: "owner/repo",
    token: "tok-secret",
    fetch: async (url, init) => {
      const entry = { method: init.method, url, headers: init.headers, body: init.body };
      seen.push(entry);
      return answer(entry);
    },
  });
  return { gh, seen };
}
const json = (value: unknown, init: ResponseInit = {}): Response => new Response(JSON.stringify(value), { status: 200, ...init });

describe("the GitHub client", () => {
  test("a merge is a squash naming exactly the audited head, and a 409 means the head moved", async () => {
    const { gh, seen } = api(() => new Response("{}", { status: 409 }));
    expect(await gh.merge(4, "a".repeat(40), "t", "m")).toBe("head-changed");
    expect(seen[0]?.method).toBe("PUT");
    expect(seen[0]?.url).toBe("https://api.github.com/repos/owner/repo/pulls/4/merge");
    expect(JSON.parse(seen[0]?.body as string)).toMatchObject({ merge_method: "squash", sha: "a".repeat(40) });
    expect(await api(() => new Response("{}", { status: 405 })).gh.merge(4, "a".repeat(40), "t", "m")).toBe("blocked");
    expect(await api(() => new Response("{}", { status: 200 })).gh.merge(4, "a".repeat(40), "t", "m")).toBe("merged");
  });

  test("a blob that is not the one its SHA names, or is over its cap, is refused", async () => {
    const data = new TextEncoder().encode("hello");
    const good = { encoding: "base64", content: Buffer.from(data).toString("base64"), size: 5 };
    expect(await api(() => json(good)).gh.blob(gitBlobSha(data), 100)).toEqual(data);
    await expect(api(() => json(good)).gh.blob("b".repeat(40), 100)).rejects.toThrow(GithubError);
    await expect(api(() => json(good)).gh.blob(gitBlobSha(data), 4)).rejects.toThrow(GithubError);
  });

  test("the open list is an ETag request: a 304 is `unchanged`", async () => {
    let first = true;
    const { gh, seen } = api(() => {
      if (first) {
        first = false;
        return json([], { headers: { etag: 'W/"1"' } });
      }
      return new Response(null, { status: 304 });
    });
    expect(await gh.listOpen()).toEqual([]);
    expect(await gh.listOpen()).toBe("unchanged");
    expect(seen[1]?.headers["if-none-match"]).toBe('W/"1"');
  });

  test("a rate limit says when it lifts, and the token is only in the authorization header", async () => {
    const { gh, seen } = api(
      () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 600) } }),
    );
    const error = await gh.listMerged().catch((each: unknown) => each);
    expect(error).toBeInstanceOf(GithubError);
    expect((error as GithubError).retryAt).toBeGreaterThan(Date.now() + 500_000);
    expect(String((error as GithubError).message)).not.toContain("tok-secret");
    expect(seen.every((each) => each.url.includes("tok-secret") === false && (each.body ?? "").includes("tok-secret") === false)).toBe(true);
  });

  test("a commit to main is not forced, so a push that landed meanwhile is never overwritten", async () => {
    const calls: string[] = [];
    const { gh } = api((seen) => {
      calls.push(`${seen.method} ${seen.url.replace("https://api.github.com/repos/owner/repo", "")}`);
      if (seen.url.endsWith(`/git/commits/${"c".repeat(40)}`)) {
        return json({ tree: { sha: "d".repeat(40) } });
      }
      if (seen.method === "PATCH") {
        expect(JSON.parse(seen.body as string)).toEqual({ sha: "e".repeat(40), force: false });
        return new Response("{}", { status: 422 });
      }
      return json({ sha: "e".repeat(40) });
    });
    expect(await gh.commit("c".repeat(40), [{ path: "community/x", bytes: new Uint8Array([1]) }], "m")).toBe("moved");
    expect(calls.at(-1)).toBe("PATCH /git/refs/heads/main");
  });
});
