// The platform seam: a phone build opens the crypto core through the native binding (crypto.native.ts, which Metro takes for iOS and Android),
// the web build from the module it serves (crypto.ts). The binding is stood in for by the WebAssembly module, which takes the same calls; on
// the web, compiling what was fetched gives the module Node loaded. A phone build without the binding: unlinked-binding.test.ts.
import { type InstanceOptions, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openCrypto as phoneCrypto } from "./crypto.native.ts";
import { openCrypto as webCrypto } from "./crypto.ts";
import { CryptoUnavailable } from "./open-crypto.ts";

const binding = vi.hoisted(() => ({ asked: [] as InstanceOptions[], module: undefined as object | undefined, server: undefined as string | undefined }));

// the install's pin: none, as on every install of a build that offers no server of the person's own, unless a test pins one
vi.mock("../platform/storage.ts", () => ({ installPin: async () => (binding.server === undefined ? undefined : { keyId: binding.server }) }));

vi.mock("@sylo/crypto-mobile", () => ({
  createSyloCrypto: (options: InstanceOptions): SyloCrypto => {
    binding.asked.push(options);
    if (binding.module === undefined) {
      throw new Error("no module");
    }
    return SyloCrypto.instantiate(binding.module, options);
  },
}));

const cachedModule = await loadModule();
binding.module = cachedModule;
/** What the stand-in server answers for the module: the WebAssembly header, which the spy on `compile` takes for the module. */
const SERVED = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

const fetched: string[] = [];
const compiled: Uint8Array[] = [];

beforeEach(() => {
  binding.asked.length = 0;
  fetched.length = 0;
  compiled.length = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    fetched.push(url);
    return url === "/sylo_crypto.wasm" ? new Response(SERVED) : new Response(null, { status: 404 });
  });
  vi.spyOn(WebAssembly, "compile").mockImplementation(async (bytes) => {
    compiled.push(new Uint8Array(bytes instanceof ArrayBuffer ? bytes : bytes.buffer));
    return cachedModule;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("on a phone", () => {
  it("opens the core through the native binding, for the build's environment, and fetches nothing", async () => {
    const crypto = await phoneCrypto("staging");
    expect(binding.asked).toEqual([{ environment: "staging" }]);
    expect(crypto.environment).toBe("staging");
    expect(crypto.createDevDevice().info().identity).toHaveLength(32);
    expect(fetched).toEqual([]);
    expect(compiled).toEqual([]);
  });

  it("asks a pinned install's instance for its server, and takes the instance once it names that server back", async () => {
    binding.server = "Kq3vX9-fT2_mZ8yLpW4nR7sB1cD5eH0jA6gU-oVxYiQ";
    try {
      const crypto = await phoneCrypto("staging");
      expect(binding.asked).toHaveLength(1);
      expect(binding.asked[0]?.environment).toBe("staging");
      const asked = binding.asked[0]?.server;
      expect(asked).toHaveLength(32);
      expect(crypto.server).toEqual(asked);
    } finally {
      binding.server = undefined;
    }
  });
});

describe("on the web", () => {
  // Breaks if a browser tab's instance is made with anything but its environment: only the desktop window keeps a pin (core/platform/storage.ts)
  it("makes a browser tab's instance with its environment alone, as before", async () => {
    const instantiate = vi.spyOn(SyloCrypto, "instantiate");
    const crypto = await webCrypto("local");
    expect(instantiate.mock.calls.map(([, options]) => options)).toEqual([{ environment: "local" }]);
    expect(crypto.server).toBeUndefined();
  });

  it("opens the module the build serves, and never the native binding", async () => {
    const crypto = await webCrypto("local");
    expect(fetched).toEqual(["/sylo_crypto.wasm"]);
    expect(compiled).toEqual([SERVED]);
    expect(crypto.environment).toBe("local");
    expect(crypto.createDevDevice().info().identity).toHaveLength(32);
    expect(binding.asked).toEqual([]);
  });

  // breaks when the module is fetched whole and then compiled: the browser can't compile while it downloads, nor start from its cache of the compiled code
  it("compiles the module while it downloads where the server says it is WebAssembly", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      fetched.push(url);
      return new Response(SERVED, { headers: { "content-type": "application/wasm" } });
    });
    const streamed: Uint8Array[] = [];
    vi.spyOn(WebAssembly, "compileStreaming").mockImplementation(async (source) => {
      streamed.push(new Uint8Array(await (await source).arrayBuffer()));
      return cachedModule;
    });
    const crypto = await webCrypto("local");
    expect(streamed).toEqual([SERVED]);
    expect(compiled).toEqual([]);
    expect(crypto.createDevDevice().info().identity).toHaveLength(32);
  });

  it("compiles a module served under another type whole, as streaming would refuse it", async () => {
    vi.stubGlobal("fetch", async () => new Response(SERVED, { headers: { "content-type": "application/octet-stream" } }));
    const streaming = vi.spyOn(WebAssembly, "compileStreaming");
    await webCrypto("local");
    expect(streaming).not.toHaveBeenCalled();
    expect(compiled).toEqual([SERVED]);
  });

  /** Streaming as a browser has it (the WebAssembly web API): a response whose type, trimmed, is not exactly application/wasm is refused with a TypeError. */
  function browserStreaming(streamed: Uint8Array[]) {
    return vi.spyOn(WebAssembly, "compileStreaming").mockImplementation(async (source) => {
      const response = await source;
      if ((response.headers.get("content-type") ?? "").trim().toLowerCase() !== "application/wasm") {
        throw new TypeError("WebAssembly response has unsupported MIME type");
      }
      streamed.push(new Uint8Array(await response.arrayBuffer()));
      return cachedModule;
    });
  }

  // breaks when a WebAssembly type with a parameter goes to streaming, which refuses it: the core never opens, and a companion makes no proof
  it("opens a module served as WebAssembly with a parameter or a near name, which streaming refuses", async () => {
    for (const type of ["application/wasm; charset=utf-8", "application/wasm-x", " Application/WASM "]) {
      compiled.length = 0;
      const streamed: Uint8Array[] = [];
      browserStreaming(streamed);
      vi.stubGlobal("fetch", async () => new Response(SERVED, { headers: { "content-type": type } }));
      const crypto = await webCrypto("local");
      expect([...streamed, ...compiled], type).toEqual([SERVED]);
      expect(crypto.createDevDevice().info().identity).toHaveLength(32);
    }
  });

  // breaks when a refused stream is the end of it: a response streaming won't take (a proxy's, an extension's) is compiled whole instead
  it("compiles the module whole when streaming refuses a response served as WebAssembly", async () => {
    vi.spyOn(WebAssembly, "compileStreaming").mockRejectedValue(new TypeError("Response body is unusable"));
    vi.stubGlobal("fetch", async () => new Response(SERVED, { headers: { "content-type": "application/wasm" } }));
    const crypto = await webCrypto("local");
    expect(compiled).toEqual([SERVED]);
    expect(crypto.createDevDevice().info().identity).toHaveLength(32);
  });

  // breaks when a tab open across a deploy that changed the module gives up: its page names a file the new deploy no longer has
  it("asks once for the plain name when the module the page names is gone", async () => {
    const named = "/assets/crypto/sylo_crypto-0123456789abcdef.wasm";
    vi.stubGlobal("document", { querySelector: (selector: string) => (selector === 'meta[name="sylo-crypto"]' ? { content: named } : null) });
    // only a WebAssembly module compiles: the app's own page, answered for a path the site no longer has, does not
    vi.spyOn(WebAssembly, "compile").mockImplementation(async (bytes) => {
      const read = new Uint8Array(bytes instanceof ArrayBuffer ? bytes : bytes.buffer);
      if (read[0] !== 0x00 || read[1] !== 0x61) {
        throw new WebAssembly.CompileError("expected magic word 00 61 73 6d");
      }
      compiled.push(read);
      return cachedModule;
    });
    const page = () => new Response("<!doctype html><html></html>", { headers: { "content-type": "text/html" } });
    for (const gone of [page, () => new Response(null, { status: 404 })]) {
      fetched.length = 0;
      vi.stubGlobal("fetch", async (url: string) => {
        fetched.push(url);
        return url === "/sylo_crypto.wasm" ? new Response(SERVED) : gone();
      });
      const crypto = await webCrypto("local");
      expect(fetched).toEqual([named, "/sylo_crypto.wasm"]);
      expect(crypto.createDevDevice().info().identity).toHaveLength(32);
    }
  });

  // breaks when the page fetches a fixed name: a name that never changes can't be kept for good, so each load asks the server again
  it("fetches the module by the name the page gives it", async () => {
    const meta = { content: "/assets/crypto/sylo_crypto-0123456789abcdef.wasm" };
    vi.stubGlobal("document", { querySelector: (selector: string) => (selector === 'meta[name="sylo-crypto"]' ? meta : null) });
    vi.stubGlobal("fetch", async (url: string) => {
      fetched.push(url);
      return new Response(SERVED);
    });
    await webCrypto("local");
    expect(fetched).toEqual(["/assets/crypto/sylo_crypto-0123456789abcdef.wasm"]);
  });

  it("says the core is unavailable where the module isn't served", async () => {
    vi.stubGlobal("fetch", async () => new Response(null, { status: 404 }));
    await expect(webCrypto("local")).rejects.toThrow(CryptoUnavailable);
    await expect(webCrypto("local")).rejects.toMatchObject({ reason: "load" });
  });

  it("says the core didn't load where the server answers the path with a page, which is no module", async () => {
    vi.stubGlobal("fetch", async () => new Response("<!doctype html><html></html>", { status: 200, headers: { "content-type": "text/html" } }));
    vi.spyOn(WebAssembly, "compile").mockRejectedValue(new WebAssembly.CompileError("expected magic word 00 61 73 6d"));
    const failure = await webCrypto("local").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CryptoUnavailable);
    expect(failure).toMatchObject({ reason: "load" });
    expect((failure as Error).cause).toBeInstanceOf(WebAssembly.CompileError);
  });

  it("says the core didn't load where a module won't start, keeping why", async () => {
    const broken = new Error("the module won't start");
    vi.spyOn(SyloCrypto, "instantiate").mockImplementation(() => {
      throw broken;
    });
    const failure = await webCrypto("local").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CryptoUnavailable);
    expect(failure).toMatchObject({ reason: "load", cause: broken });
  });

  it("says a browser without WebAssembly can't run it", async () => {
    vi.stubGlobal("WebAssembly", undefined);
    await expect(webCrypto("local")).rejects.toMatchObject({ name: "CryptoUnavailable", reason: "no_webassembly" });
    expect(fetched).toEqual([]);
  });
});
