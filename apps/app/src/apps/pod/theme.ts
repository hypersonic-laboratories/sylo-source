/**
 * The colour an app's page wears around the app (bundle rule 48): what the frame says the screen's background is (`view.theme`, sent by the frame itself), else
 * the manifest's `app.chrome.background`, else the device's canvas. Only an opaque colour is taken, always as `#rrggbb`, so nothing an app sends reaches a style
 * but six hex digits.
 *
 *   readThemeColor({ background: "rgb(14, 26, 43)" })   // "#0e1a2b"
 */

const hex2 = (n: number): string =>
  Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, "0");

/** A computed CSS colour (`rgb(…)`, `rgba(…, 1)`) or `#rrggbb`, as `#rrggbb`; undefined for anything else, a see-through one included. */
export function readThemeColor(args: unknown): string | undefined {
  const given = args !== null && typeof args === "object" ? (args as { background?: unknown }).background : undefined;
  if (typeof given !== "string" || given.length > 64) return undefined;
  const text = given.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/u.test(text)) return text;
  const num = "(\\d{1,3}(?:\\.\\d+)?)";
  const m = new RegExp(`^rgba?\\(\\s*${num}\\s*,\\s*${num}\\s*,\\s*${num}\\s*(?:,\\s*(\\d(?:\\.\\d+)?)\\s*)?\\)$`, "u").exec(text);
  if (m === null) return undefined;
  const channels = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (!channels.every((c) => Number.isFinite(c) && c <= 255)) return undefined;
  const alpha = m[4] === undefined ? 1 : Number(m[4]);
  if (!(alpha >= 0.99)) return undefined;
  return `#${channels.map(hex2).join("")}`;
}

/** Whether words on this colour read best light (true) or dark: by its relative luminance, so a title over an app's own colour stays readable. */
export function wantsLightInk(hex: string): boolean {
  const lin = (i: number) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5) < 0.18;
}
