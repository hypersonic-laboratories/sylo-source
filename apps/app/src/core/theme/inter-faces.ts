/**
 * Inter on the web (and in the desktop's webview), as one family with real weight descriptors. Pure: no React, no React Native, so it is tested as it is.
 *
 * Why not expo-font's own web registration: it writes `@font-face { font-family; src; font-display }` and no weight, so every face reads as "regular" to the
 * browser, and a request for 600 of the SemiBold face looks like a bold request to a regular face. Chrome leaves it; WebKit draws a synthetic bold over the
 * real one (ink 25.7 against 21.4), and asking the Medium face for 600 draws a synthetic bold in Chrome as well. A family whose faces say which weights they
 * are has nothing to synthesize: the weight picks the face, 400 Regular, 500 Medium, 600 to 900 SemiBold, identically in every engine (the phones keep one
 * family name per weight: design/typography.ts).
 */

/** The one web family. Not "Inter-SemiBold" and its kin: those names stay the phones' (and the few places that spell a face by name). */
export const INTER_FAMILY = "Inter";

/** The faces, by the name core/theme/tokens.ts gives each weight, and the weights each one covers. */
export const INTER_FACES = [
  { key: "regular", weight: "400" },
  { key: "medium", weight: "500" },
  { key: "semibold", weight: "600 900" },
] as const;

/** A weight a style can ask a face for (design/typography.ts `TypeStyle`). */
export type StyleWeight = "400" | "500" | "600" | "700";

/** The phones' faces, one family name per weight (core/theme/tokens.ts FONTS). 700 is SemiBold: it is the heaviest file there is. */
export const PHONE_FACE = { "400": "Inter-Regular", "500": "Inter-Medium", "600": "Inter-SemiBold", "700": "Inter-SemiBold" } as const;

/**
 * The `fontWeight` that goes with a face named by `weight`, on platform `os`. The web's one family picks its face by the weight, so it is the weight (700 and up
 * are SemiBold's range). The phones name the face in the family, and the weight must agree with it too: iOS opens "Inter-SemiBold" as a name, moves to its family
 * `Inter` and then picks the face closest to the weight asked (a 500 from the token under it gives Medium), and Android ignores the weight under 700 but takes
 * 700 as a bold request of a single-face family, finds no bold file and draws the system's font. So the phones get the face's own weight, 700 as 600.
 */
export function faceWeight(os: string, weight: StyleWeight): StyleWeight {
  return os !== "web" && weight === "700" ? "600" : weight;
}

/** A style's face for `weight` on platform `os`: the family and the weight that go together (`webFamily` is the web's stack, which begins with `INTER_FAMILY`). */
export function faceStyle(os: string, weight: StyleWeight, webFamily: string): { fontFamily: string; fontWeight: StyleWeight } {
  return { fontFamily: os === "web" ? webFamily : PHONE_FACE[weight], fontWeight: faceWeight(os, weight) };
}

export type InterKey = (typeof INTER_FACES)[number]["key"];

/** What the browser's `FontFace` takes, as far as this needs (so a test can stand in for it). */
export type FontFaceLike = { load(): Promise<unknown> };
export type InterEnv = {
  /** The browser's `FontFace` constructor. */
  makeFace: new (
    family: string,
    source: string,
    descriptors: { weight: string; style: string },
  ) => FontFaceLike;
  fonts: { add(face: FontFaceLike): unknown };
  /** Where each face's file is (the asset's address on this page). */
  urls: Readonly<Record<InterKey, string>>;
};

const done = new WeakSet<object>();

/**
 * Register the three faces as one family on `env.fonts`, once per document, and start loading them. Resolves when they are in (or have failed: the system's
 * face then draws, as before), and never rejects.
 */
export function registerInterFaces(env: InterEnv): Promise<void> {
  if (done.has(env.fonts)) {
    return Promise.resolve();
  }
  done.add(env.fonts);
  const loads = INTER_FACES.map(({ key, weight }) => {
    const face = new env.makeFace(INTER_FAMILY, `url(${JSON.stringify(env.urls[key])})`, { weight, style: "normal" });
    env.fonts.add(face);
    return face.load().then(
      () => undefined,
      () => undefined,
    );
  });
  return Promise.all(loads).then(() => undefined);
}
