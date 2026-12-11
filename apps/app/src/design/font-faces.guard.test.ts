/**
 * Inter draws the weight a style asks for, in every engine. Two halves.
 *
 * The web registers Inter as ONE family with real weight descriptors (core/theme/inter-faces.ts), because expo-font's web loader writes none, and without one the
 * browser reads every face as "regular": a request for 600 of Inter-SemiBold is a bold request to a regular face (WebKit draws a synthetic bold over the real
 * one, ink 25.7 against 21.4), and Inter-Medium asked for 600 drew a synthetic bold in Chrome too. The phones keep one family per weight, where the family's name IS
 * the weight and a heavier fontWeight on it is a request the face cannot meet.
 *
 * So no style may pair an `Inter-*` face with a heavier weight than the face has (this reads every object literal in src with TypeScript's own parser: the
 * spreads of a type token, a family from `family(...)`, `FONTS.*` or an "Inter-*" string, and the weight, in the order they are written, so the last one wins as
 * it does when drawn), and a style that names a face from the type scale names it with `face()`, which also sets the weight the web's one family needs.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";
import { faceStyle, faceWeight, INTER_FACES, INTER_FAMILY, type InterKey, registerInterFaces, type StyleWeight } from "../core/theme/inter-faces";

// the app's tests have no Node types: the few calls this makes, typed here (as ui/drive-words.guard.test.ts does)
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: "utf8"): string;
  statSync(path: string): { isDirectory(): boolean };
};
const SRC = filePathOf(new URL("../", import.meta.url)).replace(/\/$/, "");

function walk(dir: string): string[] {
  return fs.readdirSync(dir).flatMap((name: string) => {
    const path = `${dir}/${name}`;
    if (fs.statSync(path).isDirectory()) return name === "node_modules" ? [] : walk(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const parse = (file: string, text = fs.readFileSync(file, "utf8")) =>
  ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
/** Every source file of the app, read and parsed once for all the checks below (a style can sit anywhere). */
const parsed = new Map<string, ts.SourceFile>();
const sources = (): [string, ts.SourceFile][] => {
  if (parsed.size === 0) for (const file of walk(SRC)) if (/fontWeight|family\(|face\(/.test(fs.readFileSync(file, "utf8"))) parsed.set(file, parse(file));
  return [...parsed];
};
const unwrap = (e: ts.Expression): ts.Expression =>
  ts.isAsExpression(e) || ts.isParenthesizedExpression(e) || ts.isSatisfiesExpression(e) ? unwrap(e.expression) : e;

// typography.ts imports react-native, which the node tests do not load: its tokens' weights are read from its source, one line each
const typography = fs.readFileSync(`${SRC}/design/typography.ts`, "utf8");
const TOKEN_WEIGHT = new Map<string, number>();
for (const m of typography.matchAll(/^\s*("?)([a-z0-9.]+)\1: t\(\{[^\n]*?fontWeight: "(\d+)"/gm)) TOKEN_WEIGHT.set(m[2] as string, Number(m[3]));

/** The heaviest weight each Inter face has: Regular 400, Medium 500, SemiBold 600 and up (it is the heaviest file there is: the web registers it for 600 to 900). */
const FACE_OF: Record<string, { name: string; weights: readonly [number, number] }> = {
  "400": { name: "Inter-Regular", weights: [400, 400] },
  "500": { name: "Inter-Medium", weights: [500, 500] },
  "600": { name: "Inter-SemiBold", weights: [600, 900] },
  "700": { name: "Inter-SemiBold", weights: [600, 900] },
};
const BY_NAME: Record<string, string> = {
  "Inter-Regular": "400",
  "Inter-Medium": "500",
  "Inter-SemiBold": "600",
  regular: "400",
  medium: "500",
  semibold: "600",
};

const weightOf = (text: string): number | undefined => {
  const t = text.replace(/["'`]/g, "");
  if (t === "bold") return 700;
  if (t === "normal") return 400;
  return /^\d+$/.test(t) ? Number(t) : undefined;
};

type Os = "ios" | "android" | "web";
const PLATFORMS: readonly Os[] = ["ios", "android", "web"];

type Pair = { face: string | undefined; range: readonly [number, number] | undefined; weight: number | undefined };

/** The face and weight an object literal ends up with, walking its properties in order (a later one wins). */
type FaceOf = (os: string, weight: StyleWeight, webFamily: string) => { fontFamily: string; fontWeight?: StyleWeight };

function pairOf(obj: ts.ObjectLiteralExpression, os: Os, faceOf: FaceOf): Pair {
  const pair: Pair = { face: undefined, range: undefined, weight: undefined };
  const setFace = (key: string | undefined) => {
    const f = key === undefined ? undefined : FACE_OF[key];
    pair.face = f?.name;
    // the web's SemiBold covers 600 to 900; on the phones a face has exactly its own weight (iOS picks the face closest to the weight, and Android takes anything
    // from 700 up as a bold request of a family that has no bold file, and draws the system's font)
    pair.range = f === undefined ? undefined : os === "web" ? f.weights : [f.weights[0], f.weights[0]];
  };
  for (const prop of obj.properties) {
    if (ts.isSpreadAssignment(prop)) {
      const text = prop.expression.getText();
      const token = /^typeScale(?:\["([a-z0-9.]+)"\]|\.([a-z0-9]+))$/.exec(text);
      const faced = /^face\(\s*"(\d+)"\s*\)$/.exec(text);
      if (token) {
        const w = TOKEN_WEIGHT.get((token[1] ?? token[2]) as string);
        setFace(w === undefined ? undefined : String(w));
        pair.weight = w;
      } else if (faced) {
        setFace(faced[1]);
        // the real face(): what it gives on this platform, so a change of it is what this reads
        const given = faceOf(os, faced[1] as StyleWeight, INTER_FAMILY);
        if (given.fontWeight !== undefined) {
          pair.weight = Number(given.fontWeight);
        }
      } else {
        // a spread this cannot read may set either: nothing is claimed of the pair
        setFace(undefined);
        pair.weight = undefined;
      }
      continue;
    }
    if (!ts.isPropertyAssignment(prop) || !(ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) continue;
    const name = prop.name.text;
    const value = unwrap(prop.initializer);
    if (name === "fontWeight") {
      pair.weight = weightOf(value.getText());
    } else if (name === "fontFamily") {
      const text = value.getText();
      const call = /^family\(\s*"(\d+)"\s*\)$/.exec(text);
      const fonts = /^FONTS\.(regular|medium|semibold)$/.exec(text);
      const named = /^"(Inter-(?:Regular|Medium|SemiBold))"$/.exec(text);
      setFace(call ? call[1] : fonts ? BY_NAME[fonts[1] as string] : named ? BY_NAME[named[1] as string] : undefined);
    }
  }
  return pair;
}

/** Every style in `source` that pairs an Inter face with a weight it does not have, with its line. */
export function mismatches(file: string, text?: string, given?: ts.SourceFile, os: Os = "web", faceOf: FaceOf = faceStyle): string[] {
  const out: string[] = [];
  const source = given ?? parse(file, text);
  const visit = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const { face, range, weight } = pairOf(node, os, faceOf);
      if (face !== undefined && range !== undefined && weight !== undefined && (weight < range[0] || weight > range[1])) {
        const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        out.push(`${file.replace(`${SRC}/`, "src/")}:${line}: ${face} asked for weight ${weight} on ${os}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

describe("a style never asks an Inter face for a weight it does not have", () => {
  it("reads the type scale's weights", () => {
    expect(TOKEN_WEIGHT.size).toBeGreaterThanOrEqual(20);
    expect(TOKEN_WEIGHT.get("button.quiet")).toBe(500);
    expect(TOKEN_WEIGHT.get("title.large")).toBe(600);
  });

  it("holds in every file of the app", () => {
    const found = PLATFORMS.flatMap((os) => sources().flatMap(([file, source]) => mismatches(file, undefined, source, os)));
    expect(found).toEqual([]);
  }, 60_000);

  it("catches the compact capsule's old pairing: Medium's face asked for 600", () => {
    const old = `const LABEL = { compact: { ...typeScale["button.quiet"], fontWeight: "600" as const } };`;
    expect(mismatches("x.ts", old)).toHaveLength(1);
    const fixed = `const LABEL = { compact: { ...typeScale["button.quiet"], ...face("600") } };`;
    expect(mismatches("x.ts", fixed)).toEqual([]);
    const own = `const LABEL = { compact: { ...typeScale["button.quiet"], fontFamily: family("600"), fontWeight: "600" as const } };`;
    expect(mismatches("x.ts", own)).toEqual([]);
  });

  it("catches the compact capsule's pairing on the phones: face() must set the face's own weight, or iOS picks Medium for a 500 under it", () => {
    const compact = `const LABEL = { compact: { ...typeScale["button.quiet"], ...face("600") } };`;
    for (const os of PLATFORMS) expect(mismatches("x.ts", compact, undefined, os), os).toEqual([]);
    // today's face() on the phones set the family alone: Inter-SemiBold under the token's 500
    const old = `const LABEL = { compact: { ...typeScale["button.quiet"], fontFamily: family("600") } };`;
    expect(mismatches("x.ts", old, undefined, "ios")).toHaveLength(1);
    expect(mismatches("x.ts", old, undefined, "android")).toHaveLength(1);
  });

  it("fails the whole app's scan if face() goes back to the family alone on the phones", () => {
    // face() as it was in f47e542: on the phones the family and no weight, so every `...face("600")` after a token keeps the token's weight
    const familyOnly: FaceOf = (os, weight, webFamily) => (os === "web" ? { fontFamily: webFamily, fontWeight: weight } : { fontFamily: PHONE[weight] });
    const PHONE = { "400": "Inter-Regular", "500": "Inter-Medium", "600": "Inter-SemiBold", "700": "Inter-SemiBold" } as const;
    const scan = (os: Os, faceOf?: FaceOf) => sources().flatMap(([file, source]) => mismatches(file, undefined, source, os, faceOf));
    expect(scan("ios")).toEqual([]);
    expect(scan("ios", familyOnly).length, "the compact capsules").toBeGreaterThan(0);
    expect(scan("android", familyOnly).length).toBeGreaterThan(0);
    expect(scan("web", familyOnly)).toEqual([]);
  }, 60_000);

  it("resolves face() to the face's own weight on iOS, Android and the web, with 700 as SemiBold's 600 on the phones", () => {
    const resolved = (os: Os) => (["400", "500", "600", "700"] as const).map((w) => faceWeight(os, w));
    expect(resolved("ios")).toEqual(["400", "500", "600", "600"]);
    expect(resolved("android")).toEqual(["400", "500", "600", "600"]);
    expect(resolved("web")).toEqual(["400", "500", "600", "700"]);
    // and a 700 asked of a phone's face by hand is the bold request Android cannot meet
    const hand = `const a = { fontFamily: FONTS.semibold, fontWeight: "700" };`;
    expect(mismatches("x.ts", hand, undefined, "android")).toHaveLength(1);
    expect(mismatches("x.ts", hand, undefined, "web")).toEqual([]);
  });

  it("catches a named face asked for more, whichever way the face is named, and lets a face keep its own weight", () => {
    expect(mismatches("x.ts", `const a = { fontFamily: FONTS.regular, fontWeight: "600" };`)).toHaveLength(1);
    expect(mismatches("x.ts", `const a = { fontFamily: "Inter-Regular", fontWeight: "bold" };`)).toHaveLength(1);
    expect(mismatches("x.ts", `const a = { fontFamily: family("500"), fontWeight: "700" };`)).toHaveLength(1);
    expect(mismatches("x.ts", `const a = { ...typeScale.body, fontWeight: "500" };`)).toHaveLength(1);
    expect(mismatches("x.ts", `const a = { fontFamily: FONTS.semibold, fontWeight: "600" };`)).toEqual([]);
    expect(mismatches("x.ts", `const a = { fontFamily: FONTS.semibold, fontWeight: "700" };`)).toEqual([]);
    expect(mismatches("x.ts", `const a = { fontFamily: FONTS.medium, fontWeight: "500" };`)).toEqual([]);
    expect(mismatches("x.ts", `const a = { ...typeScale["title.large"], fontWeight: "600" };`)).toEqual([]);
  });
});

describe("a style names a face from the type scale with face()", () => {
  // the web's one family needs the weight that picks the face, so a bare `fontFamily: family("600")` would draw Regular there
  const ALLOWED: Record<string, string> = {
    "design/typography.ts": "defines family() and face()",
    "features/hub/look.tsx": "its own face() sets the family and the weight together",
  };

  it("calls family() nowhere else", () => {
    const found: string[] = [];
    for (const [file, source] of sources()) {
      const rel = file.slice(SRC.length + 1);
      if (rel in ALLOWED) continue;
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "family" && node.arguments.length === 1) {
          found.push(`src/${rel}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(found, "use face(weight): it sets the weight the web's one Inter family picks its face by").toEqual([]);
  }, 60_000);

  it("gives every exception a reason", () => {
    for (const [file, why] of Object.entries(ALLOWED)) expect(why.length, file).toBeGreaterThan(20);
  });
});

describe("the web's Inter is one family with real weights", () => {
  const registered = () => {
    const made: { family: string; source: string; weight: string; style: string; loaded: boolean }[] = [];
    const added: unknown[] = [];
    class FakeFace {
      readonly info: { family: string; source: string; weight: string; style: string; loaded: boolean };
      constructor(family: string, source: string, d: { weight: string; style: string }) {
        this.info = { family, source, weight: d.weight, style: d.style, loaded: false };
        made.push(this.info);
      }
      load() {
        this.info.loaded = true;
        return Promise.resolve();
      }
    }
    const fonts = { add: (f: unknown) => added.push(f) };
    const urls: Record<InterKey, string> = { regular: "/a/regular.woff2", medium: "/a/medium.woff2", semibold: "/a/semibold.woff2" };
    return { made, added, run: () => registerInterFaces({ makeFace: FakeFace, fonts, urls }), fonts, urls, FakeFace };
  };

  it("registers Regular at 400, Medium at 500 and SemiBold for 600 to 900, all in one family, and loads them", async () => {
    const r = registered();
    await r.run();
    expect(r.made.map((m) => [m.family, m.weight, m.source, m.loaded])).toEqual([
      [INTER_FAMILY, "400", 'url("/a/regular.woff2")', true],
      [INTER_FAMILY, "500", 'url("/a/medium.woff2")', true],
      [INTER_FAMILY, "600 900", 'url("/a/semibold.woff2")', true],
    ]);
    expect(r.added).toHaveLength(3);
    expect(r.made.every((m) => m.style === "normal")).toBe(true);
  });

  it("registers once per document", async () => {
    const r = registered();
    await r.run();
    await r.run();
    expect(r.made).toHaveLength(3);
  });

  it("never rejects when a face fails to load (the system's draws)", async () => {
    const fonts = { add: () => undefined };
    class Broken {
      load() {
        return Promise.reject(new Error("offline"));
      }
    }
    await expect(registerInterFaces({ makeFace: Broken as never, fonts, urls: { regular: "a", medium: "b", semibold: "c" } })).resolves.toBeUndefined();
  });

  it("covers every weight a style can ask for with a face of the right weight", () => {
    const covered = (w: number) => INTER_FACES.find(({ weight }) => w >= Number(weight.split(" ")[0]) && w <= Number(weight.split(" ").pop()));
    expect(covered(400)?.key).toBe("regular");
    expect(covered(500)?.key).toBe("medium");
    for (const w of [600, 700, 800, 900]) expect(covered(w)?.key, String(w)).toBe("semibold");
  });

  it("is the family the web's type scale names, with the weight left to the face", () => {
    expect(typography).toMatch(/const webStack = `\$\{INTER_FAMILY\}, /);
    expect(typography).toMatch(/Platform\.OS === "web" \? webStack : FACE\[weight\]/);
    expect(typography).toMatch(/=> faceStyle\(Platform\.OS, weight, webStack\);/);
  });

  it("is registered at the app's entry, from the three files the phones load by name", () => {
    // index.ts starts the app through src/boot (the web asks for src/boot/app.ts as a chunk, the phones read it with the entry): the app's own start is there
    const entry = fs.readFileSync(`${SRC}/boot/app.ts`, "utf8");
    expect(entry).toMatch(/import "\.\.\/core\/theme\/boot-fonts\.ts";/);
    const boot = fs.readFileSync(`${SRC}/core/theme/boot-fonts.ts`, "utf8");
    expect(boot).toMatch(/void registerWebInter\(INTER_FILES\);/);
    const files = fs.readFileSync(`${SRC}/core/theme/fonts.ts`, "utf8");
    expect(files).toMatch(/INTER_FILES = \{ regular: interRegular, medium: interMedium, semibold: interSemibold \}/);
  });
});
