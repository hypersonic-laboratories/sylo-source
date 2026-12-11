import { describe, expect, test } from "vitest";
import { checkBundle } from "./check.ts";
import { listZip, openZip, writeZip, ZipProblem } from "./zip.ts";

const enc = new TextEncoder();
const SOUL = {
  "sylo.json": enc.encode(
    JSON.stringify({
      sylo: 1,
      kind: "soul",
      id: "calm",
      version: 1,
      title: "Calm",
      subtitle: "Quiet",
      description: "Quiet replies.",
      by: "me",
      can: ["Talk"],
      cannot: ["Act"],
      soul: { tone: "Calm", sample: [{ from: "person", text: "hi" }] },
    }),
  ),
  "SOUL.md": enc.encode("Calm and short."),
};

async function problem(run: () => Promise<unknown> | unknown): Promise<ZipProblem | undefined> {
  try {
    await run();
  } catch (error) {
    return error instanceof ZipProblem ? error : undefined;
  }
  return undefined;
}

describe("zip reading", () => {
  test("a deflated zip round-trips into a bundle that checks", async () => {
    const files = await openZip(await writeZip(SOUL));
    const result = await checkBundle(files);
    expect(result.ok).toBe(true);
  });

  test("a stored zip reads too", async () => {
    expect(Object.keys(await openZip(await writeZip(SOUL, { stored: true }))).sort()).toEqual(["SOUL.md", "sylo.json"]);
  });

  test("a GitHub-style wrapper folder is read from inside it", async () => {
    const wrapped = Object.fromEntries(Object.entries(SOUL).map(([name, bytes]) => [`repo-abc123/${name}`, bytes]));
    wrapped["repo-abc123/other/big.bin"] = new Uint8Array(100);
    expect(Object.keys(await openZip(await writeZip(wrapped))).sort()).toEqual(["SOUL.md", "sylo.json"]);
  });

  test("a folder inside a repository archive is found by its path", async () => {
    const wrapped = Object.fromEntries(Object.entries(SOUL).map(([name, bytes]) => [`repo-abc123/souls/calm/${name}`, bytes]));
    wrapped["repo-abc123/README.md"] = enc.encode("root");
    expect(Object.keys(await openZip(await writeZip(wrapped), { path: "souls/calm" })).sort()).toEqual(["SOUL.md", "sylo.json"]);
    expect((await problem(async () => openZip(await writeZip(wrapped), { path: "nope" })))?.rule).toBe(32);
  });

  test("no sylo.json is rule 32", async () => {
    expect((await problem(async () => openZip(await writeZip({ "a.txt": enc.encode("x") }))))?.rule).toBe(32);
  });

  test("an entry named ../evil is refused as rule 30", async () => {
    const zip = await writeZip({ ...SOUL, "../evil": enc.encode("x") });
    expect((await problem(() => listZip(zip)))?.rule).toBe(30);
    expect((await problem(() => openZip(zip)))?.rule).toBe(30);
  });

  test("an absolute entry path is refused as rule 30", async () => {
    expect((await problem(async () => listZip(await writeZip({ "/etc/passwd": enc.encode("x") }))))?.rule).toBe(30);
  });

  test("a 3 MiB bomb of 3 KiB is refused by its declared size as rule 3", async () => {
    const zip = await writeZip({ ...SOUL, "view/bomb.json": new Uint8Array(3 * 1024 * 1024) });
    expect(zip.length).toBeLessThan(10 * 1024);
    const wrapped = await writeZip({ "sylo.json": SOUL["sylo.json"], "README.md": new Uint8Array(3 * 1024 * 1024) });
    expect((await problem(() => openZip(wrapped)))?.rule).toBe(3);
  });

  test("a zip whose directory lies about a bomb's size is stopped as rule 31", async () => {
    const zip = await writeZip({ ...SOUL, "README.md": new Uint8Array(3 * 1024 * 1024) });
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    // Rewrite the central directory's declared size of the last entry (README.md) to 100 bytes.
    for (let at = 0; at < zip.length - 46; at += 1) {
      if (view.getUint32(at, true) === 0x02014b50 && new TextDecoder().decode(zip.subarray(at + 46, at + 46 + view.getUint16(at + 28, true))) === "README.md") {
        view.setUint32(at + 24, 100, true);
      }
    }
    expect((await problem(() => openZip(zip)))?.rule).toBe(31);
  });

  test("a symlink entry is not read", async () => {
    const zip = await writeZip({ ...SOUL, "README.md": enc.encode("target") });
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    for (let at = 0; at < zip.length - 46; at += 1) {
      if (view.getUint32(at, true) === 0x02014b50 && new TextDecoder().decode(zip.subarray(at + 46, at + 46 + view.getUint16(at + 28, true))) === "README.md") {
        view.setUint16(at + 4, 3 << 8, true);
        view.setUint32(at + 38, 0o120777 << 16, true);
      }
    }
    expect(Object.keys(await openZip(zip))).not.toContain("README.md");
  });

  test("garbage is rule 29", async () => {
    expect((await problem(() => listZip(enc.encode("not a zip at all, just text"))))?.rule).toBe(29);
  });
});
