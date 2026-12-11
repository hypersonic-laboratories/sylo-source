import { describe, expect, test } from "vitest";
import {
  type ByteStream,
  FETCH_ERROR_CODES,
  FETCH_LIMITS,
  FetchError,
  type FetchErrorCode,
  type FetchLimits,
  fetchModelError,
  guardedFetch,
  type PlatformFetch,
  type PlatformRequest,
  type PlatformResponse,
  USER_AGENT,
} from "./guarded-fetch.ts";
import { formatError } from "./output.ts";

interface Platform {
  readonly get: ReturnType<typeof guardedFetch>;
  readonly requests: { readonly url: string; readonly init: PlatformRequest }[];
  /** Each `ms` the guard asked a time cap for. */
  readonly timeouts: number[];
  /** Aborts the time cap, as if it ran out. */
  readonly expire: () => void;
}

type Answer = (url: string) => PlatformResponse | Promise<PlatformResponse>;

function platform(answer: Answer, limits?: FetchLimits): Platform {
  const requests: { url: string; init: PlatformRequest }[] = [];
  const timeouts: number[] = [];
  const deadline = new AbortController();
  const fetch: PlatformFetch = async (url, init) => {
    requests.push({ url, init });
    return await answer(url);
  };
  const timeout = (ms: number) => {
    timeouts.push(ms);
    return deadline.signal;
  };
  const get = guardedFetch({ fetch, timeout, ...(limits === undefined ? {} : { limits }) });
  return { get, requests, timeouts, expire: () => deadline.abort(new Error("time's up")) };
}

const RUN = new AbortController().signal;
const ok: Answer = () => new Response("ok", { headers: [["content-type", "text/plain"]] });
const NEVER = new Promise<never>(() => undefined);

function withLimits(change: Partial<FetchLimits>): FetchLimits {
  return { ...FETCH_LIMITS, ...change };
}

async function refusal(promise: Promise<unknown>): Promise<{ code: FetchErrorCode; hop: number }> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof FetchError)) {
    throw new Error("expected a FetchError", { cause: error });
  }
  return { code: error.code, hop: error.hop };
}

function redirect(status: number, location: string): Response {
  return new Response(null, { status, headers: [["location", location]] });
}

// A body handed out in chunks, recording whether it was cancelled.
function chunked(chunks: readonly Uint8Array[], stall = false): { body: ByteStream; cancelled: () => boolean } {
  let next = 0;
  let cancelled = false;
  const cancel = async (): Promise<void> => {
    cancelled = true;
  };
  const read = async () => {
    const chunk = chunks[next];
    next++;
    if (chunk !== undefined) {
      return { done: false as const, value: chunk };
    }
    return stall ? NEVER : { done: true as const };
  };
  return { body: { cancel, getReader: () => ({ read, cancel }) }, cancelled: () => cancelled };
}

function bytes(length: number, fill = 0x61): Uint8Array {
  return new Uint8Array(length).fill(fill);
}

describe("addresses it refuses before any request", () => {
  test.for<[string, FetchErrorCode]>([
    // IPv4 loopback in every spelling the URL parser accepts.
    ["http://127.0.0.1/", "address_not_allowed"],
    ["http://127.255.255.254/", "address_not_allowed"],
    ["http://127.0.0.1../", "address_not_allowed"],
    ["http://2130706433/", "address_not_allowed"],
    ["http://017700000001/", "address_not_allowed"],
    ["http://0x7f000001/", "address_not_allowed"],
    ["http://0x7f.1/", "address_not_allowed"],
    ["http://0177.0.0.1/", "address_not_allowed"],
    ["http://0177.1/", "address_not_allowed"],
    ["http://127.1/", "address_not_allowed"],
    ["http://0x7F.0.0.0x1/", "address_not_allowed"],
    // Unspecified, private, link-local, carrier-grade NAT, special-purpose, multicast and reserved.
    ["http://0/", "address_not_allowed"],
    ["http://0.0.0.0:8080/", "address_not_allowed"],
    ["http://0x/", "address_not_allowed"],
    ["http://10.0.0.1/", "address_not_allowed"],
    ["http://10.255.255.255/", "address_not_allowed"],
    ["http://172.16.0.1/", "address_not_allowed"],
    ["http://172.31.255.255/", "address_not_allowed"],
    ["http://192.168.1.1/", "address_not_allowed"],
    ["http://3232235777/", "address_not_allowed"],
    ["http://169.254.169.254/latest/meta-data/", "address_not_allowed"],
    ["http://0xa9fea9fe/", "address_not_allowed"],
    ["http://100.64.0.1/", "address_not_allowed"],
    ["http://100.127.255.255/", "address_not_allowed"],
    ["http://192.0.0.170/", "address_not_allowed"],
    ["http://192.0.2.1/", "address_not_allowed"],
    ["http://192.88.99.1/", "address_not_allowed"],
    ["http://198.18.0.1/", "address_not_allowed"],
    ["http://198.19.255.255/", "address_not_allowed"],
    ["http://198.51.100.1/", "address_not_allowed"],
    ["http://203.0.113.1/", "address_not_allowed"],
    ["http://224.0.0.1/", "address_not_allowed"],
    ["http://239.255.255.250/", "address_not_allowed"],
    ["http://240.0.0.1/", "address_not_allowed"],
    ["http://255.255.255.255/", "address_not_allowed"],
    // IPv6, with IPv4 carried inside judged as IPv4.
    ["http://[::1]/", "address_not_allowed"],
    ["http://[::]/", "address_not_allowed"],
    ["http://[0:0:0:0:0:0:0:1]/", "address_not_allowed"],
    ["http://[::ffff:127.0.0.1]/", "address_not_allowed"],
    ["http://[::ffff:7f00:1]/", "address_not_allowed"],
    ["http://[::ffff:10.0.0.1]/", "address_not_allowed"],
    ["http://[::ffff:169.254.169.254]/", "address_not_allowed"],
    ["http://[::127.0.0.1]/", "address_not_allowed"],
    ["http://[::8.8.8.8]/", "address_not_allowed"],
    ["http://[::ffff:0:7f00:1]/", "address_not_allowed"],
    ["http://[64:ff9b::127.0.0.1]/", "address_not_allowed"],
    ["http://[64:ff9b::a00:1]/", "address_not_allowed"],
    ["http://[64:ff9b:1::1]/", "address_not_allowed"],
    ["http://[fe80::1]/", "address_not_allowed"],
    ["http://[febf::1]/", "address_not_allowed"],
    ["http://[fec0::1]/", "address_not_allowed"],
    ["http://[fc00::1]/", "address_not_allowed"],
    ["http://[fd12:3456:789a::1]/", "address_not_allowed"],
    ["http://[ff02::1]/", "address_not_allowed"],
    ["http://[ff05::1:3]/", "address_not_allowed"],
    ["http://[100::1]/", "address_not_allowed"],
    ["http://[2001::1]/", "address_not_allowed"],
    ["http://[2001:2::1]/", "address_not_allowed"],
    ["http://[2001:db8::1]/", "address_not_allowed"],
    ["http://[2002:7f00:1::1]/", "address_not_allowed"],
    ["http://[3fff::1]/", "address_not_allowed"],
    ["http://[5f00::1]/", "address_not_allowed"],
    // Names that resolve only on the host or its network.
    ["http://localhost/", "host_not_allowed"],
    ["http://LOCALHOST:3000/", "host_not_allowed"],
    ["http://localhost./", "host_not_allowed"],
    ["http://localhost%2e/", "host_not_allowed"],
    ["http://ⓛⓞⓒⓐⓛⓗⓞⓢⓣ/", "host_not_allowed"],
    ["http://printer.localhost/", "host_not_allowed"],
    ["http://a.b.localhost./", "host_not_allowed"],
    ["http://nas.local/", "host_not_allowed"],
    ["http://metadata.google.internal/computeMetadata/v1/", "host_not_allowed"],
    ["http://router.home.arpa/", "host_not_allowed"],
    ["http://intranet/", "host_not_allowed"],
    // Other schemes, and addresses carrying a user name or password.
    ["file:///etc/hosts", "scheme_not_allowed"],
    ["ftp://example.com/", "scheme_not_allowed"],
    ["ws://example.com/", "scheme_not_allowed"],
    ["wss://example.com/", "scheme_not_allowed"],
    ["data:text/plain,hello", "scheme_not_allowed"],
    ["blob:https://example.com/a", "scheme_not_allowed"],
    ["gopher://example.com/", "scheme_not_allowed"],
    ["about:blank", "scheme_not_allowed"],
    ["http://ana@example.com/", "credentials_in_url"],
    ["https://ana:pw@example.com/", "credentials_in_url"],
    ["http://:pw@example.com/", "credentials_in_url"],
    ["http://example.com@127.0.0.1/", "credentials_in_url"],
    // Not addresses at all.
    ["", "invalid_url"],
    ["example.com", "invalid_url"],
    ["http://", "invalid_url"],
    ["http://[::1/", "invalid_url"],
    ["http://1.2.3.4.5/", "invalid_url"],
    ["http://08/", "invalid_url"],
    ["http://[fe80::1%25eth0]/", "invalid_url"],
    ["https://exa mple.com/", "invalid_url"],
  ])("%s: %s", async ([url, code]) => {
    const { get, requests } = platform(ok);
    expect(await refusal(get(url, { signal: RUN }))).toEqual({ code, hop: 0 });
    expect(requests).toEqual([]);
  });
});

describe("addresses it fetches", () => {
  test.for<[string, string]>([
    ["https://example.com/", "https://example.com/"],
    ["HTTPS://Example.COM/a/../b", "https://example.com/b"],
    ["http://example.com:8080/path?q=1", "http://example.com:8080/path?q=1"],
    ["https://bücher.example/", "https://xn--bcher-kva.example/"],
    ["https://localhost.example.com/", "https://localhost.example.com/"],
    ["https://1.1.1.1/", "https://1.1.1.1/"],
    ["https://0x01010101/", "https://1.1.1.1/"],
    ["http://11.0.0.1/", "http://11.0.0.1/"],
    ["http://100.63.255.255/", "http://100.63.255.255/"],
    ["http://100.128.0.1/", "http://100.128.0.1/"],
    ["http://172.15.255.255/", "http://172.15.255.255/"],
    ["http://172.32.0.1/", "http://172.32.0.1/"],
    ["http://169.255.0.1/", "http://169.255.0.1/"],
    ["http://192.0.3.1/", "http://192.0.3.1/"],
    ["http://198.20.0.1/", "http://198.20.0.1/"],
    ["http://223.255.255.255/", "http://223.255.255.255/"],
    ["https://[2606:4700:4700::1111]/", "https://[2606:4700:4700::1111]/"],
    ["https://[::ffff:1.1.1.1]/", "https://[::ffff:101:101]/"],
    ["https://[64:ff9b::1.1.1.1]/", "https://[64:ff9b::101:101]/"],
  ])("%s", async ([url, href]) => {
    const { get, requests } = platform(ok);
    const result = await get(url, { signal: RUN });
    expect(requests.map((request) => request.url)).toEqual([href]);
    expect(result).toEqual({
      url: href,
      status: 200,
      contentType: "text/plain",
      body: new TextEncoder().encode("ok"),
      truncated: false,
      headers: expect.anything(),
    });
  });

  test("gives the headers of the answer that ended the redirects, not of a redirect's", async () => {
    const { get } = platform((url) =>
      url.endsWith("/start")
        ? new Response(null, {
            status: 302,
            headers: [
              ["location", "/end"],
              ["cf-mitigated", "redirect"],
            ],
          })
        : new Response("no", { status: 403, headers: [["cf-mitigated", "challenge"]] }),
    );
    const result = await get("https://example.com/start", { signal: RUN });
    expect(result.headers?.get("cf-mitigated")).toBe("challenge");
  });

  test("passes a public name whatever it resolves to: without DNS only the platform's network can stop that", async () => {
    const { get, requests } = platform(ok);
    await get("http://127.0.0.1.nip.io/", { signal: RUN });
    expect(requests.map((request) => request.url)).toEqual(["http://127.0.0.1.nip.io/"]);
  });

  test("asks for GET with manual redirects, names Sylo, sends accept only when given, and passes a signal that aborts with the run's", async () => {
    const { get, requests } = platform(ok);
    const run = new AbortController();
    await get("https://example.com/", { signal: run.signal });
    await get("https://example.com/", { signal: run.signal, accept: "text/html" });
    expect(requests.map(({ init }) => [init.method, init.redirect, init.headers])).toEqual([
      ["GET", "manual", { "user-agent": USER_AGENT }],
      ["GET", "manual", { "user-agent": USER_AGENT, accept: "text/html" }],
    ]);
    const signal = requests[0]?.init.signal;
    expect(signal).not.toBe(run.signal);
    run.abort();
    expect(signal?.aborted).toBe(true);
  });

  test("names Sylo and a page about it in the user agent, the way crawlers do, and no browser", () => {
    expect(USER_AGENT).toMatch(/^Mozilla\/5\.0 \(compatible; Sylo\/\d+\.\d+; \+https:\/\/sylo\.im\/[a-z-]+\)$/);
  });

  test("returns error statuses and their bodies as they are", async () => {
    const { get } = platform(() => new Response("gone", { status: 410 }));
    const result = await get("https://example.com/", { signal: RUN });
    expect([result.status, new TextDecoder().decode(result.body)]).toEqual([410, "gone"]);
  });
});

describe("a POST", () => {
  test("sends the method, the body and the headers given, with the guard's own user agent", async () => {
    const { get, requests } = platform(ok);
    await get("https://example.com/hook", { signal: RUN, post: { body: '{"a":1}', headers: { "content-type": "application/json" } } });
    expect(requests[0]?.init).toMatchObject({
      method: "POST",
      body: '{"a":1}',
      headers: { "user-agent": USER_AGENT, "content-type": "application/json" },
      redirect: "manual",
    });
  });

  test("is never followed to another address: a redirect of a POST is refused, not repeated as a GET", async () => {
    const { get, requests } = platform((url) => (url.endsWith("/hook") ? redirect(307, "https://example.net/elsewhere") : ok(url)));
    expect(await refusal(get("https://example.com/hook", { signal: RUN, post: { body: "x", headers: {} } }))).toEqual({ code: "invalid_redirect", hop: 1 });
    expect(requests).toHaveLength(1);
  });

  test("still checks the address before any request", async () => {
    const { get, requests } = platform(ok);
    expect(await refusal(get("http://127.0.0.1/hook", { signal: RUN, post: { body: "x", headers: {} } }))).toMatchObject({ code: "address_not_allowed" });
    expect(requests).toEqual([]);
  });
});

describe("redirects", () => {
  test("sends the same headers at every hop", async () => {
    const { get, requests } = platform((url) => (url.endsWith("/start") ? redirect(302, "/next") : ok(url)));
    await get("https://example.com/start", { signal: RUN, accept: "text/html" });
    expect(requests.map(({ init }) => init.headers)).toEqual([
      { "user-agent": USER_AGENT, accept: "text/html" },
      { "user-agent": USER_AGENT, accept: "text/html" },
    ]);
  });

  test.for([301, 302, 303, 307, 308])("follows %i, resolving a relative location", async (status) => {
    const { get, requests } = platform((url) => (url.endsWith("/start") ? redirect(status, "next?x=1") : ok(url)));
    const result = await get("https://example.com/dir/start", { signal: RUN });
    expect(requests.map((request) => request.url)).toEqual(["https://example.com/dir/start", "https://example.com/dir/next?x=1"]);
    expect(result.url).toBe("https://example.com/dir/next?x=1");
  });

  test("checks every hop, and refuses the first that isn't public", async () => {
    const chain = new Map([
      ["https://example.com/a", redirect(302, "https://example.net/b")],
      ["https://example.net/b", redirect(307, "http://[::1]/c")],
    ]);
    const { get, requests } = platform((url) => chain.get(url) ?? ok(url));
    expect(await refusal(get("https://example.com/a", { signal: RUN }))).toEqual({ code: "address_not_allowed", hop: 2 });
    expect(requests.map((request) => request.url)).toEqual(["https://example.com/a", "https://example.net/b"]);
  });

  test.for<[string, FetchErrorCode]>([
    ["http://169.254.169.254/latest/meta-data/", "address_not_allowed"],
    ["http://2130706433/", "address_not_allowed"],
    ["http://localhost:8080/", "host_not_allowed"],
    ["file:///etc/hosts", "scheme_not_allowed"],
    ["https://ana:pw@example.com/", "credentials_in_url"],
    ["http://[", "invalid_redirect"],
  ])("refuses a redirect to %s", async ([location, code]) => {
    const { get, requests } = platform(() => redirect(302, location));
    expect(await refusal(get("https://example.com/", { signal: RUN }))).toEqual({ code, hop: 1 });
    expect(requests).toHaveLength(1);
  });

  test("stops past the redirect limit", async () => {
    const { get, requests } = platform((url) => redirect(302, `${url}x`));
    expect(await refusal(get("https://example.com/", { signal: RUN }))).toEqual({ code: "too_many_redirects", hop: 6 });
    expect(requests).toHaveLength(6);
  });

  test("follows as many as the limit allows", async () => {
    // Each hop adds an x to the path, up to `count` of them.
    const hops =
      (count: number): Answer =>
      (url) =>
        url.length - "https://example.com/".length < count ? redirect(302, `${url}x`) : ok(url);
    const five = platform(hops(5));
    expect((await five.get("https://example.com/", { signal: RUN })).url).toBe("https://example.com/xxxxx");
    expect(five.requests).toHaveLength(6);
    const three = platform(hops(3), withLimits({ maxRedirects: 2 }));
    expect(await refusal(three.get("https://example.com/", { signal: RUN }))).toEqual({ code: "too_many_redirects", hop: 3 });
  });

  test("asks the caller's vet of every address before it is requested, and refuses at the hop it says no to", async () => {
    const asked: [string, number][] = [];
    const hops: Record<string, string> = { "https://example.com/a": "https://cdn.example.net/b", "https://cdn.example.net/b": "https://example.org/c" };
    const { get, requests } = platform((url) => {
      const next = hops[url];
      return next === undefined ? ok(url) : redirect(302, next);
    });
    const vet = (address: string, hop: number): boolean => {
      asked.push([address, hop]);
      return !address.includes("example.org");
    };
    expect(await refusal(get("https://example.com/a", { signal: RUN, vet }))).toEqual({ code: "host_not_allowed", hop: 2 });
    expect(asked).toEqual([
      ["https://example.com/a", 0],
      ["https://cdn.example.net/b", 1],
      ["https://example.org/c", 2],
    ]);
    // The refused address was never requested.
    expect(requests.map(({ url }) => url)).toEqual(["https://example.com/a", "https://cdn.example.net/b"]);
    expect((await get("https://example.com/plain", { signal: RUN, vet: () => true })).status).toBe(200);
  });

  test("returns a redirect without a location, and statuses it doesn't follow, as they are", async () => {
    for (const response of [new Response(null, { status: 302 }), redirect(300, "/elsewhere"), redirect(304, "/elsewhere")]) {
      const { get, requests } = platform(() => response);
      expect((await get("https://example.com/", { signal: RUN })).status).toBe(response.status);
      expect(requests).toHaveLength(1);
    }
  });

  test("cancels each redirect's body instead of reading it", async () => {
    const hop = chunked([bytes(4)]);
    const { get } = platform((url) =>
      url.endsWith("/old") ? { status: 301, headers: { get: (name) => (name === "location" ? "/new" : null) }, body: hop.body } : ok(url),
    );
    await get("https://example.com/old", { signal: RUN });
    expect(hop.cancelled()).toBe(true);
  });
});

describe("limits", () => {
  const answer =
    (body: ByteStream): Answer =>
    () => ({ status: 200, headers: { get: () => null }, body });

  test("reads a body as long as the cap whole", async () => {
    const { get } = platform(answer(chunked([bytes(4), bytes(6)]).body), withLimits({ maxBytes: 10 }));
    const result = await get("https://example.com/", { signal: RUN });
    expect([result.body.byteLength, result.truncated]).toEqual([10, false]);
  });

  test("cuts a longer body at the cap and stops the download", async () => {
    const stream = chunked([bytes(4, 0x61), bytes(4, 0x62), bytes(4, 0x63), bytes(4, 0x64)]);
    const { get } = platform(answer(stream.body), withLimits({ maxBytes: 10 }));
    const result = await get("https://example.com/", { signal: RUN });
    expect(new TextDecoder().decode(result.body)).toBe("aaaabbbbcc");
    expect(result.truncated).toBe(true);
    expect(stream.cancelled()).toBe(true);
  });

  test("cuts a real response's stream too", async () => {
    const { get } = platform(() => new Response("x".repeat(100)), withLimits({ maxBytes: 10 }));
    const result = await get("https://example.com/", { signal: RUN });
    expect([result.body.byteLength, result.truncated]).toEqual([10, true]);
  });

  test("stops after the marker the caller names, whichever its case or chunk, and stops the download", async () => {
    const enc = (text: string) => new TextEncoder().encode(text);
    const stream = chunked([enc("<html><head><title>a</title></he"), enc("AD><body>"), enc("never read")]);
    const { get } = platform(answer(stream.body));
    const result = await get("https://example.com/", { signal: RUN, stopAfter: "</head>" });
    expect(new TextDecoder().decode(result.body)).toBe("<html><head><title>a</title></heAD><body>");
    expect(result.truncated).toBe(true);
    expect(stream.cancelled()).toBe(true);
  });

  test("reads a whole body that never holds the marker", async () => {
    const page = "<html><body>no head end</body></html>";
    const { get } = platform(() => new Response(page));
    const result = await get("https://example.com/", { signal: RUN, stopAfter: "</head>" });
    expect([result.body.byteLength, result.truncated]).toEqual([page.length, false]);
  });

  test("takes a lower cap from the caller, never a higher one", async () => {
    const { get } = platform(() => new Response("x".repeat(100)), withLimits({ maxBytes: 10 }));
    expect((await get("https://example.com/", { signal: RUN, maxBytes: 4 })).body.byteLength).toBe(4);
    expect((await get("https://example.com/", { signal: RUN, maxBytes: 50 })).body.byteLength).toBe(10);
  });

  test("asks for one time cap per fetch, of the limit's length", async () => {
    const { get, timeouts } = platform(ok);
    await get("https://example.com/", { signal: RUN });
    expect(timeouts).toEqual([FETCH_LIMITS.timeoutMs]);
  });

  test("times out a request that never answers, even when the platform ignores its signal", async () => {
    const { get, expire } = platform(() => NEVER);
    const pending = refusal(get("https://example.com/", { signal: RUN }));
    expire();
    expect(await pending).toEqual({ code: "timeout", hop: 0 });
  });

  test("times out a body that stalls, and stops the download", async () => {
    const stream = chunked([bytes(4)], true);
    const { get, expire } = platform(answer(stream.body));
    const pending = refusal(get("https://example.com/", { signal: RUN }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expire();
    expect(await pending).toEqual({ code: "timeout", hop: 0 });
    expect(stream.cancelled()).toBe(true);
  });

  test("counts the redirects against the same time cap", async () => {
    let expire = (): void => undefined;
    const fake = platform((url) => {
      if (url.endsWith("/old")) {
        return redirect(302, "/new");
      }
      expire();
      return NEVER;
    });
    expire = fake.expire;
    expect(await refusal(fake.get("https://example.com/old", { signal: RUN }))).toEqual({ code: "timeout", hop: 1 });
  });

  test("rejects with the run's own reason when the run stops, not with a FetchError", async () => {
    const { get } = platform(() => NEVER);
    const run = new AbortController();
    const stopped = new Error("stopped by the person");
    const pending = get("https://example.com/", { signal: run.signal });
    run.abort(stopped);
    await expect(pending).rejects.toBe(stopped);
  });

  test("reports a failed request as a network failure, keeping the cause for the error tracker", async () => {
    const failure = new TypeError("connection reset");
    const { get } = platform(() => Promise.reject(failure));
    const error = await get("https://example.com/", { signal: RUN }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(FetchError);
    expect(error).toMatchObject({ code: "network", hop: 0, cause: failure, message: "fetch failed: network" });
  });
});

describe("what the model sees", () => {
  test.for<[FetchErrorCode, number, string]>([
    ["invalid_url", 0, "error invalid_flag_value: That isn't a web address.\nhint: Give the whole address, starting with https://."],
    ["scheme_not_allowed", 0, "error not_allowed: Only http and https addresses can be fetched."],
    ["credentials_in_url", 0, "error not_allowed: Addresses with a user name or password can't be fetched."],
    ["host_not_allowed", 0, "error not_allowed: Only public web addresses can be fetched."],
    ["address_not_allowed", 0, "error not_allowed: Only public web addresses can be fetched."],
    ["address_not_allowed", 2, "error not_allowed: The page redirected to an address that can't be fetched."],
    ["scheme_not_allowed", 1, "error not_allowed: The page redirected to an address that can't be fetched."],
    ["invalid_redirect", 1, "error unavailable: The page redirected to an address that isn't valid."],
    ["too_many_redirects", 6, "error limit_reached: The page redirected too many times."],
    ["timeout", 0, "error unavailable: The site didn't answer in time."],
    ["network", 1, "error unavailable: The site couldn't be reached."],
  ])("%s at hop %i", ([code, hop, text]) => {
    expect(formatError(fetchModelError(new FetchError(code, { hop })))).toBe(text);
  });

  test("every code has fixed words that pass the error format", () => {
    for (const code of FETCH_ERROR_CODES) {
      for (const hop of [0, 1]) {
        expect(() => formatError(fetchModelError(new FetchError(code, { hop })))).not.toThrow();
      }
    }
  });
});
