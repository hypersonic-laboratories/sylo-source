// The map's own route (client protocol, rule 276 as amended): a style, a tile and a range of glyphs from the edge's own origin, and nothing else; none in production.
// biome-ignore-all lint/security/noSecrets: paths and addresses written out, which only look random.
import { describe, expect, it, vi } from "vitest";
import { isMapRoute, isTile, mapRoute, mapStyle } from "./map-route.ts";

const get = (path: string, init: RequestInit = {}): Request => new Request(`https://edge.example.com/v1/map/${path}`, init);
const tile = () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "application/x-protobuf" } });
const TEMPLATE_URL = "https://tiles.openfreemap.org/planet/20261101_080013_pt/{z}/{x}/{y}.pbf";
/** The source: its TileJSON names the dated path, every other address is a tile or a glyph range. */
const source = (over: (url: string) => Response | undefined = () => undefined) =>
  vi.fn(
    async (url: string, _init: RequestInit) =>
      over(url) ?? (url === "https://tiles.openfreemap.org/planet" ? Response.json({ tiles: [TEMPLATE_URL] }) : tile()),
  );

describe("the map route", () => {
  it("serves a theme's style whose tiles and fonts are the edge's own, and no third party's", async () => {
    for (const theme of ["light", "dark"]) {
      const response = await mapRoute(get(`style/${theme}.json`), { SYLO_ENV: "staging" });
      expect(response.status).toBe(200);
      const style = JSON.stringify(await response.json());
      expect(style).toContain("https://edge.example.com/v1/map/tiles/{z}/{x}/{y}.pbf");
      expect(style).toContain("https://edge.example.com/v1/map/fonts/{fontstack}/{range}.pbf");
      expect(style).not.toContain("openfreemap");
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
    }
    expect(JSON.stringify(mapStyle("light", "https://x.example"))).not.toBe(JSON.stringify(mapStyle("dark", "https://x.example")));
  });

  it("names the edge by https when a proxy in front handed it plain http, and keeps a local origin as it is", async () => {
    const styled = async (origin: string) =>
      JSON.stringify(await (await mapRoute(new Request(`${origin}/v1/map/style/light.json`), { SYLO_ENV: "local" })).json());
    expect(await styled("http://edge.example.com")).toContain("https://edge.example.com/v1/map/tiles/");
    expect(await styled("http://127.0.0.1:8787")).toContain("http://127.0.0.1:8787/v1/map/tiles/");
    // the emulator reaches a lane's edge on the machine at 10.0.2.2, over plain http
    expect(await styled("http://10.0.2.2:8787")).toContain("http://10.0.2.2:8787/v1/map/tiles/");
    expect(await styled("http://localhost:8787")).toContain("http://localhost:8787/v1/map/tiles/");
  });

  it("fetches a tile from the source with nothing of the request in it, and keeps it a day", async () => {
    const send = source();
    const response = await mapRoute(
      get("tiles/10/163/395.pbf", { headers: { cookie: "s=1", authorization: "Bearer t", "cf-connecting-ip": "192.0.2.9" } }),
      { SYLO_ENV: "local" },
      send,
    );
    expect(response.status).toBe(200);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(response.headers.get("cache-control")).toContain("max-age=86400");
    const [url, init] = send.mock.calls.at(-1) ?? ["", {}];
    expect(url).toBe("https://tiles.openfreemap.org/planet/20261101_080013_pt/10/163/395.pbf");
    expect(JSON.stringify(init.headers)).not.toMatch(/cookie|authorization|192\.0\.2/u);
  });

  it("is no open proxy: only a tile of the world, a glyph range of the style's fonts and a style, by GET", async () => {
    const send = source();
    const env = { SYLO_ENV: "staging" };
    for (const path of [
      "tiles/15/0/0.pbf",
      "tiles/3/8/0.pbf",
      "tiles/3/0/-1.pbf",
      "tiles/1/2/3.pbf/../x",
      "tiles/a/b/c.pbf",
      "fonts/Comic Sans/0-255.pbf",
      "fonts/Noto Sans Regular/../../x.pbf",
      "style/other.json",
      "https://evil.example/x",
      "%zz",
      "",
    ]) {
      expect((await mapRoute(get(path), env, send)).status, path).toBe(404);
    }
    expect((await mapRoute(get("tiles/1/0/0.pbf", { method: "POST" }), env, send)).status).toBe(405);
    expect(send).not.toHaveBeenCalled();
    expect((await mapRoute(get("fonts/Noto%20Sans%20Regular/0-255.pbf"), env, send)).status).toBe(200);
    expect(send).toHaveBeenCalledWith("https://tiles.openfreemap.org/fonts/Noto%20Sans%20Regular/0-255.pbf", expect.anything());
    expect(isTile(14, 16383, 0)).toBe(true);
    expect(isTile(14, 16384, 0)).toBe(false);
    expect(isMapRoute("/v1/map/style/light.json")).toBe(true);
    expect(isMapRoute("/v1/place")).toBe(false);
  });

  it("serves nothing in production or an unknown deployment, and an empty tile where the source has none", async () => {
    const send = source();
    for (const SyloEnv of ["production", undefined, "home"]) {
      expect((await mapRoute(get("tiles/1/0/0.pbf"), { SYLO_ENV: SyloEnv }, send)).status, String(SyloEnv)).toBe(404);
      expect((await mapRoute(get("style/light.json"), { SYLO_ENV: SyloEnv }, send)).status, String(SyloEnv)).toBe(404);
    }
    expect(send).not.toHaveBeenCalled();
    const sea = await mapRoute(
      get("tiles/1/0/0.pbf"),
      { SYLO_ENV: "staging" },
      source((url) => (url.includes("/20261101_") ? new Response("", { status: 404 }) : undefined)),
    );
    expect(sea.status).toBe(204);
    const broken = await mapRoute(
      get("tiles/1/0/0.pbf"),
      { SYLO_ENV: "staging" },
      source((url) => (url.includes("/20261101_") ? new Response("", { status: 500 }) : undefined)),
    );
    expect(broken.status).toBe(502);
  });
});
