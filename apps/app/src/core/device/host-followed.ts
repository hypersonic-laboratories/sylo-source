// Whether the Mac's host link has followed the device through a move (features/hands/follow-move.ts), which removing the device it replaced
// waits for. A module of its own with no imports, so the hands store can register without pulling the device's modules into every screen's tree.
// Where nothing registers one (a phone, a browser tab, a build without hands) there is no host to wait for.
let followed: () => Promise<boolean> = () => Promise.resolve(true);

/** Registers how the page tells that the Mac's host link has followed this device; the retire step of a Mac's move asks it (`retiring:host`). */
export function watchHostFollowed(tell: () => Promise<boolean>): void {
  followed = tell;
}

/** Whether the Mac's host link has followed this device, true where there is no host to wait for. */
export function hostFollowed(): Promise<boolean> {
  return followed();
}
