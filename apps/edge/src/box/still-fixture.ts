// A stand-in for a box's JPEG in tests: a frame header of the size said, a mark that must never be seen in the clear, `weight` bytes of body (a page
// with something on it weighs several kilobytes, a flat one next to nothing), and the end marker.
export function fakeJpeg(w: number, h: number, mark: string, weight = 0): Uint8Array {
  const head = [0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  return Uint8Array.from([...head, ...new TextEncoder().encode(mark), ...new Array<number>(weight).fill(0x11), 0xff, 0xd9]);
}
