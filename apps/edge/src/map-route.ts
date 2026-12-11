// The map a `Map` card draws (client protocol, rules 1098 to 1100, and the amended 276): its style, tiles and fonts, served from the edge's own origin so a device
// fetches nothing from a third party and no tile server sees who looks at which area. They come from OpenFreeMap's public vector tiles (OpenStreetMap data, no key)
// through this route, cached at the edge, so the tile source can be swapped for our own PMTiles in this file alone. A tile is the same for everyone and the route takes
// no credential and no address: the request names a tile, and nothing of the person reaches the upstream. Only staging and local serve it (a deployment with no `Map`
// has no use for it), and only a tile, a font range or a style of a fixed shape: the route is no open proxy. Logs say the status, never the path.

import { type Deployment, readDeployment } from "./env.ts";

export const MAP_PATH = "/v1/map/";
const UPSTREAM = "https://tiles.openfreemap.org";
/** OpenFreeMap's vector tiles end at zoom 14: a map zoomed past it draws the tiles of 14 larger (over-zoom). */
export const MAP_MAX_ZOOM = 14;
const TILE = /^tiles\/(\d{1,2})\/(\d{1,5})\/(\d{1,5})\.pbf$/u;
const FONT = /^fonts\/(Noto Sans (?:Regular|Bold|Italic))\/(\d{1,5}-\d{1,5})\.pbf$/u;
const STYLE = /^style\/(light|dark)\.json$/u;
/** What a browser or the edge keeps a tile for: map data changes by the week. */
const KEEP_SECONDS = 86_400;

/**
 * The origin a device reaches the edge by: https for a host name, as a tunnel or proxy in front of a local edge hands it plain http, which a phone refuses to fetch tiles
 * over. `localhost` and an address (the emulator's 10.0.2.2, a machine on the network) are reached directly, as they are.
 */
function publicOrigin(url: URL): string {
  const direct = url.hostname === "localhost" || url.hostname.startsWith("[") || /^\d{1,3}(\.\d{1,3}){3}$/u.test(url.hostname);
  return direct ? url.origin : `https://${url.host}`;
}

export interface MapRouteEnv {
  readonly SYLO_ENV?: string | undefined;
}

export type MapFetch = (url: string, init: RequestInit) => Promise<Response>;

/** The source's tiles are under a dated path its TileJSON names (the bare path answers an empty tile). The edge's own cache keeps that answer an hour, so a tile costs no second trip. */
const SOURCE = `${UPSTREAM}/planet`;
const TEMPLATE = /^https:\/\/tiles\.openfreemap\.org\/planet\/[0-9a-z_]{1,40}\/\{z\}\/\{x\}\/\{y\}\.pbf$/u;
const HOUR_SECONDS = 3600;

async function tileTemplate(send: MapFetch): Promise<string | undefined> {
  const answer = await send(SOURCE, { headers: { accept: "application/json" }, cf: { cacheEverything: true, cacheTtl: HOUR_SECONDS } } as RequestInit);
  if (!answer.ok) {
    await answer.body?.cancel();
    return undefined;
  }
  const named = ((await answer.json()) as { tiles?: unknown }).tiles;
  const url = Array.isArray(named) ? named[0] : undefined;
  return typeof url === "string" && TEMPLATE.test(url) ? url : undefined;
}

/** Whether a deployment serves the map: where a lab mode runs, never production. */
export function offersMapRoute(deployment: Deployment | undefined): boolean {
  return deployment === "local" || deployment === "staging";
}

/** Whether a request names a path of the map route, so the Worker routes it here. */
export function isMapRoute(pathname: string): boolean {
  return pathname.startsWith(MAP_PATH);
}

/** Public, key-free map data a page of any origin may read, as the web app does from its own. */
const CORS: Readonly<Record<string, string>> = Object.freeze({
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET",
  "access-control-max-age": "600",
});

const REFUSALS: Readonly<Record<number, string>> = Object.freeze({ 404: "Not found", 405: "Method not allowed", 502: "Bad gateway" });

function gone(status: number): Response {
  return new Response(REFUSALS[status] ?? "Not found", {
    status,
    headers: { "cache-control": "no-store", ...CORS },
  });
}

/** Whether `z/x/y` is a tile of the world: a zoom within the source's and a column and row inside it. */
export function isTile(z: number, x: number, y: number): boolean {
  return Number.isInteger(z) && z >= 0 && z <= MAP_MAX_ZOOM && x >= 0 && x < 2 ** z && y >= 0 && y < 2 ** z;
}

type Theme = "light" | "dark";

interface Palette {
  readonly land: string;
  readonly water: string;
  readonly park: string;
  readonly building: string;
  readonly road: string;
  readonly casing: string;
  readonly text: string;
  readonly halo: string;
}

const PALETTES: Readonly<Record<Theme, Palette>> = Object.freeze({
  light: Object.freeze({
    land: "#f3f1ec",
    water: "#cfe1ee",
    park: "#dde8d0",
    building: "#e5e1d9",
    road: "#ffffff",
    casing: "#d9d5cc",
    text: "#4a4d52",
    halo: "#f3f1ec",
  }),
  dark: Object.freeze({
    land: "#1c1e22",
    water: "#16293a",
    park: "#1f2a21",
    building: "#25282d",
    road: "#363a41",
    casing: "#17191c",
    text: "#b7bbc3",
    halo: "#1c1e22",
  }),
});

const ROADS: readonly string[] = Object.freeze(["motorway", "trunk", "primary", "secondary", "tertiary", "minor", "service"]);
const FONT_STACK: readonly string[] = Object.freeze(["Noto Sans Regular"]);

/** The style of a map in `theme`, whose sources, fonts and sprite-free symbols all point at `origin`, the edge's own. */
export function mapStyle(theme: Theme, origin: string): Readonly<Record<string, unknown>> {
  const c = PALETTES[theme];
  const width = (narrow: number, wide: number) => ["interpolate", ["linear"], ["zoom"], 10, narrow, 18, wide];
  const label = (id: string, source: string, filter: unknown[], size: number, extra: Record<string, unknown> = {}) => ({
    id,
    type: "symbol",
    source: "tiles",
    "source-layer": source,
    filter,
    layout: { "text-field": ["coalesce", ["get", "name:latin"], ["get", "name"]], "text-font": FONT_STACK, "text-size": size, ...extra },
    paint: { "text-color": c.text, "text-halo-color": c.halo, "text-halo-width": 1.2 },
  });
  return {
    version: 8,
    name: `sylo-${theme}`,
    sources: {
      tiles: {
        type: "vector",
        tiles: [`${origin}${MAP_PATH}tiles/{z}/{x}/{y}.pbf`],
        minzoom: 0,
        maxzoom: MAP_MAX_ZOOM,
        attribution: "© OpenStreetMap contributors, OpenFreeMap",
      },
    },
    glyphs: `${origin}${MAP_PATH}fonts/{fontstack}/{range}.pbf`,
    layers: [
      { id: "background", type: "background", paint: { "background-color": c.land } },
      { id: "park", type: "fill", source: "tiles", "source-layer": "park", paint: { "fill-color": c.park } },
      {
        id: "grass",
        type: "fill",
        source: "tiles",
        "source-layer": "landcover",
        filter: ["in", "class", "grass", "wood"],
        paint: { "fill-color": c.park, "fill-opacity": 0.7 },
      },
      { id: "water", type: "fill", source: "tiles", "source-layer": "water", paint: { "fill-color": c.water } },
      { id: "building", type: "fill", source: "tiles", "source-layer": "building", minzoom: 14, paint: { "fill-color": c.building } },
      {
        id: "road-casing",
        type: "line",
        source: "tiles",
        "source-layer": "transportation",
        filter: ["in", "class", ...ROADS],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": c.casing, "line-width": width(1.4, 14) },
      },
      {
        id: "road",
        type: "line",
        source: "tiles",
        "source-layer": "transportation",
        filter: ["in", "class", ...ROADS],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": c.road, "line-width": width(0.8, 11) },
      },
      label("road-name", "transportation_name", ["has", "name"], 11, { "symbol-placement": "line", "text-max-angle": 30 }),
      label("place", "place", ["in", "class", "city", "town", "suburb", "neighbourhood", "village"], 13, { "text-transform": "none" }),
    ],
  };
}

/** Where the source has the thing a path names, or undefined for any path that is not a tile of the world or a glyph range of the style's fonts. */
async function upstreamOf(rest: string, send: MapFetch): Promise<string | undefined | "unreachable"> {
  const tile = rest.match(TILE);
  if (tile !== null && isTile(Number(tile[1]), Number(tile[2]), Number(tile[3]))) {
    let source: string | undefined;
    try {
      source = await tileTemplate(send);
    } catch {
      source = undefined;
    }
    return source === undefined
      ? "unreachable"
      : source
          .replace("{z}", tile[1] ?? "")
          .replace("{x}", tile[2] ?? "")
          .replace("{y}", tile[3] ?? "");
  }
  const font = rest.match(FONT);
  return font === null ? undefined : `${UPSTREAM}/fonts/${encodeURIComponent(font[1] ?? "")}/${font[2]}.pbf`;
}

/** `GET /v1/map/...`: the style of a theme, a vector tile, or a range of glyphs of one of the three fonts the style names; any other path or method is a plain refusal. */
export async function mapRoute(request: Request, env: MapRouteEnv, send: MapFetch = (url, init) => fetch(url, init)): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== "GET") {
    return gone(405);
  }
  if (!offersMapRoute(readDeployment(env.SYLO_ENV))) {
    return gone(404);
  }
  let rest: string;
  try {
    rest = decodeURIComponent(url.pathname.slice(MAP_PATH.length));
  } catch {
    return gone(404);
  }
  const style = rest.match(STYLE);
  if (style !== null) {
    return Response.json(mapStyle(style[1] === "dark" ? "dark" : "light", publicOrigin(url)), {
      headers: { "cache-control": `public, max-age=${KEEP_SECONDS}`, ...CORS },
    });
  }
  const upstream = await upstreamOf(rest, send);
  if (upstream === undefined) {
    return gone(404);
  }
  if (upstream === "unreachable") {
    return gone(502);
  }
  const answer = await send(upstream, { headers: { accept: "application/x-protobuf" }, cf: { cacheEverything: true, cacheTtl: KEEP_SECONDS } } as RequestInit);
  if (!answer.ok) {
    await answer.body?.cancel();
    // A tile the source has none of (open sea) is an empty one to the map, never an error.
    return answer.status === 404 ? new Response(null, { status: 204, headers: { "cache-control": `public, max-age=${KEEP_SECONDS}`, ...CORS } }) : gone(502);
  }
  return new Response(answer.body, { headers: { "content-type": "application/x-protobuf", "cache-control": `public, max-age=${KEEP_SECONDS}`, ...CORS } });
}
