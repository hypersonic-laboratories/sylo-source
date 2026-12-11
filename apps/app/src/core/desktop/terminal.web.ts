/**
 * The desktop app's terminals, as the page asks for them (apps/desktop/src-tauri/src/terminal.rs): the person's own shell on this computer, started in a folder,
 * typed into, sized, and read by offset. Undefined answers outside the desktop app's window, which has none.
 */
import { tauriInvoke } from "./hands.web.ts";

type Answer = {
  readonly ok: boolean;
  readonly code?: string;
  readonly id?: number;
  readonly data?: string;
  readonly next?: number;
  readonly reset?: boolean;
  readonly exit?: number | null;
};

async function ask(command: string, args: Record<string, unknown>): Promise<Answer | undefined> {
  const invoke = tauriInvoke();
  if (invoke === undefined) {
    return undefined;
  }
  try {
    return (await invoke(command, args)) as Answer;
  } catch {
    return { ok: false, code: "ERR_UNOPENED" };
  }
}

/** Whether this window has terminals: the desktop app's alone. */
export function hasTerminal(): boolean {
  return tauriInvoke() !== undefined;
}

/** A new shell in `folder` (the session's, when this computer has it), its number or why not. */
export async function openShell(folder: string | undefined, cols: number, rows: number): Promise<{ readonly id: number } | { readonly code: string }> {
  const got = await ask("terminal_open", { folder: folder ?? null, cols, rows });
  return got?.ok === true && typeof got.id === "number" ? { id: got.id } : { code: got?.code ?? "ERR_UNAVAILABLE" };
}

export async function typeInto(id: number, data: string): Promise<boolean> {
  return (await ask("terminal_write", { id, data }))?.ok === true;
}

export function sizeShell(id: number, cols: number, rows: number): Promise<unknown> {
  return ask("terminal_resize", { id, cols, rows });
}

/** What the shell printed from `from` on; `gone` when the shell is no longer there (the app restarted). */
export async function readShell(
  id: number,
  from: number,
): Promise<{ readonly data: string; readonly next: number; readonly exit: number | null } | { readonly gone: true }> {
  const got = await ask("terminal_read", { id, from });
  if (got?.ok !== true) {
    return { gone: true };
  }
  return { data: got.data ?? "", next: got.next ?? from, exit: got.exit ?? null };
}

export function closeShell(id: number): Promise<unknown> {
  return ask("terminal_close", { id });
}
