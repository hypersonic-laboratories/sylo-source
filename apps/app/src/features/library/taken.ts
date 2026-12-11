// A photo's date taken, as a camera writes it into the picture (EXIF): read only when it is there.

/** "2026:09:14 18:03:12", the way a camera writes the date taken (local time), as ms since the epoch; undefined for anything else. */
export function takenFrom(exif: unknown): number | undefined {
  if (typeof exif !== "object" || exif === null) return undefined;
  const raw = (exif as Record<string, unknown>).DateTimeOriginal ?? (exif as Record<string, unknown>).DateTimeDigitized;
  const m = typeof raw === "string" ? /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(raw) : null;
  if (!m) return undefined;
  const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime();
  return Number.isFinite(at) ? at : undefined;
}
