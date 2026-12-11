// The logins' payload, a dev user's plain keeping of it, and what the box's own answers and settings are read and written as.
import { describe, expect, it } from "vitest";
import type { BackendAnswer } from "../sylo-backend.ts";
import type { LiveIntent } from "../sylo-keys.ts";
import { siteOf, tabsOf } from "./browser-tasks.ts";
import { languageEnv } from "./life.ts";
import { decodeLogins, encodeLogins, type KeptLogins, PlainLogins, SealedLogins } from "./logins.ts";

function memoryKept(): { get(key: string): unknown; put(key: string, value: unknown): void; delete(key: string): boolean; keys(): string[] } {
  const kept = new Map<string, unknown>();
  return {
    get: (key) => kept.get(key),
    put: (key, value) => void kept.set(key, value),
    delete: (key) => kept.delete(key),
    keys: () => [...kept.keys()],
  };
}

const LOGINS: KeptLogins = {
  format: "chrome-logins-1",
  archive: new Uint8Array([0x1f, 0x8b, 0x0a, 0x00, 0xff]),
  tabs: ["https://example.com/a", "https://example.com/b"],
};

describe("the logins' payload", () => {
  it("holds the format, the tabs and the archive's bytes as they came, a line break among them included", () => {
    expect(decodeLogins(encodeLogins(LOGINS))).toEqual(LOGINS);
  });

  it("refuses what isn't one", () => {
    for (const text of ["", "no line", '{"format":1,"tabs":[]}\nx', '{"format":"f","tabs":"x"}\nx', '{"format":"f","tabs":[]}\n']) {
      expect(decodeLogins(new TextEncoder().encode(text)), text).toBeUndefined();
    }
  });
});

describe("a dev user's logins", () => {
  it("are kept in the object's storage in pieces, the ones a smaller save no longer needs taken away", async () => {
    const kept = memoryKept();
    const vault = new PlainLogins(kept, () => undefined);
    expect(await vault.load()).toEqual({ outcome: "none" });
    const large: KeptLogins = { ...LOGINS, archive: new Uint8Array(2.5 * (1 << 20)).fill(7) };
    expect(await vault.save(large)).toBe(true);
    expect(kept.keys().filter((key) => key.startsWith("box.logins.plain.")).length).toBe(3);
    const found = await vault.load();
    const loaded = found.outcome === "kept" ? found.logins : undefined;
    // Compared by hand: a deep comparison of megabytes takes longer than the test may.
    expect([loaded?.format, loaded?.tabs, loaded?.archive.length, loaded?.archive.every((byte) => byte === 7)]).toEqual([
      large.format,
      large.tabs,
      large.archive.length,
      true,
    ]);
    await vault.save(LOGINS);
    expect(kept.keys().filter((key) => key.startsWith("box.logins.plain.")).length).toBe(1);
    expect(await vault.load()).toEqual({ outcome: "kept", logins: LOGINS });
  });
});

describe("an account's logins as a load finds them", () => {
  const Intent = { idText: "intent" } as LiveIntent;

  // Sealing is the crypto core's, which another test runs: here it's a mark, so what each answer of the backend's leads to shows.
  function sealed(answer: BackendAnswer<Uint8Array>, options: { readonly keys?: boolean; readonly opens?: Uint8Array } = {}) {
    const kept = memoryKept();
    kept.put("box.logins", { id: "blob-1" });
    return {
      kept,
      vault: new SealedLogins({
        keys: {
          liveFor: () => Intent,
          seal: (_ctx, plaintext) => plaintext,
          open: () => {
            if (options.opens === undefined) {
              throw new Error("didn't open");
            }
            return options.opens;
          },
        },
        backend: {
          putBlob: async () => ({ ok: true, body: {} }),
          getBlob: async () => answer,
          deleteBlob: async () => ({ ok: true, body: {} }),
        },
        kept,
        profile: async () => (options.keys === false ? undefined : Intent),
        random: (bytes) => new Uint8Array(bytes),
        log: () => undefined,
        failed: () => undefined,
      }),
    };
  }

  it("is kept when it opens and reads, and none when nothing is kept, the blob is gone or what opens doesn't read", async () => {
    const payload = encodeLogins(LOGINS);
    expect(await sealed({ ok: true, body: payload }, { opens: payload }).vault.load()).toMatchObject({ outcome: "kept", logins: LOGINS });
    const empty = sealed({ ok: true, body: payload }, { opens: payload });
    empty.kept.delete("box.logins");
    expect(await empty.vault.load()).toEqual({ outcome: "none" });
    expect(await sealed({ ok: false, status: 404, code: "blob_not_found" }).vault.load()).toMatchObject({ outcome: "none" });
    expect(await sealed({ ok: true, body: payload }, { opens: new Uint8Array([1, 2]) }).vault.load()).toMatchObject({ outcome: "none" });
  });

  it("is unavailable, so no box saves over it, without the profile scope's keys, when the backend refuses, or when it doesn't open", async () => {
    const payload = encodeLogins(LOGINS);
    expect(await sealed({ ok: true, body: payload }, { keys: false, opens: payload }).vault.load()).toMatchObject({ outcome: "unavailable" });
    expect(await sealed({ ok: false, status: 403, code: "not_in_intent" }).vault.load()).toMatchObject({ outcome: "unavailable" });
    expect(await sealed({ ok: false, status: 0, code: "unreachable" }).vault.load()).toMatchObject({ outcome: "unavailable" });
    expect(await sealed({ ok: true, body: payload }).vault.load()).toMatchObject({ outcome: "unavailable" });
  });

  it("says how long the key and the blob took, from a clock that is told", async () => {
    const payload = encodeLogins(LOGINS);
    let clock = 0;
    const lines: string[] = [];
    const kept = memoryKept();
    kept.put("box.logins", { id: "blob-1" });
    const vault = new SealedLogins({
      keys: { liveFor: () => Intent, seal: (_ctx, plaintext) => plaintext, open: () => payload },
      backend: {
        putBlob: async () => ({ ok: true, body: {} }),
        getBlob: async () => ({ ok: true, body: payload }),
        deleteBlob: async () => ({ ok: true, body: {} }),
      },
      kept,
      profile: async () => Intent,
      random: (bytes) => new Uint8Array(bytes),
      log: (event, fields) => void lines.push(`${event} ${JSON.stringify(fields)}`),
      failed: () => undefined,
      now: () => {
        clock += 10;
        return clock;
      },
    });
    const found = await vault.load();
    expect(found).toMatchObject({ outcome: "kept", timing: { keyMs: 10, fetchMs: 20 } });
    expect(lines).toEqual([`box.logins {"op":"load","outcome":"loaded","size":${payload.length},"key_ms":10,"fetch_ms":20}`]);
  });
});

describe("what the box says and is told", () => {
  it("reads the tabs' addresses from tabs_list, the current one last", () => {
    const text = ["Tabs:", '  t1 "Menu (this one) " https://example.com/menu', '  t2 (this one) "Book" https://example.com/book', '  t4 "" about:blank'].join(
      "\n",
    );
    expect(tabsOf(text)).toEqual(["https://example.com/menu", "about:blank", "https://example.com/book"]);
  });

  it("names a page's site by its host, without www, and none for an address that isn't on the web", () => {
    expect(siteOf("https://www.example.com/a?b")).toBe("example.com");
    expect(siteOf("http://shop.example.com:8080/")).toBe("shop.example.com");
    expect(siteOf("about:blank")).toBeUndefined();
    expect(siteOf("not an address")).toBeUndefined();
  });

  it("gives Chrome the person's language as Linux names it, and nothing for a tag it can't name", () => {
    expect(languageEnv("es-MX")).toEqual({ LANGUAGE: "es_MX:es", LANG: "es_MX.UTF-8" });
    expect(languageEnv("pt")).toEqual({ LANGUAGE: "pt", LANG: "pt.UTF-8" });
    expect(languageEnv(undefined)).toEqual({});
    expect(languageEnv("es-MX; rm -rf")).toEqual({});
    expect(languageEnv("EN-us")).toEqual({});
  });
});
