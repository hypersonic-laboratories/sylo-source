/**
 * The Vault on this phone: the labels of your saved logins and cards (types.ts), never their secrets.
 * In the sample story they're made up and kept in memory (pod.ts), like the rest of it (Things,
 * Mepedia, Your ways): a relaunch starts it again. In a signed-in build the logins and the sites never
 * filled are the vault on this device (./live.ts links it: core/vault), sealed, synced to your other
 * devices and never readable by Sylo; so are the cards, in the card store on this device (./live-cards.ts links it).
 *
 *   await useVault.getState().keepLogin({ site, account, password })   // the password goes to the vault (or the sample pod), not here
 *   await useVault.getState().keepCard({ number, expires, name, nickname })   // the number goes to the card store (or the pod)
 *   useVault.getState().addCard({ number, expires, nickname })   // the sample story's, at once: the label keeps the last four
 *   useVault.getState().remove(id)      // gone at once, with Undo (the Vault page's toast)
 *   useVault.getState().undo()          // back where it was
 *   vaultCards() · savedLogin(domain)   // what the chat's card picker and sign-in card offer (labels only)
 */

import { t } from "@lingui/core/macro";
import { create } from "zustand";
import { MOCK } from "@/api";
import type { DeviceConfirm } from "@/core/vault/desktop-confirm";
import type { ImportProgress } from "@/core/vault/vault-core";
import { clockNow } from "@/features/things/time";
import { addressText, type BillingAddress, billingKey, noBilling } from "./billing";
import { CODES_UNLOCK_MS, type CodesUnlocked } from "./codes-unlock";
import { deletedLine } from "./deleted-line";
import { cardBrand, digits, groupNumber, maskAccount, siteFrom } from "./format";
import { fetchSecret, forgetSecret, keepSecret, resetPod } from "./pod";
import { MANY_CHUNK_MS, manyLoginChunks, sampleVault } from "./samples";
import type { LoginFills, SignInMethod, VaultCard, VaultCardEntry, VaultCode, VaultEntry, VaultLogin } from "./types";

/** Dev seeds for the Wallet and Logins pages (`/settings/logins?state=…`); `many` is a Vault of 1,601 logins delivered in chunks, as the real read does. */
export type VaultSeed = "sample" | "empty" | "one" | "many";

type Undoable = { entry: VaultEntry; index: number; message: string };

/**
 * Where the logins come from: the sample story, or the vault on this device and how it stands (being read, read, out of reach with what
 * was read last, on no vault here, or of a newer format than this app reads).
 */
export type VaultSource = "sample" | "loading" | "ready" | "offline" | "unavailable" | "update";

/** A site you never want filled: no login is kept, offered or filled there, on any of your devices. */
export type NeverFillSite = { id: string; host: string };

/** What keeping a login came to: kept, or why not, said for the field it's about. */
export type KeepResult =
  | {
      ok: true;
      login: VaultLogin /** Set when the login was kept but the authenticator typed with it wasn't: said once, the login stays. */;
      codeProblem?: string;
    }
  | { ok: false; field: "site" | "account" | "password" | "key" | "form"; message: string };

/**
 * What the Add a login form hands over. A login holds an account, a password or both; `method` says how the person signs in there
 * (a password when left out), `provider` who a social account is with, and `authenticator` the key (or otpauth link) of its 2FA code,
 * which is kept as a code that goes with this login. The password and the key go to the vault, not here.
 */
export type LoginInput = {
  site: string;
  account: string;
  password?: string;
  method?: SignInMethod;
  provider?: string;
  authenticator?: string;
  /** Who answers a sign-in with it, written with the login; the caller has the person's passkey confirm an `own` first. Absent follows the level. */
  fills?: LoginFills;
};

/** What keeping an authenticator code came to: kept, or why not, said for the field it's about. */
export type KeepCodeResult = { ok: true; code: VaultCode } | { ok: false; field: "site" | "key" | "form"; message: string };

/** What a scanned or typed key says, for you to check before it's kept: who issued it, the account, its length. Never the key. */
export type CodePreview = { ok: true; line: string } | { ok: false; message: string };

/** What an import is given by the screen: a way to show how far it is, and a signal that stops it. */
export interface ImportRun {
  readonly onProgress?: (progress: ImportProgress) => void;
  readonly signal?: AbortSignal;
}

/** What an import came to: how many logins and codes were kept and left out, and why, in a few words each; or why it couldn't run (`plain`: said as information, not as an error). */
export type ImportResult =
  | { ok: true; kept: string; leftOut: string[]; erase?: () => Promise<boolean> }
  | { ok: false; message: string; plain?: true }
  | { ok: false; cancelled: true };

/** What keeping a card came to: kept, or why not, said for the field it's about. */
export type KeepCardResult = { ok: true; card: VaultCardEntry } | { ok: false; field: "number" | "expires" | "name" | "address" | "form"; message: string };

/** What the Add and Edit a card form hands over: never the security code. `address` is the billing address typed; null (an Edit's) removes the one held. */
export type CardInput = { number: string; expires: string; name: string; nickname?: string; address?: BillingAddress | null };

/** What the Edit form hands over: the number and the name are left out to keep the sealed ones, and given only to replace them. */
export type CardEditInput = Omit<CardInput, "number" | "name"> & { number?: string; name?: string };

/** An authenticator code on screen for its step: the digits, when the step ends (ms) and its length in seconds; or why not (the words are useSecret's). */
export type ShownCode = { ok: true; code: string; ends: number; period: number } | { ok: false; reason: "locked" | "gone" | "offline" };

/** A secret shown for its moment, or why not (the words are useSecret's). */
export type Revealed =
  | { ok: true; secret: string }
  | { ok: false; reason: "cancelled" | "failed" | "gone" | "passcode" | "offline" }
  /** A login with no password has none to show; `signsIn` is how it signs in (format.ts `signInWords`). */
  | { ok: false; reason: "no_password"; signsIn: string };

type VaultStore = {
  logins: VaultLogin[];
  cards: VaultCardEntry[];
  /** The last delete, held for Undo until its window closes (its secret stays in the pod until then). */
  undoable: Undoable | null;
  source: VaultSource;
  /** Where the cards come from, as `source` says of the logins. */
  cardSource: VaultSource;
  neverFill: NeverFillSite[];
  /** Your authenticator codes: where each fills and whose it is, never a key. */
  codes: VaultCode[];
  /** What a key you scanned or typed says, for you to check. */
  previewCode: (key: string) => CodePreview;
  /** Keeps an authenticator code: the key goes to the vault, sealed on this phone, and nothing here keeps it. */
  keepCode: (input: { site: string; key: string; title?: string; login?: string }) => Promise<KeepCodeResult>;
  removeCode: (id: string) => Promise<void>;
  /** The Codes tab's one check (crypto objects spec, rule 229): passed, every code shows through `tabCode` until `until`, or until `lockCodes`. */
  unlockCodes: (reason: string) => Promise<CodesUnlocked>;
  /** A code's current digits on the unlocked Codes tab, at this device's clock; `locked` once the tab's check has ended. Never asks. */
  tabCode: (id: string) => ShownCode;
  /** The Codes tab was left, or the app went to the background: no code shows until the next check. */
  lockCodes: () => void;
  /**
   * Another password manager's export: you pick the file, the vault reads it on this phone and never uploads it. `onProgress` says how far
   * the import is, and `signal` stops it between two batches of saves, leaving what was saved as it is.
   */
  importExport: (run?: ImportRun) => Promise<ImportResult>;
  /** The vault's own check of the person (the desktop app's Touch ID or Windows Hello through its device key); null until the vault is linked. */
  deviceConfirm: DeviceConfirm | null;
  /** The sample story's add, at once (the chat's sample sign-in card, Mepedia's sample import). */
  addLogin: (input: LoginInput) => VaultLogin;
  /** Keeps a login: in the vault on this device, or the sample story's at once. */
  keepLogin: (input: LoginInput) => Promise<KeepResult>;
  /**
   * Writes login `id`'s next version with the account typed and the password when one is (a blank one keeps the password it has): in the
   * vault on this device, or the sample story's.
   */
  editLogin: (
    id: string,
    input: { site?: string; account?: string; password?: string | null; method?: SignInMethod | null; provider?: string | null },
  ) => Promise<KeepResult>;
  /**
   * Writes who answers a sign-in with login `id` (`ask` or `own`) as its next version, every other member kept. The passkey confirmation is the caller's
   * (./fills.ts `changeFills`), never skipped by anything else that writes it.
   */
  setFills: (id: string, fills: LoginFills) => Promise<{ ok: true; login: VaultLogin } | { ok: false; message: string }>;
  /** The whole account (username) of login `id`, for the edit form to start from; undefined where this build only holds it masked. */
  accountOf: (id: string) => string | undefined;
  /** A login's password for its moment on screen, after the check this build's Vault asks for. */
  revealLogin: (id: string, reason: string) => Promise<Revealed>;
  addNeverFill: (site: string) => Promise<{ ok: true } | { ok: false; message: string }>;
  removeNeverFill: (id: string) => Promise<void>;
  addCard: (input: { number: string; expires: string; nickname?: string }) => VaultCardEntry;
  /** Keeps a card: in the card store on this device, or the sample story's at once. Never its security code. */
  keepCard: (input: CardInput) => Promise<KeepCardResult>;
  /** Seals card `id`'s next version from the details given (a number or name left out stays as sealed): in the card store on this device, or the sample story's. Never its security code. */
  editCard: (id: string, input: CardEditInput) => Promise<KeepCardResult>;
  /** A card's whole number for its moment on screen, after the check this build's Vault asks for; null where this build asks the pod. */
  revealCard: ((id: string, reason: string) => Promise<Revealed>) | null;
  /** A card's billing address, written out for its moment on screen after the check this build's Vault asks for (`noBilling()` when the card has none). */
  revealBilling: (id: string, reason: string) => Promise<Revealed>;
  remove: (id: string) => void;
  undo: () => void;
  /** The Undo window closed: the delete is final and the pod forgets the secret. */
  dismissUndo: () => void;
  seed: (set: VaultSeed) => void;
};

let seq = 1;

function seeded(set: VaultSeed): Pick<VaultStore, "logins" | "cards"> {
  const all = sampleVault(clockNow());
  if (set === "empty") return { logins: [], cards: [] };
  if (set === "one") return { logins: all.logins.slice(0, 1), cards: all.cards.slice(0, 1) };
  if (set === "many") return { logins: manyLoginChunks(clockNow())[0] ?? [], cards: all.cards };
  return all;
}

/** Dev, the `many` seed: the chunks after the first, each newer than what is there and put on top of it. Cleared by any later seed. */
let manyTimer: ReturnType<typeof setInterval> | undefined;
function deliverMany(rest: readonly VaultLogin[][], add: (chunk: readonly VaultLogin[]) => void) {
  let next = 0;
  manyTimer = setInterval(() => {
    const chunk = rest[next++];
    if (chunk) add(chunk);
    if (next >= rest.length) {
      clearInterval(manyTimer);
      manyTimer = undefined;
    }
  }, MANY_CHUNK_MS);
}

/** The sample story's Codes tab unlock, as the Vault keeps it: until when, and how many times it was locked. */
const sampleCodes = { until: 0, locks: 0, passes: Number.POSITIVE_INFINITY };

/** Dev: how many of the sample story's pretend checks pass before the rest are dismissed (`?check=dismiss` none, `?check=once` one), for the locked tab's renders. */
export function samplePasses(passes: number): void {
  sampleCodes.passes = passes;
}

export const useVault = create<VaultStore>()((set, get) => ({
  // a signed-in build's logins and cards are the vault's, linked in once there is one (./live.ts, ./live-cards.ts): none of the sample story's
  ...(MOCK ? seeded("sample") : { logins: [], cards: [] }),
  undoable: null,
  source: MOCK ? "sample" : "unavailable",
  cardSource: MOCK ? "sample" : "unavailable",
  neverFill: [],
  // the sample story's authenticator codes: made-up sites' labels, no key behind either
  codes: MOCK
    ? [
        { id: "code-github", kind: "code", site: { domain: "github.com" }, account: "y···@outlook.com", savedAt: clockNow() - 86_400_000 },
        { id: "code-hydro", kind: "code", site: { domain: "torontohydro.com" }, account: "y···@outlook.com", savedAt: clockNow() - 3 * 86_400_000 },
      ]
    : [],
  previewCode: (key) =>
    /^otpauth:\/\/totp\//i.test(key.trim()) || /^[A-Z2-7 -]{16,}$/i.test(key.trim())
      ? { ok: true, line: t`A 6-digit code that changes every 30 seconds.` }
      : { ok: false, message: t`That isn’t an authenticator key. Scan the site’s QR code, or type the key it shows.` },
  keepCode: async ({ site, key, title, login }) => {
    const domain = siteFrom(site);
    if (!domain) return { ok: false, field: "site", message: t`Type the site’s address, like github.com.` };
    if (!get().previewCode(key).ok) return { ok: false, field: "key", message: t`That isn’t an authenticator key. Check what you typed.` };
    const code: VaultCode = {
      id: `code-${seq++}`,
      kind: "code",
      site: { domain },
      account: title?.trim() || domain,
      ...(login ? { login } : {}),
      savedAt: clockNow(),
    };
    set({ codes: [code, ...get().codes] });
    return { ok: true, code };
  },
  removeCode: async (id) => {
    set({ codes: get().codes.filter((code) => code.id !== id) });
  },
  // the sample story has no key behind a code: a made-up one that changes every 30 seconds, after a pretend check
  unlockCodes: async () => {
    const locks = sampleCodes.locks;
    await new Promise((r) => setTimeout(r, 650));
    if (locks !== sampleCodes.locks || sampleCodes.passes <= 0) return { ok: false, reason: "cancelled" };
    sampleCodes.passes -= 1;
    sampleCodes.until = clockNow() + CODES_UNLOCK_MS;
    return { ok: true, until: sampleCodes.until };
  },
  tabCode: (id) => {
    const now = clockNow();
    if (now >= sampleCodes.until) return { ok: false, reason: "locked" };
    const step = Math.floor(now / 30_000);
    let mix = 0;
    for (const c of id) mix = (mix * 31 + c.charCodeAt(0)) % 900_000;
    return { ok: true, code: String(((step * 7919 + mix * 104729) % 900_000) + 100_000), ends: (step + 1) * 30_000, period: 30 };
  },
  lockCodes: () => {
    sampleCodes.locks += 1;
    sampleCodes.until = 0;
  },
  importExport: async (_run) => ({ ok: false, message: t`Importing needs your Vault on this phone.` }),
  keepLogin: async (input) => {
    const domain = siteFrom(input.site) ?? input.site.trim().toLowerCase();
    const who = maskAccount(input.account);
    const twin = get().logins.find((l) => l.site.domain === domain && l.account === who);
    const account = input.account.trim();
    if (twin) return { ok: false, field: "account", message: t`You already have a ${domain} login for ${account}. Open it to change the password.` };
    const login = get().addLogin(input);
    const key = input.authenticator?.trim();
    if (!key) return { ok: true, login };
    const code = await get().keepCode({ site: input.site, key, login: login.id });
    return code.ok ? { ok: true, login } : { ok: true, login, codeProblem: code.message };
  },
  accountOf: () => undefined,
  setFills: async (id, fills) => {
    const login = get().logins.find((l) => l.id === id);
    if (!login) return { ok: false, message: t`That login isn’t in your Vault any more.` };
    const next: VaultLogin = { ...login, fills, savedAt: clockNow() };
    set({ logins: get().logins.map((l) => (l.id === id ? next : l)) });
    return { ok: true, login: next };
  },
  keepCard: async ({ number, expires, nickname, address }) => {
    const card = get().addCard({ number, expires, nickname });
    if (address) keepSecret(billingKey(card.id), addressText(address));
    return { ok: true, card };
  },
  editLogin: async (id, { site, account, password, method, provider }) => {
    const login = get().logins.find((l) => l.id === id);
    if (!login) return { ok: false, field: "form", message: t`That login isn’t in your Vault any more.` };
    const domain = site === undefined ? login.site.domain : siteFrom(site);
    if (!domain) return { ok: false, field: "site", message: t`Type the site’s address, like netflix.com.` };
    const { method: oldMethod, provider: oldProvider, hasPassword: oldHas, ...rest } = login;
    const nextMethod = method === undefined ? oldMethod : (method ?? undefined);
    const nextProvider = provider === undefined ? (nextMethod === "social" ? oldProvider : undefined) : (provider ?? undefined);
    const hasPassword = password === undefined ? oldHas : password !== null;
    const next: VaultLogin = {
      ...rest,
      site: { ...login.site, domain },
      ...(account?.trim() ? { account: maskAccount(account) } : {}),
      ...(nextMethod === undefined ? {} : { method: nextMethod }),
      ...(nextProvider === undefined ? {} : { provider: nextProvider }),
      ...(hasPassword === undefined ? {} : { hasPassword }),
      savedAt: clockNow(),
    };
    if (password) keepSecret(id, password);
    else if (password === null) forgetSecret(id);
    set({ logins: get().logins.map((l) => (l.id === id ? next : l)) });
    return { ok: true, login: next };
  },
  editCard: async (id, { number, expires, nickname, address }) => {
    const card = get().cards.find((c) => c.id === id);
    if (!card) return { ok: false, field: "form", message: t`That card isn’t in your Vault any more.` };
    // a number left out keeps the one held; one given is a replacement and must have digits
    const d = digits(number ?? "");
    if (number !== undefined && !d) return { ok: false, field: "number", message: t`Type the card’s number.` };
    const next: VaultCardEntry = {
      ...card,
      brand: d ? (cardBrand(d) ?? card.brand) : card.brand,
      last4: d ? d.slice(-4) : card.last4,
      expires: expires.trim(),
      nickname: nickname?.trim() || undefined,
      savedAt: clockNow(),
    };
    if (d) keepSecret(id, d);
    if (address) keepSecret(billingKey(id), addressText(address));
    else if (address === null) forgetSecret(billingKey(id));
    set({ cards: get().cards.map((c) => (c.id === id ? next : c)) });
    return { ok: true, card: next };
  },
  revealCard: null,
  deviceConfirm: null,
  // the sample pod's round trip after a pretend check, as a login's
  revealBilling: async (id) => {
    await new Promise((r) => setTimeout(r, 650));
    return { ok: true, secret: (await fetchSecret(billingKey(id))) ?? noBilling() };
  },
  // the sample pod's round trip after a pretend check: a made-up password, never the device's own sheet
  revealLogin: async (id) => {
    await new Promise((r) => setTimeout(r, 650));
    const secret = await fetchSecret(id);
    return secret ? { ok: true, secret } : { ok: false, reason: "gone" };
  },
  addNeverFill: async (site) => {
    const host = siteFrom(site);
    if (!host) return { ok: false, message: t`Type the site’s address, like mybank.com.` };
    if (!get().neverFill.some((s) => s.host === host)) set({ neverFill: [...get().neverFill, { id: `never-${seq++}`, host }] });
    return { ok: true };
  },
  removeNeverFill: async (id) => {
    set({ neverFill: get().neverFill.filter((s) => s.id !== id) });
  },
  addLogin: ({ site, account, password, method, provider, fills }) => {
    const domain = siteFrom(site) ?? site.trim().toLowerCase();
    const login: VaultLogin = {
      id: `login-${clockNow().toString(36)}-${seq++}`,
      kind: "login",
      site: { domain },
      account: maskAccount(account),
      ...(method ? { method } : {}),
      ...(method === "social" && provider ? { provider } : {}),
      hasPassword: Boolean(password),
      ...(fills ? { fills } : {}),
      savedAt: clockNow(),
    };
    // the secret goes straight to the pod; this store (and anything that reads it) only ever has the label
    if (password) keepSecret(login.id, password);
    set({ logins: [login, ...get().logins] });
    return login;
  },
  addCard: ({ number, expires, nickname }) => {
    const d = digits(number);
    const brand = cardBrand(d) ?? "Visa";
    const last4 = d.slice(-4);
    const base = `${brand.toLowerCase()}-${last4}`;
    const taken = get().cards.some((c) => c.id === base);
    const card: VaultCardEntry = {
      id: taken ? `${base}-${seq++}` : base,
      kind: "card",
      brand,
      last4,
      expires: expires.trim(),
      nickname: nickname?.trim() || undefined,
      savedAt: clockNow(),
    };
    keepSecret(card.id, groupNumber(d, brand).replace(/\s/g, ""));
    set({ cards: [card, ...get().cards] });
    return card;
  },
  remove: (id) => {
    const { logins, cards, undoable } = get();
    // a second delete inside the first one's window makes the first one final
    if (undoable) forgetSecret(undoable.entry.id);
    const li = logins.findIndex((l) => l.id === id);
    const ci = cards.findIndex((c) => c.id === id);
    const entry: VaultEntry | undefined = li >= 0 ? logins[li] : cards[ci];
    if (!entry) return;
    set({
      logins: li >= 0 ? logins.filter((l) => l.id !== id) : logins,
      cards: ci >= 0 ? cards.filter((c) => c.id !== id) : cards,
      undoable: null,
    });
    // the Undo toast a tick later: mounting it in the same commit as the list's change stopped the
    // rows' own animations on iOS (the row left, and the rest closed the gap, in one frame)
    setTimeout(() => set({ undoable: { entry, index: li >= 0 ? li : ci, message: deletedLine(entry, [...logins, ...cards]) } }), 0);
  },
  undo: () => {
    const u = get().undoable;
    if (!u) return;
    const back = <T>(list: T[], item: T) => [...list.slice(0, u.index), item, ...list.slice(u.index)];
    set(u.entry.kind === "login" ? { logins: back(get().logins, u.entry), undoable: null } : { cards: back(get().cards, u.entry), undoable: null });
  },
  dismissUndo: () => {
    const u = get().undoable;
    if (!u) return;
    forgetSecret(u.entry.id);
    set({ undoable: null });
  },
  seed: (s) => {
    resetPod();
    if (manyTimer !== undefined) {
      clearInterval(manyTimer);
      manyTimer = undefined;
    }
    set({ ...seeded(s), undoable: null });
    if (__DEV__ && s === "many") {
      deliverMany(manyLoginChunks(clockNow()).slice(1), (chunk) => set((state) => ({ logins: [...chunk, ...state.logins] })));
    }
  },
}));

/** One entry by id (a card or a login), or undefined. */
export function useVaultEntry(id: string | undefined): VaultEntry | undefined {
  return useVault((s) => (id ? (s.cards.find((c) => c.id === id) ?? s.logins.find((l) => l.id === id)) : undefined));
}

/** The cards the chat's card picker offers: labels only (brand, last four, expiry, nickname). */
export function vaultCards(): VaultCard[] {
  return useVault.getState().cards.map(({ id, brand, last4, expires, nickname }) => ({ id, brand, last4, expires, nickname }));
}

/** The saved login for a site, as the chat's sign-in card shows it (the account, masked), or undefined. */
export function savedLogin(domain: string): { account: string } | undefined {
  const login = useVault.getState().logins.find((l) => l.site.domain === domain);
  return login ? { account: login.account } : undefined;
}
