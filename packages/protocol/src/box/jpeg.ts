// Reading a picture's size from its own bytes, for a window's still (the browser-box spec, rule 157): the box reports the size of the picture
// it made, not the size it asked Chrome for, and your Sylo takes a still only for a JPEG of the size it says.

const u16 = (bytes: Uint8Array, at: number): number => ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);

/** Markers that carry a frame's size: the start-of-frame markers, but the three in that range that are not (DHT, JPG and DAC). */
function carriesSize(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/** A JPEG's width and height from its first start-of-frame marker; undefined when the bytes hold none before something that is not a segment. */
export function jpegSize(bytes: Uint8Array): { readonly w: number; readonly h: number } | undefined {
  let at = 2;
  while (at + 9 < bytes.length && bytes[at] === 0xff) {
    if (carriesSize(bytes[at + 1] ?? 0)) {
      const [h, w] = [u16(bytes, at + 5), u16(bytes, at + 7)];
      return w > 0 && h > 0 ? { w, h } : undefined;
    }
    at += 2 + Math.max(u16(bytes, at + 2), 2);
  }
  return undefined;
}

/** Whether the bytes are a JPEG of `w` by `h` pixels from its start marker to its end marker, which is all a still must be before it is sealed (rule 157). */
export function isJpegOfSize(bytes: Uint8Array, w: number, h: number): boolean {
  const size = jpegSize(bytes);
  const last = bytes.length - 1;
  return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[last - 1] === 0xff && bytes[last] === 0xd9 && size?.w === w && size.h === h;
}
