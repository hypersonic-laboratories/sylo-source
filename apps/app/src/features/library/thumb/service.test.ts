// The thumbnail service: one job at a time under a pacer, a page read once and drawn only where a renderer is, a file's own address for pictures, kept per
// item in memory, dropped when its tile is gone, asked again after a passing refusal and never after a final one.
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import type { FileRef } from "@sylo/protocol/client/files";
import { describe, expect, it, vi } from "vitest";

import { createPacer } from "../../../core/chat/pictures";
import { itemFromDocument, itemFromFile } from "../stored";
import type { LibraryItem } from "../types";
import { THUMB_ASSET_MAX } from "./host";
import { createThumbs, HOST_LOST, PER_MINUTE, READ_AHEAD, RETRY_MS, type Read, type ThumbDeps } from "./service";
import type { ThumbSpec } from "./spec";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

const file = (over: Partial<FileRef> = {}): FileRef =>
  ({
    id: "FFFFFFFFFFFFFFFFFFFFFF",
    name: "page.html",
    media: "text/html",
    size: 2000,
    path: undefined,
    sha256: "h1",
    at: "2026-11-02T10:00:00.000Z",
    source: { kind: "output" },
    ...over,
  }) as unknown as FileRef;

/** The first bytes of a PNG that says it is `w` by `h` pixels. */
const pngOf = (w: number, h: number) =>
  new Uint8Array([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    0,
    0,
    0,
    13,
    0x49,
    0x48,
    0x44,
    0x52,
    w >>> 24,
    w >>> 16,
    w >>> 8,
    w,
    h >>> 24,
    h >>> 16,
    h >>> 8,
    h,
    8,
    6,
  ]);
const PNG = pngOf(64, 48);
const URI = "data:image/jpeg;base64,/9j/4AAQ";

function rig(over: Partial<ThumbDeps> = {}) {
  let now = 1_000;
  const timers: { run: () => void; at: number }[] = [];
  const reads: ThumbSpec[] = [];
  const answers: Read[] = [];
  const pace = vi.fn(async () => undefined);
  const deps: ThumbDeps = {
    read: async (spec) => {
      reads.push(spec);
      return answers.shift() ?? { kind: "bytes", bytes: new TextEncoder().encode("<h1>x</h1>") };
    },
    renderer: () => async () => URI,
    pace,
    now: () => now,
    after: (run, ms) => {
      timers.push({ run, at: now + ms });
      return timers.length;
    },
    clear: () => undefined,
    base64: (bytes) => btoa(String.fromCharCode(...bytes)),
    ...over,
  };
  return {
    thumbs: createThumbs(deps),
    reads,
    answers,
    pace,
    timers,
    advance: (ms: number) => {
      now += ms;
      for (const t of timers.splice(0).filter((t) => t.at <= now)) t.run();
    },
  };
}

const settle = () => new Promise((done) => setTimeout(done, 0));
const html = (over: Partial<FileRef> = {}): LibraryItem => itemFromFile(file(over));

describe("a page", () => {
  it("is read once, drawn by the renderer, and held: the tile gets a picture", async () => {
    const r = rig();
    const item = html();
    r.thumbs.want(item);
    await settle();
    expect(r.reads).toHaveLength(1);
    expect(r.thumbs.peek(item)).toEqual({ t: "image", uri: URI });
    // asked for again by another tile of it (the pane): no second read
    r.thumbs.want(item);
    await settle();
    expect(r.reads).toHaveLength(1);
  });

  it("is not read at all while no renderer can draw it, and is when one comes", async () => {
    let renderer: (() => ReturnType<ThumbDeps["renderer"]>) | undefined;
    const r = rig({ renderer: () => renderer?.() });
    const item = html();
    r.thumbs.want(item);
    await settle();
    expect(r.reads).toHaveLength(0);
    renderer = () => async () => URI;
    r.thumbs.renderersChanged();
    await settle();
    expect(r.reads).toHaveLength(1);
    expect(r.thumbs.peek(item)).toBeDefined();
  });

  it("stays as it was drawn when the renderer says it cannot draw it, and is not asked again", async () => {
    const r = rig({ renderer: () => async () => undefined });
    const item = html();
    r.thumbs.want(item);
    await settle();
    expect(r.thumbs.peek(item)).toBeUndefined();
    r.advance(10 * 60_000);
    await settle();
    expect(r.reads).toHaveLength(1);
  });
});

describe("pictures, where no renderer is (a build without the native view): handed to the tile as they are", () => {
  it("a PNG is its own address, by its signature; a file called .png that is HTML is never handed to a decoder", async () => {
    const r = rig({ renderer: () => undefined });
    const png = itemFromFile(file({ id: "PPPPPPPPPPPPPPPPPPPPPP", name: "a.png", media: "image/png" }));
    r.answers.push({ kind: "bytes", bytes: PNG });
    r.thumbs.want(png);
    await settle();
    expect(r.thumbs.peek(png)).toEqual({ t: "image", uri: `data:image/png;base64,${btoa(String.fromCharCode(...PNG))}` });
    const fake = itemFromFile(file({ id: "QQQQQQQQQQQQQQQQQQQQQQ", name: "b.png", media: "image/png" }));
    r.answers.push({ kind: "bytes", bytes: new TextEncoder().encode("<html><script>alert(1)</script>") });
    r.thumbs.want(fake);
    await settle();
    expect(r.thumbs.peek(fake)).toBeUndefined();
  });

  it("an SVG is drawn only as an image after the viewer's own check (no DOCTYPE, no entity)", async () => {
    const r = rig({ renderer: () => undefined });
    const ok = itemFromFile(file({ id: "SSSSSSSSSSSSSSSSSSSSSS", name: "logo.svg", media: "image/svg+xml" }));
    const evil = itemFromFile(file({ id: "TTTTTTTTTTTTTTTTTTTTTT", name: "evil.svg", media: "image/svg+xml" }));
    r.answers.push({ kind: "bytes", bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>') });
    r.answers.push({ kind: "bytes", bytes: new TextEncoder().encode('<!DOCTYPE svg [<!ENTITY a "b">]><svg xmlns="http://www.w3.org/2000/svg"/>') });
    r.thumbs.want(ok);
    r.thumbs.want(evil);
    await settle();
    await settle();
    expect(r.thumbs.peek(ok)).toMatchObject({ t: "image" });
    expect((r.thumbs.peek(ok) as { uri: string }).uri.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(r.thumbs.peek(evil)).toBeUndefined();
  });
});

describe("drawings and pictures go through the same renderer as pages", () => {
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle r="4"/></svg>';
  const jobs: { source: string; kind: string | undefined }[] = [];
  const renderer = () => async (source: string, _id: string, kind?: string) => (jobs.push({ source, kind }), URI);

  it("an SVG is handed to the renderer as its text, a PNG as its address, and the tile gets the bitmap the renderer made", async () => {
    jobs.length = 0;
    const r = rig({ renderer });
    const svg = itemFromFile(file({ id: "SSSSSSSSSSSSSSSSSSSSSS", name: "logo.svg", media: "image/svg+xml" }));
    const png = itemFromFile(file({ id: "PPPPPPPPPPPPPPPPPPPPPP", name: "a.png", media: "image/png" }));
    r.answers.push({ kind: "bytes", bytes: new TextEncoder().encode(SVG) }, { kind: "bytes", bytes: PNG });
    r.thumbs.want(svg);
    r.thumbs.want(png);
    await settle();
    await settle();
    expect(jobs).toEqual([
      { source: SVG, kind: "svg" },
      { source: `data:image/png;base64,${btoa(String.fromCharCode(...PNG))}`, kind: "image" },
    ]);
    expect(r.thumbs.peek(svg)).toEqual({ t: "image", uri: URI });
    expect(r.thumbs.peek(png)).toEqual({ t: "image", uri: URI });
  });

  it("an SVG the viewer would refuse never reaches the renderer, and a text file's head is never drawn by it", async () => {
    jobs.length = 0;
    const r = rig({ renderer });
    const evil = itemFromFile(file({ id: "TTTTTTTTTTTTTTTTTTTTTT", name: "evil.svg", media: "image/svg+xml" }));
    const csv = itemFromFile(file({ id: "UUUUUUUUUUUUUUUUUUUUUU", name: "a.csv", media: "text/csv" }));
    r.answers.push({ kind: "bytes", bytes: new TextEncoder().encode('<!DOCTYPE svg [<!ENTITY a "b">]><svg xmlns="http://www.w3.org/2000/svg"/>') });
    r.answers.push({ kind: "bytes", bytes: new TextEncoder().encode("a,b\n1,2") });
    r.thumbs.want(evil);
    r.thumbs.want(csv);
    await settle();
    await settle();
    expect(jobs).toEqual([]);
    expect(r.thumbs.peek(evil)).toBeUndefined();
    expect(r.thumbs.peek(csv)).toEqual({ t: "text", text: "a,b\n1,2" });
  });

  it("waits for the platform's renderer to mount, reading nothing, and then draws it with it (never plain)", async () => {
    jobs.length = 0;
    let there: ReturnType<typeof renderer> | undefined;
    const r = rig({ renderer: () => there, rendering: () => true });
    const svg = itemFromFile(file({ id: "SSSSSSSSSSSSSSSSSSSSSS", name: "logo.svg", media: "image/svg+xml" }));
    r.answers.push({ kind: "bytes", bytes: new TextEncoder().encode(SVG) });
    r.thumbs.want(svg);
    await settle();
    expect(r.reads).toHaveLength(0);
    expect(r.thumbs.peek(svg)).toBeUndefined();
    there = renderer();
    r.thumbs.renderersChanged();
    await settle();
    await settle();
    expect(jobs).toEqual([{ source: SVG, kind: "svg" }]);
    expect(r.thumbs.peek(svg)).toEqual({ t: "image", uri: URI });
  });

  it("where the platform has no renderer, they are drawn plain at once and that is not put, so a device with a renderer draws them", async () => {
    const r = rig({ renderer: () => undefined, rendering: () => false });
    const svg = itemFromFile(file({ id: "SSSSSSSSSSSSSSSSSSSSSS", name: "logo.svg", media: "image/svg+xml" }));
    r.answers.push({ kind: "bytes", bytes: new TextEncoder().encode(SVG) });
    r.thumbs.want(svg);
    await settle();
    expect((r.thumbs.peek(svg) as { uri: string }).uri.startsWith("data:image/svg+xml;base64,")).toBe(true);
  });

  it("one the renderer can not take (its address is larger than the host takes) is drawn plain", async () => {
    jobs.length = 0;
    const r = rig({ renderer, base64: () => "A".repeat(THUMB_ASSET_MAX) });
    const png = itemFromFile(file({ id: "PPPPPPPPPPPPPPPPPPPPPP", name: "a.png", media: "image/png" }));
    r.answers.push({ kind: "bytes", bytes: PNG });
    r.thumbs.want(png);
    await settle();
    expect(jobs).toEqual([]);
    expect((r.thumbs.peek(png) as { uri: string }).uri.startsWith("data:image/png;base64,")).toBe(true);
  });
});

describe("text files", () => {
  it("keep their first lines", async () => {
    const r = rig();
    const csv = itemFromFile(file({ name: "cities.csv", media: "text/csv" }));
    r.answers.push({ kind: "bytes", bytes: new TextEncoder().encode("city,pop\nLisbon,545000\n") });
    r.thumbs.want(csv);
    await settle();
    expect(r.thumbs.peek(csv)).toEqual({ t: "text", text: "city,pop\nLisbon,545000" });
  });
});

describe("pacing and who is asked", () => {
  it("takes a turn from the pacer for every read, one job at a time", async () => {
    let live = 0;
    let most = 0;
    const r = rig({
      read: async () => {
        live += 1;
        most = Math.max(most, live);
        await settle();
        live -= 1;
        return { kind: "bytes", bytes: new TextEncoder().encode("<p>x</p>") };
      },
    });
    for (let i = 0; i < 5; i += 1) r.thumbs.want(html({ id: `ID${i}`.padEnd(22, "A") }));
    for (let i = 0; i < 12; i += 1) await settle();
    expect(r.pace).toHaveBeenCalledTimes(5);
    expect(most).toBe(1);
  });

  it("reads ahead of the drawing, draws in the order the tiles asked, and one at a time", async () => {
    const asked: string[] = [];
    const drawn: string[] = [];
    let drawing = 0;
    let most = 0;
    let readsAtFirstDraw = -1;
    const r = rig({
      readAhead: 3,
      read: async (spec) => {
        asked.push(spec.from.id);
        await settle();
        return { kind: "bytes", bytes: new TextEncoder().encode(`<p>${spec.from.id}</p>`) };
      },
      renderer: () => async (source, id) => {
        drawing += 1;
        most = Math.max(most, drawing);
        if (readsAtFirstDraw < 0) readsAtFirstDraw = asked.length;
        drawn.push(id);
        await settle();
        drawing -= 1;
        return URI;
      },
    });
    const ids = ["A", "B", "C", "D", "E", "F"].map((c) => c.repeat(22));
    for (const id of ids) r.thumbs.want(html({ id }));
    for (let i = 0; i < 40; i += 1) await settle();
    // three bodies were in hand before the first picture was made, never more than one drawing at once, and the order is the tiles'
    expect(readsAtFirstDraw).toBe(3);
    expect(most).toBe(1);
    expect(drawn).toEqual(ids.map((id) => id));
    expect(r.thumbs.waiting()).toBe(0);
  });

  it("reads a Library of 15 unseen items in one burst, without waiting for the pacer", async () => {
    let slept = 0;
    let now = 0;
    const r = rig({
      readAhead: READ_AHEAD,
      pace: createPacer({
        limit: PER_MINUTE,
        windowMs: 60_000,
        now: () => now,
        sleep: async (ms) => {
          slept += 1;
          now += ms;
        },
      }),
    });
    for (let i = 0; i < 15; i += 1) r.thumbs.want(html({ id: `ID${String(i).padStart(2, "0")}`.padEnd(22, "A") }));
    for (let i = 0; i < 80; i += 1) await settle();
    expect(slept).toBe(0);
    expect(r.reads).toHaveLength(15);
    expect(r.thumbs.waiting()).toBe(0);
  });

  it("drops a job whose tile left before its turn, and reads nothing for it", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((open) => {
      release = open;
    });
    let first = true;
    const r = rig({
      pace: async () => {
        if (first) {
          first = false;
          await gate;
        }
      },
    });
    const a = html({ id: "A".repeat(22) });
    const b = html({ id: "B".repeat(22) });
    const letGoA = r.thumbs.want(a);
    r.thumbs.want(b);
    letGoA();
    release?.();
    for (let i = 0; i < 6; i += 1) await settle();
    expect(r.reads.map((s) => s.from.id)).toEqual(["B".repeat(22)]);
  });

  it("asks again after a passing refusal (busy, no keys) at 5 s, 30 s and 2 min, then stops until the tile is shown again", async () => {
    const r = rig();
    const item = html();
    for (let i = 0; i < 4; i += 1) r.answers.push({ kind: "refused", code: "busy" });
    const leave = r.thumbs.want(item);
    await settle();
    expect(r.reads).toHaveLength(1);
    for (const [i, wait] of RETRY_MS.entries()) {
      r.advance(wait + 5);
      await settle();
      await settle();
      expect(r.reads, `after ${wait} ms`).toHaveLength(i + 2);
    }
    r.advance(10 * 60_000);
    await settle();
    expect(r.reads).toHaveLength(4);
    expect(r.thumbs.peek(item)).toBeUndefined();
    // the tile scrolled away and is shown again: one more try, and now it is answered
    leave();
    r.thumbs.want(item);
    await settle();
    expect(r.reads).toHaveLength(5);
    expect(r.thumbs.peek(item)).toBeDefined();
  });

  it("does not ask again after a final refusal (not_found, mismatch)", async () => {
    const r = rig();
    const item = html();
    r.answers.push({ kind: "refused", code: "mismatch" });
    r.thumbs.want(item);
    await settle();
    r.advance(10 * 60_000);
    await settle();
    expect(r.reads).toHaveLength(1);
  });
});

describe("keeping", () => {
  it("drops an item's thumbnail from memory when the item is gone", async () => {
    const r = rig();
    const item = html();
    r.thumbs.want(item);
    await settle();
    r.thumbs.drop(item.id);
    expect(r.thumbs.peek(item)).toBeUndefined();
  });

  it("makes an item again when how it is made changes though its bytes did not", async () => {
    const r = rig();
    const asPage = html({ name: "mark.html", media: "text/html" });
    r.thumbs.want(asPage);
    await settle();
    expect(r.reads).toHaveLength(1);
    // the same item and hash, now an SVG: the page's picture is not its picture
    const asDrawing = html({ name: "mark.svg", media: "image/svg+xml" });
    expect(r.thumbs.peek(asDrawing)).toBeUndefined();
    r.answers.push({ kind: "bytes", bytes: new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><path d="M0 0h4v4z"/></svg>') });
    r.thumbs.want(asDrawing);
    await settle();
    expect(r.reads).toHaveLength(2);
  });

  it("keeps nothing of an item that went while its thumbnail was being made", async () => {
    let finish: (uri: string) => void = () => undefined;
    const r = rig({ renderer: () => () => new Promise<string>((done) => (finish = done)) });
    const item = html();
    r.thumbs.want(item);
    await settle();
    r.thumbs.drop(item.id);
    finish(URI);
    await settle();
    expect(r.thumbs.peek(item)).toBeUndefined();
  });

  it("holds none of a session after it ends", async () => {
    const r = rig();
    const item = html();
    r.thumbs.want(item);
    await settle();
    r.thumbs.forget();
    expect(r.thumbs.peek(item)).toBeUndefined();
    expect(r.thumbs.waiting()).toBe(0);
  });

  it("lets the least recently used go past its memory budget", async () => {
    const r = rig({ keepChars: 3 * URI.length + 5 });
    const items = [1, 2, 3, 4].map((n) => html({ id: `K${n}`.padEnd(22, "A") }));
    for (const item of items) {
      r.thumbs.want(item);
      await settle();
    }
    expect(r.thumbs.peek(items[0] as LibraryItem)).toBeUndefined();
    expect(r.thumbs.peek(items[3] as LibraryItem)).toBeDefined();
  });
});

describe("a drawing saved as a document", () => {
  const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="4" cx="5" cy="5"/></svg>';
  const drawing = (title: string, excerpt: string, id = "DDDDDDDDDDDDDDDDDDDDDD"): LibraryItem =>
    itemFromDocument({
      id,
      kind: "document",
      format: "md",
      title,
      version: 1,
      state: "ready",
      excerpt,
      bytes: excerpt.length,
      at: "2026-11-02T10:00:00.000Z",
      changedAt: "2026-11-02T10:00:00.000Z",
      kept: false,
    } as ArtifactRef);

  it("is read as its words and drawn by the renderer as a drawing, never as text and never as a page", async () => {
    const seen: (string | undefined)[] = [];
    const r = rig({ renderer: () => async (_source, _id, kind) => (seen.push(kind), URI) });
    const item = drawing("logo.svg", SVG);
    r.answers.push({ kind: "text", text: SVG });
    r.thumbs.want(item);
    await settle();
    expect(r.reads[0]).toMatchObject({ how: "svg", from: { kind: "document" } });
    expect(seen).toEqual(["svg"]);
    expect(r.thumbs.peek(item)).toEqual({ t: "image", uri: URI });
  });

  it("is its own address where there is no renderer", async () => {
    const r = rig({ renderer: () => undefined });
    const item = drawing("logo.svg", SVG);
    r.answers.push({ kind: "text", text: SVG });
    r.thumbs.want(item);
    await settle();
    expect((r.thumbs.peek(item) as { uri: string }).uri.startsWith("data:image/svg+xml;base64,")).toBe(true);
  });

  it("is not drawn when the decoder should not be given it (a DOCTYPE or an entity)", async () => {
    const r = rig();
    const item = drawing("evil.svg", SVG, "EEEEEEEEEEEEEEEEEEEEEE");
    r.answers.push({ kind: "text", text: `<!DOCTYPE svg [<!ENTITY a "b">]>${SVG}` });
    r.thumbs.want(item);
    await settle();
    expect(r.thumbs.peek(item)).toBeUndefined();
  });
});

describe("a picture that declares more pixels than it is worth", () => {
  const png = (id: string) => itemFromFile(file({ id, name: "bomb.png", media: "image/png" }));

  it("is never given to the renderer, and never drawn plain by the tile: its header decides, and it keeps its designed face for good", async () => {
    const renders = vi.fn(async () => URI);
    const r = rig({ renderer: () => renders });
    const bomb = png("BBBBBBBBBBBBBBBBBBBBBB");
    r.answers.push({ kind: "bytes", bytes: pngOf(60_000, 60_000) });
    r.thumbs.want(bomb);
    await settle();
    expect(renders).not.toHaveBeenCalled();
    expect(r.thumbs.peek(bomb)).toBeUndefined();
    r.advance(10 * 60_000);
    await settle();
    expect(r.reads).toHaveLength(1);
    // with no renderer at all (the plain path) the address is not handed to the tile either
    const plain = rig({ renderer: () => undefined });
    const again = png("CCCCCCCCCCCCCCCCCCCCCC");
    plain.answers.push({ kind: "bytes", bytes: pngOf(60_000, 60_000) });
    plain.thumbs.want(again);
    await settle();
    expect(plain.thumbs.peek(again)).toBeUndefined();
  });

  it("is refused for the pixels in all, not only a long side, and a picture whose header can not be read is not decoded either", async () => {
    const renders = vi.fn(async () => URI);
    const r = rig({ renderer: () => renders });
    const wide = png("DDDDDDDDDDDDDDDDDDDDDD");
    const cut = png("EEEEEEEEEEEEEEEEEEEEEE");
    r.answers.push({ kind: "bytes", bytes: pngOf(8000, 8000) });
    r.answers.push({ kind: "bytes", bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6, 7, 8]) });
    r.thumbs.want(wide);
    r.thumbs.want(cut);
    await settle();
    await settle();
    expect(renders).not.toHaveBeenCalled();
    expect(r.thumbs.peek(wide)).toBeUndefined();
    expect(r.thumbs.peek(cut)).toBeUndefined();
  });

  it("is drawn when it is a phone photo's size", async () => {
    const renders = vi.fn(async () => URI);
    const r = rig({ renderer: () => renders });
    const photo = png("FFFFFFFFFFFFFFFFFFFFFE");
    r.answers.push({ kind: "bytes", bytes: pngOf(4032, 3024) });
    r.thumbs.want(photo);
    await settle();
    expect(renders).toHaveBeenCalledTimes(1);
    expect(r.thumbs.peek(photo)).toEqual({ t: "image", uri: URI });
  });

  it("is the same for a drawing: an SVG that declares a bomb is not drawn, by the renderer or plain", async () => {
    const bomb = '<svg xmlns="http://www.w3.org/2000/svg" width="100000" height="100000"><circle r="4"/></svg>';
    const renders = vi.fn(async () => URI);
    for (const renderer of [() => renders, () => undefined] as const) {
      const r = rig({ renderer });
      const svg = itemFromFile(file({ id: "SSSSSSSSSSSSSSSSSSSSSB", name: "bomb.svg", media: "image/svg+xml" }));
      r.answers.push({ kind: "bytes", bytes: new TextEncoder().encode(bomb) });
      r.thumbs.want(svg);
      await settle();
      expect(r.thumbs.peek(svg)).toBeUndefined();
    }
    expect(renders).not.toHaveBeenCalled();
  });
});

describe("a host that was lost", () => {
  it("is asked again later, not given up on for good: one file that killed the view does not blank the tile", async () => {
    let lost = true;
    const renders = vi.fn(async () => (lost ? HOST_LOST : URI));
    const r = rig({ renderer: () => renders });
    const item = html();
    r.thumbs.want(item);
    await settle();
    expect(renders).toHaveBeenCalledTimes(1);
    expect(r.thumbs.peek(item)).toBeUndefined();
    lost = false;
    r.advance((RETRY_MS[0] ?? 0) + 10);
    await settle();
    await settle();
    expect(renders).toHaveBeenCalledTimes(2);
    expect(r.thumbs.peek(item)).toEqual({ t: "image", uri: URI });
  });

  it("is still given up on after the retries, so a page that always kills the view is not drawn for ever", async () => {
    const renders = vi.fn(async () => HOST_LOST);
    const r = rig({ renderer: () => renders });
    const item = html();
    r.thumbs.want(item);
    for (let step = 0; step < 8; step += 1) {
      await settle();
      r.advance(130_000);
    }
    await settle();
    expect(renders.mock.calls.length).toBeLessThanOrEqual(RETRY_MS.length + 1);
    expect(r.thumbs.peek(item)).toBeUndefined();
  });

  it("is told apart from a page that can not be drawn, which is final", async () => {
    const renders = vi.fn(async () => undefined);
    const r = rig({ renderer: () => renders });
    r.thumbs.want(html());
    await settle();
    r.advance(10 * 60_000);
    await settle();
    expect(renders).toHaveBeenCalledTimes(1);
  });
});
