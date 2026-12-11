// Reading a blob with the person's backend token: the bytes as served, or a content-free code for every way it can fail.
import { describe, expect, it } from "vitest";
import { readBlob } from "./blobs.ts";

const ORIGIN = "https://api.example.com";

describe("reading a blob", () => {
  it("asks for it with the person's token and gives back its bytes", async () => {
    const asked: string[] = [];
    const target = {
      origin: ORIGIN,
      backendToken: async () => "token-1",
      fetch: async (url: string, init: RequestInit) => {
        asked.push(`${init.method} ${url} ${new Headers(init.headers).get("authorization")}`);
        return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      },
    };
    expect(await readBlob(target, "blob-1")).toEqual({ ok: true, bytes: new Uint8Array([1, 2, 3]) });
    expect(asked).toEqual([`GET ${ORIGIN}/v1/blobs/blob-1 Bearer token-1`]);
  });

  it("says why not: the backend's code, the status, no network, no token, or an id that isn't one", async () => {
    const answer = (response: () => Promise<Response>) => ({ origin: ORIGIN, backendToken: async () => "t", fetch: response });
    expect(
      await readBlob(
        answer(async () => Response.json({ error: "blob_not_found" }, { status: 404 })),
        "b",
      ),
    ).toEqual({ ok: false, code: "blob_not_found" });
    expect(
      await readBlob(
        answer(async () => new Response("", { status: 502 })),
        "b",
      ),
    ).toEqual({ ok: false, code: "http_502" });
    expect(
      await readBlob(
        answer(async () => Promise.reject(new Error("offline"))),
        "b",
      ),
    ).toEqual({ ok: false, code: "network" });
    const noToken = { origin: ORIGIN, backendToken: () => Promise.reject(new Error("signed out")) };
    expect(await readBlob(noToken, "b")).toEqual({ ok: false, code: "unauthenticated" });
    expect(
      await readBlob(
        answer(async () => new Response("")),
        "../v1/ark-wrap",
      ),
    ).toEqual({ ok: false, code: "invalid" });
  });
});
