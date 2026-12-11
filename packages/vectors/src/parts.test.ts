// The vector files written in parts (docs/specs/README.md, "Vector files"): the parts on disk are the ones the readers are told of, each stays
// well under Biome's 16 MiB cap, and the crypto objects file's cases read the same, in the same order, as before it was cut.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseVectorFile, VECTOR_FILE_PARTS, vectorFilePaths } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const specs = new URL("docs/specs/", repoRoot);
const PART_NAME = /^v([1-9][0-9]*)(?:\.part([1-9][0-9]*))?\.vectors\.json$/;
/** Half of Biome's cap, so a part's growth fails here well before the cap refuses the next case. */
const PART_BUDGET = 8 * 1024 * 1024;

// Every vector file on disk, by `<spec>/v<major>`, with the paths of its parts in part order.
function onDisk(): Map<string, string[]> {
  const found = new Map<string, { part: number; path: string }[]>();
  for (const spec of readdirSync(specs, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    for (const name of readdirSync(new URL(`${spec.name}/`, specs)).filter((file) => PART_NAME.test(file))) {
      const [, major, part = "1"] = name.match(PART_NAME) ?? [];
      const key = `${spec.name}/v${major}`;
      found.set(key, [...(found.get(key) ?? []), { part: Number(part), path: `docs/specs/${spec.name}/${name}` }]);
    }
  }
  return new Map([...found].map(([key, parts]) => [key, parts.sort((a, b) => a.part - b.part).map((part) => part.path)]));
}

describe("vector files written in parts", () => {
  it("are on disk exactly as VECTOR_FILE_PARTS tells the readers, with no part missing or left over", () => {
    for (const [key, paths] of onDisk()) {
      const [spec = "", major = ""] = key.split("/v");
      expect(paths, key).toEqual(vectorFilePaths(spec, Number(major)));
    }
    for (const key of Object.keys(VECTOR_FILE_PARTS)) {
      expect(onDisk().has(key), key).toBe(true);
    }
  });

  it("keep each part under its budget, so the next cut is made before Biome's cap refuses a case", () => {
    for (const key of Object.keys(VECTOR_FILE_PARTS)) {
      const [spec = "", major = ""] = key.split("/v");
      for (const path of vectorFilePaths(spec, Number(major))) {
        expect(statSync(new URL(path, repoRoot)).size, path).toBeLessThan(PART_BUDGET);
      }
    }
  });

  it("read the crypto objects file's 4317 cases from before the cut first, in their order, cut where the generator cuts them", () => {
    const parts = vectorFilePaths("crypto-objects", 1).map((path) => parseVectorFile(readFileSync(new URL(path, repoRoot), "utf8"), "crypto-objects", 1));
    const ends = parts.map((part) => [part.cases[0]?.id, part.cases.at(-1)?.id]);
    expect(ends.slice(0, 2)).toEqual([
      ["encode-zero", "vault-security-version-added-alone"],
      ["seal-card", "open-transfer-device-scopes"],
    ]);
    expect(ends[2]?.[0]).toBe("decode-bundle-home");
    const ids = parts.flatMap((part) => part.cases.map((vectorCase) => vectorCase.id));
    expect([ids.length >= 4317, ids[1673], ids[3348], ids[4316]]).toEqual([
      true,
      "vault-security-version-added-alone",
      "open-transfer-device-scopes",
      "verify-remote-grant-web-background-off",
    ]);
    // FNV-1a over the ids, a newline between them, as the one file held them before it was cut.
    const fnv = [...ids.slice(0, 4317).join("\n")].reduce((hash, letter) => Math.imul(hash ^ (letter.codePointAt(0) ?? 0), 0x01000193) >>> 0, 0x811c9dc5);
    expect(fnv).toBe(721792471);
  });
});
