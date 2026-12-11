import { describe, expect, it } from "vitest";
import { MAX_SEQ, MAX_SEQ_JUMP, manifestBytes, readManifest, sha256Hex, signedMessage, verifyRelease } from "../release/manifest.ts";
import { testKey } from "../release/sign.ts";
import { Keeper, kept } from "./keeper.ts";
import { HEADERS, LOCAL, memoryCaches, server, subtle, text } from "./release.fixture.ts";

const KEY = testKey("keeper", "local", 1);
const OTHER = testKey("other", "local", 1);
const GEN2 = testKey("keeper-gen2", "local", 2);
const PINNED = [{ generation: 1, publicKey: KEY.publicKey }];

function keeperFor(remote: ReturnType<typeof server>, caches: CacheStorage, keys = PINNED): Keeper {
  return new Keeper({ fetch: remote.fetch, caches, subtle }, { deployment: LOCAL, keys, headers: HEADERS });
}

async function servedPage(keeper: Keeper): Promise<string | undefined> {
  const response = await keeper.respond("/");
  return response === undefined ? undefined : `${response.status} ${await response.text()}`;
}

/** A forged release in `caches` under `name`: its own page, hashes it computed itself, and the mark a script on the origin can write. */
async function plant(caches: ReturnType<typeof memoryCaches>, name: string, seq: number, signature?: string): Promise<void> {
  const page = text("forged page");
  const files = [
    { path: "/", sha256: await sha256Hex(subtle, page) },
    { path: "/page.ffffffffffffffff.js", sha256: "0".repeat(64) },
    { path: "/core.ffffffffffffffff.wasm", sha256: "0".repeat(64) },
    { path: "/sw.js", sha256: "0".repeat(64) },
  ];
  const forged = await caches.open(name);
  await forged.put("/", new Response(page));
  await forged.put("/.release", new Response(manifestBytes({ v: 1, ...LOCAL, seq, files }) as BodyInit));
  if (signature !== undefined) {
    await forged.put("/.signature", new Response(signature));
  }
}

describe("the service worker's release", () => {
  it("serves only the release it took, with the page's headers, and a 404 for any name that release lacks", async () => {
    const remote = server();
    const caches = memoryCaches();
    const keeper = keeperFor(remote, caches);
    expect(await keeper.update()).toBe("unreachable");
    expect(await servedPage(keeper)).toBeUndefined();
    const { core } = await remote.release(1, "release one", KEY);
    expect(await keeper.update()).toBe("adopted");
    expect(await keeper.update()).toBe("same");
    const response = await keeper.respond("/");
    expect([response?.status, response?.headers.get("content-type"), response?.headers.get("content-security-policy")]).toEqual([
      200,
      "text/html; charset=utf-8",
      "default-src 'none'",
    ]);
    expect((await keeper.respond(core))?.headers.get("content-type")).toBe("application/wasm");
    // A name the release doesn't hold is 404, never another release's file from the network.
    expect((await keeper.respond("/page.ffffffffffffffff.js"))?.status).toBe(404);
    expect([kept("/"), kept("/sw.js"), kept("/manifest.json"), kept("/page.0123456789abcdef.js")]).toEqual([true, false, false, true]);
  });

  it("answers every path from the release or refuses it, and asks the network for nothing but the release's own files", async () => {
    const remote = server();
    const keeper = keeperFor(remote, memoryCaches());
    // Before any release: it asks once, and having none to serve it answers 503 (never the network's page).
    const before = await keeper.answer("GET", "/");
    expect([before.status, await before.text()]).toEqual([503, "No signed release\n"]);
    await remote.release(1, "one", KEY);
    expect((await keeper.answer("GET", "/")).status).toBe(200);
    remote.requests.length = 0;
    for (const path of ["/x", "/manifest.json", "/manifest.sig", "/sw.js", "/.release", "/.signature", "/page.ffffffffffffffff.js", "/a/../x"]) {
      expect([path, (await keeper.answer("GET", path)).status]).toEqual([path, 404]);
    }
    expect((await keeper.answer("POST", "/")).status).toBe(405);
    expect((await keeper.answer("HEAD", "/")).status).toBe(200);
    expect(remote.requests).toEqual([]);
  });

  it("never takes an unsigned change, a rollback, another key's release, or a release with a file off its hash", async () => {
    const remote = server();
    const caches = memoryCaches();
    const keeper = keeperFor(remote, caches);
    await remote.release(2, "release two", KEY);
    expect(await keeper.update()).toBe("adopted");
    // The server's page changes with no new signature.
    remote.files.set("/", text("unsigned"));
    expect(await keeper.update()).toBe("same");
    expect(await servedPage(keeper)).toBe("200 page release two");
    // An older signed release.
    await remote.release(1, "release one", KEY);
    expect(await keeper.update()).toBe("refused");
    // A newer release signed by a key that isn't pinned.
    await remote.release(3, "release three", OTHER);
    expect(await keeper.update()).toBe("refused");
    // A newer signed release whose module isn't the one it names.
    const { core } = await remote.release(3, "release three", KEY);
    remote.files.set(core, text("\0asX"));
    expect(await keeper.update()).toBe("refused");
    expect(await servedPage(keeper)).toBe("200 page release two");
    expect(await caches.keys()).toEqual(["release-2"]);
    // Once whole, it is taken.
    await remote.release(3, "release three", KEY);
    expect(await keeper.update()).toBe("adopted");
    expect(await servedPage(keeper)).toBe("200 page release three");
  });

  it("never serves a release that wasn't finished, or a cached file that changed since it was checked", async () => {
    const remote = server();
    const caches = memoryCaches();
    const keeper = keeperFor(remote, caches);
    await remote.release(1, "release one", KEY);
    expect(await keeper.update()).toBe("adopted");
    // A later release whose files were written but not its mark (the worker stopped midway) is not the one held.
    const partial = await caches.open("release-9");
    await partial.put("/", new Response("half"));
    expect((await keeper.current())?.manifest.seq).toBe(1);
    const held = await caches.open("release-1");
    await held.put("/", new Response("changed"));
    expect((await keeper.respond("/"))?.status).toBe(500);
  });
});

describe("a release held is checked against the pinned keys each time it is served", () => {
  it("drops and never serves a release a script on the origin wrote into Cache Storage, signed or not", async () => {
    const remote = server();
    const caches = memoryCaches();
    const keeper = keeperFor(remote, caches);
    await remote.release(1, "one", KEY);
    expect(await keeper.update()).toBe("adopted");
    // The review's probe: a mark at seq 999 with hashes the script computed itself, and no signature at all.
    await plant(caches, "release-999", 999);
    expect(await servedPage(keeper)).toBe("200 page one");
    expect(await caches.keys()).toEqual(["release-1"]);
    // With a signature file of its own making, or one that is real but belongs to another manifest.
    await plant(caches, "release-998", 998, JSON.stringify({ generation: 1, signature: "0".repeat(128) }));
    expect(await servedPage(keeper)).toBe("200 page one");
    const real = new TextDecoder().decode(caches.entries("release-1").get("/.signature"));
    await plant(caches, "release-997", 997, real);
    expect(await servedPage(keeper)).toBe("200 page one");
    expect(await caches.keys()).toEqual(["release-1"]);
    // A later signed release is still taken: the forged ones never blocked it.
    await remote.release(2, "two", KEY);
    expect(await keeper.update()).toBe("adopted");
    expect(await servedPage(keeper)).toBe("200 page two");
  });

  it("drops a release whose signature is missing, or whose file the planted mark disagrees with", async () => {
    const remote = server();
    const caches = memoryCaches();
    const keeper = keeperFor(remote, caches);
    await remote.release(1, "one", KEY);
    expect(await keeper.update()).toBe("adopted");
    caches.entries("release-1").delete("/.signature");
    expect(await servedPage(keeper)).toBeUndefined();
    expect(await caches.keys()).toEqual([]);
    // Nothing held: the next request asks, and takes the release again.
    expect((await keeper.answer("GET", "/")).status).toBe(200);
    expect(await caches.keys()).toEqual(["release-1"]);
    // A real mark and signature under a name that isn't its seq.
    const mark = caches.entries("release-1").get("/.release");
    const signature = caches.entries("release-1").get("/.signature");
    caches.entries("release-5").set("/.release", mark as Uint8Array<ArrayBuffer>);
    caches.entries("release-5").set("/.signature", signature as Uint8Array<ArrayBuffer>);
    expect(await servedPage(keeper)).toBe("200 page one");
    expect(await caches.keys()).toEqual(["release-1"]);
  });

  it("does not serve a release signed by a generation the new service worker no longer pins, and lets the new generation's release replace it", async () => {
    const remote = server();
    const caches = memoryCaches();
    const old = keeperFor(remote, caches, PINNED);
    // Generation 1 leaks; the attacker signs a release at the largest seq.
    await remote.release(MAX_SEQ, "attacker", KEY);
    expect(await old.update()).toBe("adopted");
    expect(await servedPage(old)).toBe("200 page attacker");
    // The response: a service worker pinning generation 2 alone, and a release signed by it, at a seq far below.
    const rotated = keeperFor(remote, caches, [{ generation: 2, publicKey: GEN2.publicKey }]);
    expect(await servedPage(rotated)).toBeUndefined();
    await remote.release(5, "fixed", GEN2);
    expect(await rotated.update()).toBe("adopted");
    expect(await servedPage(rotated)).toBe("200 page fixed");
    expect(await caches.keys()).toEqual(["release-5"]);
  });

  it("serves a generation 1 release while 1 is still pinned beside 2, and a release signed by 2 replaces it", async () => {
    const remote = server();
    const caches = memoryCaches();
    const both = [...PINNED, { generation: 2, publicKey: GEN2.publicKey }];
    const one = await remote.release(1, "one", KEY);
    expect(await keeperFor(remote, caches, both).update()).toBe("adopted");
    await remote.release(2, "two", GEN2);
    const keeper = keeperFor(remote, caches, both);
    expect(await keeper.update()).toBe("adopted");
    expect(await servedPage(keeper)).toBe("200 page two");
    // Generation 1 dropped from the pins: the release it signed (the previous one, kept for loading pages) goes at its next check.
    const rest = keeperFor(remote, caches, [{ generation: 2, publicKey: GEN2.publicKey }]);
    expect(await servedPage(rest)).toBe("200 page two");
    expect((await rest.respond(one.script))?.status).toBe(404);
    expect(await caches.keys()).toEqual(["release-2"]);
  });
});

describe("the service worker's own fetches", () => {
  it("send no credentials, never use the HTTP cache, and refuse a redirect", async () => {
    const remote = server();
    const seen: { path: string; init: RequestInit }[] = [];
    const keeper = new Keeper(
      {
        fetch: (path, init) => {
          seen.push({ path, init });
          return remote.fetch(path);
        },
        caches: memoryCaches(),
        subtle,
      },
      { deployment: LOCAL, keys: PINNED, headers: HEADERS },
    );
    await remote.release(1, "one", KEY);
    expect(await keeper.update()).toBe("adopted");
    expect(seen.length).toBe(5);
    for (const { init } of seen) {
      expect(init).toEqual({ cache: "no-store", credentials: "omit", redirect: "error" });
    }
  });
});

describe("seq has a ceiling and a limit on a leap", () => {
  it("refuses a manifest above the ceiling, even signed", async () => {
    const remote = server();
    const keeper = keeperFor(remote, memoryCaches());
    await remote.release(MAX_SEQ + 1, "typo", KEY);
    expect(await keeper.update()).toBe("refused");
    await remote.release(1_000_000_000, "typo", KEY);
    expect(await keeper.update()).toBe("refused");
    expect(readManifest(manifestBytes({ v: 1, ...LOCAL, seq: MAX_SEQ + 1, files: [] }), LOCAL)).toBeUndefined();
  });

  it("refuses a signed release more than the limit above the one held, and takes one at the limit", async () => {
    const remote = server();
    const caches = memoryCaches();
    const keeper = keeperFor(remote, caches);
    await remote.release(10, "ten", KEY);
    expect(await keeper.update()).toBe("adopted");
    await remote.release(10 + MAX_SEQ_JUMP + 1, "leap", KEY);
    expect(await keeper.update()).toBe("refused");
    await remote.release(11, "eleven", KEY);
    expect(await keeper.update()).toBe("adopted");
    await remote.release(11 + MAX_SEQ_JUMP, "limit", KEY);
    expect(await keeper.update()).toBe("adopted");
    expect(await servedPage(keeper)).toBe("200 page limit");
  });
});

describe("taking a release does not break the page that is loading", () => {
  it("still serves the script of the release a page was answered from, until the next release is taken", async () => {
    const remote = server();
    const caches = memoryCaches();
    const keeper = keeperFor(remote, caches);
    const one = await remote.release(1, "one", KEY);
    expect(await keeper.update()).toBe("adopted");
    expect(await (await keeper.respond("/"))?.text()).toBe("page one");
    // The update that runs alongside that answer takes release 2.
    const two = await remote.release(2, "two", KEY);
    expect(await keeper.update()).toBe("adopted");
    // The page of release 1 asks for its own script and module, and gets them; a new load gets release 2's page.
    expect(await (await keeper.respond(one.script))?.text()).toBe("script one");
    expect(await (await keeper.respond(one.core))?.status).toBe(200);
    expect(await (await keeper.respond("/"))?.text()).toBe("page two");
    expect(await (await keeper.respond(two.script))?.text()).toBe("script two");
    // Release 1's page is never served again; a release older than the previous one is gone.
    await remote.release(3, "three", KEY);
    expect(await keeper.update()).toBe("adopted");
    expect((await keeper.respond(one.script))?.status).toBe(404);
    expect(await caches.keys()).toEqual(["release-2", "release-3"]);
  });

  it("asks the network once for two callers at the same moment", async () => {
    const remote = server();
    const keeper = keeperFor(remote, memoryCaches());
    await remote.release(1, "one", KEY);
    const [a, b] = await Promise.all([keeper.update(), keeper.update()]);
    expect([a, b]).toEqual(["adopted", "adopted"]);
    expect(remote.requests.filter((path) => path === "/manifest.json")).toHaveLength(1);
  });
});

describe("the signature", () => {
  it("verifies signed bytes that are not canonical, which a reader that took the first duplicate member would read differently", async () => {
    const files = [
      { path: "/", sha256: "1".repeat(64) },
      { path: "/page.0123456789abcdef.js", sha256: "2".repeat(64) },
      { path: "/core.0123456789abcdef.wasm", sha256: "3".repeat(64) },
      { path: "/sw.js", sha256: "4".repeat(64) },
    ];
    const canonical = new TextDecoder().decode(manifestBytes({ v: 1, ...LOCAL, seq: 1, files }));
    const ambiguous = text(canonical.replace('"files":', '"seq":7, "files":'));
    const signature = { generation: 1, signature: KEY.signature(signedMessage(ambiguous)) };
    expect(await verifyRelease(subtle, PINNED, ambiguous, signature)).toBe(true);
    // Still open: whether readers should require the canonical form.
    expect(readManifest(ambiguous, LOCAL)?.seq).toBe(7);
  });
});
