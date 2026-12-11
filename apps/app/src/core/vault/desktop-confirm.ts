// The desktop window's confirm step for a change your Sylo asked for (features/vault/passkey.ts), apart from React Native so it runs under test: the window's
// web view offers no WebAuthn, so the check is the vault's own, through this computer's device key (core/vault/vault-core.ts `confirm`).

/** This device's own check that the person is there: where the vault is on a device whose keys ask a person. */
export type DeviceConfirm = {
  available: () => Promise<boolean>;
  confirm: (reason: string) => Promise<"ok" | "failed" | "cancelled" | "unable">;
};

/** What the vault (core/vault/vault-core.ts) gives of its own check of the person. */
export interface VaultConfirm {
  canConfirm: () => Promise<boolean>;
  confirm: (prompt: string) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code: string }>;
}

/** The vault's check as the window asks it: passed, dismissed by the person, or failed; `available` says whether this device's keys give a check at all. */
export function deviceConfirmOf(vault: VaultConfirm): DeviceConfirm {
  return {
    available: () => vault.canConfirm(),
    confirm: async (reason) => {
      const checked = await vault.confirm(reason);
      if (checked.ok) {
        return "ok";
      }
      // `available` was true, so anything but a dismissed sheet is a check that failed (a wrong password, a lockout): try again, never `unable`,
      // which would leave the request to other devices as if this one had no check
      return checked.code === "cancelled" ? "cancelled" : "failed";
    },
  };
}

/** Where the vault's check is linked once the vault is up: read now, and told when it changes. */
export interface ConfirmLink {
  current: () => DeviceConfirm | null;
  subscribe: (listener: () => void) => () => void;
}

/** How long the window waits for its vault to link before it says it has no check: a form can be asked for just before the session finishes starting. */
export const VAULT_LINK_WAIT_MS = 10_000;

/** The vault's check once it is linked; null when it never is within `waitMs`. */
export function linkedConfirm(link: ConfirmLink, waitMs: number = VAULT_LINK_WAIT_MS): Promise<DeviceConfirm | null> {
  const now = link.current();
  if (now !== null) {
    return Promise.resolve(now);
  }
  return new Promise((resolve) => {
    const done = (found: DeviceConfirm | null) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(found);
    };
    const unsubscribe = link.subscribe(() => {
      const found = link.current();
      if (found !== null) {
        done(found);
      }
    });
    const timer = setTimeout(() => done(null), waitMs);
  });
}

/** Whether the window can confirm the person with this computer's keys. */
export async function desktopCanConfirm(link: ConfirmLink, waitMs?: number): Promise<boolean> {
  return (await (await linkedConfirm(link, waitMs))?.available()) === true;
}

/** The computer's own check (Touch ID or the Mac's password, Windows Hello) through the device key, or `unable` when this device has none. */
export async function desktopConfirm(link: ConfirmLink, reason: string, waitMs?: number): Promise<"ok" | "failed" | "cancelled" | "unable"> {
  const confirm = await linkedConfirm(link, waitMs);
  return confirm === null || !(await confirm.available()) ? "unable" : confirm.confirm(reason);
}
