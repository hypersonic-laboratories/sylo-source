/** Terminals are the desktop app's window alone (./terminal.web.ts): a phone has none, and every call here answers that. */
export function hasTerminal(): boolean {
  return false;
}

export function openShell(_folder: string | undefined, _cols: number, _rows: number): Promise<{ readonly id: number } | { readonly code: string }> {
  return Promise.resolve({ code: "ERR_UNAVAILABLE" });
}

export function typeInto(_id: number, _data: string): Promise<boolean> {
  return Promise.resolve(false);
}

export function sizeShell(_id: number, _cols: number, _rows: number): Promise<unknown> {
  return Promise.resolve(undefined);
}

export function readShell(
  _id: number,
  _from: number,
): Promise<{ readonly data: string; readonly next: number; readonly exit: number | null } | { readonly gone: true }> {
  return Promise.resolve({ gone: true });
}

export function closeShell(_id: number): Promise<unknown> {
  return Promise.resolve(undefined);
}
