// Where pages sit on the globe (./place over ./nodes): the sample world exactly where it has always been, and worlds of one, two,
// three, eight and sixty pages, as notes that name subjects make them, each with room for its names.
import { describe, expect, it } from "vitest";
import { derivedEntries } from "../pages/derived";
import { devNotes, type PAGES_DEV_WORLDS } from "../pages/dev-worlds";
import { drawnPages } from "../pages/view";

import { pairsOf, placeNodes } from "./nodes";
import { farBands, placeOnGlobe, RING_THETA } from "./place";

const NOW = Date.UTC(2026, 9, 13, 9, 41);

// the app's own types know no Node: the file system is asked for by name, for the one file this reads
const fs = (await import("node:fs" as string)) as { readFileSync(path: URL, encoding: "utf8"): string };
const MOCK = fs.readFileSync(new URL("../mock.ts", import.meta.url), "utf8");

/** The sample world as the globe places it, read from the sample pages' own file: each page's id, name, short name, ring and links. */
function sampleWorld() {
  return MOCK.split(/^ {4}\{$/m)
    .slice(1)
    .map((block: string) => {
      const body = block.slice(0, block.search(/^ {4}\},?$/m));
      const field = (name: string) => body.match(new RegExp(`^ {6}${name}: "([^"]*)",$`, "m"))?.[1];
      const short = field("short");
      return {
        id: field("id") as string,
        name: field("name") as string,
        ...(short === undefined ? {} : { short }),
        ring: Number(body.match(/^ {6}ring: (\d),$/m)?.[1]) as 1 | 2 | 3,
        links: [...body.slice(body.search(/^ {6}links: \[/m)).matchAll(/\{ to: "([^"]+)"/g)].map((found) => ({ to: found[1] as string })),
      };
    });
}

/** Where every page of the sample world sat before any of this was touched (origin/main 0726524), to four places. */
const SAMPLE_PLACES = `you 0.0000,0.0000,1.0000
maya -0.3781,-0.3781,0.8451
sam 0.2599,-0.5102,0.8199
pepper 0.5305,0.0840,0.8435
nora 0.9180,0.1454,0.3691
priya 0.1447,0.9135,0.3802
dan -0.5622,0.3556,-0.7466
home -0.5191,0.2645,0.8127
casalume 0.4114,-0.8075,0.4227
dentist 0.9377,-0.1485,-0.3140
montreal 0.2404,0.9169,-0.3185
arbour 0.0825,0.5212,0.8495
aircanada 0.0177,0.6566,-0.7540
tap 0.6644,0.6644,-0.3421
passportca -0.5017,-0.3791,-0.7775
northside -0.8889,0.3535,-0.2914
lisbon 0.6499,0.6499,0.3941
birthday -0.6458,-0.6458,0.4073
noredeyes 0.3318,0.6043,-0.7243
aquarium -0.5716,-0.7566,-0.3175
raptors -0.4289,0.8419,-0.3276
running 0.2937,-0.5764,-0.7626`;

type Placed = { id: string; ring: number; w: number; x: number; y: number; z: number };

function placed(pages: Parameters<typeof placeNodes>[0] & Parameters<typeof pairsOf>[0]): Placed[] {
  const nodes = placeNodes(pages);
  const at = placeOnGlobe(nodes, pairsOf(pages));
  return nodes.map((node) => ({ ...node, ...(at.get(node.id) as { x: number; y: number; z: number }) }));
}

/** The pages a dev world's notes make, as the globe is handed them: the drawn ones. */
function world(name: (typeof PAGES_DEV_WORLDS)[number]) {
  return drawnPages(derivedEntries(devNotes(name, NOW), NOW));
}

/** pt between two pages' centres on a phone's globe (its reference radius), measured over the surface. */
function apart(a: Placed, b: Placed): number {
  return 170 * Math.acos(Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y + a.z * b.z)));
}

describe("the sample world's globe", () => {
  it("reads the sample pages' file as the globe does: you and twenty-one pages, in rings of five, five and eleven, thirty links", () => {
    const pages = sampleWorld();
    expect(pages).toHaveLength(22);
    expect([1, 2, 3].map((ring) => pages.filter((page) => page.id !== "you" && page.ring === ring).length)).toEqual([5, 5, 11]);
    expect(pairsOf(pages)).toHaveLength(30);
  });

  it("puts every page exactly where it was", () => {
    const now = placed(sampleWorld())
      .map((page) => `${page.id} ${page.x.toFixed(4)},${page.y.toFixed(4)},${page.z.toFixed(4)}`)
      .join("\n")
      .replaceAll("-0.0000", "0.0000");
    expect(now).toBe(SAMPLE_PLACES);
  });

  it("keeps the far side in its two bands", () => {
    expect(farBands(11)).toEqual([RING_THETA[3], RING_THETA[4]]);
    const far = placed(sampleWorld()).filter((page) => page.ring === 3);
    const band = (page: Placed) => farBands(11).findIndex((theta) => Math.abs(Math.acos(page.z) - theta) < 0.05);
    expect(far.map(band).sort()).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1]);
  });
});

describe("a world of few pages", () => {
  it("is you alone at the front where no fact names a subject", () => {
    expect(placed(world("none"))).toEqual([expect.objectContaining({ id: "you", ring: 0, x: 0, y: 0, z: 1 })]);
  });

  it.each(["one", "two", "three", "eight"] as const)("%s: every page on the near side, in its ring, clear of you and of each other", (name) => {
    const pages = placed(world(name));
    const you = pages.find((page) => page.id === "you") as Placed;
    expect(you).toMatchObject({ x: 0, y: 0, z: 1 });
    for (const page of pages) {
      expect(Number.isFinite(page.x) && Number.isFinite(page.y) && Number.isFinite(page.z), page.id).toBe(true);
      expect(Math.hypot(page.x, page.y, page.z)).toBeCloseTo(1, 9);
      if (page.id === "you") continue;
      // rings one and two face you at rest
      expect(page.z, page.id).toBeGreaterThan(0.3);
      expect(Math.abs(Math.acos(page.z) - RING_THETA[page.ring as 1 | 2]), page.id).toBeLessThan(0.05);
      // its disc and its name clear yours
      expect(apart(page, you), page.id).toBeGreaterThan(you.w / 2 + page.w / 2);
    }
    const others = pages.filter((page) => page.id !== "you");
    for (const a of others) for (const b of others) if (a.id < b.id) expect(apart(a, b), `${a.id} ${b.id}`).toBeGreaterThan((a.w + b.w) / 2);
  });

  it("puts a first page where the eye starts, up and to the left of you, and a second across from it", () => {
    const [, first] = placed(world("one"));
    expect(first?.x).toBeLessThan(-0.3);
    expect(first?.y).toBeLessThan(-0.3);
    const [, a, b] = placed(world("two"));
    expect((a as Placed).x * (b as Placed).x + (a as Placed).y * (b as Placed).y).toBeLessThan(0);
  });
});

describe("a world of sixty pages", () => {
  it("fills the inner ring with five and the second with ten, and takes the far side in as many bands as its pages need", () => {
    const pages = placed(world("sixty"));
    expect(pages).toHaveLength(61);
    expect([1, 2, 3].map((ring) => pages.filter((page) => page.ring === ring).length)).toEqual([5, 10, 45]);
    const bands = farBands(45);
    expect(bands).toHaveLength(4);
    const far = pages.filter((page) => page.ring === 3);
    const band = (page: Placed) => bands.findIndex((theta) => Math.abs(Math.acos(page.z) - theta) < 0.05);
    expect(far.every((page) => band(page) >= 0)).toBe(true);
    const counts = bands.map((_, at) => far.filter((page) => band(page) === at).length);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(45);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
  });

  it("takes a third band past fourteen far pages and a fourth past twenty-eight, and no sooner", () => {
    expect([11, 14, 15, 28, 29, 45].map((count) => farBands(count).length)).toEqual([2, 2, 3, 3, 4, 4]);
  });

  it("lets no two discs meet, on any ring", () => {
    const pages = placed(world("sixty"));
    const met: string[] = [];
    // a far-side disc is 14 pt across at the front, 16 on the wide web's larger globe: kept a disc's width apart either way
    for (const a of pages) for (const b of pages) if (a.id < b.id && apart(a, b) < 32) met.push(`${a.id} ${b.id} ${apart(a, b).toFixed(1)}`);
    expect(met).toEqual([]);
  });

  it("parts the far side as two bands never could: its nearest two discs well clear, where two bands put two on top of each other", () => {
    const pages = placed(world("sixty")).filter((page) => page.ring === 3);
    let nearest = Infinity;
    for (const a of pages) for (const b of pages) if (a.id < b.id) nearest = Math.min(nearest, apart(a, b));
    // two bands of twenty-two and twenty-three left two discs 24 pt apart, on top of each other
    expect(nearest).toBeGreaterThan(36);
  });

  it("spaces each band of a full far side evenly, its pages as far apart where the circle closes as anywhere else", () => {
    for (const count of [15, 29, 33, 45, 47, 58]) {
      // far sides of every size the bands change at: nothing linked (each page takes the widest gap), a chain of links, and every
      // page linked to one inner page up and to the left, so they all aim at one angle past the circle's close
      const loose = Array.from({ length: count }, (_, at) => ({ id: `far-${count}-${at}`, ring: 3 as const, w: 60 + (at % 5) * 9 }));
      const nodes = [{ id: "you", ring: 0 as const, w: 54 }, { id: "inner", ring: 1 as const, w: 60 }, ...loose];
      const chain = loose.slice(1).map((node, at) => ({ a: (loose[at] as { id: string }).id, b: node.id }));
      const one = loose.map((node) => ({ a: "inner", b: node.id }));
      for (const links of [[], chain, one]) {
        const at = placeOnGlobe(nodes, links);
        const bands = farBands(count);
        const angles = bands.map(() => [] as number[]);
        for (const node of loose) {
          const v = at.get(node.id) as { x: number; y: number; z: number };
          const band = bands.findIndex((theta) => Math.abs(Math.acos(v.z) - theta) < 0.05);
          expect(band, node.id).toBeGreaterThanOrEqual(0);
          angles[band]?.push(Math.atan2(v.y, v.x));
        }
        // each band holds a page in every so many slots round the circle, and never two closer than that
        const step = (2 * Math.PI) / Math.ceil(count / bands.length);
        for (const band of angles) {
          band.sort((a, b) => a - b);
          band.forEach((angle, i) => {
            const next = i + 1 < band.length ? (band[i + 1] as number) : (band[0] as number) + 2 * Math.PI;
            expect(next - angle, `${count} pages`).toBeGreaterThan(step * 0.99);
          });
        }
      }
    }
  });

  it("draws no more than sixty of seventy-two, and places only those", () => {
    const pages = placed(world("over"));
    expect(pages).toHaveLength(61);
  });
});
