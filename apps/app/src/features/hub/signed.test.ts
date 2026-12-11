// The reader (./catalogue.ts) over publications signed by a test key: what the real seed can't show, such as a withdrawn body, an id given twice, a kind this
// version doesn't know, and an entry with a malformed file list. The index is the real seed's, edited and signed again; the head is made as the hub spec's rule 4
// says (the tool that signs real ones is apps/hub, which an app test does not import).
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { describe, expect, test, vi } from "vitest";

import { readSeed, type SeedBundle } from "./catalogue";
import type { PinnedKey } from "./pinned-keys";
import { seedFile as readSeedFile } from "./seed.testing";

import { at, hex, testSigner } from "./sign.testing";

const seedFile = readSeedFile("staging");

// `readSeed` takes no keys: it reads the build's pin, which is what a test of another pin replaces (the pinned-keys module), never a parameter a caller could pass.
const pin = vi.hoisted(() => ({ staging: [] as readonly PinnedKey[], production: [] as readonly PinnedKey[] }));
vi.mock("./pinned-keys", () => ({ PINNED_KEYS: pin }));
const { PINNED_KEYS: REAL_PIN } = await vi.importActual<typeof import("./pinned-keys")>("./pinned-keys");
/** Reads `bundle` as a build that pins `keys` for staging would. */
const readPinning = (bundle: SeedBundle, keys: readonly PinnedKey[], env: SeedBundle["env"] = "staging") => {
  pin.staging = keys;
  return at(NOW + 1000, () => readSeed(bundle, env));
};

const real = seedFile as unknown as SeedBundle;
const crypto = await SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
const index = JSON.parse(real.index.text) as { entries: Record<string, unknown>[]; withdrawn: unknown[]; hub: number };
const blobs = real.blobs;

const signer = testSigner(crypto);
const publicKey = signer.publicKey;
const NOW = Date.UTC(2026, 9, 24);
const DAY_MS = 86_400_000;

/** A bundle signed by the test key for a copy of the real index with the edits `edit` makes. */
function bundleOf(edit: (copy: typeof index) => void): SeedBundle {
  const copy = structuredClone(index);
  edit(copy);
  return signer.seed(copy, blobs, { issued: NOW, expires: NOW + DAY_MS });
}

// The test key stands in for the build's pinned key here, handed to the reader as the build hands it its own (./pinned-keys.ts).
const PINNED_TEST_KEY = [{ generation: 1, publicKey: hex(publicKey) }] as const;
const read = async (bundle: SeedBundle) => {
  const got = await readPinning(bundle, PINNED_TEST_KEY);
  if ("ok" in got) {
    throw new Error(`refused: ${got.code}`);
  }
  return got;
};

describe("the app's reader over a publication signed by a test key", () => {
  test("a whole index is read, and the clock decides whether the head is stale", async () => {
    const got = await read(bundleOf(() => undefined));
    expect(got.souls.length).toBeGreaterThan(0);
    expect(got.stale).toBe(false);
    expect(got.head).toMatchObject({ generation: 1, seq: 1, issued: NOW, expires: NOW + DAY_MS });
  });

  test("the members of hub 1.1 are read where they are well formed, and an entry that lacks them is read all the same", async () => {
    const full = await read(bundleOf(() => undefined));
    const skill = full.skills[0];
    const soul = full.souls.find((each) => each.story === undefined);
    if (skill === undefined || soul === undefined) {
      throw new Error("no skill or soul");
    }
    const picture = (id: string) => index.entries.find((each) => each.id === id)?.picture;
    const got = await read(
      bundleOf((copy) => {
        const entry = copy.entries.find((each) => each.id === skill.id);
        if (entry !== undefined) {
          Object.assign(entry, {
            story: { kicker: "New skill", title: "A headline", subtitle: "A line under it", picture: picture(skill.id) },
            sitesTitle: "Booking sites",
            browserNote: "It opens the pages.",
          });
        }
      }),
    );
    const made = got.skills.find((each) => each.id === skill.id);
    expect(made?.story).toMatchObject({ kicker: "New skill", title: "A headline", subtitle: "A line under it" });
    expect(made?.story?.picture.startsWith("data:image/webp;base64,")).toBe(true);
    expect(made).toMatchObject({ sitesTitle: "Booking sites", browserNote: "It opens the pages." });
    expect(got.souls.find((each) => each.id === soul.id)?.story).toBeUndefined();
  });

  test("a story that is wrong is left out and its entry is read; a story whose picture isn't in the seed leaves the entry out", async () => {
    const skill = (await read(bundleOf(() => undefined))).skills[0];
    if (skill === undefined) {
      throw new Error("no skill");
    }
    const picture = index.entries.find((each) => each.id === skill.id)?.picture;
    const withStory = async (story: unknown) =>
      await read(
        bundleOf((copy) => {
          const entry = copy.entries.find((each) => each.id === skill.id);
          if (entry !== undefined) {
            Object.assign(entry, { story });
          }
        }),
      );
    for (const story of [
      { kicker: "K".repeat(25), title: "T", picture },
      { kicker: "K", title: " T", picture },
      { kicker: "K\nK", title: "T", picture },
      { kicker: "K\u3164K", title: "T", picture },
      // a file the entry names that is no WebP is no picture
      { kicker: "K", title: "T", picture: index.entries.find((each) => each.id === skill.id)?.body },
      "text",
      { kicker: "K", title: "T" },
    ]) {
      const got = await withStory(story);
      expect(
        got.skills.find((each) => each.id === skill.id),
        JSON.stringify(story),
      ).toBeDefined();
      expect(got.skills.find((each) => each.id === skill.id)?.story).toBeUndefined();
    }
    const missing = await withStory({ kicker: "K", title: "T", picture: "0".repeat(64) });
    expect(missing.skills.map((each) => each.id)).not.toContain(skill.id);
    expect(missing.skipped.some((each) => each.id === skill.id)).toBe(true);
  });

  test("a withdrawn body leaves its entry out and the rest are read", async () => {
    const full = await read(bundleOf(() => undefined));
    const gone = full.souls[0];
    if (gone === undefined) {
      throw new Error("no soul");
    }
    const got = await read(bundleOf((copy) => void copy.withdrawn.push({ hash: gone.hash, entry: gone.id, why: "broken" })));
    expect(got.souls.map((s) => s.id)).not.toContain(gone.id);
    expect(got.souls.length).toBe(full.souls.length - 1);
    expect(got.skipped.some((each) => each.id === gone.id)).toBe(true);
  });

  test("a withdrawn picture leaves its entry out as withdrawn, which only the reader's own check catches", async () => {
    const full = await read(bundleOf(() => undefined));
    const gone = full.souls[0];
    const picture = index.entries.find((each) => each.id === gone?.id)?.picture;
    if (gone === undefined || typeof picture !== "string") {
      throw new Error("no soul");
    }
    const got = await read(bundleOf((copy) => void copy.withdrawn.push({ hash: picture, entry: gone.id, why: "broken" })));
    expect(got.souls.map((s) => s.id)).not.toContain(gone.id);
    expect(got.skipped).toContainEqual({ id: gone.id, code: "withdrawn" });
  });

  test("an id given twice leaves both out (rule 16)", async () => {
    const full = await read(bundleOf(() => undefined));
    const twice = full.souls[0];
    if (twice === undefined) {
      throw new Error("no soul");
    }
    const got = await read(
      bundleOf((copy) => {
        const entry = copy.entries.find((each) => each.id === twice.id);
        if (entry !== undefined) {
          copy.entries.push(structuredClone(entry));
        }
      }),
    );
    expect(got.souls.map((s) => s.id)).not.toContain(twice.id);
    expect(got.souls.length).toBe(full.souls.length - 1);
  });

  test("a kind this version doesn't know is in neither list and does not stop the rest, even one that shares an id and holds a malformed file list", async () => {
    const full = await read(bundleOf(() => undefined));
    const got = await read(
      bundleOf((copy) => {
        const first = copy.entries[0];
        copy.entries.push({ id: String(first?.id), kind: "widget", version: 1, files: [null] });
      }),
    );
    expect(got.souls.length).toBe(full.souls.length);
    expect(got.skills.length).toBe(full.skills.length);
    expect(got.skipped.some((each) => each.code === "invalid_entry" && each.id === String(index.entries[0]?.id))).toBe(false);
  });

  test("a bundle for another environment than the build's is refused whatever its head says", async () => {
    expect(
      await readPinning(
        bundleOf(() => undefined),
        PINNED_TEST_KEY,
        "production",
      ),
    ).toEqual({ ok: false, code: "wrong_env" });
  });

  test("a seed signed under keys the build does not pin is refused however consistent it is: it cannot certify itself", async () => {
    const own = bundleOf(() => undefined);
    // the same bundle, read by the build's own pinned keys (the real staging key, which did not sign it): its head, index and every entry are consistent with the key it carries
    expect(await readPinning(own, PINNED_TEST_KEY)).toMatchObject({ stale: false });
    expect(await readPinning(own, REAL_PIN.staging)).toEqual({ ok: false, code: "unknown_key" });
    // a build that pins nothing for its environment reads nothing
    expect(await readPinning(own, [])).toEqual({ ok: false, code: "unknown_key" });
  });

  test("a seed that carries the pinned key but is signed by another is refused: the head is checked against the pin, not the seed's words", async () => {
    const real = seedFile as unknown as SeedBundle;
    const forged = { ...bundleOf(() => undefined), keys: real.keys };
    const refused = await readPinning(forged, REAL_PIN.staging);
    expect(refused).toMatchObject({ ok: false });
    expect((refused as { code: string }).code).not.toBe("wrong_env");
  });

  test("a seed that names one of two pinned keys is read, and one that names a key beside the pin is not", async () => {
    const own = bundleOf(() => undefined);
    const stranger = { generation: 2, publicKey: `58${"66".repeat(31)}` };
    expect(await readPinning(own, [...PINNED_TEST_KEY, stranger])).toMatchObject({ stale: false });
    expect(await readPinning({ ...own, keys: [...own.keys, stranger] }, PINNED_TEST_KEY)).toEqual({ ok: false, code: "unknown_key" });
    // a pinned key of the wrong generation is another key
    expect(await readPinning(own, [{ generation: 2, publicKey: hex(publicKey) }])).toEqual({ ok: false, code: "unknown_key" });
  });
});
