// The keeper joined to the app (./keep.ts), run with its edges stood in: the cache's seal and wipe, a shelf in memory, and pictures as addresses
// in memory. Each case is a glitch a person would have seen: a picture that did not come back, a background that blanked, the last account's
// picture shown to the next.

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PictureSeal, PictureShelf } from "@/design/backdrop/keeper";

const edges = vi.hoisted(() => ({
  sealers: [] as ((seal: unknown) => void)[],
  wipes: [] as (() => void)[],
  files: new Map<string, Uint8Array>(),
  let: [] as string[],
  shown: 0,
  shelf: undefined as unknown,
  disk: new Map<string, string>(),
  /** The device's own mode, as Appearance answers it. */
  scheme: "light" as "light" | "dark",
}));

vi.mock("@/api/config", () => ({ MOCK: false }));
// the device's own storage, kept across the "launches" below (the stand-in colour is read from it as the app opens)
vi.mock("react-native-mmkv", () => ({
  createMMKV: () => ({
    getString: (key: string) => edges.disk.get(key),
    set: (key: string, value: string) => void edges.disk.set(key, String(value)),
    remove: (key: string) => edges.disk.delete(key),
    contains: (key: string) => edges.disk.has(key),
    getNumber: () => undefined,
    getBoolean: () => undefined,
    clearAll: () => edges.disk.clear(),
  }),
}));
vi.mock("react-native", () => ({
  Appearance: { getColorScheme: () => edges.scheme, addChangeListener: () => ({ remove: () => undefined }) },
  Platform: { OS: "web", select: (o: Record<string, unknown>) => o.web ?? o.default },
}));
// the theme's choice, as design/theme.tsx keeps it, without the rest of the design system (which needs react-native)
vi.mock("@/design", async () => {
  const { create } = await import("zustand");
  const rules = await import("@/design/appearance");
  type State = { mode: "light" | "dark" | "system"; background: "none" | "sky" | "photo"; under: "none" | "photo" };
  const useThemePreference = create<
    State & { setBackground: (b: State["background"]) => void; chooseMode: (c: "light" | "dark" | "system" | "sky") => void }
  >()((set, get) => ({
    mode: "system",
    background: "none",
    under: "none",
    setBackground: (background) => set({ background }),
    chooseMode: (choice) => {
      const { appearance, under } = rules.chooseMode({ mode: get().mode, background: get().background }, get().under, choice);
      set({ ...appearance, under });
    },
  }));
  return { useThemePreference };
});
vi.mock("@/core/cache/cache", () => ({
  onCacheSealer: (fn: (seal: unknown) => void) => {
    edges.sealers.push(fn);
    return () => undefined;
  },
  onCacheWipe: (fn: () => void) => {
    edges.wipes.push(fn);
    return () => undefined;
  },
}));
vi.mock("./shelf", () => ({
  openShelf: async () => ({ shelf: edges.shelf, lasting: true }),
  clearShelf: () => undefined,
}));
vi.mock("./open-picture", () => ({
  forgetPicture: (uri: string | null | undefined) => {
    if (typeof uri === "string") edges.let.push(uri);
  },
  readPicture: async (uri: string) => edges.files.get(uri) ?? new Uint8Array([1, 2, 3]),
  showPicture: (bytes: Uint8Array) => {
    const uri = `mem:${++edges.shown}`;
    edges.files.set(uri, bytes);
    return uri;
  },
  sweepPictures: () => undefined,
  // a picture opened for the editor: a flat grey one, its pixels at whatever size is asked
  openKept: async () => ({
    width: 64,
    height: 64,
    pixels: async (size: { width: number; height: number }) => ({
      width: size.width,
      height: size.height,
      data: new Uint8ClampedArray(size.width * size.height * 4).fill(128),
    }),
    encode: async () => `mem:${++edges.shown}`,
    close: () => undefined,
  }),
}));

function memoryShelf(): PictureShelf {
  const files = new Map<string, Uint8Array>();
  return {
    read: (name) => files.get(name),
    write: (name, bytes) => {
      files.set(name, bytes);
      return true;
    },
    remove: (name) => void files.delete(name),
    list: () => [...files.keys()],
    clear: () => files.clear(),
  };
}

const seal: PictureSeal = { seal: (_slot, plain) => plain, open: (_slot, envelope) => envelope };

const settle = () => new Promise((r) => setTimeout(r, 0));

async function app() {
  vi.resetModules();
  edges.sealers.length = 0;
  edges.wipes.length = 0;
  edges.let.length = 0;
  const design = await import("@/design");
  const store = await import("@/design/backdrop-store");
  const scenes = await import("@/dev/backdrop-scenes");
  const keep = await import("./keep");
  const fixture = scenes.fixturePhoto("sunset");
  if (fixture === null) throw new Error("no test picture");
  /** A picture just made into a background, as ./use-choose.ts hands it on. */
  const made = (uri: string) => ({ ok: true as const, photo: { ...fixture, id: undefined, uri, original: uri }, original: uri });
  const keysCome = async () => {
    for (const fn of edges.sealers) fn(seal);
    await settle();
  };
  return { theme: design.useThemePreference, backdrop: store.useBackdrop, keep, made, keysCome };
}

beforeEach(() => {
  edges.scheme = "light";
  edges.shelf = memoryShelf();
  edges.files.clear();
  edges.disk.clear();
});

describe("a background kept on this device", () => {
  it("comes back when the sky is left for Auto after a launch on the sky (the mode stays the device's, only the background changes)", async () => {
    const first = await app();
    first.keep.bindBackgrounds();
    await first.keysCome();
    expect(await first.keep.keepChosen(first.made("blob:day"))).toBe("shown");
    first.theme.getState().chooseMode("sky");

    // the next launch, on the sky: the picture stays sealed
    const next = await app();
    next.theme.setState({ mode: "system", background: "sky", under: "photo" });
    next.keep.bindBackgrounds();
    await next.keysCome();
    expect(next.backdrop.getState().photo).toBeNull();

    next.theme.getState().chooseMode("system");
    expect(next.theme.getState().background).toBe("photo");
    expect(next.backdrop.getState().photo?.id).toBe(next.keep.useKeptBackgrounds.getState().current);
  });

  it("is not opened again when the list changes and the same file is on show (a new address blanked the picture while it was read)", async () => {
    const a = await app();
    a.theme.setState({ mode: "dark", background: "none" });
    a.keep.bindBackgrounds();
    await a.keysCome();
    await a.keep.keepChosen(a.made("blob:one"));
    await a.keep.keepChosen(a.made("blob:two"));
    const list = a.keep.useKeptBackgrounds.getState();
    const older = list.items.find((it) => it.id !== list.current);
    expect(older).toBeDefined();
    a.keep.switchBackground(older!.id);
    const shown = a.backdrop.getState().photo?.uri;
    // the same picture chosen again (a tile tapped twice, another tab writing the list): the same address
    a.keep.switchBackground(older!.id);
    expect(a.backdrop.getState().photo?.uri).toBe(shown);
    expect(a.backdrop.getState().photo?.id).toBe(older!.id);
  });

  it("made while the account signed out is never shown to the next one", async () => {
    const a = await app();
    a.keep.bindBackgrounds();
    await a.keysCome();
    // chosen under this account; the sign-out comes while the picture is being made (use-choose.ts hands `since` on)
    const since = a.keep.choosingSince();
    for (const wipe of edges.wipes) wipe();
    expect(await a.keep.keepChosen(a.made("blob:last-account"), "current", since)).toBeNull();
    expect(a.backdrop.getState().photo).toBeNull();
    expect(a.theme.getState().background).not.toBe("photo");
    // and its files are let go: they are the picture in the clear
    expect(edges.let).toContain("blob:last-account");
  });

  it("keeps a picture that could not be kept on show when it is chosen again, never the kept one in its place", async () => {
    const a = await app();
    a.theme.setState({ mode: "dark", background: "none" });
    a.keep.bindBackgrounds();
    await a.keysCome();
    await a.keep.keepChosen(a.made("blob:kept"));
    // a picture on show for this run only (it could not be kept), then None, then its tile again
    const loose = a.made("blob:loose").photo;
    a.backdrop.getState().set(loose);
    a.theme.getState().setBackground("none");
    a.theme.getState().setBackground("photo");
    expect(a.backdrop.getState().photo?.uri).toBe("blob:loose");
    expect(edges.let).not.toContain("blob:loose");
  });

  it("shows the flat colour that stands in for it at launch as no picture of its own: it cannot be removed, and the choice survives the keys", async () => {
    const first = await app();
    first.theme.setState({ mode: "dark", background: "none" });
    first.keep.bindBackgrounds();
    await first.keysCome();
    await first.keep.keepChosen(first.made("blob:kept"));
    const kept = first.keep.useKeptBackgrounds.getState().current;

    const next = await app();
    next.theme.setState({ mode: "dark", background: "photo" });
    next.keep.bindBackgrounds();
    const standing = next.backdrop.getState().photo;
    expect(standing?.standIn).toBe(true);
    // Remove pressed before the keys come
    next.keep.forgetShown();
    expect(next.theme.getState().background).toBe("photo");
    await next.keysCome();
    expect(next.backdrop.getState().photo?.id).toBe(kept);
    expect(next.backdrop.getState().photo?.standIn).toBeUndefined();
  });

  describe("its editor opens the row's own picture", () => {
    /** Two kept pictures, the newer in use and the older the one for dark; Mode follows the device. */
    async function paired() {
      const a = await app();
      a.theme.setState({ mode: "system", background: "none" });
      a.keep.bindBackgrounds();
      await a.keysCome();
      await a.keep.keepChosen(a.made("blob:night"));
      const night = a.keep.useKeptBackgrounds.getState().current as string;
      await a.keep.keepChosen(a.made("blob:day"));
      const day = a.keep.useKeptBackgrounds.getState().current as string;
      a.keep.setDarkBackground(night);
      return { ...a, day, night };
    }

    it("edits the picture for dark by day, keeps the edit for it, and leaves the picture on show as it was", async () => {
      const a = await paired();
      const { wantsOf, edited } = await import("@/design/backdrop/edit");
      const before = a.backdrop.getState().photo;
      expect(before?.id).toBe(a.day);
      const editing = await a.keep.beginEdit(a.night);
      expect(editing?.photo.id).toBe(a.night);
      if (editing === null) return;
      const wants = { ...wantsOf(editing.photo), grain: 0.12 };
      expect(await a.keep.finishEdit(editing, wants, edited(editing.small, wants), undefined)).toBe(true);
      editing.close();
      expect(a.backdrop.getState().photo?.uri).toBe(before?.uri);
      expect(a.backdrop.getState().photo?.id).toBe(a.day);
      expect(a.keep.useKeptBackgrounds.getState().items.find((it) => it.id === a.night)?.grain).toBeCloseTo(0.12);
      // and the address it was opened at for the editor is let go
      expect(edges.let).toContain(editing.photo.uri);
    });

    it("opens the picture in use under the first row by night, never the picture for dark that is on show", async () => {
      edges.scheme = "dark";
      const a = await paired();
      expect(a.backdrop.getState().photo?.id).toBe(a.night);
      const editing = await a.keep.beginEdit(a.day);
      expect(editing?.photo.id).toBe(a.day);
      editing?.close();
      // with no picture asked for, the one on show, as before
      const shown = await a.keep.beginEdit();
      expect(shown?.photo.id).toBe(a.night);
      shown?.close();
    });
  });
});
